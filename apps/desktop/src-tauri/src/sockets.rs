// The hub's other sockets, held by the app as voice and events are: the page cannot open them itself,
// since its origin is the app's own and only the app holds the hub's token. One bridge for every
// socket the page needs (the Dashboard's terminal first; voice moves onto it later): hub_socket_open
// gives an id and the hub's frames on the page's IPC channel (text as JSON, binary as raw bytes, plus
// {"__socket":"open"} and {"__socket":"close","code","reason"}); hub_socket_send and hub_socket_close
// take that id. Only the paths in PATHS can be opened.

use std::collections::HashMap;
use std::sync::Arc;

use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::hub::Hub;
use crate::pulse::Pulse;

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

fn leave(outbox: mpsc::UnboundedSender<Message>) {
  let _ = outbox.send(Message::Close(Some(CloseFrame { code: CloseCode::Normal, reason: "".into() })));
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
      leave(outbox);
    }
  }

  /// The page they were opened for is gone.
  pub async fn close_all(&self) {
    self.0.lock().await.open.drain().for_each(|(_, outbox)| leave(outbox));
  }
}

async fn session(hub: &Hub, path: &str, query: &str, page: &Channel<InvokeResponseBody>, rx: mpsc::UnboundedReceiver<Message>) -> Result<(u16, String), String> {
  let socket = match hub.socket(&format!("{path}?{query}")).await? {
    Ok(socket) => socket,
    Err(status) => return Ok((1008, format!("The hub refused it ({status})."))),
  };
  let _ = page.send(InvokeResponseBody::Json(json!({ "__socket": "open" }).to_string()));
  carry(socket, page, rx, std::time::SystemTime::now).await
}

/// Carries an open socket until it ends.
async fn carry<S: AsyncRead + AsyncWrite + Unpin>(socket: WebSocketStream<S>, page: &Channel<InvokeResponseBody>, mut rx: mpsc::UnboundedReceiver<Message>, clock: impl Fn() -> std::time::SystemTime) -> Result<(u16, String), String> {
  let (mut write, mut read) = socket.split();
  let mut pulse = Pulse::by(clock);
  loop {
    tokio::select! {
      ping = pulse.due() => {
        ping?;
        pulse.sent(write.send(Message::Ping(Vec::new().into()))).await?;
      }
      frame = read.next() => match pulse.heard(frame) {
        Some(Ok(Message::Text(text))) => { let _ = page.send(InvokeResponseBody::Json(text.to_string())); }
        Some(Ok(Message::Binary(data))) => { let _ = page.send(InvokeResponseBody::Raw(data.to_vec())); }
        Some(Ok(Message::Ping(data))) => { let _ = pulse.sent(write.send(Message::Pong(data))).await; }
        Some(Ok(Message::Close(frame))) => {
          return Ok(frame.map(|f| (u16::from(f.code), f.reason.to_string())).unwrap_or((1005, String::new())));
        }
        None => return Ok((1006, String::new())),
        Some(Ok(_)) => {}
        Some(Err(error)) => return Err(error.to_string()),
      },
      out = rx.recv() => match out {
        Some(Message::Close(frame)) => {
          let _ = pulse.sent(write.send(Message::Close(frame))).await;
          return Ok((1000, String::new()));
        }
        Some(message) => pulse.sent(write.send(message)).await?,
        None => return Ok((1000, String::new())),
      },
    }
  }
}

#[cfg(test)]
mod tests {
  use std::time::Duration;
  use super::*;
  use tokio_tungstenite::tungstenite::protocol::Role;

  /// A hub at the other end of a pipe.
  async fn line() -> (WebSocketStream<tokio::io::DuplexStream>, WebSocketStream<tokio::io::DuplexStream>) {
    let (here, there) = tokio::io::duplex(4096);
    (WebSocketStream::from_raw_socket(here, Role::Client, None).await, WebSocketStream::from_raw_socket(there, Role::Server, None).await)
  }

  /// A clock that jumps by an hour at the second look.
  #[cfg(desktop)]
  fn slept() -> impl Fn() -> std::time::SystemTime {
    let looks = std::sync::atomic::AtomicU64::new(0);
    move || std::time::UNIX_EPOCH + Duration::from_secs(if looks.fetch_add(1, std::sync::atomic::Ordering::Relaxed) == 0 { 1000 } else { 4600 })
  }

  #[cfg(desktop)]
  #[tokio::test]
  async fn after_a_sleep_a_dead_line_ends_and_its_page_hears_so_and_one_that_answers_is_kept() {
    let ((ours, _dead_hub), (_tx, rx)) = (line().await, mpsc::unbounded_channel());
    let dead = tokio::spawn(async move { carry(ours, &Channel::new(|_| Ok(())), rx, slept()).await });
    let ((ours, mut hub), (_tx2, rx)) = (line().await, mpsc::unbounded_channel());
    let alive = tokio::spawn(async move { carry(ours, &Channel::new(|_| Ok(())), rx, slept()).await });
    let reads = tokio::spawn(async move { while hub.next().await.is_some() {} });
    assert_eq!(tokio::time::timeout(Duration::from_secs(20), dead).await.expect("it still waits").unwrap(), Err(crate::pulse::QUIET.to_string()));
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(!alive.is_finished());
    (alive.abort(), reads.abort());
  }

  #[cfg(desktop)]
  #[tokio::test]
  async fn a_dead_line_that_takes_no_more_ends_also_while_much_is_still_to_go_out() {
    let ((ours, _dead_hub), (tx, rx)) = (line().await, mpsc::unbounded_channel());
    for _ in 0..20 {
      tx.send(Message::Binary(vec![0; 1000].into())).unwrap();
    }
    let page = Channel::new(|_| Ok(()));
    let ends = carry(ours, &page, rx, slept());
    assert_eq!(tokio::time::timeout(Duration::from_secs(30), ends).await.expect("it still waits"), Err(crate::pulse::QUIET.to_string()));
  }

  #[tokio::test]
  async fn with_its_page_every_socket_is_closed_at_the_hub() {
    let sockets = Sockets::default();
    let mut hubs = Vec::new();
    for id in 0..3 {
      let ((ours, hub), (tx, rx)) = (line().await, mpsc::unbounded_channel());
      sockets.0.lock().await.open.insert(id, tx);
      tokio::spawn(async move { carry(ours, &Channel::new(|_| Ok(())), rx, std::time::SystemTime::now).await });
      hubs.push(hub);
    }
    sockets.close_all().await;
    for mut hub in hubs {
      let said = tokio::time::timeout(Duration::from_secs(20), hub.next()).await.expect("it is still open");
      assert!(matches!(said, Some(Ok(Message::Close(Some(frame)))) if frame.code == CloseCode::Normal));
    }
    assert!(sockets.0.lock().await.open.is_empty());
  }

  #[test]
  fn only_listed_paths_and_plain_queries() {
    assert_eq!(PATHS, &["/client/terminal"]);
    assert!(plain_query("session=12&token=abc-DEF_1.2%3D"));
    assert!(!plain_query("session=1#x"));
    assert!(!plain_query("a=1/../voice"));
    assert!(!plain_query("a=b c"));
  }
}
