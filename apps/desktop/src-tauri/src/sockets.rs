// The hub's other sockets, held by the app as voice and events are: the page cannot open them itself,
// since its origin is the app's own and only the app holds the hub's token. One bridge for every
// socket the page needs (the Dashboard's terminal first; voice moves onto it later): hub_socket_open
// gives an id and the hub's frames on the page's IPC channel (text as JSON, binary as raw bytes, plus
// {"__socket":"open"} and {"__socket":"close","code","reason"}); hub_socket_send and hub_socket_close
// take that id. Only the paths in PATHS can be opened.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use crate::hub::Hub;

pub const PATHS: &[&str] = &["/client/terminal"];

#[derive(Default)]
struct Inner {
  next: u64,
  open: HashMap<u64, mpsc::UnboundedSender<Message>>,
}

#[derive(Clone, Default)]
pub struct Sockets(Arc<Mutex<Inner>>);

fn closed(page: &Channel<InvokeResponseBody>, code: u16, reason: &str) {
  let _ = page.send(InvokeResponseBody::Json(json!({ "__socket": "close", "code": code, "reason": reason }).to_string()));
}

/// A query the page may pass on: its own words only, no second path or fragment.
fn plain_query(query: &str) -> bool {
  query.len() <= 2048 && query.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '=' | '&' | '-' | '_' | '.' | '%' | '~'))
}

impl Sockets {
  pub async fn open(&self, hub: Arc<Hub>, path: String, query: String, page: Channel<InvokeResponseBody>) -> Result<u64, String> {
    if !PATHS.contains(&path.as_str()) {
      return Err(format!("{path} is not a socket the app opens"));
    }
    if !plain_query(&query) {
      return Err("bad query".into());
    }
    let (tx, rx) = mpsc::unbounded_channel::<Message>();
    let id = {
      let mut inner = self.0.lock().await;
      inner.next += 1;
      let id = inner.next;
      inner.open.insert(id, tx);
      id
    };
    let sockets = self.clone();
    tauri::async_runtime::spawn(async move {
      let ended = session(&hub, &path, &query, &page, rx).await;
      sockets.0.lock().await.open.remove(&id);
      match ended {
        Ok((code, reason)) => closed(&page, code, &reason),
        Err(error) => {
          eprintln!("[vocorum] socket {path}: {error}");
          closed(&page, 1006, "Could not reach the hub. Try again.");
        }
      }
    });
    Ok(id)
  }

  pub async fn send(&self, id: u64, message: Message) -> Result<(), String> {
    let inner = self.0.lock().await;
    let outbox = inner.open.get(&id).ok_or("That socket is closed")?;
    outbox.send(message).map_err(|_| "That socket is closed".into())
  }

  pub async fn close(&self, id: u64) {
    if let Some(outbox) = self.0.lock().await.open.remove(&id) {
      let _ = outbox.send(Message::Close(Some(CloseFrame { code: CloseCode::Normal, reason: "".into() })));
    }
  }
}

async fn session(hub: &Hub, path: &str, query: &str, page: &Channel<InvokeResponseBody>, mut rx: mpsc::UnboundedReceiver<Message>) -> Result<(u16, String), String> {
  let mut token = hub.token().await.map_err(|e| e.message())?;
  let mut tries = 0;
  let socket = loop {
    tries += 1;
    let url = format!("wss://{}:{}{path}?{query}", hub.config.name, hub.config.port);
    let mut request = url.into_client_request().map_err(|e| e.to_string())?;
    request.headers_mut().insert("authorization", format!("Bearer {token}").parse().map_err(|_| "bad token")?);
    let tcp = tokio::time::timeout(Duration::from_secs(8), tokio::net::TcpStream::connect(hub.config.socket()?))
      .await
      .map_err(|_| "connect timed out")?
      .map_err(|e| e.to_string())?;
    let _ = tcp.set_nodelay(true);
    let connector = tokio_tungstenite::Connector::Rustls(hub.tls.clone());
    match tokio_tungstenite::client_async_tls_with_config(request, tcp, None, Some(connector)).await {
      Ok((socket, _)) => break socket,
      Err(tokio_tungstenite::tungstenite::Error::Http(response)) if response.status() == 401 && tries == 1 => {
        hub.invalidate(&token).await;
        token = hub.token().await.map_err(|e| e.message())?;
      }
      Err(tokio_tungstenite::tungstenite::Error::Http(response)) => return Ok((1008, format!("The hub refused it ({}).", response.status().as_u16()))),
      Err(error) => return Err(error.to_string()),
    }
  };
  let _ = page.send(InvokeResponseBody::Json(json!({ "__socket": "open" }).to_string()));
  let (mut write, mut read) = socket.split();
  loop {
    tokio::select! {
      frame = read.next() => match frame {
        Some(Ok(Message::Text(text))) => { let _ = page.send(InvokeResponseBody::Json(text.to_string())); }
        Some(Ok(Message::Binary(data))) => { let _ = page.send(InvokeResponseBody::Raw(data.to_vec())); }
        Some(Ok(Message::Ping(data))) => { let _ = write.send(Message::Pong(data)).await; }
        Some(Ok(Message::Close(frame))) => {
          return Ok(frame.map(|f| (u16::from(f.code), f.reason.to_string())).unwrap_or((1005, String::new())));
        }
        None => return Ok((1006, String::new())),
        Some(Ok(_)) => {}
        Some(Err(error)) => return Err(error.to_string()),
      },
      out = rx.recv() => match out {
        Some(Message::Close(frame)) => {
          let _ = write.send(Message::Close(frame)).await;
          return Ok((1000, String::new()));
        }
        Some(message) => write.send(message).await.map_err(|e| e.to_string())?,
        None => return Ok((1000, String::new())),
      },
    }
  }
}

#[cfg(test)]
mod tests {
  use super::{plain_query, PATHS};

  #[test]
  fn only_listed_paths_and_plain_queries() {
    assert_eq!(PATHS, &["/client/terminal"]);
    assert!(plain_query("session=12&token=abc-DEF_1.2%3D"));
    assert!(!plain_query("session=1#x"));
    assert!(!plain_query("a=1/../voice"));
    assert!(!plain_query("a=b c"));
  }
}
