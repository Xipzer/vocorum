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
use tokio::sync::{mpsc, oneshot, Mutex, Notify};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_tungstenite::tungstenite::{Message, Utf8Bytes};
use tokio_tungstenite::WebSocketStream;

use crate::elsewhere::{self, Known, Place};
use crate::homes::Home;
use crate::hub::{greeted, Hub, HubConfig, HubError, GREETING};
use crate::pulse::{Pulse, QUIET};

#[derive(Default)]
struct Inner {
  page: Option<Channel<Value>>,
  focus: Option<Value>,
  hidden: bool,
  /// Another hub's page shows. The shell says it, not the page: one that goes on behind it believes it is seen.
  away: bool,
  outbox: Option<mpsc::UnboundedSender<String>>,
  asks: Option<mpsc::UnboundedSender<oneshot::Sender<()>>>,
  connected: bool,
  // The hub said it is about to restart (HUB_RESTARTING, a planned stop such as an update): when it was
  // said, until the next HELLO.
  restarting: Option<std::time::Instant>,
  task: Option<tauri::async_runtime::JoinHandle<()>>,
  pieces: bool,
  piece_id: u64,
  shown: Shown,
  #[cfg(desktop)]
  turns: Turns,
  outage: Outage,
  /// Told when a connection ends, or the hub takes nothing.
  lost: Arc<Notify>,
  /// Ends the wait before the next try for a connection.
  hurry: Arc<Notify>,
}

impl Inner {
  /// The connection is over, or the try for one: whether the hub had greeted it (HELLO), and whether there was one at all.
  fn over(&mut self) -> (bool, bool) {
    let made = self.outbox.take().is_some();
    self.asks = None;
    (std::mem::take(&mut self.connected), made)
  }

  /// Where he is, as the hub hears it.
  fn focus(&self) -> Value {
    let mut focus = self.focus.clone().unwrap_or_else(|| json!({ "channel_id": null, "visible": true }));
    if self.hidden || self.away || self.page.is_none() {
      focus["visible"] = json!(false);
    }
    focus
  }

  /// He has the chat of this alert before him.
  #[cfg(desktop)]
  fn reads(&self, alert: &Value) -> bool {
    let focus = self.focus();
    let chat = |of: &Value| of.get("channel_id").and_then(Value::as_str).map(str::to_string);
    reads(&focus) && chat(alert).is_some_and(|here| chat(&focus) == Some(here))
  }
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

/// Alerts are shown in the order they came, also when one waits for its picture: "Missed call" takes the place of the call.
#[cfg(desktop)]
#[derive(Default)]
struct Turns(Option<oneshot::Receiver<()>>);

/// Over when it is dropped.
#[cfg(desktop)]
struct Turn {
  before: Option<oneshot::Receiver<()>>,
  _over: oneshot::Sender<()>,
}

#[cfg(desktop)]
impl Turns {
  fn next(&mut self) -> Turn {
    let (over, after) = oneshot::channel();
    Turn { before: self.0.replace(after), _over: over }
  }
}

#[cfg(desktop)]
impl Turn {
  async fn comes(&mut self) {
    if let Some(before) = self.before.take() {
      let _ = before.await;
    }
  }
}

/// Carries the open stream until it ends.
async fn carry<S: AsyncRead + AsyncWrite + Unpin, F: std::future::Future<Output = ()>>(
  socket: WebSocketStream<S>,
  mut rx: mpsc::UnboundedReceiver<String>,
  mut asks: mpsc::UnboundedReceiver<oneshot::Sender<()>>,
  mut heard: impl FnMut(Utf8Bytes) -> F,
  clock: impl Fn() -> std::time::SystemTime,
) -> Result<(), String> {
  let (mut write, mut read) = socket.split();
  let mut pulse = Pulse::by(clock);
  // Who asked whether the line answers, by the number their ping carries.
  let mut asked: Vec<(u32, oneshot::Sender<()>)> = Vec::new();
  let mut number = 0u32;
  loop {
    tokio::select! {
      frame = read.next() => {
        match pulse.heard(frame) {
          Some(Ok(Message::Text(text))) => heard(text).await,
          Some(Ok(Message::Ping(data))) => { let _ = pulse.sent(write.send(Message::Pong(data))).await; }
          Some(Ok(Message::Pong(data))) => {
            if let Ok(n) = <[u8; 4]>::try_from(data.as_ref()).map(u32::from_be_bytes) {
              // An answer to one is an answer to those before it.
              let later = asked.partition_point(|(asked, _)| *asked <= n);
              asked.drain(..later).for_each(|(_, tell)| _ = tell.send(()));
            }
          }
          Some(Ok(Message::Close(_))) | None => return Ok(()),
          Some(Ok(_)) => {}
          Some(Err(error)) => return Err(error.to_string()),
        }
      }
      out = rx.recv() => match out {
        Some(text) => pulse.sent(write.send(Message::Text(text.into()))).await?,
        None => return Ok(()),
      },
      Some(tell) = asks.recv() => {
        number += 1;
        asked.push((number, tell));
        pulse.sent(write.send(Message::Ping(number.to_be_bytes().to_vec().into()))).await?;
      }
      ping = pulse.due() => {
        ping?;
        pulse.sent(write.send(Message::Ping(Vec::new().into()))).await?;
      }
    }
  }
}

/// The tries since the hub was last there, for one line to the hub afterwards: only the phone knows how far each came.
#[derive(Default)]
struct Outage {
  since: Option<std::time::Instant>,
  tries: u32,
  unreached: u32,
  ungreeted: u32,
}

impl Outage {
  /// `why`: how a connection or a try ended, None for a close by the hub.
  fn add(&mut self, why: Option<&str>) {
    self.since.get_or_insert_with(std::time::Instant::now);
    self.tries += 1;
    match why {
      Some(why) if why.starts_with("connect ") => self.unreached += 1,
      Some("greeting timed out") => self.ungreeted += 1,
      _ => {}
    }
  }

  /// The hub was there again: the line for an outage worth telling, and a new count.
  fn over(&mut self) -> Option<String> {
    let was = std::mem::take(self);
    (was.tries > 3).then(|| format!("{} tries in {} s; {} not reached, {} reached but not greeted", was.tries, was.since.map_or(0, |at| at.elapsed().as_secs()), was.unreached, was.ungreeted))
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

  /// The hub took nothing: whether it is still the one in charge is asked anew (elsewhere).
  pub async fn in_doubt(&self) {
    self.0.lock().await.lost.notify_one();
  }

  /// Without a connection the next try comes now. One on its way goes on: begun again, it gets nowhere on a full line.
  pub async fn hurry(&self) {
    self.0.lock().await.hurry.notify_waiters();
  }

  /// Whether the hub's stream answers now: asked with a ping, and only an answer to that ping counts.
  pub async fn answers(&self, limit: Duration) -> bool {
    let (tell, told) = oneshot::channel();
    {
      let inner = self.0.lock().await;
      if !inner.connected || inner.asks.as_ref().is_none_or(|asks| asks.send(tell).is_err()) {
        return false;
      }
    }
    matches!(tokio::time::timeout(limit, told).await, Ok(Ok(())))
  }

  pub async fn unsubscribe(&self) {
    self.0.lock().await.page = None;
  }

  // Where the page is and whether it is in view; the hub uses it for presence and to hold alerts.
  pub async fn set_focus(&self, home: &Home, focus: Value) {
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = home;
    // First: an alert that still waits for its picture then sees that its chat is read.
    let mut inner = self.0.lock().await;
    inner.focus = Some(focus.clone());
    send_focus(&inner);
    drop(inner);
    #[cfg(any(windows, target_os = "linux"))]
    if reads(&focus) {
      if let Some(channel) = focus.get("channel_id").and_then(Value::as_str) {
        let group = toast_group(home.id(), channel);
        home.stands.cleared(&group);
        #[cfg(windows)]
        toast::clear(&group);
        #[cfg(target_os = "linux")]
        crate::desk_alerts::clear(group);
      }
    }
  }

  /// Shows an alert with its picture, if that comes in time. None in its turn, if he has opened its chat meanwhile, turned
  /// alerts off here, or this device has left the hub.
  #[cfg(desktop)]
  async fn alert(self, home: Home, d: Value, mut turn: Turn, read: bool) {
    let pairing = || home.signed_in().map(|hub| hub.config.pairing());
    let was = pairing();
    let picture = crate::alert_picture::of(&home, &d).await;
    turn.comes().await;
    // Held until it is shown: what opening the chat takes away comes after it.
    let inner = self.0.lock().await;
    if (inner.reads(&d) && !read) || !alerts(&home.dir) || pairing() != was {
      return;
    }
    notify(&home, d, picture);
  }

  /// This hub's alerts that stand on this device. None when the hub does not answer: an answer comes after all it said
  /// before, so the page then knows what each of them is about.
  pub async fn there(&self, home: &Home) -> Option<Vec<Value>> {
    #[cfg(desktop)]
    let there: Vec<Value> = home.stands.all().iter().filter_map(|one| serde_json::to_value(one).ok()).collect();
    #[cfg(target_os = "ios")]
    let there = crate::photos::alerts_there(home).await;
    #[cfg(not(any(desktop, target_os = "ios")))]
    let there = { let _ = home; Vec::<Value>::new() };
    (there.is_empty() || self.answers(Duration::from_secs(3)).await).then_some(there)
  }

  /// The page says that these are over.
  pub async fn over(&self, home: &Home, ids: Vec<String>) {
    // None is shown meanwhile, in the place of one of these.
    #[cfg(desktop)]
    let _held = self.0.lock().await;
    #[cfg(desktop)]
    for one in home.stands.over(&ids) {
      #[cfg(windows)]
      toast::take(&one.place.0, &one.place.1);
      #[cfg(target_os = "linux")]
      crate::desk_alerts::take(one.place);
      #[cfg(target_os = "macos")]
      if let Some(named) = one.named {
        listed::take(&named);
      }
    }
    #[cfg(target_os = "ios")]
    crate::photos::alerts_over(home, ids).await;
    #[cfg(not(any(desktop, target_os = "ios")))]
    let _ = (home, ids);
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
  pub async fn tell_address(&self, home: &Home) {
    // Only his own hub reaches him through Apple: one key, and one icon to count on.
    if !home.is_own() {
      return;
    }
    let Some(address) = crate::photos::alert_address(&home.app, alerts(&home.dir)).await else { return };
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

  pub async fn set_away(&self, away: bool) {
    let mut inner = self.0.lock().await;
    if std::mem::replace(&mut inner.away, away) != away {
      send_focus(&inner);
    }
  }

  pub async fn stop(&self) {
    let mut inner = self.0.lock().await;
    if let Some(task) = inner.task.take() {
      task.abort();
      inner.outage.add(None);
    }
    (inner.outbox, inner.asks) = (None, None);
    inner.connected = false;
  }

  pub async fn start(&self, home: Home, hub: Arc<Hub>) {
    self.stop().await;
    let events = self.clone();
    let task = tauri::async_runtime::spawn(async move {
      tokio::select! {
        _ = events.run(home.clone(), hub.clone()) => {}
        // It ends this task with a new one for the hub it went to.
        (config, known) = events.elsewhere(&home, &hub) => {
          tauri::async_runtime::spawn(async move { home.move_to(&hub, config, known).await });
        }
      }
    });
    self.0.lock().await.task = Some(task);
  }

  /// Waits until the hub is on another computer, then says where (elsewhere.rs).
  async fn elsewhere(&self, home: &Home, hub: &Hub) -> (HubConfig, Known) {
    let dir = home.dir.clone();
    let (here, mut known) = (Place::of(&hub.config), Known::load(&dir, &hub.config));
    let lost = self.0.lock().await.lost.clone();
    let mut wait = elsewhere::FIRST_ASK;
    loop {
      pause(wait, elsewhere::FIRST_ASK, (wait == elsewhere::AGAIN_HERE).then_some(&*lost)).await;
      let connected = self.connected().await;
      if connected {
        let in_charge = match elsewhere::ask_here(hub).await {
          Ok(Some(said)) => {
            let before = known.clone();
            let in_charge = known.learn(&here, &said);
            if known != before {
              known.save(&dir);
            }
            in_charge
          }
          Ok(None) => true,
          Err(()) => {
            wait = elsewhere::AGAIN;
            continue;
          }
        };
        if in_charge {
          lost.notified().await;
          wait = elsewhere::FIRST_ASK;
          continue;
        }
      }
      for place in known.others(&here) {
        if let Some((config, said)) = elsewhere::ask_there(&hub.config, &place, &dir).await.filter(|(_, said)| known.takes(&place, said)) {
          return (config, known.moved(&here, &place, &said));
        }
      }
      wait = if connected { elsewhere::AGAIN_HERE } else { elsewhere::AGAIN };
    }
  }

  async fn run(&self, home: Home, hub: Arc<Hub>) {
    let mut delay = FIRST_RETRY;
    let hurry = self.0.lock().await.hurry.clone();
    let paths = || hub.config.socket().map(crate::pairing::paths).unwrap_or_default();
    loop {
      let before = paths();
      // A hub that refuses this device (revoked, or its key is unknown) keeps refusing:
      // ask again every ten minutes, not every few seconds.
      let mut refused = false;
      let ended = match hub.token().await {
        Ok(token) => self.session(&home, &hub, token).await,
        Err(error) => {
          refused = matches!(error, HubError::Removed(_) | HubError::NotAMember(_));
          // It may pass, and then this comes from the hub again: what is private does not wait for that.
          if refused {
            home.empty();
          }
          Err(error.message())
        }
      };
      if let Err(error) = &ended {
        eprintln!("[vocorum] event socket: {error}");
      }
      let (connected, made, restarting) = {
        let mut inner = self.0.lock().await;
        let (connected, made) = inner.over();
        let restarting = still_restarting(inner.restarting, std::time::Instant::now());
        if !restarting {
          inner.restarting = None;
        }
        inner.lost.notify_one();
        inner.outage.add(ended.as_ref().err().map(String::as_str));
        if let Some(page) = &inner.page {
          let _ = page.send(json!({ "t": "CLOSED", "d": {} }));
        }
        (connected, made, restarting)
      };
      // The line under it died, and what the page asks went over the same one: those connections go too. Kept, they took each
      // new request and never answered, while the stream was long there again and said that all is well. This ends
      // this task with a new one; where nothing is to be renewed the tries go on here.
      let quiet = ended.as_ref().is_err_and(|why| why == QUIET);
      // Nothing came of the stream for all that time, but an answer still comes in: the line is full, and what is on its way stays.
      let full = quiet && hub.line.in_use() && hub.line.heard.silent() < Duration::from_secs(5);
      if connected && !restarting && ended.is_err() && !full {
        home.clone().renew_soon(hub.clone(), quiet);
      }
      let (wait, next) = if restarting { (RESTART_RETRY, FIRST_RETRY) } else { retry(delay, made || ended.is_ok()) };
      // Another network, or one again, ends the wait. A phone's system says so itself.
      let path = async {
        if !cfg!(desktop) || refused {
          std::future::pending::<()>().await;
        }
        other_path(before, paths, Duration::from_secs(1)).await
      };
      delay = rest(if refused { Duration::from_secs(600) } else { wait }, next, &hurry, path).await;
    }
  }

  async fn session(&self, home: &Home, hub: &Hub, token: String) -> Result<(), String> {
    let url = format!("wss://{}:{}/client/events", hub.config.name, hub.config.port);
    let mut request = url.into_client_request().map_err(|e| e.to_string())?;
    request.headers_mut().insert("authorization", format!("Bearer {token}").parse().map_err(|_| "bad token")?);
    // The hub keeps each device's app version, to say when an app is too old for a feature.
    if let Ok(label) = crate::protocol::app_label(home).parse() {
      request.headers_mut().insert("x-vocorum-app", label);
    }
    let socket = match greeted(request, hub.config.socket()?, hub.tls.clone(), GREETING).await? {
      Ok(socket) => socket,
      Err(tokio_tungstenite::tungstenite::Error::Http(response)) if response.status() == 401 => {
        hub.invalidate(&token).await;
        return Err("signed out, signing in again".into());
      }
      Err(error) => return Err(error.to_string()),
    };
    let (tx, rx) = mpsc::unbounded_channel::<String>();
    let (ask, asks) = mpsc::unbounded_channel();
    // First of all what this device has shown: the first focus is what makes the hub tell what it still owes.
    #[cfg(target_os = "ios")]
    let kept = crate::photos::alerts_shown(&home.app).await;
    #[cfg(not(target_os = "ios"))]
    let kept = Vec::new();
    {
      let mut inner = self.0.lock().await;
      let _ = tx.send(json!({ "op": "alerts.hello", "d": { "v": 1, "shown": inner.shown.with(kept) } }).to_string());
      (inner.outbox, inner.asks) = (Some(tx), Some(ask));
    }
    #[cfg(target_os = "ios")]
    {
      let (events, home) = (self.clone(), home.clone());
      tauri::async_runtime::spawn(async move { events.tell_address(&home).await });
    }
    carry(socket, rx, asks, |text| async move { self.dispatch(home, text.as_str()).await }, std::time::SystemTime::now).await
  }

  async fn dispatch(&self, home: &Home, text: &str) {
    let Ok(frame) = serde_json::from_str::<Value>(text) else { return };
    let kind = frame.get("t").and_then(Value::as_str).unwrap_or_default().to_string();
    let mut inner = self.0.lock().await;
    if kind == "HELLO" {
      inner.connected = true;
      inner.restarting = None;
      if let Some(line) = inner.outage.over() {
        let home = home.clone();
        tauri::async_runtime::spawn(async move { crate::reports::event(&home, "reconnected", line).await });
      }
      send_focus(&inner);
    }
    if kind == "HUB_RESTARTING" {
      inner.restarting = Some(std::time::Instant::now());
    }
    if kind == "UI_BUNDLE" || kind == "HELLO" {
      crate::bundles::check_now(home.clone());
    }
    #[cfg(feature = "dock")]
    if kind == "HELLO" || kind == "DOCK_MAIL" {
      crate::dock::look(&home.app);
    }
    // What happened to the shell while the hub could not be reached is told now (reports.rs).
    if kind == "HELLO" {
      crate::reports::flush_soon(home.clone());
    }
    if kind == "NOTIFY" {
      let d = frame.get("d").cloned().unwrap_or(Value::Null);
      let id = d.get("alert_id").and_then(Value::as_str).filter(|id| !id.is_empty());
      let new = alerts(&home.dir) && id.is_none_or(|id| inner.shown.add(id));
      #[cfg(desktop)]
      let (turn, read) = (new.then(|| inner.turns.next()), inner.reads(&d));
      drop(inner);
      #[cfg(target_os = "ios")]
      let new = new && match id {
        Some(id) => crate::photos::alert_is_new(&home.app, id).await,
        None => true,
      };
      if new {
        crate::hubs::alerted(home);
        #[cfg(not(desktop))]
        notify(home, d);
      }
      // Beside the stream, which goes on meanwhile.
      #[cfg(desktop)]
      if let Some(turn) = turn {
        tauri::async_runtime::spawn(self.clone().alert(home.clone(), d, turn, read));
      }
      return;
    }
    if let Some(page) = &inner.page {
      let log = frame_log(&home.dir);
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

/// Waits `wait`; with `doubt` only until the hub refuses something more or its line ends, and `short` from then: it shut
/// before the other one was in charge, and that one may be by now.
async fn pause(wait: Duration, short: Duration, doubt: Option<&Notify>) {
  let Some(doubt) = doubt else { return tokio::time::sleep(wait).await };
  tokio::select! {
    _ = tokio::time::sleep(wait) => {}
    _ = doubt.notified() => tokio::time::sleep(short).await,
  }
}

/// Waits before the next try, and says how long to wait after that one: `next`, or the shortest where something ended this
/// wait. It once grew in that case too, and after a few in a row the app waited 15 s with the hub there again.
async fn rest(wait: Duration, next: Duration, hurry: &Notify, path: impl std::future::Future<Output = ()>) -> Duration {
  tokio::select! {
    _ = tokio::time::sleep(wait) => next,
    _ = hurry.notified() => FIRST_RETRY,
    _ = path => FIRST_RETRY,
  }
}

/// Returns once there is a way out that was not there `before`.
async fn other_path<const N: usize>(before: [Option<std::net::IpAddr>; N], now: impl Fn() -> [Option<std::net::IpAddr>; N], each: Duration) {
  while !now().iter().zip(&before).any(|(now, before)| now.is_some() && now != before) {
    tokio::time::sleep(each).await;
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
// hub as unreachable only for as long as the shell has not reconnected (X129: a hub update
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
/// that cut the connection left the next reconnect slower (15 to 45 s from the second restart on).
/// Nor does it matter whether the hub's first word had come: a line cut before that, some times in a
/// row, waited up to 15 s with the hub there. A change of network or a return to the front does not
/// wait at all: `other_path`, and State::refresh, which starts the stream again.
fn retry(delay: Duration, connected: bool) -> (Duration, Duration) {
  let wait = if connected { FIRST_RETRY } else { delay };
  (wait, (wait * 2).min(SLOWEST_RETRY))
}

// For measuring only (Mac performance's A/B slots): when the file `frame-log` exists in the app's
// config folder, each frame handed to the page adds one line to `frames.jsonl` beside it: UTC time,
// event type, JSON size, the path Tauri takes for that size (eval under 8 KB, else fetch) and how
// long the hand-off took here. Names and sizes only, never contents.
fn frame_log(dir: &std::path::Path) -> Option<std::path::PathBuf> {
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

/// He has the chat before him, so its alerts have done their work. Seen beside another program, or behind a locked screen,
/// it has not been read. An older page says only whether it is visible.
#[cfg(desktop)]
fn reads(focus: &Value) -> bool {
  let says = |key: &str| focus.get(key).and_then(Value::as_bool);
  says("visible") == Some(true) && says("front") != Some(false) && focus.get("away").is_none_or(Value::is_null)
}

fn send_focus(inner: &Inner) {
  let Some(outbox) = &inner.outbox else { return };
  let _ = outbox.send(json!({ "op": "focus", "d": inner.focus() }).to_string());
}

/// `picture`: a file with that of who wrote.
fn notify(home: &Home, d: Value, #[cfg(desktop)] picture: Option<std::path::PathBuf>) {
  let app = &home.app;
  // A preview runs beside the real app, which already shows this alert.
  if crate::PREVIEW {
    return;
  }
  let text = |key: &str| d.get(key).and_then(Value::as_str).unwrap_or_default().chars().take(400).collect::<String>();
  let title = text("title");
  let title = if title.is_empty() { "Vocorum".to_string() } else { title };
  // With more than one hub an alert says whose it is.
  let title = if crate::hubs::several(app) { format!("{title} ({})", home.called()) } else { title };
  #[cfg(desktop)]
  let stood = crate::stands::Alert::of(&d, stood_place(home.id(), &d));
  #[cfg(target_os = "macos")]
  let named = stood.as_ref().map(|alert| alert.id.clone());
  #[cfg(desktop)]
  if let Some(alert) = stood {
    home.stands.add(alert);
  }
  #[cfg(windows)]
  let shown = {
    let (group, tag) = toast_place(home.id(), &d);
    let link = press_link(home, &d).unwrap_or_default();
    toast::show(&app.config().identifier, &toast_xml(&title, &text("body"), &link, picture.as_deref()), &group, &tag).is_some()
  };
  #[cfg(target_os = "linux")]
  let shown = {
    let id = |key: &str| d.get(key).and_then(Value::as_str).filter(|id| !id.is_empty()).map(str::to_string);
    crate::desk_alerts::show(crate::desk_alerts::Alert { title: title.clone(), body: text("body"), place: toast_place(home.id(), &d), opens: crate::place::of_alert(&d).map(|chat| (home.id().to_string(), chat, id("message_id"))), picture });
    true
  };
  #[cfg(target_os = "macos")]
  let shown = {
    listed::show(home, &title, &text("body"), picture, named);
    true
  };
  #[cfg(not(desktop))]
  let shown = false;
  if !shown {
    use tauri_plugin_notification::NotificationExt;
    // The conversation rides in the alert itself (on iOS its userInfo, read by AlertTaps.swift when it is
    // tapped): the app may have been ended since, and the place kept in memory below with it.
    let mut alert = app.notification().builder().title(title).body(text("body"));
    if let Some(place) = crate::place::of_alert(&d) {
      alert = alert.extra("channel_id", place);
    }
    for key in ["message_id", "alert_id", "kind", "tag"] {
      if let Some(id) = d.get(key).and_then(Value::as_str).filter(|id| !id.is_empty()) {
        alert = alert.extra(key, id);
      }
    }
    // A chat's alerts lie together, as those that come through Apple do (alerts/ios/Service.swift).
    #[cfg(target_os = "ios")]
    if let Some(chat) = crate::place::of_alert(&d) {
      alert = alert.group(if home.is_own() { chat } else { format!("{}-{chat}", home.id()) });
    }
    #[cfg(target_os = "ios")]
    if let Some(id) = place_of(home.id(), &d) {
      alert = alert.id(id);
    }
    if !home.is_own() {
      alert = alert.extra("hub", home.id());
    }
    let _ = alert.show();
  }
  let target = crate::place::of_alert(&d);
  if let Ok(mut last) = crate::homes::shell(app).last_alert.lock() {
    *last = target.map(|c| (home.label.clone(), c, d.get("message_id").and_then(Value::as_str).map(str::to_string), std::time::Instant::now()));
  }
  // It may be over already: what ended it can have reached the page first.
  home.event("vocorum:alert", Value::Null);
}

/// Alerts on a Mac, shown with the library that the notification plugin uses: the plugin takes no picture, and never says
/// which alert is whose. The library keeps the name it gives an alert to itself, so that is read from macOS's own list.
#[cfg(target_os = "macos")]
mod listed {
  use std::path::PathBuf;
  use std::sync::{Mutex, PoisonError};

  use objc2::rc::autoreleasepool;
  use objc2::runtime::AnyObject;
  use objc2::{class, msg_send};
  use objc2_foundation::NSString;

  use crate::homes::Home;

  /// Every alert of this app that stands in Notification Centre: its name, its title, and how to take it away.
  fn each(mut look: impl FnMut(String, String, &dyn Fn())) {
    autoreleasepool(|_| unsafe {
      let text = |of: *mut NSString| of.as_ref().map(ToString::to_string).unwrap_or_default();
      let center: *mut AnyObject = msg_send![class!(NSUserNotificationCenter), defaultUserNotificationCenter];
      if center.is_null() {
        return;
      }
      let there: *mut AnyObject = msg_send![center, deliveredNotifications];
      if there.is_null() {
        return;
      }
      let count: usize = msg_send![there, count];
      for at in 0..count {
        let one: *mut AnyObject = msg_send![there, objectAtIndex: at];
        let (name, title): (*mut NSString, *mut NSString) = (msg_send![one, identifier], msg_send![one, title]);
        look(text(name), text(title), &|| {
          let _: () = msg_send![center, removeDeliveredNotification: one];
        });
      }
    });
  }

  pub fn take(named: &str) {
    each(|name, _, remove| if name == named { remove() });
  }

  /// `id`: the one it has among those that stand here (stands.rs), if it is one of them.
  pub fn show(home: &Home, title: &str, body: &str, picture: Option<PathBuf>, id: Option<String>) {
    // One after the other: the one that is new in the list is this one.
    static ONE: Mutex<()> = Mutex::new(());
    let mut alert = notify_rust::Notification::new();
    alert.summary(title).body(body).auto_icon();
    if let Some(picture) = picture.as_ref().and_then(|file| file.to_str()) {
      alert.image_path(picture);
    }
    let _ = notify_rust::set_application(if tauri::is_dev() { "com.apple.Terminal" } else { &home.app.config().identifier });
    let (home, title) = (home.clone(), title.to_string());
    // It waits until macOS has it.
    tauri::async_runtime::spawn_blocking(move || {
      let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
      let mut before = Vec::new();
      each(|name, _, _| before.push(name));
      if let Err(error) = alert.show() {
        return eprintln!("[vocorum] an alert was not shown: {error}");
      }
      let mut new = None;
      each(|name, of, _| {
        if of == title && !name.is_empty() && !before.contains(&name) {
          new = Some(name);
        }
      });
      // Over while macOS took it.
      if let (Some(id), Some(name)) = (id, new) {
        if !home.stands.name(&id, &name) {
          take(&name);
        }
      }
    });
  }
}

/// Pressed, an alert opens its chat at its message, however old it is and whether the app still runs. Windows opens this
/// link (`vocorum://open/...`, lib.rs), as nothing there tells a running app which alert it was.
#[cfg(windows)]
fn press_link(home: &Home, d: &Value) -> Option<String> {
  let hub = (!home.is_own()).then(|| home.hub()).flatten().map(|hub| hub.config.ca_sha256.clone());
  link_of(hub.as_deref(), d)
}

#[cfg(any(windows, test))]
fn link_of(hub: Option<&str>, d: &Value) -> Option<String> {
  let id = |key: &str| d.get(key).and_then(Value::as_str).filter(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()));
  let hub = hub.map(|ca| format!("h/{}/", ca.chars().take(16).collect::<String>().to_ascii_lowercase())).unwrap_or_default();
  if let Some(page) = crate::place::of_alert(d).as_deref().and_then(|to| to.strip_prefix("x:")).filter(|page| crate::place::page(page)) {
    return Some(format!("vocorum://open/{hub}x/{page}"));
  }
  let message = id("message_id").map(|m| format!("/{m}")).unwrap_or_default();
  Some(format!("vocorum://open/{hub}c/{}{message}", id("channel_id")?))
}

/// An alert of the app itself, about no chat.
#[cfg(desktop)]
pub fn say(app: &tauri::AppHandle, title: &str, body: String) {
  #[cfg(target_os = "linux")]
  crate::desk_alerts::show(crate::desk_alerts::Alert { title: title.into(), body, place: ("app".into(), title.into()), ..Default::default() });
  #[cfg(not(target_os = "linux"))]
  {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
  }
  #[cfg(target_os = "linux")]
  let _ = app;
}

/// The same on Linux, where the desktop tells the app that is running.
#[cfg(target_os = "linux")]
pub fn on_press(app: &tauri::AppHandle) {
  let handle = app.clone();
  crate::desk_alerts::start(&app.package_info().name, move |alert| {
    let home = |hub: &str| crate::homes::shell(&handle).all().into_iter().find(|h| h.id() == hub);
    match alert.opens.and_then(|(hub, chat, message)| Some((home(&hub)?, chat, message))) {
      Some((home, chat, message)) => crate::go_to(&home, chat, message),
      None => crate::show_main(&handle),
    }
  });
}

// A call and what follows it ("Missed call from Sam") are about the same line of the chat: on iOS the second takes the
// place of the first. Every other alert stays beside the ones before it, with a number of its own.
#[cfg(any(target_os = "ios", test))]
fn place_of(hub: &str, d: &Value) -> Option<i32> {
  use std::hash::{Hash, Hasher};
  let text = |key: &str| d.get(key).and_then(Value::as_str).filter(|t| !t.is_empty());
  // "And 3 more" has a tag of its own and may name a message that stands there already.
  let one = matches!(text("kind"), Some("call" | "mention")) || (text("kind") == Some("message") && text("tag") == text("channel_id"));
  let id = text("message_id").filter(|_| one)?;
  let mut hash = std::collections::hash_map::DefaultHasher::new();
  (hub, id).hash(&mut hash);
  Some((hash.finish() as i32) & i32::MAX)
}

// Where an alert stands in Windows' Action Center and on a Linux desktop: its chat is the group, which opening the chat clears, as
// Discord does. In it a question or mention has a place of its own, so a second never hides the first; an
// ordinary message takes the place of the one before it, but not of "And 3 more", which has a tag of its own. A call
// and a mention stand by the message they are about: "Missed call", which the hub sends as a mention, takes the call's place.
#[cfg(any(desktop, test))]
fn toast_place(hub: &str, d: &Value) -> (String, String) {
  let text = |key: &str| d.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()).map(|t| t.chars().take(64).collect::<String>());
  let own = match text("kind").as_deref() {
    Some("message") => text("tag"),
    Some("call" | "mention") => text("message_id").or_else(|| text("alert_id")),
    _ => text("alert_id"),
  };
  (toast_group(hub, &text("channel_id").unwrap_or_else(|| "vocorum".into())), own.unwrap_or_else(|| "news".into()))
}

/// macOS puts no alert in the place of another.
#[cfg(desktop)]
fn stood_place(hub: &str, d: &Value) -> (String, String) {
  let place = toast_place(hub, d);
  let own = d.get("alert_id").and_then(Value::as_str).filter(|_| cfg!(target_os = "macos"));
  (place.0, own.map(str::to_string).unwrap_or(place.1))
}

// Two hubs may carry the same chat: a further hub's alerts lie by themselves. Windows takes 64 characters.
#[cfg(any(desktop, test))]
fn toast_group(hub: &str, chat: &str) -> String {
  if hub == "own" { chat.into() } else { format!("{}-{chat}", &hub[..8]).chars().take(64).collect() }
}

/// Windows draws the picture in the place of the app's own, which stands above it by the app's name.
#[cfg(any(windows, test))]
fn toast_xml(title: &str, body: &str, link: &str, picture: Option<&std::path::Path>) -> String {
  let escape = |text: &str| text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
  let press = if link.is_empty() { String::new() } else { format!(" activationType=\"protocol\" launch=\"{}\"", escape(link)) };
  let picture = picture.and_then(|file| url::Url::from_file_path(file).ok()).map(|file| format!("<image placement=\"appLogoOverride\" hint-crop=\"circle\" src=\"{}\"/>", escape(file.as_str()))).unwrap_or_default();
  format!("<toast{press}><visual><binding template=\"ToastGeneric\">{picture}<text>{}</text><text>{}</text></binding></visual></toast>", escape(title), escape(body))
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

  pub fn show(identifier: &str, words: &str, group: &str, tag: &str) -> Option<()> {
    let id = app_id().filter(|id| *id == HSTRING::from(identifier))?;
    let xml = XmlDocument::new().ok()?;
    xml.LoadXml(&HSTRING::from(words)).ok()?;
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

  pub fn take(group: &str, tag: &str) {
    if let Some(id) = app_id() {
      if let Ok(history) = ToastNotificationManager::History() {
        let _ = history.RemoveGroupedTagWithId(&HSTRING::from(tag), &HSTRING::from(group), &id);
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::{alerts, carry, link_of, oneshot, pause, pieces, place_of, rest, retry, set_alerts, still_restarting, toast_place, toast_xml, Events, Inner, Message, Notify, Outage, Shown, Turns, FIRST_RETRY, PIECES_FROM, RESTART_PATIENCE, RESTART_RETRY, SLOWEST_RETRY, reads};
  use futures_util::{SinkExt, StreamExt};
  use serde_json::json;
  use std::time::Duration;

  #[test]
  fn only_a_chat_that_is_read_lets_go_of_its_alerts() {
    let chat = |more: serde_json::Value| {
      let mut focus = json!({ "channel_id": "123", "visible": true });
      focus.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
      reads(&focus)
    };
    assert!(chat(json!({})) && chat(json!({ "front": true })) && chat(json!({ "front": true, "away": null })));
    assert!(!chat(json!({ "visible": false })) && !chat(json!({ "front": false })) && !chat(json!({ "front": true, "away": "locked" })));
  }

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

  // A hub at the other end of a pipe, and what the app's side of it said when it ended.
  type Line = tokio_tungstenite::WebSocketStream<tokio::io::DuplexStream>;
  async fn line() -> Open {
    line_by(std::time::SystemTime::now).await
  }
  type Open = (Line, tokio::sync::mpsc::UnboundedSender<oneshot::Sender<()>>, tokio::sync::mpsc::UnboundedSender<String>, tokio::task::JoinHandle<Result<(), String>>);
  async fn line_by(clock: impl Fn() -> std::time::SystemTime + Send + 'static) -> Open {
    use tokio_tungstenite::{tungstenite::protocol::Role, WebSocketStream};
    let (here, there) = tokio::io::duplex(4096);
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let (ask, asks) = tokio::sync::mpsc::unbounded_channel();
    let ours = WebSocketStream::from_raw_socket(here, Role::Client, None).await;
    let carried = tokio::spawn(async move { carry(ours, rx, asks, |_| async {}, clock).await });
    (WebSocketStream::from_raw_socket(there, Role::Server, None).await, ask, tx, carried)
  }

  #[tokio::test]
  async fn only_an_answer_to_the_ping_says_that_the_line_is_alive() {
    let (mut hub, ask, _tx, _carried) = line().await;
    let asked = |ask: &tokio::sync::mpsc::UnboundedSender<oneshot::Sender<()>>| {
      let (tell, told) = oneshot::channel();
      ask.send(tell).unwrap();
      tokio::time::timeout(Duration::from_millis(300), told)
    };
    // Words that were on their way already prove nothing.
    let told = asked(&ask);
    hub.send(Message::Text("{}".into())).await.unwrap();
    hub.send(Message::Pong(Vec::new().into())).await.unwrap();
    assert!(told.await.is_err());
    // The hub reads again (the socket answers a ping by itself): the one waiting and the one before it hear it.
    let told = asked(&ask);
    let reads = tokio::spawn(async move { while hub.next().await.is_some() {} });
    assert!(matches!(told.await, Ok(Ok(()))));
    reads.abort();
  }

  // A computer that slept for an hour, by a clock that jumps.
  #[cfg(desktop)]
  #[tokio::test]
  async fn after_a_sleep_a_dead_line_is_dropped_at_once_and_one_that_answers_is_kept() {
    let slept = || {
      let looks = std::sync::atomic::AtomicU64::new(0);
      move || std::time::UNIX_EPOCH + Duration::from_secs(if looks.fetch_add(1, std::sync::atomic::Ordering::Relaxed) == 0 { 1000 } else { 4600 })
    };
    let ((_dead, _ask, _tx, dead), (mut hub, _ask2, _tx2, alive)) = (line_by(slept()).await, line_by(slept()).await);
    let reads = tokio::spawn(async move { while hub.next().await.is_some() {} });
    let began = std::time::Instant::now();
    assert_eq!(tokio::time::timeout(Duration::from_secs(20), dead).await.unwrap().unwrap(), Err(super::QUIET.to_string()));
    assert!(began.elapsed() < Duration::from_secs(12));
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(!alive.is_finished());
    reads.abort();
  }

  #[tokio::test]
  async fn a_stream_that_is_not_there_answers_at_once_that_it_is_not() {
    let started = std::time::Instant::now();
    assert!(!Events::default().answers(Duration::from_secs(5)).await);
    assert!(started.elapsed() < Duration::from_secs(1));
  }

  #[tokio::test]
  async fn a_hub_that_refuses_more_is_asked_again_before_the_long_wait_is_over() {
    let (doubt, long, short) = (Notify::new(), Duration::from_secs(20), Duration::from_millis(20));
    let began = std::time::Instant::now();
    doubt.notify_one();
    pause(long, short, Some(&doubt)).await;
    assert!(began.elapsed() >= short && began.elapsed() < Duration::from_secs(10));
    // Without a hub it keeps to its wait: every try that fails says so again.
    let began = std::time::Instant::now();
    pause(Duration::from_millis(100), short, None).await;
    assert!(began.elapsed() >= Duration::from_millis(100));
  }

  #[tokio::test]
  async fn a_press_of_retry_ends_the_wait_it_finds_and_no_later_one() {
    let events = Events::default();
    let hurry = events.0.lock().await.hurry.clone();
    let wait = || rest(Duration::from_secs(20), SLOWEST_RETRY, &hurry, std::future::pending());
    let ended = tokio::time::timeout(Duration::from_secs(5), async { tokio::join!(wait(), events.hurry()) }).await;
    // A wait nobody sat out does not make the next one longer.
    assert_eq!(ended.map(|(next, ())| next), Ok(FIRST_RETRY));
    let sat_out = rest(Duration::from_millis(5), SLOWEST_RETRY, &hurry, std::future::pending()).await;
    assert_eq!(sat_out, SLOWEST_RETRY);
    // A try was under way: it is not followed by another at once.
    events.hurry().await;
    assert!(tokio::time::timeout(Duration::from_millis(100), wait()).await.is_err());
  }

  #[tokio::test]
  async fn a_network_that_comes_or_changes_ends_the_wait_and_one_that_goes_does_not() {
    let ip = |n: u8| Some(std::net::IpAddr::from([192, 0, 2, n]));
    let each = Duration::from_millis(10);
    let ends = |before, now| async move { tokio::time::timeout(Duration::from_millis(200), super::other_path(before, || now, each)).await.is_ok() };
    assert!(ends([None, ip(1)], [ip(2), ip(1)]).await);
    assert!(ends([ip(1), None], [ip(2), None]).await);
    assert!(!ends([ip(1), ip(2)], [ip(1), ip(2)]).await);
    assert!(!ends([ip(1), ip(2)], [None, None]).await);
    let looks = std::sync::atomic::AtomicU32::new(0);
    let later = || if looks.fetch_add(1, std::sync::atomic::Ordering::Relaxed) < 5 { [None] } else { [ip(1)] };
    assert!(tokio::time::timeout(Duration::from_secs(20), super::other_path([None], later, each)).await.is_ok());
  }

  #[test]
  fn a_connection_cut_before_its_first_word_starts_the_waits_over() {
    let mut inner = super::Inner { outbox: Some(super::mpsc::unbounded_channel().0), ..Default::default() };
    let (greeted, made) = inner.over();
    assert_eq!((greeted, made), (false, true));
    assert_eq!(retry(SLOWEST_RETRY, made).0, FIRST_RETRY);
    // The next try finds no hub.
    assert_eq!(inner.over(), (false, false));
  }

  #[test]
  fn an_outage_is_told_once_and_only_when_it_took_more_than_three_tries() {
    let mut outage = Outage::default();
    for _ in 0..3 {
      outage.add(Some("connect timed out"));
    }
    assert_eq!(outage.over(), None);
    for why in [None, Some("connect timed out"), Some("greeting timed out"), Some("greeting timed out"), Some("reset")] {
      outage.add(why);
    }
    outage.add(Some("connect failed: refused"));
    assert_eq!(outage.over().unwrap(), "6 tries in 0 s; 2 not reached, 2 reached but not greeted");
    assert_eq!(outage.over(), None);
  }

  #[test]
  fn on_a_computer_a_second_question_never_hides_the_first_and_news_replaces_news() {
    let place = |kind: &str, id: &str, chat: &str| toast_place("own", &json!({ "kind": kind, "alert_id": id, "channel_id": chat }));
    assert_ne!(place("needs_you", "a", "1"), place("needs_you", "b", "1"));
    assert_ne!(place("mention", "a", "1"), place("message", "b", "1"));
    assert_eq!(place("message", "a", "1"), place("message", "b", "1"));
    assert_ne!(place("message", "a", "1"), place("message", "b", "2"));
    // All of a chat's alerts are in its group, which opening the chat clears.
    assert_eq!(place("needs_you", "a", "1").0, place("message", "b", "1").0);
    // What the hub has no room to tell one by one (src/owed-alerts.ts) is not hidden by the chat's news.
    let news = json!({ "kind": "message", "alert_id": "a", "channel_id": "1", "tag": "1" });
    assert_ne!(toast_place("own", &json!({ "kind": "message", "channel_id": "1", "tag": "more-1" })), toast_place("own", &news));
    // No chat (a security alert), and a hub from before alerts had ids.
    assert_eq!(place("security", "a", ""), ("vocorum".into(), "a".into()));
    assert_eq!(toast_place("own", &json!({ "kind": "mention", "channel_id": "1" })), ("1".into(), "news".into()));
    // A missed call, a mention as the hub sends it (tests/dm-call.test.ts), takes the place of the call: both are about one line.
    let call = json!({ "kind": "call", "alert_id": "c", "channel_id": "1", "tag": "1", "message_id": "77" });
    let missed = json!({ "kind": "mention", "alert_id": "m", "channel_id": "1", "tag": "1", "message_id": "77" });
    assert_eq!(toast_place("own", &call), toast_place("own", &missed));
    assert_ne!(toast_place("own", &call), toast_place("own", &news), "a message while it rings");
    assert_eq!(place_of("own", &call), place_of("own", &missed));
    // The same chat and line at a hub of a friend's: never in the place of his own hub's.
    let friend = "00112233445566778899aabbccddeeff";
    assert_ne!(toast_place(friend, &call).0, toast_place("own", &call).0);
    assert_ne!(place_of(friend, &call), place_of("own", &call));
    assert!(place_of("own", &call).is_some_and(|id| id >= 0));
    assert_ne!(place_of("own", &call), place_of("own", &json!({ "kind": "message", "channel_id": "1", "tag": "1", "message_id": "78" })));
    for other in [json!({ "kind": "message", "channel_id": "1", "tag": "more-1", "message_id": "77" }), json!({ "kind": "needs_you", "channel_id": "1", "tag": "1", "message_id": "77" }), json!({ "kind": "call" })] {
      assert_eq!(place_of("own", &other), None);
    }
  }

  #[tokio::test]
  async fn an_alert_with_a_picture_on_its_way_is_not_overtaken_by_the_next() {
    let mut turns = Turns::default();
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let alerts: Vec<_> = [60u64, 0, 30, 0].into_iter().enumerate().map(|(n, wait)| {
      let (mut turn, seen) = (turns.next(), seen.clone());
      tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(wait)).await;
        turn.comes().await;
        seen.lock().unwrap().push(n);
      })
    }).collect();
    for alert in alerts {
      tokio::time::timeout(Duration::from_secs(5), alert).await.unwrap().unwrap();
    }
    assert_eq!(*seen.lock().unwrap(), [0, 1, 2, 3]);
  }

  #[test]
  fn an_alert_is_of_the_chat_he_reads_only_while_the_window_shows_it() {
    let alert = json!({ "channel_id": "123" });
    let mut inner = Inner { focus: Some(json!({ "channel_id": "123", "visible": true })), page: Some(tauri::ipc::Channel::new(|_| Ok(()))), ..Default::default() };
    assert!(inner.reads(&alert) && !inner.reads(&json!({ "channel_id": "124" })) && !inner.reads(&json!({})));
    inner.hidden = true;
    assert!(!inner.reads(&alert));
    (inner.hidden, inner.away) = (false, true);
    assert!(!inner.reads(&alert));
    (inner.away, inner.page) = (false, None);
    assert!(!inner.reads(&alert));
  }

  #[test]
  fn a_toast_has_the_picture_round_beside_its_words_and_none_without_one() {
    let bare = toast_xml("Sam & Co in #kitchen", "1 < 2", "vocorum://open/c/1", None);
    assert_eq!(bare, "<toast activationType=\"protocol\" launch=\"vocorum://open/c/1\"><visual><binding template=\"ToastGeneric\"><text>Sam &amp; Co in #kitchen</text><text>1 &lt; 2</text></binding></visual></toast>");
    let file = std::env::temp_dir().join("Sam & Co").join("a.png");
    let pictured = toast_xml("Sam", "hello", "", Some(&file));
    assert!(pictured.starts_with("<toast><visual><binding template=\"ToastGeneric\"><image placement=\"appLogoOverride\" hint-crop=\"circle\" src=\"file:///"), "{pictured}");
    assert!(pictured.contains("/Sam%20&amp;%20Co/a.png\"/><text>Sam</text>"), "{pictured}");
  }

  #[test]
  fn a_pressed_alert_names_its_chat_and_hub_and_nothing_else() {
    let d = json!({ "channel_id": "123456789012345678", "message_id": "223456789012345678" });
    assert_eq!(link_of(None, &d).as_deref(), Some("vocorum://open/c/123456789012345678/223456789012345678"));
    let ca = "AB".repeat(32);
    assert_eq!(link_of(Some(&ca), &json!({ "channel_id": "123456789012345678" })).as_deref(), Some("vocorum://open/h/abababababababab/c/123456789012345678"));
    assert_eq!(link_of(None, &json!({ "channel_id": "1/../pair" })), None);
    assert_eq!(link_of(Some(&ca), &json!({ "channel_id": "", "url": "/#/x/usage" })).as_deref(), Some("vocorum://open/h/abababababababab/x/usage"));
    assert_eq!(link_of(None, &json!({ "channel_id": "x:../pair" })), None);
    assert_eq!(link_of(None, &json!({ "message_id": "223456789012345678" })), None);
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
