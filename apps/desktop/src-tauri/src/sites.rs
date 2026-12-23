// Workspace sites (an agent's running web app, docs/workspace-items.md "Sites") inside the app. The hub
// serves each site on a port of its own at its private address, over TLS with the hub's own CA, which
// the app's web view does not trust. A scheme of the app's own cannot carry WebSockets (a dev server's
// live reload) in any of the web views, so the app opens a small proxy per site on this device's
// loopback instead: http://127.0.0.1:<local port> passes every byte, WebSocket upgrades included, to
// the site's port over the pinned connection. The hub admits the connection by this device's
// Tailscale login, as it would admit any program on the device: the proxy adds no access.
//
// Loopback http counts as a secure origin in WebKit and Chromium, so the app's page may frame it; the
// site gets an origin of its own (127.0.0.1 and its local port), never the app's. A request whose Host
// is not the proxy itself is refused, so a web page that rebinds a name to 127.0.0.1 cannot use it.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use rustls::pki_types::ServerName;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use url::Url;

use crate::hub::Hub;

const MAX_SITES: usize = 64;
const MAX_HEAD: usize = 64 * 1024;

// The page that frames it (homes.rs) and the site's origin (https://<private address>:<site port>), and the local port
// that proxies it. Never one proxy for two hubs: each site is reached over its own hub's certificate.
type Proxies = Mutex<HashMap<(String, SocketAddr), u16>>;

fn proxies() -> &'static Proxies {
  static P: OnceLock<Proxies> = OnceLock::new();
  P.get_or_init(Default::default)
}

/// Whether a URL is one of this page's site proxies (a site's frame may navigate within it).
pub fn is_proxy(page: &str, url: &Url) -> bool {
  url.scheme() == "http"
    && url.host_str() == Some("127.0.0.1")
    && url.port().is_some_and(|p| proxies().lock().map(|m| m.iter().any(|((of, _), &v)| of == page && v == p)).unwrap_or(false))
}

/// The site's address on the hub, from an item's `url`: https, the paired hub's own address, a port
/// that is not the hub's. Anything else is refused: the page cannot point the proxy elsewhere.
pub fn site_of(url: &str, hub_address: &str, hub_port: u16) -> Result<(SocketAddr, String), String> {
  let bad = || "Not a site of this hub".to_string();
  let url = Url::parse(url).map_err(|_| bad())?;
  let ip: IpAddr = hub_address.parse().map_err(|_| bad())?;
  let host_ok = match url.host() {
    Some(url::Host::Ipv4(a)) => IpAddr::V4(a) == ip,
    Some(url::Host::Ipv6(a)) => IpAddr::V6(a) == ip,
    _ => false,
  };
  let port = url.port().ok_or_else(bad)?;
  if url.scheme() != "https" || !host_ok || port == hub_port || !url.username().is_empty() {
    return Err(bad());
  }
  let mut rest = url.path().to_string();
  if let Some(q) = url.query() {
    rest.push('?');
    rest.push_str(q);
  }
  if let Some(f) = url.fragment() {
    rest.push('#');
    rest.push_str(f);
  }
  Ok((SocketAddr::new(ip, port), rest))
}

/// The address to frame for a site's `url`: its proxy on this device, opened the first time.
pub async fn frame(page: &str, hub: Arc<Hub>, url: &str) -> Result<String, String> {
  let (site, rest) = site_of(url, &hub.config.address, hub.config.port)?;
  let key = (page.to_string(), site);
  let known = proxies().lock().map_err(|e| e.to_string())?.get(&key).copied();
  let port = match known {
    Some(port) => port,
    None => {
      if proxies().lock().map_err(|e| e.to_string())?.len() >= MAX_SITES {
        return Err("Too many sites open".into());
      }
      let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| e.to_string())?;
      let port = listener.local_addr().map_err(|e| e.to_string())?.port();
      proxies().lock().map_err(|e| e.to_string())?.insert(key.clone(), port);
      tokio::spawn(serve(listener, port, key, hub));
      port
    }
  };
  Ok(format!("http://127.0.0.1:{port}{rest}"))
}

async fn serve(mut listener: TcpListener, port: u16, key: (String, SocketAddr), hub: Arc<Hub>) {
  let site = key.1;
  loop {
    match listener.accept().await {
      Ok((stream, _)) => {
        let hub = hub.clone();
        tokio::spawn(async move {
          if let Err(error) = pass(stream, port, site, &hub).await {
            eprintln!("[vocorum] site {site}: {error}");
          }
        });
      }
      // iOS takes a suspended app's sockets away; on its return the same port is opened again, so a
      // frame that was showing the site keeps its address.
      Err(_) => {
        tokio::time::sleep(Duration::from_millis(300)).await;
        let mut again = None;
        for _ in 0..20 {
          if let Ok(l) = TcpListener::bind(("127.0.0.1", port)).await {
            again = Some(l);
            break;
          }
          tokio::time::sleep(Duration::from_millis(500)).await;
        }
        match again {
          Some(l) => listener = l,
          None => {
            if let Ok(mut m) = proxies().lock() {
              m.remove(&key);
            }
            return;
          }
        }
      }
    }
  }
}

/// Whether a request head (up to its blank line) names the proxy itself as its Host.
pub fn host_is_proxy(head: &[u8], port: u16) -> bool {
  let text = String::from_utf8_lossy(head);
  let host = text
    .split("\r\n")
    .skip(1)
    .find_map(|line| line.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("host")).map(|(_, v)| v.trim().to_ascii_lowercase()));
  matches!(host, Some(h) if h == format!("127.0.0.1:{port}") || h == format!("localhost:{port}"))
}

// The site's connection over the pinned TLS, connect and handshake together within `within`: a hub that
// takes the connection and never answers the handshake gets the frame a 502, not a load that never ends.
async fn to_site(tls: Arc<rustls::ClientConfig>, site: SocketAddr, within: Duration) -> Result<tokio_rustls::client::TlsStream<TcpStream>, String> {
  let reach = async {
    let tcp = TcpStream::connect(site).await.map_err(|e| e.to_string())?;
    let _ = tcp.set_nodelay(true);
    let name = ServerName::IpAddress(site.ip().into());
    tokio_rustls::TlsConnector::from(tls).connect(name, tcp).await.map_err(|e| e.to_string())
  };
  tokio::time::timeout(within, reach).await.map_err(|_| "site timed out".to_string())?
}

const SITE_WITHIN: Duration = Duration::from_secs(8);

async fn pass(mut local: TcpStream, port: u16, site: SocketAddr, hub: &Hub) -> Result<(), String> {
  // The first request's head, to check its Host; after that the bytes pass as they are.
  let mut head = Vec::with_capacity(2048);
  let mut buf = [0u8; 4096];
  loop {
    let n = tokio::time::timeout(Duration::from_secs(30), local.read(&mut buf)).await.map_err(|_| "no request".to_string())?.map_err(|e| e.to_string())?;
    if n == 0 {
      return Ok(());
    }
    head.extend_from_slice(&buf[..n]);
    if head.windows(4).any(|w| w == b"\r\n\r\n") {
      break;
    }
    if head.len() > MAX_HEAD {
      return Err("request head too large".into());
    }
  }
  if !host_is_proxy(&head, port) {
    let _ = local.write_all(b"HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").await;
    return Ok(());
  }
  let mut remote = match to_site(hub.tls.clone(), site, SITE_WITHIN).await {
    Ok(s) => s,
    Err(error) => {
      let _ = local.write_all(b"HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").await;
      return Err(error);
    }
  };
  remote.write_all(&head).await.map_err(|e| e.to_string())?;
  let _ = local.set_nodelay(true);
  tokio::io::copy_bidirectional(&mut local, &mut remote).await.map_err(|e| e.to_string())?;
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_this_hubs_sites() {
    let (site, rest) = site_of("https://100.64.0.1:47500/app/?x=1#top", "100.64.0.1", 47443).unwrap();
    assert_eq!(site, "100.64.0.1:47500".parse().unwrap());
    assert_eq!(rest, "/app/?x=1#top");
    assert!(site_of("https://100.64.0.2:47500/", "100.64.0.1", 47443).is_err());
    assert!(site_of("http://100.64.0.1:47500/", "100.64.0.1", 47443).is_err());
    assert!(site_of("https://100.64.0.1:47443/", "100.64.0.1", 47443).is_err());
    assert!(site_of("https://hub.example:47500/", "100.64.0.1", 47443).is_err());
    assert!(site_of("https://u@100.64.0.1:47500/", "100.64.0.1", 47443).is_err());
  }

  // A site port that takes the connection but never answers the TLS handshake (a hub that stalls):
  // the frame is answered 502 at once instead of waiting with no answer.
  #[tokio::test]
  async fn a_site_that_never_answers_the_handshake_is_given_up() {
    let silent = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let site = silent.local_addr().unwrap();
    let held = tokio::spawn(async move {
      let (stream, _) = silent.accept().await.unwrap();
      tokio::time::sleep(Duration::from_secs(10)).await;
      drop(stream);
    });
    let tls = Arc::new(
      rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(rustls::RootCertStore::empty())
        .with_no_client_auth(),
    );
    let started = std::time::Instant::now();
    let reached = to_site(tls, site, Duration::from_millis(300)).await;
    assert_eq!(reached.err().as_deref(), Some("site timed out"));
    assert!(started.elapsed() < Duration::from_secs(2));
    held.abort();
  }

  #[test]
  fn host_must_be_the_proxy() {
    assert!(host_is_proxy(b"GET / HTTP/1.1\r\nHost: 127.0.0.1:5000\r\n\r\n", 5000));
    assert!(host_is_proxy(b"GET / HTTP/1.1\r\nhost: localhost:5000\r\n\r\n", 5000));
    assert!(!host_is_proxy(b"GET / HTTP/1.1\r\nHost: evil.example:5000\r\n\r\n", 5000));
    assert!(!host_is_proxy(b"GET / HTTP/1.1\r\nHost: 127.0.0.1:5001\r\n\r\n", 5000));
    assert!(!host_is_proxy(b"GET / HTTP/1.1\r\n\r\n", 5000));
  }
}
