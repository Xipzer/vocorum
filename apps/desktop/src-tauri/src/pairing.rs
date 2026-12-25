// Pairing with no terminal (Add a device): a code typed in, a QR code scanned, or a link handed over
// from a signed-in browser on the same device. The page's first screen calls `pair_by_code` and
// `scan_qr`; `pair` (lib.rs) takes what the scanner read or a vocorum://pair link.
//
// A typed code carries no certificate fingerprint, so the hub is found and trusted on first use:
// each place it may be is asked for GET http://<host>:<httpPort>/vocorum-hub.json (the hub's plain
// enrolment port), and the CA fetched from the same place must match the fingerprint it states. A hub
// this app knew must also match the CA it pinned. Places, in order: the name he typed (the "Hub name"
// field), and then nowhere else; or the hub this app knew and, on a computer, the online Tailscale peers. Errors start with a
// fixed word the page reads: hub-not-found, NOT_ON_TAILNET, HUB_UNREACHABLE, NOT_A_HUB, NO_NETWORK, CERT_MISMATCH, HUB_TOO_OLD,
// BAD_CODE (with the hub's own words), NO_CAMERA, CAMERA_DENIED.

use std::time::Duration;

use serde::Deserialize;

use crate::hub::{HubConfig, PairLink};

/// The hub's plain enrolment port when nothing else is known (src/cli.ts).
const HTTP_PORT: u16 = 47080;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubInfo {
  name: String,
  #[serde(default)]
  short: Option<String>,
  address: String,
  port: u16,
  http_port: Option<u16>,
  fingerprint: String,
}

/// A code as typed: letters and digits only, upper case ("abc 123" is ABC123).
pub fn clean_code(code: &str) -> Result<String, String> {
  let code: String = code.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_uppercase();
  if code.len() < 4 || code.len() > 64 {
    return Err("BAD_CODE: that code is too short. It is the 6 characters shown under the QR code.".into());
  }
  Ok(code)
}

// Where the hub may be, best first, without repeats.
async fn places(hint: Option<&str>, known: Option<&HubConfig>) -> Vec<(String, u16)> {
  let mut out: Vec<(String, u16)> = Vec::new();
  let mut add = |host: String, port: u16| {
    let host = host.trim().trim_end_matches('.').to_string();
    if !host.is_empty() && !out.iter().any(|(h, p)| *h == host && *p == port) {
      out.push((host, port));
    }
  };
  if let Some(hint) = hint.map(str::trim).filter(|h| !h.is_empty()) {
    // "myhub", "myhub:47080", or an address; a typed setup address works too.
    let hint = hint.trim_start_matches("http://").trim_start_matches("https://").split('/').next().unwrap_or("").to_string();
    match hint.rsplit_once(':').and_then(|(h, p)| p.parse::<u16>().ok().map(|p| (h.to_string(), p))) {
      // The port he knows may be the one the hub itself is on, as his browser shows it.
      Some((host, port)) if !host.contains(':') => {
        add(host.clone(), port);
        add(host, HTTP_PORT);
      }
      _ => add(hint, HTTP_PORT),
    }
    // He named the hub: another one that answers sooner must never be given his code.
    return out;
  }
  if let Some(known) = known {
    add(known.address.clone(), HTTP_PORT);
    add(known.name.clone(), HTTP_PORT);
  }
  #[cfg(desktop)]
  for host in tailscale_peers().await {
    add(host, HTTP_PORT);
  }
  out
}

// The online peers of this computer's tailnet, by address (Tailscale's own CLI; none if it is not there).
#[cfg(desktop)]
async fn tailscale_peers() -> Vec<String> {
  let candidates: &[&str] = if cfg!(target_os = "macos") {
    &["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"]
  } else if cfg!(windows) {
    &["C:\\Program Files\\Tailscale\\tailscale.exe", "tailscale.exe"]
  } else {
    &["tailscale", "/usr/bin/tailscale", "/usr/local/bin/tailscale"]
  };
  for cli in candidates {
    let mut command = tokio::process::Command::new(cli);
    command.args(["status", "--json"]).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // no console window
    #[cfg(target_os = "linux")]
    crate::outside::computers_own(command.as_std_mut());
    let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(5), command.output()).await else { continue };
    let Ok(status) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else { continue };
    let mut hosts = Vec::new();
    for peer in status.get("Peer").and_then(|p| p.as_object()).into_iter().flat_map(|p| p.values()) {
      if peer.get("Online").and_then(|o| o.as_bool()) == Some(false) {
        continue;
      }
      if let Some(ip) = peer.get("TailscaleIPs").and_then(|a| a.as_array()).and_then(|a| a.iter().filter_map(|v| v.as_str()).find(|ip| !ip.contains(':'))) {
        hosts.push(ip.to_string());
      }
    }
    hosts.truncate(64);
    return hosts;
  }
  Vec::new()
}

const NO_HUB: &str = "NOT_A_HUB: something answers at that address, but it is not a Vocorum hub. Check the address.";

// What one place answered.
enum Answer {
  Hub(HubInfo, u16),
  // It answers on the setup port but has no /vocorum-hub.json: a hub from before codes.
  Old,
  // Something else answers there: a router, another website.
  NoHub,
  Nothing,
}

async fn ask(client: &reqwest::Client, host: &str, port: u16) -> Answer {
  let host = if host.contains(':') { format!("[{host}]") } else { host.to_string() };
  let Ok(r) = client.get(format!("http://{host}:{port}/vocorum-hub.json")).send().await else { return Answer::Nothing };
  if r.status() == reqwest::StatusCode::NOT_FOUND {
    let ca = client.get(format!("http://{host}:{port}/vocorum-ca.crt")).send().await;
    return if ca.is_ok_and(|c| c.status().is_success()) { Answer::Old } else { Answer::NoHub };
  }
  if !r.status().is_success() {
    return Answer::NoHub;
  }
  match r.json::<HubInfo>().await {
    Ok(info) => Answer::Hub(info, port),
    Err(error) if error.is_timeout() => Answer::Nothing,
    Err(_) => Answer::NoHub,
  }
}

fn in_tailnet(ip: std::net::IpAddr) -> bool {
  match ip {
    std::net::IpAddr::V4(v4) => {
      let o = v4.octets();
      o[0] == 100 && (64..128).contains(&o[1])
    }
    std::net::IpAddr::V6(v6) => v6.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
  }
}

// The address this device would send from towards `to` (no packet leaves: a UDP socket only picks its
// route), or None when there is no route at all.
fn route_from(to: &str) -> Option<std::net::IpAddr> {
  let bind = if to.starts_with('[') { "[::]:0" } else { "0.0.0.0:0" };
  let socket = std::net::UdpSocket::bind(bind).ok()?;
  socket.connect(to).ok()?;
  socket.local_addr().ok().map(|a| a.ip())
}

/// What this device would send from: towards the hub, into a tailnet, and to the internet by either kind of address. A new
/// one here is a network that came or changed, on every system and without a packet; over a tailnet the way to the hub
/// itself stays the same through all of that.
pub fn paths(hub: std::net::SocketAddr) -> [Option<std::net::IpAddr>; 4] {
  [route_from(&hub.to_string()), route_from("100.100.100.100:53"), route_from("1.1.1.1:53"), route_from("[2606:4700:4700::1111]:53")]
}

/// Whether this device has a way into a tailnet (Tailscale's own resolver is routed through it), and
/// whether it is on any network at all.
pub fn network() -> (bool, bool) {
  let tailnet = [route_from("100.100.100.100:53"), route_from("[fd7a:115c:a1e0::53]:53")].into_iter().flatten().any(in_tailnet);
  let online = tailnet || route_from("1.1.1.1:53").is_some_and(|ip| !ip.is_loopback()) || route_from("[2606:4700:4700::1111]:53").is_some();
  (tailnet, online)
}

fn client() -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .no_proxy()
    .redirect(reqwest::redirect::Policy::none())
    .connect_timeout(Duration::from_secs(3))
    .timeout(Duration::from_secs(5))
    .build()
    .map_err(|e| e.to_string())
}

// A pairing link from what a hub said about itself; `expect` is a fingerprint he gave or this app pinned.
fn link_from(info: &HubInfo, port: u16, code: &str, expect: Option<&str>) -> Result<(PairLink, String), String> {
  let fingerprint = info.fingerprint.replace(':', "").to_ascii_lowercase();
  if let Some(expect) = expect {
    if expect.replace(':', "").to_ascii_lowercase() != fingerprint {
      return Err("CERT_MISMATCH: the hub that answered has a different certificate from the one expected, so pairing stopped.".into());
    }
  }
  let short = info.short.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| info.name.split('.').next().unwrap_or(&info.name).to_string());
  let link = crate::hub::parse_link(&format!(
    "vocorum://pair?h={}&a={}&p={}&hp={}&fp={}&c={}",
    info.name, info.address, info.port, info.http_port.unwrap_or(port), fingerprint, code
  ))
  .map_err(|_| "HUB_UNREACHABLE: the hub that answered gave an address this app can't use.".to_string())?;
  Ok((link, short))
}

/// Finds the hub for a typed code. `hint` is the "Hub name" field when he filled it in.
pub async fn discover(code: &str, hint: Option<&str>, known: Option<&HubConfig>) -> Result<(PairLink, String), String> {
  let code = clean_code(code)?;
  let (tailnet, online) = network();
  if !online {
    return Err("NO_NETWORK: this device is not connected to a network.".into());
  }
  find(&code, places(hint, known).await, hint.is_some_and(|h| !h.trim().is_empty()), known, tailnet).await
}

/// `typed`: he named the hub, and these are its places alone.
async fn find(code: &str, places: Vec<(String, u16)>, typed: bool, known: Option<&HubConfig>, tailnet: bool) -> Result<(PairLink, String), String> {
  let client = client()?;
  let named = places.first().filter(|_| typed).map(|(_, port)| *port);
  // All at once: the first hub to answer is the one (a tailnet has one Vocorum hub per person).
  let mut asks = tokio::task::JoinSet::new();
  for (host, port) in places {
    let client = client.clone();
    asks.spawn(async move { ask(&client, &host, port).await });
  }
  let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
  let (mut old, mut no_hub) = (false, false);
  while let Ok(Some(answer)) = tokio::time::timeout_at(deadline, asks.join_next()).await {
    match answer {
      // One computer may run two hubs: that at the usual setup port is the one he named only when it is on the port he gave.
      Ok(Answer::Hub(info, port)) if named.is_none_or(|named| port == named || info.port == named) => {
        let pinned = known.filter(|k| k.name == info.name.to_ascii_lowercase()).map(|k| k.ca_sha256.clone());
        return link_from(&info, port, code, pinned.as_deref());
      }
      Ok(Answer::Old) => old = true,
      // Only of the place he named: other devices on his network may well have a website.
      Ok(Answer::NoHub) if typed => no_hub = true,
      _ => {}
    }
  }
  if old {
    return Err("HUB_TOO_OLD: the hub answered but is too old for codes. Scan its QR code, or update the hub.".into());
  }
  Err(if no_hub {
    NO_HUB.into()
  } else if !tailnet && !typed {
    "NOT_ON_TAILNET: this device is not on a Tailscale network. Open Tailscale and sign in with the hub's account.".into()
  } else if typed || known.is_some() {
    "HUB_UNREACHABLE: the hub did not answer. Check the hub computer is on.".into()
  } else {
    "hub-not-found: no hub found. Enter the hub name shown under the code.".into()
  })
}

/// Advanced setup: every part given by hand (docs: pairing-no-terminal "Two paths"). `fingerprint`
/// None trusts the hub's certificate on first use; `code` may be a whole pairing link instead.
pub struct Manual {
  pub address: String,
  pub port: Option<u16>,
  pub http_port: Option<u16>,
  pub fingerprint: Option<String>,
  pub code: String,
}

pub async fn manual(m: &Manual) -> Result<(PairLink, String), String> {
  let code = clean_code(&m.code)?;
  let (_, online) = network();
  if !online {
    return Err("NO_NETWORK: this device is not connected to a network.".into());
  }
  let http = m.http_port.unwrap_or(HTTP_PORT);
  let address = m.address.trim().trim_start_matches("http://").trim_start_matches("https://").trim_end_matches('/').to_string();
  match ask(&client()?, &address, http).await {
    Answer::Hub(mut info, port) => {
      if let Some(p) = m.port {
        info.port = p;
      }
      link_from(&info, port, &code, m.fingerprint.as_deref().filter(|f| !f.trim().is_empty()))
    }
    Answer::Old => Err("HUB_TOO_OLD: the hub answered but is too old for this. Use its pairing link, or update the hub.".into()),
    Answer::NoHub => Err(NO_HUB.into()),
    Answer::Nothing => Err(format!("HUB_UNREACHABLE: nothing answered at {address}:{http}. Check the address and the setup port.")),
  }
}

/// The name this device gives itself: the computer's name on a desktop, "iPad" or "iPhone" on iOS.
pub async fn device_name(app: &tauri::AppHandle) -> Option<String> {
  #[cfg(target_os = "ios")]
  {
    // At most 2 s: pairing never waits on the name (the hub then keeps its own).
    tokio::time::timeout(Duration::from_secs(2), crate::photos::scan_text(app, "deviceName")).await.ok().and_then(|r| r.ok()).flatten()
  }
  #[cfg(not(target_os = "ios"))]
  {
    let _ = app;
    computer_name().filter(|n| !n.is_empty()).map(|n| n.chars().take(64).collect())
  }
}

#[cfg(not(target_os = "ios"))]
fn computer_name() -> Option<String> {
  #[cfg(target_os = "macos")]
  {
    let out = std::process::Command::new("scutil").args(["--get", "ComputerName"]).output().ok()?;
    return String::from_utf8(out.stdout).ok().map(|s| s.trim().to_string());
  }
  #[cfg(windows)]
  {
    return std::env::var("COMPUTERNAME").ok();
  }
  #[cfg(not(any(target_os = "macos", windows)))]
  {
    std::fs::read_to_string("/etc/hostname").ok().map(|s| s.trim().to_string())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn tailnet_addresses() {
    assert!(in_tailnet("100.101.2.3".parse().unwrap()));
    assert!(!in_tailnet("100.128.0.1".parse().unwrap()));
    assert!(!in_tailnet("192.168.0.2".parse().unwrap()));
    assert!(in_tailnet("fd7a:115c:a1e0::1".parse().unwrap()));
  }

  #[test]
  fn codes_lose_spaces_and_case() {
    assert_eq!(clean_code("abc 123").unwrap(), "ABC123");
    assert_eq!(clean_code(" ab-c1 23 ").unwrap(), "ABC123");
    assert!(clean_code("ab").unwrap_err().starts_with("BAD_CODE"));
  }

  #[tokio::test]
  async fn the_typed_hub_name_comes_first_with_its_port() {
    let p = places(Some("myhub:47999"), None).await;
    assert_eq!(p.first().unwrap(), &("myhub".to_string(), 47999));
    let p = places(Some("http://10.0.0.2:47080/?code=X"), None).await;
    assert_eq!(p.first().unwrap(), &("10.0.0.2".to_string(), 47080));
    let p = places(Some("https://myhub:47443/"), None).await;
    assert_eq!(p, [("myhub".to_string(), 47443), ("myhub".to_string(), 47080)]);
  }

  #[tokio::test]
  async fn a_code_with_a_hub_named_goes_to_no_other_hub() {
    let known: HubConfig = serde_json::from_value(serde_json::json!({ "name": "old.example.com", "address": "203.0.113.7", "port": 47443, "caDer": "", "caSha256": "ab", "keyId": "k", "deviceId": "d", "deviceName": "this computer" })).unwrap();
    assert!(places(None, Some(&known)).await.contains(&("203.0.113.7".to_string(), HTTP_PORT)));
    assert_eq!(places(Some("myhub"), Some(&known)).await, [("myhub".to_string(), HTTP_PORT)]);
  }

  #[tokio::test]
  async fn a_website_that_is_no_hub_is_told_from_an_address_where_nothing_answers() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let site = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = site.local_addr().unwrap().port();
    let answers = tokio::spawn(async move {
      for (status, body) in [("200 OK", "<h1>Router</h1>"), ("302 Found", ""), ("404 Not Found", ""), ("404 Not Found", "")] {
        let (mut to, _) = site.accept().await.unwrap();
        let _ = to.read(&mut [0; 2048]).await;
        let _ = to.write_all(format!("HTTP/1.1 {status}\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}", body.len()).as_bytes()).await;
      }
    });
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = client().unwrap();
    for _ in 0..3 {
      assert!(matches!(ask(&client, "127.0.0.1", port).await, Answer::NoHub));
    }
    answers.await.unwrap();
    assert!(matches!(ask(&client, "127.0.0.1", port).await, Answer::Nothing));
  }

  // A place that answers every request with `body`, `after` a moment.
  async fn site(body: String, after: Duration) -> (String, u16) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let _ = rustls::crypto::ring::default_provider().install_default();
    let site = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = site.local_addr().unwrap().port();
    tokio::spawn(async move {
      while let Ok((mut to, _)) = site.accept().await {
        let _ = to.read(&mut [0; 2048]).await;
        tokio::time::sleep(after).await;
        let _ = to.write_all(format!("HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}", body.len()).as_bytes()).await;
      }
    });
    ("127.0.0.1".into(), port)
  }

  #[tokio::test]
  async fn a_website_at_any_place_of_the_hub_he_named_is_said_to_be_no_hub() {
    let router = site("<h1>Router</h1>".into(), Duration::ZERO).await;
    // A port nobody listens on, as the first of the two that are asked.
    let nobody = ("127.0.0.1".to_string(), std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port());
    let said = |typed| find("ABC123", vec![nobody.clone(), router.clone()], typed, None, true);
    assert!(said(true).await.err().unwrap().starts_with("NOT_A_HUB"));
    // One he did not name is some device of his, not his hub.
    assert!(said(false).await.err().unwrap().starts_with("hub-not-found"));
  }

  fn hub(name: &str, port: u16) -> String {
    serde_json::json!({ "name": name, "address": "127.0.0.1", "port": port, "httpPort": 47080, "fingerprint": "ab".repeat(32) }).to_string()
  }

  #[tokio::test]
  async fn of_two_hubs_on_one_computer_the_code_goes_to_the_one_on_the_port_he_gave() {
    let slow = Duration::from_millis(300);
    let (his, other) = (site(hub("his.example.com", 48443), slow).await, site(hub("other.example.com", 47443), Duration::ZERO).await);
    let found = |places: Vec<(String, u16)>| async { find("ABC123", places, true, None, true).await.map(|(link, _)| link.name) };
    assert_eq!(found(vec![his.clone(), other.clone()]).await.unwrap(), "his.example.com");
    // The port his browser shows, where nothing answers a setup question: the hub at the usual place says that it is its own.
    let silent = |port| ("127.0.0.2".to_string(), port);
    assert_eq!(found(vec![silent(47443), other.clone()]).await.unwrap(), "other.example.com");
    assert!(found(vec![silent(48443), other]).await.unwrap_err().starts_with("HUB_UNREACHABLE"));
  }

  #[test]
  fn a_setup_address_is_a_pairing_link() {
    const FP: &str = "aa0f4d1e9b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccd";
    let link = crate::hub::parse_link(&format!("http://100.64.0.5:47080/?code=ABC%20123&h=myhub.tail.ts.net&p=47443&fp={FP}")).unwrap();
    assert_eq!(link.address, "100.64.0.5");
    assert_eq!(link.http_port, 47080);
    assert_eq!(link.port, 47443);
    assert_eq!(link.code, "ABC123");
    assert_eq!(link.name, "myhub.tail.ts.net");
  }
}
