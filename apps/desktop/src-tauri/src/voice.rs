// The hub's voice socket, held by the app as the event socket is (events.rs): the page cannot open
// it itself, since its origin is the app's own and only the app holds the hub's token. The page
// opens one call at a time (voice_open), sends frames with voice_send, and gets back the hub's
// frames on its IPC channel: text as JSON, audio as raw bytes, plus {"__voice":"open"} and
// {"__voice":"close","code","reason"} for the socket's own state (web/src/native.ts).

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

#[derive(Default)]
struct Inner {
  call: u64,
  outbox: Option<mpsc::UnboundedSender<Message>>,
}

#[derive(Clone, Default)]
pub struct Voice(Arc<Mutex<Inner>>);

fn closed(page: &Channel<InvokeResponseBody>, code: u16, reason: &str) {
  let _ = page.send(InvokeResponseBody::Json(json!({ "__voice": "close", "code": code, "reason": reason }).to_string()));
}

impl Voice {
  // Opens a call; any call before it ends. `query` is the page's own (channel=...&format=...).
  pub async fn open(&self, hub: Arc<Hub>, query: String, page: Channel<InvokeResponseBody>) {
    let (tx, rx) = mpsc::unbounded_channel::<Message>();
    let call = {
      let mut inner = self.0.lock().await;
      inner.call += 1;
      inner.outbox = Some(tx);
      inner.call
    };
    let voice = self.clone();
    tauri::async_runtime::spawn(async move {
      let ended = voice.session(&hub, &query, &page, rx).await;
      let mut inner = voice.0.lock().await;
      if inner.call != call {
        return;
      }
      inner.outbox = None;
      drop(inner);
      match ended {
        Ok((code, reason)) => closed(&page, code, &reason),
        Err(error) => {
          eprintln!("[vocorum] voice socket: {error}");
          closed(&page, 1006, "Could not reach the hub for voice. Join again to retry.");
        }
      }
    });
  }

  pub async fn send(&self, message: Message) -> Result<(), String> {
    let inner = self.0.lock().await;
    let outbox = inner.outbox.as_ref().ok_or("Not in a call")?;
    outbox.send(message).map_err(|_| "Not in a call".into())
  }

  pub async fn close(&self) {
    let mut inner = self.0.lock().await;
    inner.call += 1;
    if let Some(outbox) = inner.outbox.take() {
      let _ = outbox.send(Message::Close(Some(CloseFrame { code: CloseCode::Normal, reason: "".into() })));
    }
  }

  async fn session(&self, hub: &Hub, query: &str, page: &Channel<InvokeResponseBody>, mut rx: mpsc::UnboundedReceiver<Message>) -> Result<(u16, String), String> {
    let mut token = hub.token().await.map_err(|e| e.message())?;
    let mut tries = 0;
    let socket = loop {
      tries += 1;
      let url = format!("wss://{}:{}/client/voice?{query}", hub.config.name, hub.config.port);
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
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
          let reason = if response.status() == 403 { "You cannot join this voice channel.".to_string() } else { format!("The hub refused the call ({}).", response.status().as_u16()) };
          return Ok((1008, reason));
        }
        Err(error) => return Err(error.to_string()),
      }
    };
    let _ = page.send(InvokeResponseBody::Json(json!({ "__voice": "open" }).to_string()));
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
}
