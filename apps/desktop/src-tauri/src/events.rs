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

use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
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
use crate::hub::{greeted, tells, Hub, HubConfig, HubError, Socket, GREETING};
use crate::line::Heard;
use crate::pulse::{Pulse, QUIET};
use crate::tries::{self, SOON};
use crate::unpacked::Unpacked;
use crate::waits::{self, Said};

#[derive(Default)]
struct Inner {
  page: Option<Channel<Value>>,
  focus: Option<Value>,
  hidden: bool,
  /// Another hub's page shows. The shell says it, not the page: one that goes on behind it believes it is seen.
  away: bool,
  /// The iPhone or iPad app is in the background. The page says so itself, but iOS can stop it before it has, and in an app
  /// that iOS wakes later it says nothing: the hub would take him for present and hold back his alerts.
  put_away: bool,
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
  /// The tries under way. They outlive the task that began them where only the requests' connections are renewed.
  tries: Arc<Mutex<Tries>>,
  /// When he last wanted the hub, or it was last there: the tries are quick for WANTED from then.
  wanted: Option<std::time::Instant>,
  /// The hub refuses this device.
  refused: bool,
  /// Told when the stream there may have died.
  doubt: Option<Arc<Notify>>,
  /// How long an answer to a ping may take on this line.
  patience: Duration,
  /// When a request that got no answer last had the line asked.
  doubted: Option<std::time::Instant>,
}

#[derive(Default)]
struct Tries {
  stand: Vec<Try>,
  /// The youngest was begun on an answer of the hub, with these ways out (`paths`): the line carries it. On a slow one the
  /// next answer comes before its greeting, and nothing said meanwhile makes a newer one better.
  answered: std::sync::Mutex<Option<Paths<4>>>,
}

/// One try for the stream, given up when it is dropped.
struct Try(tokio::task::JoinHandle<Result<Opened, No>>);

/// The stream with the hub's first word on it, as one that was only taken may have died before that; and how long it took.
type Opened = (Socket, Utf8Bytes, Duration);

impl Try {
  fn begin(opens: impl std::future::Future<Output = Result<Opened, No>> + Send + 'static) -> Try {
    Try(tokio::spawn(opens))
  }
}

impl Drop for Try {
  fn drop(&mut self) {
    self.0.abort();
  }
}

impl std::future::Future for Try {
  type Output = Result<Opened, No>;
  fn poll(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<Self::Output> {
    std::pin::Pin::new(&mut self.0).poll(cx).map(|done| done.unwrap_or_else(|error| Err(No::Nothing(error.to_string()))))
  }
}

/// How a try for the stream ended without one.
#[derive(Debug)]
enum No {
  /// Nobody answered, or not in time.
  Nothing(String),
  /// The hub took it and the line was cut before its first word.
  Cut(String),
  /// This session is over, the hub says.
  SignedOut(String),
  Answered(String),
}

impl No {
  fn why(self) -> String {
    match self {
      No::Nothing(why) | No::Cut(why) | No::Answered(why) => why,
      No::SignedOut(_) => "signed out, signing in again".into(),
    }
  }
}

/// Opens the stream and waits for the hub's first word.
async fn opened(request: Request, to: std::net::SocketAddr, tls: Arc<rustls::ClientConfig>, token: String) -> Result<Opened, No> {
  use tokio_tungstenite::tungstenite::Error;
  let began = std::time::Instant::now();
  let mut socket = match greeted(request, to, tls, &Heard::new(), GREETING).await.map_err(No::Nothing)? {
    Ok(socket) => socket,
    Err(Error::Http(response)) if response.status() == 401 => return Err(No::SignedOut(token)),
    Err(error @ Error::Http(_)) => return Err(No::Answered(error.to_string())),
    Err(error) => return Err(No::Nothing(error.to_string())),
  };
  let word = async {
    loop {
      match socket.next().await {
        Some(Ok(Message::Text(word))) => return Ok(word),
        Some(Ok(Message::Close(_))) | None => return Err(No::Cut("closed before the hub's first word".into())),
        Some(Ok(_)) => {}
        Some(Err(error)) => return Err(No::Cut(error.to_string())),
      }
    }
  };
  let word = tokio::time::timeout(GREETING, word).await.map_err(|_| No::Cut("greeting timed out".into()))??;
  Ok((socket, word, began.elapsed()))
}

type Request = tokio_tungstenite::tungstenite::handshake::client::Request;

impl Inner {
  /// The connection is over, or the try for one: whether the hub had greeted it (HELLO), and whether there was one at all.
  fn over(&mut self) -> (bool, bool) {
    let made = self.outbox.take().is_some();
    (self.asks, self.doubt) = (None, None);
    (std::mem::take(&mut self.connected), made)
  }

  /// Whether he looks at the page.
  fn seen(&self) -> bool {
    self.focus()["visible"] != false
  }

  /// Where he is may have changed: when he comes to look at the page (`before`: he did already), the hub is tried for at once.
  fn looks(&mut self, before: bool) {
    if !before && self.seen() && !self.refused {
      self.wanted = Some(std::time::Instant::now());
      self.hurry.notify_waiters();
    }
  }

  /// Whether the tries come quickly now: he looks, and it is not long since the hub was there or he wanted it.
  fn quick(&self) -> bool {
    self.seen() && self.wanted.is_some_and(|since| since.elapsed() < WANTED)
  }

  /// Where he is, as the hub hears it.
  fn focus(&self) -> Value {
    let mut focus = self.focus.clone().unwrap_or_else(|| json!({ "channel_id": null, "visible": true }));
    if self.hidden || self.away || self.put_away || self.page.is_none() {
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

/// The alerts this app has shown since it started, or had while they are off here, by the hub's id, newest last. The hub
/// hears of them at each new connection and stops owing them; one that comes again (the hub's answer was lost, or Apple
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

  /// An alert came: whether it is one more that waits, and whether it is shown (`on`: alerts are on here). Turned off on this
  /// device they are silent, and count all the same. A muted chat's never come: the hub sends none.
  fn comes(&mut self, id: Option<&str>, on: bool) -> (bool, bool) {
    let new = id.is_none_or(|id| self.add(id));
    (new, new && on)
  }

  /// The app's first word on a connection.
  fn hello(&self, kept: Kept) -> Value {
    let mut d = json!({ "v": 1, "shown": self.with(kept.ids) });
    if kept.badge {
      d["badge"] = json!(1);
    }
    if !kept.numbers.is_empty() {
      d["numbers"] = json!(kept.numbers);
    }
    json!({ "op": "alerts.hello", "d": d })
  }

  /// These and the ones kept outside the app, each once, the newest `MOST`.
  fn with(&self, kept: Vec<String>) -> Vec<String> {
    let mut ids = kept;
    ids.retain(|id| !self.0.contains(id));
    ids.extend(self.0.iter().cloned());
    ids.split_off(ids.len().saturating_sub(Self::MOST))
  }
}

/// What this device tells a hub of its alerts as a connection begins.
#[derive(Default)]
pub struct Kept {
  /// Alerts shown, by the hub's ids, that are kept outside the app.
  pub ids: Vec<String>,
  /// It shows the hub's own number (waits.rs).
  pub badge: bool,
  /// When it set each number that came through Apple: its place in the hub's row, and milliseconds.
  pub numbers: Vec<[i64; 2]>,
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
  let (mut pulse, mut unpacked) = (Pulse::by(clock), Unpacked::new());
  // Who asked whether the line answers, by the number their ping carries.
  let mut asked: Vec<(u32, oneshot::Sender<()>)> = Vec::new();
  let mut number = 0u32;
  loop {
    tokio::select! {
      frame = read.next() => {
        match pulse.heard(frame) {
          Some(Ok(Message::Text(text))) => heard(text).await,
          Some(Ok(Message::Binary(packed))) => {
            for text in unpacked.words(&packed)? {
              heard(text).await;
            }
          }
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
  count: Arc<Count>,
  /// The line had died without a word: what told.
  told: Option<&'static str>,
}

#[derive(Default)]
struct Count {
  tries: AtomicU32,
  unreached: AtomicU32,
  ungreeted: AtomicU32,
}

impl Count {
  fn ended(&self, why: &str) {
    match why {
      why if why.starts_with("connect ") => self.unreached.fetch_add(1, Relaxed),
      "greeting timed out" => self.ungreeted.fetch_add(1, Relaxed),
      _ => 0,
    };
  }
}

impl Outage {
  /// `why`: how a connection or a try ended, None for a close by the hub.
  fn add(&mut self, why: Option<&str>) {
    self.since.get_or_insert_with(std::time::Instant::now);
    self.count.tries.fetch_add(1, Relaxed);
    self.count.ended(why.unwrap_or_default());
    self.told = self.told.or(why.and_then(|why| [(DEAD, "a question"), (SILENT, "a question"), (QUIET, "the pulse")].iter().find(|(is, _)| *is == why).map(|(_, by)| *by)));
  }

  /// The hub was there again: the line for an outage worth telling, and a new count. `back`: how long ago it first answered
  /// something else.
  fn over(&mut self, back: Option<Duration>) -> Option<String> {
    let was = std::mem::take(self);
    let [tries, unreached, ungreeted] = [&was.count.tries, &was.count.unreached, &was.count.ungreeted].map(|n| n.load(Relaxed));
    let lasted = was.since.map_or(Duration::ZERO, |at| at.elapsed());
    let back = back.map_or("before any answer".into(), |ago| format!("{} ms after the first answer", ago.as_millis()));
    let told = was.told.map(|by| format!("; the line had died, {by} told")).unwrap_or_default();
    (tries > 3 || was.told.is_some()).then(|| format!("{tries} tries in {} s; {unreached} not reached, {ungreeted} reached but not greeted; there {back}{told}", lasted.as_secs()))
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
    let before = inner.seen();
    inner.page = Some(channel);
    inner.looks(before);
  }

  /// Whether the hub's stream is up now.
  pub async fn connected(&self) -> bool {
    self.0.lock().await.connected
  }

  /// The hub took nothing: whether it is still the one in charge is asked anew (elsewhere).
  pub async fn in_doubt(&self) {
    self.0.lock().await.lost.notify_one();
  }

  /// Without a connection the next try comes now. One on its way goes on beside it: begun again, it gets nowhere on a full line.
  pub async fn hurry(&self) {
    self.0.lock().await.hurry.notify_waiters();
  }

  /// He wants the hub now: the tries for it are quick again for a while.
  pub async fn wanted(&self) {
    self.0.lock().await.wanted = Some(std::time::Instant::now());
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

  /// The page lets its line go. One that came to stand there since is not ended: calls of a page are taken in no set order.
  /// An older page does not say which.
  pub async fn unsubscribe(&self, line: Option<u32>) {
    let mut inner = self.0.lock().await;
    if line.is_none() || line == inner.page.as_ref().map(Channel::id) {
      inner.page = None;
    }
  }

  // Where the page is and whether it is in view; the hub uses it for presence and to hold alerts.
  pub async fn set_focus(&self, home: &Home, focus: Value) {
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = home;
    // First: an alert that still waits for its picture then sees that its chat is read.
    let mut inner = self.0.lock().await;
    let before = inner.seen();
    inner.focus = Some(focus.clone());
    inner.looks(before);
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
    #[cfg(any(windows, target_os = "linux"))]
    let _held = self.0.lock().await;
    #[cfg(any(windows, target_os = "linux"))]
    for one in home.stands.over(&ids) {
      #[cfg(windows)]
      toast::take(&one.place.0, &one.place.1);
      #[cfg(target_os = "linux")]
      crate::desk_alerts::take(one.place);
    }
    #[cfg(target_os = "ios")]
    crate::photos::alerts_over(home, ids).await;
    #[cfg(not(any(windows, target_os = "linux", target_os = "ios")))]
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
    crate::photos::icon_number(&home.app);
  }

  // The window was closed to the tray (true) or opened again.
  pub async fn set_hidden(&self, hidden: bool) {
    let mut inner = self.0.lock().await;
    let before = inner.seen();
    inner.hidden = hidden;
    if hidden {
      inner.page = None;
    }
    inner.looks(before);
    send_focus(&inner);
  }

  /// He put the iPhone or iPad app away, or took it up again: as it is by now, for two of these may pass each other.
  #[cfg_attr(not(target_os = "ios"), allow(dead_code))]
  pub async fn put_away(&self) {
    let mut inner = self.0.lock().await;
    let (before, away) = (inner.seen(), crate::away::is_gone());
    if std::mem::replace(&mut inner.put_away, away) != away {
      inner.looks(before);
      send_focus(&inner);
    }
  }

  pub async fn set_away(&self, away: bool) {
    let mut inner = self.0.lock().await;
    let before = inner.seen();
    if std::mem::replace(&mut inner.away, away) != away {
      inner.looks(before);
      send_focus(&inner);
    }
  }

  pub async fn stop(&self, home: &Home) {
    self.end(|| waits::heard(home, Said::LineOver)).await;
  }

  async fn end(&self, over: impl FnOnce()) {
    let tries = self.halt(over).await;
    // Free once the task is gone.
    tries.lock().await.stand.clear();
  }

  /// Ends the stream or the wait for it, not the tries. `over` hears that the line is gone: what the hub said on it holds no more.
  async fn halt(&self, over: impl FnOnce()) -> Arc<Mutex<Tries>> {
    let mut inner = self.0.lock().await;
    if let Some(task) = inner.task.take() {
      task.abort();
      inner.outage.add(None);
    }
    inner.over();
    let tries = inner.tries.clone();
    drop(inner);
    over();
    tries
  }

  pub async fn start(&self, home: Home, hub: Arc<Hub>) {
    self.stop(&home).await;
    self.wanted().await;
    self.go_on(home, hub).await;
  }

  /// `start` for the same hub over new connections: a try that stands goes on, as it may be the one that gets through.
  pub async fn go_on(&self, home: Home, hub: Arc<Hub>) {
    self.halt(|| waits::heard(&home, Said::LineOver)).await;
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
      if !connected {
        if let Some((config, place, said)) = elsewhere::ask_name(&hub.config, &known, &dir).await {
          return (config, known.moved(&here, &place, &said));
        }
      }
      wait = if connected { elsewhere::AGAIN_HERE } else { elsewhere::AGAIN };
    }
  }

  async fn run(&self, home: Home, hub: Arc<Hub>) {
    let mut delay = FIRST_RETRY;
    let heard = &hub.line.heard;
    let paths = || hub.config.socket().map(crate::pairing::paths).unwrap_or_default();
    loop {
      if self.somebody(|| crate::away::long_gone() && !home.voice.busy()).await {
        // After that long no connection kept from before leads anywhere. This ends this task with a new one, in which the try goes on.
        home.clone().renew_soon(hub.clone(), false);
      }
      let before = paths();
      // A hub that refuses this device (revoked, or its key is unknown) keeps refusing:
      // ask again every ten minutes, not every few seconds.
      let (mut refused, mut cut) = (false, false);
      let ended = match hub.token().await {
        Ok(token) => match self.stream(&home, &hub, token, paths).await {
          Ok(opened) => {
            heard.set_lost(false);
            self.session(&home, &hub, opened, paths).await
          }
          Err(no) => {
            cut = matches!(no, No::Cut(_));
            if let No::SignedOut(token) = &no {
              hub.invalidate(token);
            }
            Err(no.why())
          }
        },
        Err(error) => {
          refused = matches!(error, HubError::Removed(_) | HubError::NotAMember(_));
          // It may pass, and then this comes from the hub again: what is private does not wait for that.
          if refused {
            home.empty();
          }
          Err(error.message())
        }
      };
      let mut again = heard.again();
      // A hub that refuses is there.
      heard.set_lost(!refused);
      if let Err(error) = &ended {
        eprintln!("[vocorum] event socket: {error}");
      }
      let (connected, made, restarting) = {
        let mut inner = self.0.lock().await;
        let (connected, made) = inner.over();
        let made = made || cut;
        if made {
          inner.wanted = Some(std::time::Instant::now());
        }
        inner.refused = refused;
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
      waits::heard(&home, Said::LineOver);
      // The line under it died, and what the page asks went over the same one: those connections go too. Kept, they took each
      // new request and never answered, while the stream was long there again and said that all is well. This ends
      // this task with a new one; where nothing is to be renewed the tries go on here.
      let dead = ended.as_ref().is_err_and(|why| why == DEAD);
      let quiet = ended.as_ref().is_err_and(|why| why == QUIET);
      // Nothing came of the stream for all that time, but an answer still comes in: the line is full, and what is on its way stays.
      let full = quiet && hub.line.in_use() && hub.line.heard.silent() < Duration::from_secs(5);
      if connected && !restarting && ended.is_err() && !full {
        home.clone().renew_soon(hub.clone(), quiet || dead);
      }
      let (wait, next) = if restarting { (RESTART_RETRY, FIRST_RETRY) } else { retry(delay, made || ended.is_ok()) };
      delay = if refused { self.pause(Duration::from_secs(600), next, std::future::pending()).await } else { self.pause_until_there(wait, next, &mut again, before, paths).await };
    }
  }

  /// Waits while `nobody` is there for a stream: he has long left, and iOS woke the app for something else (night.rs). Greeted
  /// anew, the page would ask for its list and all its chats again, over whatever line there is, and once more when he comes. True: it waited.
  async fn somebody(&self, nobody: impl Fn() -> bool) -> bool {
    let mut waited = false;
    let hurry = self.0.lock().await.hurry.clone();
    loop {
      let comes = hurry.notified();
      tokio::pin!(comes);
      // From here on his return is heard, also one between this look and the wait.
      comes.as_mut().enable();
      if !nobody() {
        return waited;
      }
      waited = true;
      let _ = tokio::time::timeout(Duration::from_secs(1), comes).await;
    }
  }

  async fn pause(&self, wait: Duration, next: Duration, there: impl std::future::Future<Output = ()>) -> Duration {
    let hurry = self.0.lock().await.hurry.clone();
    rest(wait, next, &hurry, there).await
  }

  /// The pause before the next try for a hub that did not answer. `again`: it answered something else, so the line is there.
  /// Another network than `before`, or one again, ends it too; a phone's system says so itself.
  async fn pause_until_there(&self, wait: Duration, next: Duration, again: &mut tokio::sync::watch::Receiver<u64>, before: Paths<4>, paths: impl Fn() -> Paths<4>) -> Duration {
    let now = paths();
    let out = way_out(&now);
    let wait = match out {
      true if self.0.lock().await.quick() => wait.min(SOON),
      true => wait,
      // A try would not leave this device. It is made all the same now and then, in case this is wrong.
      false => SLOWEST_RETRY,
    };
    let path = async {
      if !cfg!(desktop) {
        std::future::pending::<()>().await;
      }
      other_path(if out { before } else { now }, paths, Duration::from_secs(1)).await;
      self.wanted().await;
    };
    let there = async {
      tokio::select! {
        _ = again.changed() => {}
        () = path => {}
      }
    };
    self.pause(wait, next, there).await
  }

  /// The stream to this hub, by whichever try gets through first.
  async fn stream(&self, home: &Home, hub: &Hub, token: String, paths: impl Fn() -> Paths<4>) -> Result<Opened, No> {
    let (request, to) = Self::request(home, hub, &token).and_then(|request| Ok((request, hub.config.socket()?))).map_err(No::Nothing)?;
    self.first(|| Try::begin(opened(request.clone(), to, hub.tls.clone(), token.clone())), &hub.line.heard, paths).await
  }

  /// A try, and another beside it as soon as the hub answers something else or he wants it now; while he looks and there is
  /// a way out, also once the ones there have stood for a while.
  async fn first(&self, begin: impl Fn() -> Try, heard: &Heard, paths: impl Fn() -> Paths<4>) -> Result<Opened, No> {
    let (tries, hurry, count) = {
      let inner = self.0.lock().await;
      (inner.tries.clone(), inner.hurry.clone(), inner.outage.count.clone())
    };
    // `Outage::add` counts one of them, and how the last one ended.
    let one = AtomicU32::new(0);
    let begin = || {
      count.tries.fetch_add(one.swap(1, Relaxed), Relaxed);
      begin()
    };
    let last_word = |no: &No| {
      if let No::Nothing(why) | No::Cut(why) = no {
        count.ended(why);
      }
      matches!(no, No::SignedOut(_) | No::Answered(_))
    };
    let mut tries = tries.lock().await;
    let Tries { stand, answered } = &mut *tries;
    let (paths, answered, hurry) = (&paths, &*answered, &*hurry);
    let begun_on = || answered.lock().unwrap_or_else(|e| e.into_inner());
    let good = move || begun_on().is_some_and(|then| then == paths());
    let another = |standing, begun: tokio::time::Instant| {
      let mut again = heard.again();
      let stood = async move {
        let mut due = begun;
        loop {
          due += tries::stands(standing);
          tokio::time::sleep_until(due).await;
          // While something comes the line is there and only full: the second is on its way too.
          if (standing < 2 || heard.silent() >= tries::stands(standing)) && self.0.lock().await.quick() && way_out(&paths()) {
            return;
          }
        }
      };
      async move {
        // Let go of before anything else is waited for: it may stand in the line for the lock.
        let by_answer = {
          tokio::pin!(stood);
          loop {
            let by_answer = tokio::select! {
              () = hurry.notified() => false,
              _ = again.changed() => true,
              () = &mut stood => break false,
            };
            if standing < 2 || !good() {
              break by_answer;
            }
          }
        };
        // One begun this moment is as good as another.
        tokio::time::sleep_until(begun + JUST_BEGUN).await;
        *begun_on() = by_answer.then(paths);
      }
    };
    let stays = stand.iter().any(|one| one.0.is_finished()) || (stand.len() == 2 && good());
    if !stays {
      *begun_on() = None;
    }
    tries::first(stand, stays, begin, last_word, another).await
  }

  fn request(home: &Home, hub: &Hub, token: &str) -> Result<Request, String> {
    let url = format!("wss://{}:{}/client/events", hub.config.name, hub.config.port);
    let mut request = url.into_client_request().map_err(|e| e.to_string())?;
    request.headers_mut().insert("authorization", format!("Bearer {token}").parse().map_err(|_| "bad token")?);
    // The hub keeps each device's app version, to say when an app is too old for a feature.
    if let Ok(label) = crate::protocol::app_label(home).parse() {
      request.headers_mut().insert("x-vocorum-app", label);
    }
    if Unpacked::wanted() {
      request.headers_mut().insert("x-vocorum-packed", tauri::http::HeaderValue::from_static("deflate"));
    }
    Ok(request)
  }

  async fn session(&self, home: &Home, hub: &Hub, (mut socket, first, took): Opened, paths: impl Fn() -> Paths<4>) -> Result<(), String> {
    // Not earlier: a try beside a stream says nothing of that one.
    tells(&mut socket, &hub.line.heard);
    let (tx, rx) = mpsc::unbounded_channel::<String>();
    let (ask, asks) = mpsc::unbounded_channel();
    let doubt = Arc::new(Notify::new());
    // First of all what this device has shown: the first focus is what makes the hub tell what it still owes.
    #[cfg(target_os = "ios")]
    let kept = crate::photos::alerts_kept(home).await;
    #[cfg(not(target_os = "ios"))]
    let kept = Kept { badge: cfg!(desktop), ..Default::default() };
    {
      let mut inner = self.0.lock().await;
      let _ = tx.send(inner.shown.hello(kept).to_string());
      (inner.outbox, inner.asks, inner.doubt) = (Some(tx), Some(ask), Some(doubt.clone()));
      inner.patience = patience(took);
    }
    #[cfg(target_os = "ios")]
    {
      let (events, home) = (self.clone(), home.clone());
      tauri::async_runtime::spawn(async move { events.tell_address(&home).await });
    }
    self.dispatch(home, first.as_str()).await;
    let carried = carry(socket, rx, asks, |text| async move { self.dispatch(home, text.as_str()).await }, std::time::SystemTime::now);
    let other = || async { self.stream(home, hub, hub.token().await.map_err(|error| No::Answered(error.message()))?, &paths).await };
    self.held(carried, &doubt, &hub.line.heard, other).await
  }

  /// The stream until it ends. In doubt another is tried for beside it: whichever says something first is the good one. A line
  /// that is full or a hub that is busy brings the old one's answer late, and nothing is lost; if the new one is there first
  /// it stands ready for the next `first`. With no word from either the stream ends,
  /// but a hub that stands still looks the same, and what it was asked is not cut: its answers still come, or line.rs
  /// (`died`) ends it once the hub is there again.
  /// The stream may be next in line for a lock with a frame it brought. It is run while one is waited for here, or it is gone:
  /// else that one would wait for it, and with it all that asks for the lock.
  async fn held<F: std::future::Future<Output = Result<Opened, No>>>(&self, carried: impl std::future::Future<Output = Result<(), String>>, doubt: &Notify, heard: &Heard, other: impl Fn() -> F) -> Result<(), String> {
    let mut carried = Box::pin(carried);
    loop {
      tokio::select! {
        ended = &mut carried => return ended,
        () = doubt.notified() => {}
      }
      let (began, clock) = (std::time::Instant::now(), std::time::SystemTime::now());
      let known = async {
        let inner = self.0.lock().await;
        (inner.tries.clone(), inner.patience * 3)
      };
      let (tries, patience) = tokio::select! {
        ended = &mut carried => return ended,
        known = known => known,
      };
      let lives = async {
        while heard.quiet() >= began.elapsed() && !heard.is_going_up() {
          tokio::time::sleep(Duration::from_millis(50)).await;
        }
      };
      let other = async {
        match other().await {
          // The hub is there and says no: that is for the next try to hear.
          Err(No::Nothing(_) | No::Cut(_)) => std::future::pending().await,
          said => said.ok(),
        }
      };
      let ended = tokio::select! {
        biased;
        ended = &mut carried => Some((ended, None)),
        () = lives => None,
        opened = other => Some((Err(DEAD.into()), opened)),
        () = tokio::time::sleep(patience) => (!held_up(began, clock, patience)).then(|| (Err(SILENT.into()), None)),
      };
      let ends = |opened: Option<Opened>| async {
        let mut tries = tries.lock().await;
        tries.stand.clear();
        tries.stand.extend(opened.map(|opened| Try::begin(async { Ok(opened) })));
      };
      if let Some((ended, opened)) = ended {
        drop(carried);
        ends(opened).await;
        return ended;
      }
      let goes_on = async {
        ends(None).await;
        // It can be silent for that long and live.
        let mut inner = self.0.lock().await;
        inner.patience = (inner.patience + began.elapsed() + Duration::from_secs(1)).min(GREETING);
      };
      tokio::select! {
        ended = &mut carried => {
          ends(None).await;
          return ended;
        }
        () = goes_on => {}
      }
    }
  }

  /// For as long as a request of the page has no answer: a line that died is noticed now, not after 45 s. The hub is asked
  /// with a ping, and whatever comes over the line meanwhile says that it lives, as does something large on its way up, which
  /// holds back every answer. A hub that is only slow is asked again and again, ever more seldom.
  pub async fn notice(&self, heard: &Heard) -> std::convert::Infallible {
    let mut each = DOUBTS;
    let mut wait = DOUBTFUL;
    loop {
      tokio::time::sleep(std::mem::replace(&mut wait, DOUBTFUL)).await;
      let (asks, limit) = {
        let mut inner = self.0.lock().await;
        let Some(asks) = inner.asks.clone().filter(|_| inner.connected && inner.seen()) else { continue };
        if let Some(since) = inner.doubted.map(|at| at.elapsed()).filter(|since| *since < DOUBTS) {
          wait = DOUBTS - since;
          continue;
        }
        if heard.quiet() < DOUBTFUL || heard.is_going_up() {
          continue;
        }
        inner.doubted = Some(std::time::Instant::now());
        (asks, inner.patience)
      };
      let (began, clock) = (std::time::Instant::now(), std::time::SystemTime::now());
      if self.answers(limit).await {
        wait = each;
        each = (each * 2).min(DOUBTS * 8);
        continue;
      }
      if held_up(began, clock, limit) || heard.quiet() < limit || heard.is_going_up() {
        continue;
      }
      let mut inner = self.0.lock().await;
      if inner.asks.as_ref().is_some_and(|now| now.same_channel(&asks)) {
        inner.wanted = Some(std::time::Instant::now());
        if let Some(doubt) = &inner.doubt {
          doubt.notify_one();
        }
      }
    }
  }

  async fn dispatch(&self, home: &Home, text: &str) {
    let Ok(frame) = serde_json::from_str::<Value>(text) else { return };
    let kind = frame.get("t").and_then(Value::as_str).unwrap_or_default().to_string();
    let mut inner = self.0.lock().await;
    if kind == "HELLO" {
      inner.connected = true;
      inner.restarting = None;
      let hub = home.hub();
      if let Some(hub) = &hub {
        hub.line.heard.greets();
      }
      if let Some(line) = inner.outage.over(hub.and_then(|hub| hub.line.heard.back())) {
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
      #[cfg(target_os = "ios")]
      crate::taken_back::say_soon(home);
    }
    if kind == "BADGE" {
      drop(inner);
      #[cfg(target_os = "ios")]
      if let Ok(mut order) = home.order.lock() {
        *order = frame.pointer("/d/order").and_then(Value::as_i64);
      }
      if let Some(count) = frame.pointer("/d/count").and_then(Value::as_u64) {
        waits::heard(home, Said::Hub(count.min(1_000_000) as u32));
      }
      return;
    }
    if kind == "NOTIFY" {
      let d = frame.get("d").cloned().unwrap_or(Value::Null);
      let id = d.get("alert_id").and_then(Value::as_str).filter(|id| !id.is_empty());
      let (new, shows) = inner.shown.comes(id, alerts(&home.dir));
      #[cfg(desktop)]
      let (turn, read) = (shows.then(|| inner.turns.next()), inner.reads(&d));
      drop(inner);
      #[cfg(target_os = "ios")]
      let new = new && match id {
        Some(id) => crate::photos::alert_is_new(home, id).await,
        None => true,
      };
      if new {
        waits::heard(home, Said::Alert);
        #[cfg(not(desktop))]
        if shows {
          notify(home, d);
        }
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

/// How the stream ended when a request and a ping had no answer (`Events::held`).
const DEAD: &str = "no answer to a ping";
/// The same, with nothing on another line either.
const SILENT: &str = "no answer on any line";
/// How long a request stands with nothing heard until the line is asked.
const DOUBTFUL: Duration = Duration::from_millis(500);
/// The shortest time between two such pings.
const DOUBTS: Duration = Duration::from_secs(4);

/// How long an answer to a ping may take on a line over which the stream was there after `took`: opening it goes back and
/// forth several times, so on the slowest line a ping has long come back by then.
fn patience(took: Duration) -> Duration {
  took.clamp(Duration::from_secs(2), GREETING)
}

/// Whether a wait of `limit` took longer: the computer slept or had no time for the app, and an answer may lie there unread.
fn held_up(began: std::time::Instant, clock: std::time::SystemTime, limit: Duration) -> bool {
  began.elapsed().max(clock.elapsed().unwrap_or_default()) > limit + Duration::from_secs(1)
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
async fn other_path<const N: usize>(before: Paths<N>, now: impl Fn() -> Paths<N>, each: Duration) {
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

/// What this device would send from (pairing::paths).
type Paths<const N: usize> = [Option<std::net::IpAddr>; N];

/// Whether anything sent now leaves this device. A tailnet keeps its address without a network under it.
pub fn way_out(paths: &Paths<4>) -> bool {
  let [hub, _, internet @ ..] = paths;
  hub.is_some_and(|ip| !crate::pairing::in_tailnet(ip)) || internet.iter().any(Option::is_some)
}

/// How long the tries stay quick with the hub not there: after that it is off, not only out of reach for a moment.
const WANTED: Duration = Duration::from_secs(3 * 60);
/// A try no older than this gets its moment before another is put beside it.
const JUST_BEGUN: Duration = Duration::from_millis(250);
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
  // Not on a Mac: it does not say which alert is whose (protocol.rs, "alerts-over").
  #[cfg(any(windows, target_os = "linux"))]
  if let Some(alert) = crate::stands::Alert::of(&d, toast_place(home.id(), &d)) {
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
  let shown = picture.is_some_and(|picture| pictured(app, &title, &text("body"), &picture));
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

/// The plugin takes no picture, so an alert with one goes to the library under it, as the plugin itself does it.
#[cfg(target_os = "macos")]
fn pictured(app: &tauri::AppHandle, title: &str, body: &str, picture: &std::path::Path) -> bool {
  let Some(picture) = picture.to_str() else { return false };
  let mut alert = notify_rust::Notification::new();
  alert.summary(title).body(body).auto_icon().image_path(picture);
  let _ = notify_rust::set_application(if tauri::is_dev() { "com.apple.Terminal" } else { &app.config().identifier });
  // It waits until macOS has it.
  tauri::async_runtime::spawn_blocking(move || {
    if let Err(error) = alert.show() {
      eprintln!("[vocorum] an alert was not shown: {error}");
    }
  });
  true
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
#[cfg(any(windows, target_os = "linux", test))]
fn toast_place(hub: &str, d: &Value) -> (String, String) {
  let text = |key: &str| d.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()).map(|t| t.chars().take(64).collect::<String>());
  let own = match text("kind").as_deref() {
    Some("message") => text("tag"),
    Some("call" | "mention") => text("message_id").or_else(|| text("alert_id")),
    _ => text("alert_id"),
  };
  (toast_group(hub, &text("channel_id").unwrap_or_else(|| "vocorum".into())), own.unwrap_or_else(|| "news".into()))
}

// Two hubs may carry the same chat: a further hub's alerts lie by themselves. Windows takes 64 characters.
#[cfg(any(windows, target_os = "linux", test))]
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
  use super::{alerts, carry, link_of, oneshot, pause, pieces, place_of, rest, retry, set_alerts, still_restarting, toast_place, toast_xml, way_out, Events, Heard, Inner, Kept, Message, Notify, Outage, Shown, Turns, FIRST_RETRY, PIECES_FROM, RESTART_PATIENCE, RESTART_RETRY, SLOWEST_RETRY, reads};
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
  async fn no_stream_is_opened_while_nobody_is_there_and_one_at_once_when_he_comes() {
    let (events, nobody) = (Events::default(), std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));
    let waits = || {
      let (events, nobody) = (events.clone(), nobody.clone());
      tokio::spawn(async move { events.somebody(|| nobody.load(std::sync::atomic::Ordering::SeqCst)).await })
    };
    assert!(!waits().await.unwrap());
    nobody.store(true, std::sync::atomic::Ordering::SeqCst);
    let waiting = waits();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!waiting.is_finished());
    // His return is told, not found at the next look a second later.
    nobody.store(false, std::sync::atomic::Ordering::SeqCst);
    events.0.lock().await.hurry.notify_waiters();
    assert!(tokio::time::timeout(Duration::from_millis(500), waiting).await.unwrap().unwrap());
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

  #[tokio::test]
  async fn words_come_the_same_as_text_and_packed_and_a_broken_stream_ends_the_line() {
    use tokio::sync::mpsc;
    use tokio_tungstenite::{tungstenite::protocol::Role, WebSocketStream};
    let (ours, there) = tokio::io::duplex(4096);
    let ours = WebSocketStream::from_raw_socket(ours, Role::Client, None).await;
    let mut hub = WebSocketStream::from_raw_socket(there, Role::Server, None).await;
    let ((_tx, rx), (_ask, asks)) = (mpsc::unbounded_channel(), mpsc::unbounded_channel());
    let (tell, mut told) = mpsc::unbounded_channel();
    let carried = tokio::spawn(async move { carry(ours, rx, asks, |word| { let _ = tell.send(word.to_string()); async {} }, std::time::SystemTime::now).await });
    let (mut stream, mut packed) = (flate2::Compress::new(flate2::Compression::default(), false), Vec::with_capacity(400));
    stream.compress_vec(b"{\"s\":1}\n{\"s\":2}\n", &mut packed, flate2::FlushCompress::Sync).unwrap();
    hub.send(Message::Text("{\"s\":0}".into())).await.unwrap();
    hub.send(Message::Binary(packed.into())).await.unwrap();
    for n in 0..3 {
      assert_eq!(told.recv().await.unwrap(), format!("{{\"s\":{n}}}"));
    }
    hub.send(Message::Binary(vec![0xff; 40].into())).await.unwrap();
    assert!(carried.await.unwrap().is_err());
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

  /// He looks at the page and the stream is there, over a line at whose other end `hub` is; a request of the page stands. How
  /// the stream ended, or None after `meanwhile`, and when the hub was asked. `other`: a try beside it.
  async fn waits_for_an_answer(events: &Events, heard: &Heard, other: impl Fn() -> super::Try, meanwhile: impl std::future::Future<Output = ()>) -> (Option<Result<(), String>>, Vec<std::time::Instant>) {
    let (mut hub, ask, _tx, carried) = line().await;
    let doubt = std::sync::Arc::new(Notify::new());
    {
      let mut inner = events.0.lock().await;
      (inner.connected, inner.asks, inner.doubt, inner.patience) = (true, Some(ask), Some(doubt.clone()), Duration::from_secs(2));
    }
    // It reads what comes and gives no answer.
    let pings = std::sync::Mutex::new(Vec::new());
    let reads = async {
      let mut buf = [0; 64];
      while !matches!(tokio::io::AsyncReadExt::read(hub.get_mut(), &mut buf).await, Ok(0) | Err(_)) {
        pings.lock().unwrap().push(std::time::Instant::now());
      }
    };
    let ended = tokio::select! {
      ended = events.held(async { carried.await.unwrap() }, &doubt, heard, || events.first(&other, heard, here)) => Some(ended),
      never = events.notice(heard) => match never {},
      () = reads => None,
      () = meanwhile => None,
    };
    (ended, pings.into_inner().unwrap())
  }

  #[tokio::test]
  async fn a_line_that_died_is_noticed_while_he_waits_for_an_answer_and_the_new_stream_is_the_one_that_noticed_it() {
    let (far, heard, events) = (far(Duration::ZERO).await, Heard::new(), looked_at(Duration::ZERO).await);
    far.carries.store(true, SeqCst);
    let (ended, pings) = waits_for_an_answer(&events, &heard, || far.begin(), std::future::pending()).await;
    // Not by the pulse, which gives it 45 s.
    assert_eq!(ended, Some(Err(super::DEAD.into())));
    assert!(!pings.is_empty());
    let _stream = far.reach(&events, &heard).await;
    assert_eq!((far.stream().await, far.tries()), (0, 1));
  }

  #[tokio::test]
  async fn a_line_that_is_gone_altogether_is_given_up_too() {
    let (far, heard, events) = (far(Duration::ZERO).await, Heard::new(), looked_at(Duration::ZERO).await);
    let (ended, _) = waits_for_an_answer(&events, &heard, || far.begin(), std::future::pending()).await;
    // Not as a dead one, whose requests are cut: the hub may only stand still.
    assert_eq!(ended, Some(Err(super::SILENT.into())));
    assert!(far.tries() > 1);
  }

  #[tokio::test]
  async fn a_late_word_on_the_old_line_keeps_the_stream_and_ends_the_try_beside_it() {
    let (far, heard, events) = (far(Duration::ZERO).await, Heard::new(), looked_at(Duration::ZERO).await);
    let late = async {
      while far.tries() == 0 {
        tokio::time::sleep(Duration::from_millis(20)).await;
      }
      tokio::time::sleep(Duration::from_millis(1500)).await;
      for _ in 0..30 {
        heard.on_socket();
        tokio::time::sleep(Duration::from_millis(100)).await;
      }
    };
    let (ended, _) = waits_for_an_answer(&events, &heard, || far.begin(), late).await;
    assert_eq!((ended, far.tries()), (None, 1));
    assert!(events.0.lock().await.tries.lock().await.stand.is_empty());
    assert!(events.0.lock().await.patience > Duration::from_secs(4), "the next silence of that length is no doubt");
  }

  #[tokio::test]
  async fn a_line_that_still_brings_something_or_carries_something_large_up_is_not_taken_for_a_dead_one() {
    let (full, sends) = (Heard::new(), Heard::new());
    let brings = async {
      for _ in 0..80 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        full.on_socket();
      }
    };
    let _goes_up = sends.goes_up(1 << 20);
    let (one, two) = (looked_at(Duration::ZERO).await, looked_at(Duration::ZERO).await);
    let none = || -> super::Try { panic!("a try beside a line that lives") };
    let (full, sends) = tokio::join!(waits_for_an_answer(&one, &full, none, brings), waits_for_an_answer(&two, &sends, none, tokio::time::sleep(Duration::from_secs(8))));
    assert_eq!((full.0, full.1.len(), sends.0, sends.1.len()), (None, 0, None, 0));
  }

  #[tokio::test]
  async fn a_hub_that_is_only_slow_is_asked_ever_more_seldom() {
    let (mut hub, ask, _tx, _carried) = line().await;
    let (events, doubt) = (looked_at(Duration::ZERO).await, std::sync::Arc::new(Notify::new()));
    {
      let mut inner = events.0.lock().await;
      (inner.connected, inner.asks, inner.doubt, inner.patience) = (true, Some(ask), Some(doubt.clone()), Duration::from_secs(2));
    }
    let (heard, mut pings) = (Heard::new(), 0);
    let reads = async {
      while let Some(Ok(frame)) = hub.next().await {
        pings += usize::from(matches!(frame, Message::Ping(_)));
      }
    };
    // Two requests stand.
    tokio::select! {
      _ = events.notice(&heard) => {}
      _ = events.notice(&heard) => {}
      () = reads => {}
      () = tokio::time::sleep(Duration::from_secs(11)) => {}
    }
    assert!((1..=3).contains(&pings), "{pings}");
    assert!(tokio::time::timeout(Duration::from_millis(50), doubt.notified()).await.is_err());
    // A line on which the stream took long to open gets as long for a ping.
    assert_eq!([100, 5000, 60_000].map(|ms| super::patience(Duration::from_millis(ms)).as_secs()), [2, 5, 10]);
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

  // The stream was not run while `held` waited for the lock behind it: neither had it then, nor anybody else of the app.
  #[tokio::test]
  async fn a_stream_in_doubt_that_is_next_in_line_for_the_lock_does_not_hold_up_the_app() {
    // A frame that comes as the doubt is raised, and one that ends it.
    for ends in [false, true].repeat(10) {
      let (events, heard, doubt, frame) = (Events::default(), Heard::new(), Notify::new(), Notify::new());
      events.0.lock().await.patience = Duration::from_secs(2);
      let carried = async {
        loop {
          frame.notified().await;
          heard.now();
          drop(events.0.lock().await);
        }
      };
      let app = async {
        if ends {
          doubt.notify_one();
          tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let known = events.0.lock().await;
        frame.notify_one();
        tokio::task::yield_now().await;
        doubt.notify_one();
        tokio::time::sleep(Duration::from_millis(80)).await;
        drop(known);
        tokio::time::timeout(Duration::from_secs(1), events.wanted()).await
      };
      tokio::select! {
        ended = events.held(carried, &doubt, &heard, std::future::pending) => panic!("{ended:?}"),
        free = app => assert!(free.is_ok(), "the lock is given to a stream that nobody runs: {ends}"),
      }
    }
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

  /// A hub behind a line that can carry nothing: what was begun then stays without an answer for good, as after lost packets.
  struct Far {
    at: std::net::SocketAddr,
    carries: std::sync::Arc<std::sync::atomic::AtomicBool>,
    /// The connections in the order they came: when, and whether it is one for the stream.
    came: std::sync::Arc<std::sync::Mutex<Vec<(std::time::Instant, bool)>>>,
    /// Of the tries the line carried, in their order: those the hub has greeted and that are open.
    streams: std::sync::Arc<std::sync::Mutex<Vec<usize>>>,
  }

  use std::sync::atomic::Ordering::SeqCst;

  /// `late`: how long the hub's first word takes.
  async fn far(late: Duration) -> Far {
    let hub = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let far = Far { at: hub.local_addr().unwrap(), carries: Default::default(), came: Default::default(), streams: Default::default() };
    let (carries, came, streams) = (far.carries.clone(), far.came.clone(), far.streams.clone());
    let order = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    tokio::spawn(async move {
      use tokio::io::AsyncWriteExt;
      while let Ok((mut socket, _)) = hub.accept().await {
        let (carried, came, streams, order) = (carries.load(SeqCst), came.clone(), streams.clone(), order.clone());
        tokio::spawn(async move {
          let mut first = [0];
          let stream = matches!(socket.peek(&mut first).await, Ok(1)) && first != *b"?";
          came.lock().unwrap().push((std::time::Instant::now(), stream));
          if !carried {
            let _ = tokio::io::copy(&mut socket, &mut tokio::io::sink()).await;
          } else if !stream {
            let _ = socket.write_all(b"!").await;
          } else {
            let nth = order.fetch_add(1, SeqCst);
            tokio::time::sleep(late).await;
            let Ok(mut socket) = tokio_tungstenite::accept_async(socket).await else { return };
            streams.lock().unwrap().push(nth);
            let _ = socket.send(Message::Text(r#"{"t":"HELLO","d":{}}"#.into())).await;
            while matches!(socket.next().await, Some(Ok(_))) {}
            streams.lock().unwrap().retain(|one| *one != nth);
          }
        });
      }
    });
    far
  }

  impl Far {
    fn begin(&self) -> super::Try {
      use tokio_tungstenite::tungstenite::client::IntoClientRequest;
      let trust = rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(rustls::crypto::ring::default_provider())).with_safe_default_protocol_versions().unwrap();
      let tls = std::sync::Arc::new(trust.with_root_certificates(rustls::RootCertStore::empty()).with_no_client_auth());
      let request = format!("ws://{}/client/events", self.at).into_client_request().unwrap();
      super::Try::begin(super::opened(request, self.at, tls, "token".into()))
    }

    /// As `run` does it with a hub that lets this device in, until the stream is there.
    async fn reach(&self, events: &Events, heard: &Heard) -> super::Opened {
      let mut delay = FIRST_RETRY;
      loop {
        match events.first(|| self.begin(), heard, here).await {
          Ok(opened) => return opened,
          Err(_) => {
            let (wait, next) = retry(delay, false);
            delay = events.pause_until_there(wait, next, &mut heard.again(), here(), here).await;
          }
        }
      }
    }

    /// The page asks one small question after another, each for as long as `patience`.
    async fn asks(&self, heard: &Heard, patience: Duration) {
      use tokio::io::{AsyncReadExt, AsyncWriteExt};
      loop {
        let asked = async {
          let mut socket = tokio::net::TcpStream::connect(self.at).await?;
          socket.write_all(b"?").await?;
          socket.read_u8().await
        };
        if tokio::time::timeout(patience, asked).await.is_ok_and(|said| said.is_ok()) {
          heard.now();
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
      }
    }

    /// Which of the tries the line carried holds the one stream, once the hub has heard that the others are let go.
    async fn stream(&self) -> usize {
      loop {
        if let [one] = self.streams.lock().unwrap()[..] {
          return one;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
      }
    }

    fn tries(&self) -> usize {
      self.came.lock().unwrap().iter().filter(|(_, stream)| *stream).count()
    }
  }

  fn here() -> super::Paths<4> {
    [None, None, Some(std::net::IpAddr::from([192, 0, 2, 1])), None]
  }

  #[tokio::test]
  async fn a_goodbye_ends_its_own_line_and_no_later_one() {
    let line = || {
      let (tell, told) = std::sync::mpsc::channel();
      (tauri::ipc::Channel::new(move |_| { let _ = tell.send(()); Ok(()) }), told)
    };
    let ((one, _), (two, told)) = (line(), line());
    let (first, events) = (one.id(), Events::default());
    assert_ne!(first, two.id());
    events.0.lock().await.connected = true;
    events.subscribe(one, false).await;
    events.subscribe(two.clone(), false).await;
    assert!(told.try_recv().is_ok(), "greeted");
    events.unsubscribe(Some(first)).await;
    let _ = events.0.lock().await.page.as_ref().expect("the later line stands").send(json!({ "t": "PULSE" }));
    assert!(told.try_recv().is_ok(), "and is told");
    events.unsubscribe(Some(two.id())).await;
    assert!(events.0.lock().await.page.is_none());
    // An older page names none.
    events.subscribe(two, false).await;
    events.unsubscribe(None).await;
    assert!(events.0.lock().await.page.is_none());
  }

  /// He looks at the page, and wanted the hub `ago`.
  async fn looked_at(ago: Duration) -> Events {
    let events = Events::default();
    let mut inner = events.0.lock().await;
    inner.page = Some(tauri::ipc::Channel::new(|_| Ok(())));
    inner.wanted = std::time::Instant::now().checked_sub(ago);
    drop(inner);
    events
  }

  /// From "the line is there" to the hub's first word, ten times, the line gone for 3 to 8 s: the middle one. With neither an
  /// answer to the page nor quick tries it is 5 s. Where the page asks, he does not look, so only its answer brings another try.
  async fn back(asks: bool) -> u128 {
    let mut all = futures_util::future::join_all((0..10).map(|n| async move {
      let (far, heard, events) = (far(Duration::ZERO).await, Heard::new(), looked_at(Duration::ZERO).await);
      if asks {
        events.0.lock().await.focus = Some(json!({ "visible": false }));
      }
      let there = async {
        tokio::time::sleep(Duration::from_millis(3000 + 530 * n)).await;
        far.carries.store(true, SeqCst);
        std::future::pending::<()>().await;
      };
      let began = std::time::Instant::now();
      let page = async {
        if asks {
          far.asks(&heard, Duration::from_millis(300)).await;
        }
        std::future::pending::<()>().await;
      };
      tokio::select! {
        () = there => unreachable!(),
        () = page => unreachable!(),
        _stream = far.reach(&events, &heard) => {}
      }
      began.elapsed().as_millis() - u128::from(3000 + 530 * n)
    })).await;
    all.sort();
    println!("ms from the line to the first word: {all:?}");
    all[5]
  }

  #[tokio::test]
  async fn an_answer_to_the_page_brings_the_stream_at_once() {
    let took = back(true).await;
    assert!(took < 2500, "{took}");
  }

  #[tokio::test]
  async fn without_a_word_from_the_page_a_try_that_hangs_is_not_waited_out() {
    let took = back(false).await;
    assert!(took < 4000, "{took}");
  }

  #[tokio::test]
  async fn on_a_full_line_the_first_try_gets_its_late_answer_and_the_hub_is_left_with_one_stream() {
    let (far, heard, events) = (far(Duration::from_secs(6)).await, Heard::new(), looked_at(Duration::ZERO).await);
    far.carries.store(true, SeqCst);
    let _stream = tokio::select! {
      stream = far.reach(&events, &heard) => stream,
      () = far.asks(&heard, Duration::from_secs(5)) => unreachable!(),
    };
    assert!(far.tries() > 1);
    assert_eq!(far.stream().await, 0);
  }

  #[tokio::test]
  async fn on_a_slow_line_the_answers_to_the_page_do_not_end_the_try_they_brought() {
    let (far, heard, events) = (far(Duration::from_millis(2500)).await, Heard::new(), looked_at(Duration::ZERO).await);
    let line = async {
      tokio::time::sleep(Duration::from_millis(1500)).await;
      far.carries.store(true, SeqCst);
      loop {
        heard.now();
        tokio::time::sleep(Duration::from_millis(1200)).await;
      }
    };
    let _stream = tokio::select! {
      stream = far.reach(&events, &heard) => stream,
      () = line => unreachable!(),
    };
    assert_eq!(far.stream().await, 0);
  }

  #[tokio::test]
  async fn a_try_that_stands_goes_on_when_the_connections_are_renewed() {
    let (far, heard, events) = (far(Duration::from_secs(3)).await, Heard::new(), looked_at(Duration::ZERO).await);
    far.carries.store(true, SeqCst);
    // The task that began it is ended, as `halt` does.
    assert!(tokio::time::timeout(Duration::from_millis(700), far.reach(&events, &heard)).await.is_err());
    let _stream = far.reach(&events, &heard).await;
    assert_eq!(far.stream().await, 0);
    // Signed out, the app holds none.
    events.0.lock().await.tries.lock().await.stand.push(far.begin());
    events.end(|| ()).await;
    assert!(events.0.lock().await.tries.lock().await.stand.is_empty());
  }

  #[tokio::test]
  async fn a_renewal_does_not_forget_that_the_youngest_try_was_begun_on_an_answer() {
    let (far, heard, events) = (far(Duration::from_secs(4)).await, Heard::new(), looked_at(Duration::ZERO).await);
    let (carries, answers) = (far.carries.clone(), heard.clone());
    let line = tokio::spawn(async move {
      tokio::time::sleep(Duration::from_millis(1500)).await;
      carries.store(true, SeqCst);
      loop {
        answers.now();
        tokio::time::sleep(Duration::from_millis(1200)).await;
      }
    });
    // The first hangs from before; the second is begun on the first answer.
    let renewed = async {
      while far.tries() < 2 {
        tokio::time::sleep(Duration::from_millis(20)).await;
      }
      tokio::time::sleep(Duration::from_millis(500)).await;
    };
    tokio::select! {
      _ = far.reach(&events, &heard) => panic!("there before its time"),
      () = renewed => {}
    }
    let (_stream, ()) = tokio::join!(far.reach(&events, &heard), async {
      tokio::time::sleep(Duration::from_millis(300)).await;
      events.hurry().await;
    });
    line.abort();
    assert_eq!(far.stream().await, 0);
    // Over another network it proves nothing.
    let tries = events.0.lock().await.tries.clone();
    *tries.lock().await.answered.lock().unwrap() = Some([None; 4]);
    tries.lock().await.stand.extend([far.begin(), far.begin()]);
    let before = far.tries();
    let _ = tokio::time::timeout(Duration::from_secs(1), events.first(|| far.begin(), &heard, here)).await;
    assert!(far.tries() > before);
  }

  #[tokio::test]
  async fn a_hub_that_is_off_or_a_page_nobody_looks_at_gets_the_slow_tries_until_he_wants_it() {
    let (far, heard) = (far(Duration::ZERO).await, Heard::new());
    let long_off = looked_at(super::WANTED).await;
    let unseen = looked_at(Duration::ZERO).await;
    unseen.0.lock().await.focus = Some(json!({ "visible": false }));
    for events in [&long_off, &unseen] {
      let before = far.tries();
      assert!(tokio::time::timeout(Duration::from_millis(4500), far.reach(events, &heard)).await.is_err());
      assert_eq!(far.tries() - before, 1);
      events.0.lock().await.tries.lock().await.stand.clear();
      let waits = || async { tokio::time::timeout(Duration::from_millis(2500), events.pause_until_there(SLOWEST_RETRY, SLOWEST_RETRY, &mut heard.again(), here(), here)).await.is_err() };
      assert!(waits().await);
      let comes = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let mut inner = events.0.lock().await;
        inner.focus = Some(json!({ "visible": true }));
        inner.looks(false);
      };
      let (waited, ()) = tokio::join!(waits(), comes);
      assert!(!waited && events.0.lock().await.quick());
    }
    // One the hub refuses is not asked again for being looked at.
    let mut inner = Inner { refused: true, page: Some(tauri::ipc::Channel::new(|_| Ok(()))), ..Default::default() };
    inner.looks(false);
    assert!(inner.wanted.is_none());
  }

  #[tokio::test]
  async fn without_a_way_out_the_tries_wait_for_one() {
    let ip = |last: u8| Some(std::net::IpAddr::from([192, 0, 2, last]));
    let tailnet = Some(std::net::IpAddr::from([100, 64, 0, 1]));
    assert!(way_out(&[ip(1), None, None, None]) && way_out(&[tailnet, tailnet, ip(1), None]));
    assert!(!way_out(&[None; 4]) && !way_out(&[tailnet, tailnet, None, None]));
    let (events, heard) = (looked_at(Duration::ZERO).await, Heard::new());
    let pause = |now| {
      let events = &events;
      let mut again = heard.again();
      async move { tokio::time::timeout(Duration::from_millis(2500), events.pause_until_there(FIRST_RETRY, SLOWEST_RETRY, &mut again, [ip(1); 4], || now)).await }
    };
    assert_eq!(pause([ip(1); 4]).await, Ok(SLOWEST_RETRY));
    assert!(pause([tailnet, tailnet, None, None]).await.is_err());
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

  #[tokio::test]
  async fn a_line_ended_for_new_connections_is_said_to_be_over_as_one_that_ended_itself() {
    let events = Events::default();
    events.0.lock().await.outbox = Some(super::mpsc::unbounded_channel().0);
    let mut over = None;
    events.halt(|| over = Some(events.0.try_lock().is_ok_and(|inner| inner.outbox.is_none()))).await;
    assert_eq!(over, Some(true));
  }

  #[test]
  fn an_outage_is_told_once_and_only_when_it_took_more_than_three_tries_or_the_line_had_died_unheard() {
    let mut outage = Outage::default();
    for _ in 0..3 {
      outage.add(Some("connect timed out"));
    }
    assert_eq!(outage.over(None), None);
    for why in [None, Some("connect timed out"), Some("greeting timed out"), Some("greeting timed out"), Some("reset")] {
      outage.add(why);
    }
    outage.add(Some("connect failed: refused"));
    outage.count.tries.fetch_add(2, super::Relaxed);
    outage.count.ended("greeting timed out");
    assert_eq!(outage.over(Some(Duration::from_millis(240))).unwrap(), "8 tries in 0 s; 2 not reached, 3 reached but not greeted; there 240 ms after the first answer");
    assert_eq!(outage.over(None), None);
    outage.add(Some(super::DEAD));
    outage.add(Some("connect timed out"));
    assert_eq!(outage.over(None).unwrap(), "2 tries in 0 s; 1 not reached, 0 reached but not greeted; there before any answer; the line had died, a question told");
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
    (inner.hidden, inner.put_away) = (false, true);
    // iOS wakes the app at night: what its page said last is that he looks at it.
    assert_eq!(inner.focus()["visible"], false);
    assert!(!inner.seen());
    (inner.put_away, inner.away) = (false, true);
    assert!(!inner.reads(&alert));
    (inner.away, inner.page) = (false, None);
    assert!(!inner.reads(&alert));
  }

  #[test]
  fn what_the_page_says_with_its_focus_goes_on_as_it_is_also_once_the_page_is_gone() {
    let said = json!({ "channel_id": "123", "visible": true, "front": true, "waits": { "mentions": 2, "new": [1] }, "later": "x" });
    let mut inner = Inner { focus: Some(said.clone()), page: Some(tauri::ipc::Channel::new(|_| Ok(()))), ..Default::default() };
    assert_eq!(inner.focus(), said);
    let mut unseen = said;
    unseen["visible"] = json!(false);
    (inner.page, inner.hidden) = (None, true);
    assert_eq!(inner.focus(), unseen);
  }

  #[test]
  fn an_app_says_whether_it_shows_the_hubs_number_and_when_it_set_those_from_apple() {
    let mut shown = Shown::default();
    shown.add("a");
    let hello = |kept| shown.hello(kept)["d"].clone();
    assert_eq!(hello(Kept { badge: true, ..Default::default() }), json!({ "v": 1, "shown": ["a"], "badge": 1 }));
    assert_eq!(hello(Kept::default()), json!({ "v": 1, "shown": ["a"] }));
    let numbers = vec![[1_766_784_000_001, 1_766_784_000_500]];
    assert_eq!(hello(Kept { ids: vec!["b".into()], badge: true, numbers }), json!({ "v": 1, "shown": ["b", "a"], "badge": 1, "numbers": [[1_766_784_000_001_i64, 1_766_784_000_500_i64]] }));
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
  fn an_alert_counts_once_also_on_a_device_that_shows_none() {
    let mut shown = Shown::default();
    assert_eq!(shown.comes(Some("a"), true), (true, true));
    assert_eq!(shown.comes(Some("b"), false), (true, false));
    // Told again, also once they are on again.
    assert_eq!([shown.comes(Some("a"), true), shown.comes(Some("b"), false), shown.comes(Some("b"), true)], [(false, false); 3]);
    assert_eq!([shown.comes(None, true), shown.comes(None, false)], [(true, true), (true, false)]);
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
