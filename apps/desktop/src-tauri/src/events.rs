// The hub's event socket, held by the app rather than the page: it stays open
// with the window closed, so alerts still arrive while only the tray icon runs.
// The page subscribes with an IPC channel and gets the same {t, d} frames the
// browser socket would give it, plus CLOSED when the connection drops.
//
// A frame of 8 KB or more would go to the page by Tauri's second path: the page is told to fetch
// it from the app. A page that asks for pieces (events_subscribe { pieces: true }) gets it instead
// as its text cut in pieces, each small enough for the first path, as {"t":"__PART","d":{id,i,n,s}};
// the page joins them (web/src/native.ts). The page asks on Windows: there the web view gives a
// Workspace page's frame the command bridge too (workspace.rs), and taking a waiting frame is the
// one request Tauri answers from any page; with pieces no frame ever waits to be fetched.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

use crate::hub::{Hub, HubError};

#[derive(Default)]
struct Inner {
  page: Option<Channel<Value>>,
  focus: Option<Value>,
  hidden: bool,
  outbox: Option<mpsc::UnboundedSender<String>>,
  connected: bool,
  // The hub said it is about to restart (HUB_RESTARTING, a planned stop such as an update): when it was
  // said, until the next HELLO.
  restarting: Option<std::time::Instant>,
  task: Option<tauri::async_runtime::JoinHandle<()>>,
  pieces: bool,
  piece_id: u64,
  shown: Shown,
}

/// The alerts this app has shown since it started, by the hub's id, newest last. The hub hears of them
/// at each new connection and stops owing them; one that comes again (the hub's answer was lost, or Apple
/// had brought it) is not shown twice. On an iPhone or iPad with alerts through Apple the ids are kept in
/// the Keychain as well (photos/ios/Sources/Kept.swift), where the part that Apple starts writes its own.
#[derive(Default)]
struct Shown(std::collections::VecDeque<String>);

impl Shown {
  // As many as the hub reads.
  const MOST: usize = 200;

  /// True when the id is new here.
  fn add(&mut self, id: &str) -> bool {
    if self.0.iter().any(|known| known == id) {
      return false;
    }
    if self.0.len() == Self::MOST {
      self.0.pop_front();
    }
    self.0.push_back(id.to_string());
    true
  }

  /// These and the ones kept outside the app, each once, the newest `MOST`.
  fn with(&self, kept: Vec<String>) -> Vec<String> {
    let mut ids = kept;
    ids.retain(|id| !self.0.contains(id));
    ids.extend(self.0.iter().cloned());
    ids.split_off(ids.len().saturating_sub(Self::MOST))
  }
}

#[derive(Clone, Default)]
pub struct Events(Arc<Mutex<Inner>>);

impl Events {
  pub async fn subscribe(&self, channel: Channel<Value>, pieces: bool) {
    let mut inner = self.0.lock().await;
    inner.pieces = pieces;
    if inner.connected {
      let _ = channel.send(json!({ "t": "HELLO", "d": {} }));
    }
    inner.page = Some(channel);
  }

  /// Whether the hub's stream is up now.
  pub async fn connected(&self) -> bool {
    self.0.lock().await.connected
  }

  pub async fn unsubscribe(&self) {
    self.0.lock().await.page = None;
  }

  // Where the page is and whether it is in view; the hub uses it for presence and to hold alerts.
  pub async fn set_focus(&self, focus: Value) {
    #[cfg(windows)]
    if focus.get("visible").and_then(Value::as_bool) == Some(true) {
      if let Some(channel) = focus.get("channel_id").and_then(Value::as_str) {
        toast::clear(channel);
      }
    }
    let mut inner = self.0.lock().await;
    inner.focus = Some(focus);
    send_focus(&inner);
  }

  /// The chat this focus brings into view, if it was not in view before.
  #[cfg(target_os = "ios")]
  pub async fn comes_into_view(&self, focus: &Value) -> Option<String> {
    let seen = |f: &Value| (f.get("visible").and_then(Value::as_bool) == Some(true)).then(|| f.get("channel_id").and_then(Value::as_str).map(str::to_string)).flatten();
    let chat = seen(focus)?;
    (self.0.lock().await.focus.as_ref().and_then(seen).as_ref() != Some(&chat)).then_some(chat)
  }

  /// Tells the hub where Apple reaches this device, or that alerts are off here. It does nothing in an app
  /// that was built without alerts through Apple (alerts/ios).
  #[cfg(target_os = "ios")]
  pub async fn tell_address(&self, app: &AppHandle) {
    let Some(address) = crate::photos::alert_address(app, alerts(&app.state::<crate::State>().dir)).await else { return };
    if let Some(outbox) = &self.0.lock().await.outbox {
      let _ = outbox.send(json!({ "op": "alerts.address", "d": address }).to_string());
    }
  }

  // The window was closed to the tray (true) or opened again.
  pub async fn set_hidden(&self, hidden: bool) {
    let mut inner = self.0.lock().await;
    inner.hidden = hidden;
    if hidden {
      inner.page = None;
    }
    send_focus(&inner);
  }

  pub async fn stop(&self) {
    let mut inner = self.0.lock().await;
    if let Some(task) = inner.task.take() {
      task.abort();
    }
    inner.outbox = None;
    inner.connected = false;
  }

  pub async fn start(&self, app: AppHandle, hub: Arc<Hub>) {
    self.stop().await;
    let events = self.clone();
    let task = tauri::async_runtime::spawn(async move { events.run(app, hub).await });
    self.0.lock().await.task = Some(task);
  }

  async fn run(&self, app: AppHandle, hub: Arc<Hub>) {
    let mut delay = FIRST_RETRY;
    loop {
      // A hub that refuses this device (revoked, or its key is unknown) keeps refusing:
      // ask again every ten minutes, not every few seconds.
      let mut refused = false;
      let ended = match hub.token().await {
        Ok(token) => self.session(&app, &hub, token).await,
        Err(error) => {
          refused = matches!(error, HubError::Removed(_));
          Err(error.message())
        }
      };
      if let Err(error) = &ended {
        eprintln!("[vocorum] event socket: {error}");
      }
      // Whether the hub had greeted this connection (HELLO): read before the state is cleared.
      let (connected, restarting) = {
        let mut inner = self.0.lock().await;
        let was = inner.connected;
        let restarting = still_restarting(inner.restarting, std::time::Instant::now());
        if !restarting {
          inner.restarting = None;
        }
        inner.connected = false;
        inner.outbox = None;
        if let Some(page) = &inner.page {
          let _ = page.send(json!({ "t": "CLOSED", "d": {} }));
        }
        (was, restarting)
      };
      let (wait, next) = if restarting { (RESTART_RETRY, FIRST_RETRY) } else { retry(delay, connected || ended.is_ok()) };
      tokio::time::sleep(if refused { Duration::from_secs(600) } else { wait }).await;
      delay = next;
    }
  }

  async fn session(&self, app: &AppHandle, hub: &Hub, token: String) -> Result<(), String> {
    let url = format!("wss://{}:{}/client/events", hub.config.name, hub.config.port);
    let mut request = url.into_client_request().map_err(|e| e.to_string())?;
    request.headers_mut().insert("authorization", format!("Bearer {token}").parse().map_err(|_| "bad token")?);
    // The hub keeps each device's app version, to say when an app is too old for a feature.
    if let Ok(label) = crate::protocol::app_label(app).parse() {
      request.headers_mut().insert("x-vocorum-app", label);
    }
    let tcp = tokio::time::timeout(Duration::from_secs(8), tokio::net::TcpStream::connect(hub.config.socket()?))
      .await
      .map_err(|_| "connect timed out")?
      .map_err(|e| e.to_string())?;
    let _ = tcp.set_nodelay(true);
    let connector = tokio_tungstenite::Connector::Rustls(hub.tls.clone());
    let (socket, _) = match tokio_tungstenite::client_async_tls_with_config(request, tcp, None, Some(connector)).await {
      Ok(pair) => pair,
      Err(tokio_tungstenite::tungstenite::Error::Http(response)) if response.status() == 401 => {
        hub.invalidate(&token).await;
        return Err("signed out, signing in again".into());
      }
      Err(error) => return Err(error.to_string()),
    };
    let (mut write, mut read) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    // First of all what this device has shown: the first focus is what makes the hub tell what it still owes.
    #[cfg(target_os = "ios")]
    let kept = crate::photos::alerts_shown(app).await;
    #[cfg(not(target_os = "ios"))]
    let kept = Vec::new();
    {
      let mut inner = self.0.lock().await;
      let _ = tx.send(json!({ "op": "alerts.hello", "d": { "v": 1, "shown": inner.shown.with(kept) } }).to_string());
      inner.outbox = Some(tx);
    }
    #[cfg(target_os = "ios")]
    {
      let (events, app) = (self.clone(), app.clone());
      tauri::async_runtime::spawn(async move { events.tell_address(&app).await });
    }
    // The hub's own pings keep it alive; this catches a silently dead link (sleep, Wi-Fi change):
    // after two quiet 15 s rounds the socket is dropped and opened again, over whatever path the
    // phone has now (it was 90 s).
    let mut idle = tokio::time::interval(Duration::from_secs(15));
    idle.tick().await;
    let mut quiet = 0u8;
    loop {
      tokio::select! {
        frame = read.next() => {
          quiet = 0;
          match frame {
            Some(Ok(Message::Text(text))) => self.dispatch(app, text.as_str()).await,
            Some(Ok(Message::Ping(data))) => { let _ = write.send(Message::Pong(data)).await; }
            Some(Ok(Message::Close(_))) | None => return Ok(()),
            Some(Ok(_)) => {}
            Some(Err(error)) => return Err(error.to_string()),
          }
        }
        out = rx.recv() => match out {
          Some(text) => write.send(Message::Text(text.into())).await.map_err(|e| e.to_string())?,
          None => return Ok(()),
        },
        _ = idle.tick() => {
          quiet += 1;
          if quiet > 2 { return Err("no traffic for 45 seconds".into()); }
          write.send(Message::Ping(Vec::new().into())).await.map_err(|e| e.to_string())?;
        }
      }
    }
  }

  async fn dispatch(&self, app: &AppHandle, text: &str) {
    let Ok(frame) = serde_json::from_str::<Value>(text) else { return };
    let kind = frame.get("t").and_then(Value::as_str).unwrap_or_default().to_string();
    let mut inner = self.0.lock().await;
    if kind == "HELLO" {
      inner.connected = true;
      inner.restarting = None;
      send_focus(&inner);
    }
    if kind == "HUB_RESTARTING" {
      inner.restarting = Some(std::time::Instant::now());
    }
    if kind == "UI_BUNDLE" || kind == "HELLO" {
      crate::bundles::check_now(app.clone());
    }
    #[cfg(feature = "dock")]
    if kind == "HELLO" || kind == "DOCK_MAIL" {
      crate::dock::look(app);
    }
    // What happened to the shell while the hub could not be reached is told now (reports.rs).
    if kind == "HELLO" {
      crate::reports::flush_soon(app.clone());
    }
    if kind == "NOTIFY" {
      let d = frame.get("d").cloned().unwrap_or(Value::Null);
      let id = d.get("alert_id").and_then(Value::as_str).filter(|id| !id.is_empty());
      let new = alerts(&app.state::<crate::State>().dir) && id.is_none_or(|id| inner.shown.add(id));
      drop(inner);
      #[cfg(target_os = "ios")]
      let new = new && match id {
        Some(id) => crate::photos::alert_is_new(app, id).await,
        None => true,
      };
      if new {
        notify(app, d);
      }
      return;
    }
    if let Some(page) = &inner.page {
      let log = frame_log(app);
      let size = log.as_ref().map(|_| serde_json::to_string(&frame).map(|s| s.len()).unwrap_or(0));
      let started = std::time::Instant::now();
      let cut = if inner.pieces && text.len() >= PIECES_FROM { pieces(text) } else { Vec::new() };
      let sent = if cut.is_empty() {
        page.send(frame).is_ok()
      } else {
        let (id, n) = (inner.piece_id, cut.len());
        cut.iter().enumerate().all(|(i, s)| page.send(json!({ "t": "__PART", "d": { "id": id, "i": i, "n": n, "s": s } })).is_ok())
      };
      if !cut.is_empty() {
        inner.piece_id += 1;
      }
      if let (Some(path), Some(size)) = (log, size) {
        record_frame(&path, &kind, size, cut.len(), started.elapsed());
      }
      if !sent {
        inner.page = None;
      }
    }
  }
}

// "Notifications off for this device" is this device's own choice and is kept with it: a marker file
// beside the hub record (as "Update automatically" is, updates.rs), there while alerts are off, so a
// device that never chose has them on. It was a flag in memory that every start of the event stream set
// back to on (each launch, each pairing, each change of network or return to the front), so alerts
// turned off came back by themselves. The file is the one copy: each alert asks it.
fn alerts_off(dir: &std::path::Path) -> std::path::PathBuf {
  dir.join("alerts-off")
}

/// Whether this device shows the hub's alerts.
pub fn alerts(dir: &std::path::Path) -> bool {
  !alerts_off(dir).exists()
}

/// Keeps the choice. An error means it was not kept, and alerts are as they were.
pub fn set_alerts(dir: &std::path::Path, on: bool) -> Result<(), String> {
  let file = alerts_off(dir);
  if !on {
    std::fs::write(&file, b"").map_err(|e| e.to_string())
  } else if file.exists() {
    std::fs::remove_file(&file).map_err(|e| e.to_string())
  } else {
    Ok(())
  }
}

const FIRST_RETRY: Duration = Duration::from_millis(500);
const SLOWEST_RETRY: Duration = Duration::from_secs(15);
// After the hub said it is restarting (HUB_RESTARTING), the socket is tried again every 300 ms, not
// doubling, until its HELLO: a planned restart takes the hub about 1.3 s, and the page shows the
// hub as unreachable only for as long as the shell has not reconnected (X129, 12 Dec: a hub update
// during an open thread showed "Can't reach the hub" for 4.5 s). After RESTART_PATIENCE with no
// HELLO the restart is taken as failed and the usual doubling waits apply.
const RESTART_RETRY: Duration = Duration::from_millis(300);
const RESTART_PATIENCE: Duration = Duration::from_secs(30);

/// Whether the hub's own word that it is restarting still holds: said, and not longer ago than RESTART_PATIENCE.
fn still_restarting(since: Option<std::time::Instant>, now: std::time::Instant) -> bool {
  since.is_some_and(|since| now.saturating_duration_since(since) < RESTART_PATIENCE)
}

/// How long to wait before the next try, and the wait to use after that one fails. Waits double up
/// to 15 s while the hub cannot be reached. A connection that was made starts over at the shortest
/// wait however it ended: the wait used to start over only after a clean close, so each hub restart
/// that cut the connection left the next reconnect slower (15 to 45 s from the second restart on,
/// 12 Dec). A change of network or a return to the front does not wait at all: State::refresh starts
/// the stream again.
fn retry(delay: Duration, connected: bool) -> (Duration, Duration) {
  let wait = if connected { FIRST_RETRY } else { delay };
  (wait, (wait * 2).min(SLOWEST_RETRY))
}

// For measuring only (Mac performance's A/B slots): when the file `frame-log` exists in the app's
// config folder, each frame handed to the page adds one line to `frames.jsonl` beside it: UTC time,
// event type, JSON size, the path Tauri takes for that size (eval under 8 KB, else fetch) and how
// long the hand-off took here. Names and sizes only, never contents.
fn frame_log(app: &AppHandle) -> Option<std::path::PathBuf> {
  let dir = &app.state::<crate::State>().dir;
  dir.join("frame-log").exists().then(|| dir.join("frames.jsonl"))
}

// Tauri hands a channel message under 8192 bytes of JSON to the page at once; a frame from this
// size on is cut, with room for a hub text that Tauri would write a little longer.
const PIECES_FROM: usize = 7600;
// What a piece may weigh once it is a JSON string inside its own small frame.
const PIECE_BYTES: usize = 7000;

fn pieces(text: &str) -> Vec<&str> {
  let (mut out, mut start, mut weight) = (Vec::new(), 0, 0);
  for (i, c) in text.char_indices() {
    let add = match c {
      '"' | '\\' => 2,
      c if (c as u32) < 0x20 => 6,
      c => c.len_utf8(),
    };
    if weight + add > PIECE_BYTES {
      out.push(&text[start..i]);
      (start, weight) = (i, 0);
    }
    weight += add;
  }
  out.push(&text[start..]);
  out
}

fn record_frame(path: &std::path::Path, kind: &str, size: usize, pieces: usize, took: Duration) {
  use std::io::Write;
  let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
  let line = json!({
    "at_ms": now.as_millis() as u64,
    "t": kind,
    "bytes": size,
    "path": if pieces > 0 { "pieces" } else if size < 8192 { "eval" } else { "fetch" },
    "pieces": pieces,
    "handoff_us": took.as_micros() as u64,
  });
  if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
    let _ = writeln!(file, "{line}");
  }
}

fn send_focus(inner: &Inner) {
  let Some(outbox) = &inner.outbox else { return };
  let mut focus = inner.focus.clone().unwrap_or_else(|| json!({ "channel_id": null, "visible": true }));
  if inner.hidden || inner.page.is_none() {
    focus["visible"] = json!(false);
  }
  let _ = outbox.send(json!({ "op": "focus", "d": focus }).to_string());
}

fn notify(app: &AppHandle, d: Value) {
  use tauri_plugin_notification::NotificationExt;
  // A preview runs beside the real app, which already shows this alert.
  if crate::PREVIEW {
    return;
  }
  let text = |key: &str| d.get(key).and_then(Value::as_str).unwrap_or_default().chars().take(400).collect::<String>();
  let title = text("title");
  let title = if title.is_empty() { "Vocorum".to_string() } else { title };
  #[cfg(windows)]
  let shown = {
    let (group, tag) = toast_place(&d);
    toast::show(&app.config().identifier, &title, &text("body"), &group, &tag).is_some()
  };
  #[cfg(not(windows))]
  let shown = false;
  if !shown {
    // The conversation rides in the alert itself (on iOS its userInfo, read by AlertTaps.swift when it is
    // tapped): the app may have been ended since, and the place kept in memory below with it.
    let mut alert = app.notification().builder().title(title).body(text("body"));
    for key in ["channel_id", "message_id", "alert_id"] {
      if let Some(id) = d.get(key).and_then(Value::as_str).filter(|id| !id.is_empty()) {
        alert = alert.extra(key, id);
      }
    }
    // A chat's alerts lie together, as those that come through Apple do (alerts/ios/Service.swift).
    #[cfg(target_os = "ios")]
    if let Some(chat) = d.get("channel_id").and_then(Value::as_str) {
      alert = alert.group(chat);
    }
    let _ = alert.show();
  }
  if let Some(state) = app.try_state::<crate::State>() {
    let target = d.get("channel_id").and_then(Value::as_str).map(str::to_string);
    if let Ok(mut last) = state.last_alert.lock() {
      *last = target.map(|c| (c, d.get("message_id").and_then(Value::as_str).map(str::to_string), std::time::Instant::now()));
    }
  }
}

// Where an alert stands in Windows' Action Center: its chat is the group, which opening the chat clears, as
// Discord does. In it a question or mention has a place of its own, so a second never hides the first; an
// ordinary message takes the place of the one before it, but not of "And 3 more", which has a tag of its own.
#[cfg(any(windows, test))]
fn toast_place(d: &Value) -> (String, String) {
  let text = |key: &str| d.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()).map(|t| t.chars().take(64).collect::<String>());
  let own = text(if text("kind").as_deref() == Some("message") { "tag" } else { "alert_id" });
  (text("channel_id").unwrap_or_else(|| "vocorum".into()), own.unwrap_or_else(|| "news".into()))
}

// Only the installed app has the app id Windows needs; the plugin covers the rest.
#[cfg(windows)]
mod toast {
  use windows::core::HSTRING;
  use windows::Data::Xml::Dom::XmlDocument;
  use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

  // The identifier from tauri.conf.json, which the installer registers as the app id.
  const APP_ID: &str = "dev.xipz.vocorum";

  fn app_id() -> Option<HSTRING> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?.to_string_lossy().to_string();
    let dev = dir.ends_with("target\\debug") || dir.ends_with("target\\release");
    (!dev).then(|| HSTRING::from(APP_ID))
  }

  fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
  }

  pub fn show(identifier: &str, title: &str, body: &str, group: &str, tag: &str) -> Option<()> {
    let id = app_id().filter(|id| *id == HSTRING::from(identifier))?;
    let xml = XmlDocument::new().ok()?;
    xml.LoadXml(&HSTRING::from(format!(
      "<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>",
      escape(title),
      escape(body)
    )))
    .ok()?;
    let toast = ToastNotification::CreateToastNotification(&xml).ok()?;
    toast.SetGroup(&HSTRING::from(group)).ok()?;
    toast.SetTag(&HSTRING::from(tag)).ok()?;
    ToastNotificationManager::CreateToastNotifierWithId(&id).ok()?.Show(&toast).ok()
  }

  pub fn clear(channel: &str) {
    if let Some(id) = app_id() {
      if let Ok(history) = ToastNotificationManager::History() {
        let _ = history.RemoveGroupWithId(&HSTRING::from(channel), &id);
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::{alerts, pieces, retry, set_alerts, still_restarting, toast_place, Events, Shown, FIRST_RETRY, PIECES_FROM, RESTART_PATIENCE, RESTART_RETRY, SLOWEST_RETRY};
  use serde_json::json;
  use std::time::Duration;

  #[test]
  fn alerts_turned_off_stay_off_and_a_device_that_never_chose_has_them_on() {
    let dir = std::env::temp_dir().join(format!("vocorum-alerts-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // Never chosen: on.
    assert!(alerts(&dir));
    // Turned off: off, and nothing in memory holds another answer. A start of the event stream (a
    // launch, a pairing, a change of network) has a new Events at most, and cannot turn them on.
    set_alerts(&dir, false).unwrap();
    assert!(!alerts(&dir));
    let _restarted = Events::default();
    assert!(!alerts(&dir));
    // Off twice is off; on again is on, and on twice is on.
    set_alerts(&dir, false).unwrap();
    assert!(!alerts(&dir));
    set_alerts(&dir, true).unwrap();
    assert!(alerts(&dir));
    set_alerts(&dir, true).unwrap();
    assert!(alerts(&dir));
    // A choice that cannot be kept is an error, not a silent "done".
    assert!(set_alerts(&dir.join("missing"), false).is_err());
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn on_windows_a_second_question_never_hides_the_first_and_news_replaces_news() {
    let place = |kind: &str, id: &str, chat: &str| toast_place(&json!({ "kind": kind, "alert_id": id, "channel_id": chat }));
    assert_ne!(place("needs_you", "a", "1"), place("needs_you", "b", "1"));
    assert_ne!(place("mention", "a", "1"), place("message", "b", "1"));
    assert_eq!(place("message", "a", "1"), place("message", "b", "1"));
    assert_ne!(place("message", "a", "1"), place("message", "b", "2"));
    // All of a chat's alerts are in its group, which opening the chat clears.
    assert_eq!(place("needs_you", "a", "1").0, place("message", "b", "1").0);
    // What the hub has no room to tell one by one (src/owed-alerts.ts) is not hidden by the chat's news.
    let news = json!({ "kind": "message", "alert_id": "a", "channel_id": "1", "tag": "1" });
    assert_ne!(toast_place(&json!({ "kind": "message", "channel_id": "1", "tag": "more-1" })), toast_place(&news));
    // No chat (a security alert), and a hub from before alerts had ids.
    assert_eq!(place("security", "a", ""), ("vocorum".into(), "a".into()));
    assert_eq!(toast_place(&json!({ "kind": "mention", "channel_id": "1" })), ("1".into(), "news".into()));
  }

  #[test]
  fn an_alert_is_shown_once_and_the_hub_is_told_the_newest_200() {
    let mut shown = Shown::default();
    assert!(shown.add("a"));
    assert!(!shown.add("a"));
    assert!(shown.add("b"));
    // What Apple brought while the app was away comes first, and nothing twice.
    assert_eq!(shown.with(vec!["x".into(), "a".into(), "y".into()]), ["x", "y", "a", "b"]);
    for n in 0..250 {
      assert!(shown.add(&n.to_string()));
    }
    let told = shown.with(vec!["x".into()]);
    assert_eq!((told.len(), told[0].as_str(), told[199].as_str()), (200, "50", "249"));
    // Long ago is forgotten: the hub has been told of it.
    assert!(shown.add("a"));
  }

  #[test]
  fn a_connection_that_was_made_starts_the_waits_over_however_it_ended() {
    // The hub cannot be reached: 0.5, 1, 2, 4, 8, 15, 15 s.
    let mut delay = FIRST_RETRY;
    let mut waits = Vec::new();
    for _ in 0..7 {
      let (wait, next) = retry(delay, false);
      waits.push(wait.as_millis());
      delay = next;
    }
    assert_eq!(waits, [500, 1000, 2000, 4000, 8000, 15000, 15000]);
    // It connects, and the hub restarts under it (the connection is cut, not closed): the next try
    // comes after the shortest wait, and so after every later restart.
    for _ in 0..3 {
      let (wait, next) = retry(delay, true);
      assert_eq!(wait, FIRST_RETRY);
      assert_eq!(next, Duration::from_secs(1));
      delay = next;
    }
    assert!(retry(SLOWEST_RETRY, false).1 == SLOWEST_RETRY);
  }

  #[test]
  fn after_the_hub_says_it_is_restarting_the_shell_tries_every_300_ms_for_at_most_30_s() {
    let now = std::time::Instant::now();
    assert!(!still_restarting(None, now));
    assert!(still_restarting(Some(now), now + Duration::from_secs(1)));
    assert!(still_restarting(Some(now), now + Duration::from_secs(29)));
    assert!(!still_restarting(Some(now), now + RESTART_PATIENCE));
    assert_eq!(RESTART_RETRY, Duration::from_millis(300));
    // Once the patience is spent, the doubling waits start from the shortest again.
    assert_eq!(retry(FIRST_RETRY, false), (FIRST_RETRY, Duration::from_secs(1)));
  }

  #[test]
  fn a_large_frame_is_cut_into_pieces_that_each_go_by_the_first_path_and_join_back() {
    let text = json!({ "t": "MESSAGE_CREATE", "d": { "content": "say \"hi\" \\ é 漢字 😀 \n".repeat(4000), "n": 1 } }).to_string();
    assert!(text.len() >= PIECES_FROM);
    let cut = pieces(&text);
    assert!(cut.len() > 1);
    assert_eq!(cut.concat(), text);
    for (i, s) in cut.iter().enumerate() {
      let frame = json!({ "t": "__PART", "d": { "id": u64::MAX, "i": i, "n": cut.len(), "s": s } }).to_string();
      assert!(frame.len() < 8192, "piece {i} is {} bytes", frame.len());
    }
  }
}
