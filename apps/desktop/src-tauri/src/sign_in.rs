// An AI maker's sign-in page for one of his computers ("Sign in on all computers"). The computer that wants the sign-in has
// no browser of its own, so the page opens here, and the maker sends its one answer, an address with a code in it, to this
// device: http://localhost:<port>/callback. The app hears that one request and gives the address to the page that asked,
// which passes it on to the computer. The app itself does nothing with the code.
//
//   sign_in_page({ url, computer })  opens `url` in the browser (on an iPhone or iPad in Safari's page inside the app)
//   sign_in_next({ url, computer })  after an address: sends the same tab on to the next computer's page
//   sign_in_stop()                   the page needs no answer any more (he pressed Cancel, or pasted the address himself)
//
// The first two answer once, with one of
//   { address }        the whole address the maker sent the browser to
//   { refused: true, address }  he said no at the maker's page, or the maker did; the computer that waits is told by the address
//   { taken: true }    another program listens at that address on this device; the page was opened all the same
//   { closed: true }   he closed Safari's page (iPhone and iPad; a computer's browser does not say it)
//   { ended }          "time" (ten minutes, or for sign_in_next the few seconds the tab waits), "stopped" or "replaced"
// or fail with NOT_HERE (the page of another hub than his own), NOT_IN_FRONT, NOT_A_SIGN_IN (an address the app does not
// open), NO_BROWSER or BUSY (sign_in_next while the answer before is still waited for).
//
// Whoever hears the answer could take the code, and whoever chooses `url` chooses whose computer gets the sign-in. So: only
// his own hub's page, only the makers in `MAKERS`, only on this device's loopback, only until that one answer. Nothing of an
// address goes into a log or an error.

use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::{json, Value};
use subtle::ConstantTimeEq;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch, Notify};
use tokio::task::JoinSet;
use tokio::time::{sleep, sleep_until, timeout, Instant};
use url::Url;

use crate::homes::Home;

pub const FEATURE: &str = "sign-in-page";

/// A maker's sign-in page, and the address on this device it answers to.
struct Maker {
  host: &'static str,
  path: &'static str,
  /// None: any port, which the program that signs in has chosen.
  answers: (&'static str, Option<u16>, &'static str),
}

const MAKERS: &[Maker] = &[
  Maker { host: "claude.ai", path: "/oauth/authorize", answers: ("localhost", Some(53692), "/callback") },
  Maker { host: "auth.openai.com", path: "/api/accounts/authorize", answers: ("127.0.0.1", None, "/auth/callback") },
];

/// For a test, in builds nobody is given (e2e.rs).
#[cfg(any(all(target_os = "ios", target_abi = "sim"), debug_assertions))]
const MADE_UP: &[Maker] = &[
  Maker { host: "maker.example", path: "/authorize", answers: ("127.0.0.1", None, "/auth/callback") },
  Maker { host: "other-maker.example", path: "/authorize", answers: ("localhost", None, "/callback") },
];
#[cfg(not(any(all(target_os = "ios", target_abi = "sim"), debug_assertions)))]
const MADE_UP: &[Maker] = &[];

/// The longest address that is opened.
const LONGEST: usize = 8 * 1024;
const MAX_HEAD: usize = 16 * 1024;
/// Requests that are heard at once: any page in his browser can knock here.
const MOST: usize = 16;

/// Where the answer comes, and what it must carry.
#[derive(Clone)]
struct Answers {
  host: &'static str,
  port: u16,
  path: &'static str,
  state: String,
}

struct Asked {
  url: Url,
  to: Answers,
}

/// The value of `name`, when it is there once.
fn one(url: &Url, name: &str) -> Option<String> {
  let mut all = url.query_pairs().filter(|(key, _)| key == name);
  let value = all.next()?.1.into_owned();
  all.next().is_none().then_some(value)
}

fn bare(url: &Url) -> bool {
  url.username().is_empty() && url.password().is_none() && url.fragment().is_none()
}

/// The sign-in `url` asks for, if it is one that the app opens.
fn asked<'a>(makers: impl IntoIterator<Item = &'a Maker>, url: &str) -> Option<Asked> {
  let url = Url::parse(url).ok().filter(|_| url.len() <= LONGEST)?;
  if url.scheme() != "https" || url.port().is_some() || !bare(&url) {
    return None;
  }
  let maker = makers.into_iter().find(|maker| url.host_str() == Some(maker.host) && url.path() == maker.path)?;
  let (host, port, path) = maker.answers;
  let to = Url::parse(&one(&url, "redirect_uri")?).ok()?;
  if to.scheme() != "http" || to.host_str() != Some(host) || to.path() != path || to.query().is_some() || !bare(&to) {
    return None;
  }
  let port = to.port().filter(|at| *at >= 1024 && port.is_none_or(|port| port == *at))?;
  let state = one(&url, "state").filter(|state| !state.is_empty())?;
  Some(Asked { to: Answers { host, port, path, state }, url })
}

#[derive(Clone, PartialEq)]
#[cfg_attr(test, derive(Debug))]
enum Came {
  Address(String),
  Refused(String),
  Taken,
  #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
  Closed,
  Ended(&'static str),
}

impl Came {
  fn said(self) -> Value {
    match self {
      Came::Address(address) => json!({ "address": address }),
      Came::Refused(address) => json!({ "refused": true, "address": address }),
      Came::Taken => json!({ "taken": true }),
      Came::Closed => json!({ "closed": true }),
      Came::Ended(why) => json!({ "ended": why }),
    }
  }
}

/// What a request here is: the maker's answer, or None for any other.
fn verdict(head: &[u8], to: &Answers) -> Option<Came> {
  let mut lines = std::str::from_utf8(head).ok()?.split("\r\n");
  let ask: Vec<_> = lines.next()?.split(' ').collect();
  let ["GET", target, "HTTP/1.1" | "HTTP/1.0"] = ask[..] else { return None };
  // A name of a web page's own that leads to this device is not this address.
  let here = format!("{}:{}", to.host, to.port);
  let mut hosts = lines.filter_map(|line| line.split_once(':')).filter(|(name, _)| name.eq_ignore_ascii_case("host"));
  if !hosts.next()?.1.trim().eq_ignore_ascii_case(&here) || hosts.next().is_some() {
    return None;
  }
  if target.split('?').next() != Some(to.path) {
    return None;
  }
  let address = format!("http://{here}{target}");
  let url = Url::parse(&address).ok()?;
  if !bool::from(one(&url, "state")?.as_bytes().ct_eq(to.state.as_bytes())) {
    return None;
  }
  if one(&url, "error").is_some() {
    return Some(Came::Refused(address));
  }
  one(&url, "code").filter(|code| !code.is_empty()).map(|_| Came::Address(address))
}

fn reply(status: &str, more: &str, body: &str) -> String {
  format!(
    "HTTP/1.1 {status}\r\n{more}content-type: text/html; charset=utf-8\r\ncontent-length: {}\r\ncache-control: no-store\r\nreferrer-policy: no-referrer\r\nx-content-type-options: nosniff\r\ncontent-security-policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'\r\nconnection: close\r\n\r\n{body}",
    body.len()
  )
}

/// A plain page with one line.
fn page(words: &str) -> String {
  let words = words.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
  reply("200 OK", "", &format!("<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><meta name=\"color-scheme\" content=\"light dark\"><title>Vocorum</title><p style=\"font:18px/1.5 system-ui,sans-serif;max-width:32em;margin:20vh auto 0;padding:0 24px;text-align:center;overflow-wrap:anywhere\">{words}</p></html>"))
}

fn approved(computer: &str) -> String {
  let name: String = computer.chars().map(|c| if c.is_control() { ' ' } else { c }).take(64).collect();
  match name.trim() {
    "" => page("Approved. Back to Vocorum."),
    name => page(&format!("Approved for {name}. Back to Vocorum.")),
  }
}

async fn write(mut to: TcpStream, answer: String) {
  let _ = timeout(Duration::from_secs(5), async {
    to.write_all(answer.as_bytes()).await?;
    to.shutdown().await
  })
  .await;
}

/// One request: the maker's answer with its connection, still unanswered. Any other gets a 404 here.
async fn hear(mut from: TcpStream, to: Answers, within: Duration) -> Option<(TcpStream, Came)> {
  let mut head = Vec::with_capacity(2048);
  let whole = timeout(within, async {
    let mut some = [0u8; 2048];
    loop {
      let n = from.read(&mut some).await.ok().filter(|n| *n > 0)?;
      head.extend_from_slice(&some[..n]);
      // The browser tries https first: without a word it soon tries http.
      if head[0] == 0x16 || head.len() > MAX_HEAD {
        return None;
      }
      if head.windows(4).any(|w| w == b"\r\n\r\n") {
        return Some(());
      }
    }
  });
  whole.await.ok()??;
  match verdict(&head, &to) {
    Some(came) => Some((from, came)),
    None => {
      write(from, reply("404 Not Found", "", "")).await;
      None
    }
  }
}

/// Whether a program answers there. On a Mac and Windows one that listens on every address of the device does not stop
/// another from listening on this one.
async fn answered(ip: IpAddr, port: u16) -> bool {
  let reached = timeout(Duration::from_millis(250), TcpStream::connect((ip, port))).await;
  // A connection from a port to itself is nobody's.
  reached.is_ok_and(|to| to.is_ok_and(|to| to.local_addr().ok() != to.peer_addr().ok()))
}

/// The listeners for this answer: `localhost` may lead to either loopback address. None: the port is not to be had.
async fn listen(to: &Answers) -> Option<Vec<TcpListener>> {
  let (four, six) = (IpAddr::from(Ipv4Addr::LOCALHOST), IpAddr::from(Ipv6Addr::LOCALHOST));
  let all = if to.host == "localhost" { vec![four, six] } else { vec![four] };
  for ip in &all {
    if answered(*ip, to.port).await {
      return None;
    }
  }
  let mut ears = Vec::new();
  for ip in all {
    match TcpListener::bind((ip, to.port)).await {
      Ok(ear) => ears.push(ear),
      // A device without IPv6.
      Err(error) if ip.is_ipv6() && error.kind() != std::io::ErrorKind::AddrInUse => {}
      Err(_) => return None,
    }
  }
  Some(ears)
}

async fn accept(ears: &[TcpListener]) -> std::io::Result<TcpStream> {
  if ears.is_empty() {
    return std::future::pending().await;
  }
  futures_util::future::select_all(ears.iter().map(|ear| Box::pin(ear.accept()))).await.0.map(|(from, _)| from)
}

enum Stage {
  /// The answer is waited for; what is sent here ends that.
  Waits(oneshot::Sender<Came>),
  /// The answer is there and the tab waits for the next page.
  Held(oneshot::Sender<Url>),
  Over(Came),
}

/// Closes the maker's page where the app shows it itself.
type Shut = Arc<dyn Fn() + Send + Sync>;

struct Now {
  id: u64,
  /// The page that asked: nobody else ends it or goes on with it.
  page: String,
  stage: Stage,
  shut: Shut,
}

struct Limits {
  whole: Duration,
  /// The browser's tab waits this long for the next computer's page.
  next: Duration,
  /// He reads the last line before Safari's page closes.
  reads: Duration,
  head: Duration,
}

const LIMITS: Limits = Limits { whole: Duration::from_secs(600), next: Duration::from_secs(5), reads: Duration::from_millis(1500), head: Duration::from_secs(5) };

type Answer = Result<Came, &'static str>;

/// What the page of a hub asked last, and what is answered to it.
struct Call {
  page: String,
  what: String,
  answer: watch::Receiver<Option<Answer>>,
}

/// The one sign-in of the app.
struct SignIn {
  now: Mutex<(u64, Option<Now>)>,
  /// Held by whoever listens: the next one begins once the port is free.
  ears: tokio::sync::Mutex<()>,
  last: Mutex<Option<Call>>,
  back: Notify,
  limits: Limits,
}

impl SignIn {
  fn new(limits: Limits) -> SignIn {
    SignIn { now: Default::default(), ears: Default::default(), last: Default::default(), back: Notify::new(), limits }
  }

  fn now(&self) -> MutexGuard<'_, (u64, Option<Now>)> {
    self.now.lock().unwrap_or_else(|e| e.into_inner())
  }

  /// A web view can break off a call that waits: the page loads anew, or he was in another app. Tauri takes that for a blocked
  /// channel and sends the call once more another way (its ipc-protocol.js), which is not `first_way`. That one begins nothing:
  /// it gets the first one's answer. Is its page gone, then so is what it waited for.
  /// `what` he may well ask for again himself ("Open again"): that call comes the first way, or nothing broke before it.
  async fn once<T, F: Future<Output = Answer>>(&self, page: &str, what: String, first_way: bool, may: impl Fn() -> Result<T, &'static str>, begins: impl FnOnce(T) -> F) -> Answer {
    // Before it is noted: one that may not would take the place of the call his own hub's page waits for.
    if first_way {
      may()?;
    }
    let again = |call: &mut Call| call.page == page && call.what == what;
    let sent = if first_way { None } else { self.last().take_if(again) };
    if let Some(mut call) = sent {
      return call.answer.wait_for(Option::is_some).await.ok().and_then(|answer| answer.clone()).unwrap_or(Ok(Came::Ended("stopped")));
    }
    let (tell, answer) = watch::channel(None);
    if first_way {
      *self.last() = Some(Call { page: page.into(), what: what.clone(), answer: answer.clone() });
    }
    let came = async { begins(may()?).await }.await;
    // The maker's answer, or the end of the time, may have come while the call was broken. The rest the page has heard, and he
    // may ask for it again.
    if !matches!(came, Ok(Came::Address(_) | Came::Refused(_) | Came::Ended(_))) {
      self.last().take_if(|call| call.answer.same_channel(&answer));
    }
    tell.send_replace(Some(came.clone()));
    came
  }

  fn last(&self) -> MutexGuard<'_, Option<Call>> {
    self.last.lock().unwrap_or_else(|e| e.into_inner())
  }

  /// Opens the page and waits for its answer. `open` and `shut` get this sign-in's number.
  async fn begin<F: Future<Output = Result<(), &'static str>>>(&'static self, page: &str, asked: Asked, computer: String, open: impl FnOnce(u64, Url) -> F, shut: impl Fn(u64) + Send + Sync + 'static) -> Result<Came, &'static str> {
    let (tell, mut stop) = oneshot::channel();
    let (id, shut) = {
      let mut now = self.now();
      now.0 += 1;
      let id = now.0;
      let shut: Shut = Arc::new(move || shut(id));
      if let Some(Now { stage: Stage::Waits(before), .. }) = now.1.replace(Now { id, page: page.into(), stage: Stage::Waits(tell), shut: shut.clone() }) {
        let _ = before.send(Came::Ended("replaced"));
      }
      (id, shut)
    };
    let turn = self.ears.lock().await;
    let ears = listen(&asked.to).await;
    if let Ok(ended) = stop.try_recv() {
      return Ok(self.over(id, ended, &shut));
    }
    if let Err(why) = open(id, asked.url).await {
      self.over(id, Came::Ended("stopped"), &shut);
      return Err(why);
    }
    // Before a taken port is said, which leaves the page open.
    if let Ok(ended) = stop.try_recv() {
      return Ok(self.over(id, ended, &shut));
    }
    let Some(ears) = ears else { return Ok(self.over(id, Came::Taken, &shut)) };
    Ok(self.wait(id, shut, asked.to, computer, ears, stop, turn).await)
  }

  /// The same tab goes on to this page.
  async fn next(&'static self, page: &str, asked: Asked, computer: String) -> Result<Came, &'static str> {
    let (tell, mut stop) = oneshot::channel();
    let (id, shut, tab) = {
      let mut now = self.now();
      let Some(now) = now.1.as_mut().filter(|now| now.page == page) else { return Ok(Came::Ended("stopped")) };
      match &now.stage {
        Stage::Waits(_) => return Err("BUSY"),
        // The tab has said its last line.
        Stage::Held(tab) if tab.is_closed() => return Ok(Came::Ended("time")),
        // Another program had the tab, or it has said its last line.
        Stage::Over(Came::Taken | Came::Refused(_)) => return Ok(Came::Ended("stopped")),
        Stage::Over(came) => return Ok(came.clone()),
        Stage::Held(_) => {}
      }
      let Stage::Held(tab) = std::mem::replace(&mut now.stage, Stage::Waits(tell)) else { unreachable!() };
      (now.id, now.shut.clone(), tab)
    };
    let turn = self.ears.lock().await;
    let ears = listen(&asked.to).await;
    // The tab says its last line then, and closes.
    if let Ok(ended) = stop.try_recv() {
      return Ok(ended);
    }
    if tab.send(asked.url).is_err() {
      return Ok(self.over(id, Came::Ended("time"), &shut));
    }
    let Some(ears) = ears else { return Ok(self.over(id, Came::Taken, &shut)) };
    Ok(self.wait(id, shut, asked.to, computer, ears, stop, turn).await)
  }

  async fn wait(&'static self, id: u64, shut: Shut, to: Answers, computer: String, mut ears: Vec<TcpListener>, mut stop: oneshot::Receiver<Came>, turn: tokio::sync::MutexGuard<'static, ()>) -> Came {
    let end = Instant::now() + self.limits.whole;
    let mut heard = JoinSet::new();
    let (tab, came) = loop {
      tokio::select! {
        ended = &mut stop => break (None, ended.unwrap_or(Came::Ended("stopped"))),
        _ = sleep_until(end) => break (None, Came::Ended("time")),
        Some(done) = heard.join_next() => if let Ok(Some((tab, came))) = done { break (Some(tab), came) },
        from = accept(&ears) => match from {
          Ok(from) => if heard.len() < MOST { heard.spawn(hear(from, to.clone(), self.limits.head)); },
          Err(_) => ears.clear(),
        },
        // iOS takes an app's listeners away while he is in another app, for the maker's code perhaps.
        _ = self.back.notified() => {
          ears.clear();
          ears = listen(&to).await.unwrap_or_default();
        }
        _ = sleep(Duration::from_millis(500)), if ears.is_empty() => ears = listen(&to).await.unwrap_or_default(),
      }
    };
    drop((ears, heard, turn));
    let Some(tab) = tab else { return self.over(id, came, &shut) };
    if matches!(came, Came::Refused(_)) {
      write(tab, page("Not approved. Back to Vocorum.")).await;
      return self.over(id, came, &shut);
    }
    let (tell, next) = oneshot::channel();
    let held = match self.now().1.as_mut().filter(|now| now.id == id && matches!(now.stage, Stage::Waits(_))) {
      Some(now) => {
        now.stage = Stage::Held(tell);
        true
      }
      None => false,
    };
    // Ended in the same moment: the page that asked hears that, and the code goes nowhere.
    if !held {
      write(tab, page("This sign-in is over. Back to Vocorum.")).await;
      return self.over(id, stop.try_recv().unwrap_or(Came::Ended("stopped")), &shut);
    }
    tauri::async_runtime::spawn(async move {
      match timeout(self.limits.next, next).await {
        Ok(Ok(url)) => write(tab, reply("302 Found", &format!("location: {url}\r\n"), "")).await,
        _ => {
          write(tab, approved(&computer)).await;
          sleep(self.limits.reads).await;
          shut();
        }
      }
    });
    came
  }

  /// Said by whoever waited, who also closes the maker's page. Nobody else does while one is waited for: the page may still be
  /// coming up, and iOS does not close it then.
  fn over(&'static self, id: u64, came: Came, shut: &Shut) -> Came {
    if let Some(now) = self.now().1.as_mut().filter(|now| now.id == id) {
      now.stage = Stage::Over(came.clone());
    }
    match came {
      Came::Ended(_) => shut(),
      Came::Refused(_) => {
        let shut = shut.clone();
        tauri::async_runtime::spawn(async move {
          sleep(self.limits.reads).await;
          shut();
        });
      }
      _ => {}
    }
    came
  }

  /// The page that asked needs no answer any more, or is gone.
  fn stop(&self, page: &str) {
    let Some(now) = self.now().1.take_if(|now| now.page == page) else { return };
    match now.stage {
      Stage::Waits(tell) => drop(tell.send(Came::Ended("stopped"))),
      // The tab says its last line at once, and then it closes.
      Stage::Held(_) => {}
      Stage::Over(_) => (now.shut)(),
    }
  }

  /// He closed Safari's page.
  #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
  fn closed(&self, id: u64) {
    if let Some(now) = self.now().1.as_mut().filter(|now| now.id == id) {
      if let Stage::Waits(tell) = std::mem::replace(&mut now.stage, Stage::Over(Came::Closed)) {
        let _ = tell.send(Came::Closed);
      }
    }
  }
}

static SIGN_IN: LazyLock<SignIn> = LazyLock::new(|| SignIn::new(LIMITS));

/// The page of this hub reloads, is lost or closes, or he left the hub.
pub fn gone(home: &Home) {
  SIGN_IN.stop(&home.label);
}

/// He is back in the app.
#[cfg(mobile)]
pub fn back() {
  SIGN_IN.back.notify_waiters();
}

/// A friend's hub could name its own computer here, and his approval would give it his account.
fn may(own: bool, front: bool) -> Result<(), &'static str> {
  if !own {
    return Err("NOT_HERE");
  }
  if front { Ok(()) } else { Err("NOT_IN_FRONT") }
}

fn from_page(home: &Home, url: &str) -> Result<Asked, &'static str> {
  may(home.is_own(), home.is_front())?;
  let found = asked(MAKERS.iter().chain(MADE_UP), url).ok_or("NOT_A_SIGN_IN")?;
  #[cfg(all(target_os = "ios", target_abi = "sim"))]
  let found = Asked { url: crate::e2e::maker(found.url), ..found };
  Ok(found)
}

/// The one way in for a page: nothing begins before `from_page` has said yes. A call sent once more begins nothing and is not
/// asked that again, as another hub may be in front by then; it is known by its page, so none hears another's answer.
async fn asks<F: Future<Output = Answer>>(home: &Home, request: &tauri::ipc::Request<'_>, what: &str, url: &str, begins: impl FnOnce(Asked) -> F) -> Result<Value, String> {
  // Tauri's own header, which only its first way has.
  let first_way = request.headers().contains_key("Tauri-Callback");
  Ok(SIGN_IN.once(&home.label, format!("{what} {url}"), first_way, || from_page(home, url), begins).await?.said())
}

#[tauri::command]
pub async fn sign_in_page(home: Home, request: tauri::ipc::Request<'_>, url: String, computer: String) -> Result<Value, String> {
  let (opens, shuts) = (home.app.clone(), home.app.clone());
  asks(&home, &request, "page", &url, |asked| SIGN_IN.begin(&home.label, asked, computer, |id, url| open(opens, id, url), move |id| shut(&shuts, id))).await
}

#[tauri::command]
pub async fn sign_in_next(home: Home, request: tauri::ipc::Request<'_>, url: String, computer: String) -> Result<Value, String> {
  asks(&home, &request, "next", &url, |asked| SIGN_IN.next(&home.label, asked, computer)).await
}

#[tauri::command]
pub fn sign_in_stop(home: Home) {
  SIGN_IN.last().take_if(|call| call.page == home.label);
  gone(&home);
}

#[cfg(not(target_os = "ios"))]
async fn open(app: tauri::AppHandle, _id: u64, url: Url) -> Result<(), &'static str> {
  #[cfg(all(any(target_os = "macos", windows), debug_assertions))]
  if crate::e2e::opened(url.as_str()) {
    return Ok(());
  }
  let opened = tokio::task::spawn_blocking(move || crate::outside::open_now(&app, url.as_str()).is_ok()).await;
  if opened.unwrap_or(false) { Ok(()) } else { Err("NO_BROWSER") }
}

#[cfg(not(target_os = "ios"))]
fn shut(_app: &tauri::AppHandle, _id: u64) {}

// SignIn.swift.
#[cfg(target_os = "ios")]
async fn open(app: tauri::AppHandle, id: u64, url: Url) -> Result<(), &'static str> {
  crate::photos::call::<Value>(&app, "signInOpen", json!({ "id": id, "url": url.as_str() })).await.map_err(|_| "NO_BROWSER")?;
  tauri::async_runtime::spawn(async move {
    let how = crate::photos::call::<Value>(&app, "signInClosed", json!({ "id": id })).await;
    if how.is_ok_and(|how| how["byHim"] == true) {
      SIGN_IN.closed(id);
    }
  });
  Ok(())
}

#[cfg(target_os = "ios")]
fn shut(app: &tauri::AppHandle, id: u64) {
  let app = app.clone();
  tauri::async_runtime::spawn(async move {
    let _ = crate::photos::call::<Value>(&app, "signInShut", json!({ "id": id })).await;
  });
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::atomic::{AtomicUsize, Ordering};

  const STATE: &str = "a-made-up-state";

  fn quick() -> &'static SignIn {
    let ms = Duration::from_millis;
    Box::leak(Box::new(SignIn::new(Limits { whole: ms(20_000), next: ms(2_000), reads: ms(1), head: ms(400) })))
  }

  /// A maker's page that answers to `host` at a port nobody has. Below those a system gives out by itself: a test beside this
  /// one would get it before the app listens there.
  fn page_for(host: &str) -> (Asked, u16) {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let first = 20_000 + std::process::id() as usize % 100 * 100;
    let port = std::iter::repeat_with(|| (first + NEXT.fetch_add(1, Ordering::SeqCst) % 100) as u16).find(|port| std::net::TcpListener::bind(("127.0.0.1", *port)).is_ok()).unwrap();
    (at(host, port), port)
  }

  fn at(host: &str, port: u16) -> Asked {
    let (maker, path) = if host == "localhost" { ("other-maker", "callback") } else { ("maker", "auth/callback") };
    asked(MADE_UP_HERE, &format!("https://{maker}.example/authorize?redirect_uri=http%3A%2F%2F{host}%3A{port}%2F{}&state={STATE}", path.replace('/', "%2F"))).expect("a sign-in")
  }

  // The tests run in a release build too, where the app itself has none.
  const MADE_UP_HERE: &[Maker] = &[
    Maker { host: "maker.example", path: "/authorize", answers: ("127.0.0.1", None, "/auth/callback") },
    Maker { host: "other-maker.example", path: "/authorize", answers: ("localhost", None, "/callback") },
  ];

  type Task = tokio::task::JoinHandle<Result<Came, &'static str>>;

  /// A sign-in that is waited for, and how often its page was closed by the app.
  async fn begun(sign: &'static SignIn, page: &'static str, asked: Asked) -> (Task, Arc<AtomicUsize>) {
    let shuts = Arc::new(AtomicUsize::new(0));
    let (opened, told) = oneshot::channel();
    let count = shuts.clone();
    let task = tokio::spawn(sign.begin(page, asked, "garden-pc".into(), |_, _| async { opened.send(()).map_err(|_| "") }, move |_| {
      count.fetch_add(1, Ordering::SeqCst);
    }));
    told.await.unwrap();
    (task, shuts)
  }

  async fn ask(host: &str, port: u16, line: &str) -> String {
    send("127.0.0.1", port, &format!("{line} HTTP/1.1\r\nHost: {host}:{port}\r\n\r\n")).await
  }

  async fn send(ip: &str, port: u16, words: &str) -> String {
    let mut to = TcpStream::connect((ip, port)).await.unwrap();
    to.write_all(words.as_bytes()).await.unwrap();
    let mut said = Vec::new();
    let _ = timeout(Duration::from_secs(10), to.read_to_end(&mut said)).await.expect("it was left standing");
    String::from_utf8(said).unwrap()
  }

  async fn nobody(port: u16) -> bool {
    TcpStream::connect(("127.0.0.1", port)).await.is_err()
  }

  #[test]
  fn only_a_makers_own_page_is_opened_and_only_for_its_own_answer() {
    let claude = |to: &str| format!("https://claude.ai/oauth/authorize?code=true&redirect_uri={to}&state=abc");
    let open = |url: &str| asked(MAKERS, url).map(|a| (a.to.host, a.to.port, a.to.path, a.to.state));
    assert_eq!(open(&claude("http%3A%2F%2Flocalhost%3A53692%2Fcallback")), Some(("localhost", 53692, "/callback", "abc".into())));
    let chatgpt = |to: &str| format!("https://auth.openai.com/api/accounts/authorize?redirect_uri={to}&state=abc");
    assert_eq!(open(&chatgpt("http%3A%2F%2F127.0.0.1%3A41234%2Fauth%2Fcallback")), Some(("127.0.0.1", 41234, "/auth/callback", "abc".into())));
    let good = "http%3A%2F%2Flocalhost%3A53692%2Fcallback";
    for bad in [
      // Another address than a maker's.
      claude(good).replace("https:", "http:"),
      claude(good).replace("claude.ai", "claude.ai.example.com"),
      claude(good).replace("claude.ai", "example.com"),
      claude(good).replace("claude.ai", "claude.ai:8443"),
      claude(good).replace("claude.ai", "claude.ai@example.com"),
      claude(good).replace("claude.ai", "sam@claude.ai"),
      claude(good).replace("/oauth/authorize", "/oauth/authorize/../../new"),
      claude(good).replace("/oauth/authorize", "/new"),
      "vocorum://claude.ai/oauth/authorize".into(),
      // An answer that would go elsewhere.
      claude("http%3A%2F%2Fexample.com%3A53692%2Fcallback"),
      claude("http%3A%2F%2F0.0.0.0%3A53692%2Fcallback"),
      claude("http%3A%2F%2F127.0.0.1%3A53692%2Fcallback"),
      claude("https%3A%2F%2Flocalhost%3A53692%2Fcallback"),
      claude("http%3A%2F%2Flocalhost%3A53693%2Fcallback"),
      claude("http%3A%2F%2Flocalhost%3A53692%2Fauth%2Fcallback"),
      claude("http%3A%2F%2Flocalhost%3A53692%2Fcallback%3Fa%3D1"),
      claude("http%3A%2F%2Fsam%40localhost%3A53692%2Fcallback"),
      claude("http%3A%2F%2Flocalhost%2Fcallback"),
      chatgpt("http%3A%2F%2F127.0.0.1%3A1023%2Fauth%2Fcallback"),
      chatgpt("http%3A%2F%2F127.0.0.1%3A80%2Fauth%2Fcallback"),
      // Not said, or said twice.
      claude(good).replace("&state=abc", ""),
      claude(good).replace("&state=abc", "&state="),
      claude(good) + "&state=def",
      claude(good) + "&redirect_uri=http%3A%2F%2Fexample.com",
      claude(good) + &"a".repeat(LONGEST),
    ] {
      assert_eq!(open(&bad), None, "{}", &bad[..bad.len().min(200)]);
    }
  }

  #[test]
  fn only_the_page_of_his_own_hub_in_front_may_ask() {
    assert_eq!(may(true, true), Ok(()));
    assert_eq!(may(true, false), Err("NOT_IN_FRONT"));
    assert_eq!((may(false, true), may(false, false)), (Err("NOT_HERE"), Err("NOT_HERE")));
    // Each way in goes by the one that asks that before anything begins.
    let (code, _) = include_str!("sign_in.rs").split_once("\nmod tests {").unwrap();
    let body = |name: &str| code.split_once(&format!("async fn {name}")).unwrap().1.split_once("{\n").unwrap().1.split_once("\n}\n").unwrap().0;
    assert!(body("asks<").contains(", || from_page(home, url), begins)"));
    for (name, begins) in [("sign_in_page(", "SIGN_IN.begin("), ("sign_in_next(", "SIGN_IN.next(")] {
      let (before, _) = body(name).split_once(begins).unwrap();
      assert!(before.lines().last().unwrap().starts_with("  asks(&home, &request, ") && before.ends_with("|asked| "), "{name}");
      assert_eq!(code.matches(begins).count(), 1, "{name}");
    }
    assert_eq!((code.matches("begins(").count(), code.matches("SIGN_IN.once(").count()), (1, 1));
  }

  /// Which hub is his own is the place it was given here when it was added. No answer of a hub and no word of a page has a
  /// say in it, and one that was added beside his own stays that when his own is left.
  #[test]
  fn whose_hub_it_is_is_the_devices_own_knowledge() {
    let (homes, hubs) = (include_str!("homes.rs"), include_str!("hubs.rs"));
    assert!(homes.contains("pub fn is_own(&self) -> bool {\n    self.label == MAIN\n  }"));
    let made = |code: &'static str| code.split("Home::new(").skip(1).map(|rest| rest.split_once(", ").unwrap().1).collect::<Vec<_>>();
    assert!(matches!(made(homes)[..], [one] if one.starts_with("MAIN, ")));
    assert!(made(hubs).len() == 2 && made(hubs).iter().all(|one| one.starts_with("&format!(\"hub-{")));
  }

  #[test]
  fn nothing_is_written_down() {
    let (code, _) = include_str!("sign_in.rs").split_once("\nmod tests {").unwrap();
    for word in ["println!", "print!", "dbg!", "panic!", "reports::", "log::", ".expect(", ".unwrap()"] {
      assert!(!code.contains(word), "{word}");
    }
  }

  #[tokio::test]
  async fn the_one_answer_goes_to_the_page_whole_and_then_nobody_listens() {
    let sign = quick();
    let (asked, port) = page_for("127.0.0.1");
    let (task, shuts) = begun(sign, "main", asked).await;
    let answer = format!("/auth/callback?code=x%2Fy&state={STATE}&client_id=z");
    let tab = tokio::spawn(async move { ask("127.0.0.1", port, &format!("GET {answer}")).await });
    assert_eq!(task.await.unwrap(), Ok(Came::Address(format!("http://127.0.0.1:{port}/auth/callback?code=x%2Fy&state={STATE}&client_id=z"))));
    assert!(nobody(port).await, "a second answer was heard");
    assert_eq!(shuts.load(Ordering::SeqCst), 0);
    // No next one: the tab says its last line, with nothing from outside in it.
    sign.stop("main");
    let said = tab.await.unwrap();
    assert!(said.starts_with("HTTP/1.1 200 OK\r\n") && said.contains(">Approved for garden-pc. Back to Vocorum.</p>"), "{said}");
    assert!(!said.contains("http") && !said.contains("x%2Fy") && !said.contains(STATE), "{said}");
  }

  #[tokio::test]
  async fn anything_else_gets_a_404_and_the_answer_is_still_waited_for() {
    let sign = quick();
    let (asked, port) = page_for("127.0.0.1");
    let (task, _) = begun(sign, "main", asked).await;
    let good = format!("/auth/callback?code=x&state={STATE}");
    for line in [
      "GET /".to_string(),
      "GET /favicon.ico".into(),
      "GET /auth/callback".into(),
      "GET /auth/callback?code=x".into(),
      "GET /auth/callback?code=x&state=".into(),
      "GET /auth/callback?code=x&state=another".into(),
      format!("GET /auth/callback?state={STATE}"),
      format!("GET /auth/callback?code=&state={STATE}"),
      format!("GET {good}&state={STATE}"),
      format!("GET {good}x"),
      format!("GET /callback?code=x&state={STATE}"),
      format!("GET /auth/callback/?code=x&state={STATE}"),
      format!("GET /auth/../auth/callback?code=x&state={STATE}"),
      format!("GET http://127.0.0.1:{port}{good}"),
      format!("POST {good}"),
      format!("HEAD {good}"),
    ] {
      let said = ask("127.0.0.1", port, &line).await;
      assert!(said.starts_with("HTTP/1.1 404 "), "{line}: {said}");
    }
    // A name that leads here, as a web page can have it, and one that is not said.
    for host in [format!("Host: rebound.example:{port}\r\n"), "Host: 127.0.0.1\r\n".into(), format!("Host: 127.0.0.1:{port}\r\nHost: rebound.example\r\n"), String::new()] {
      assert!(send("127.0.0.1", port, &format!("GET {good} HTTP/1.1\r\n{host}\r\n")).await.starts_with("HTTP/1.1 404 "), "{host}");
    }
    assert!(!task.is_finished());
    sign.stop("main");
    assert_eq!(task.await.unwrap(), Ok(Came::Ended("stopped")));
  }

  #[tokio::test]
  async fn one_that_says_nothing_or_too_much_or_tries_https_keeps_nobody_waiting() {
    let sign = quick();
    let (asked, port) = page_for("127.0.0.1");
    let (task, _) = begun(sign, "main", asked).await;
    let mut silent = Vec::new();
    for _ in 0..MOST {
      silent.push(TcpStream::connect(("127.0.0.1", port)).await.unwrap());
    }
    assert_eq!(send("127.0.0.1", port, "\u{16}\u{3}\u{1}").await, "");
    // They are let go after a moment, and the answer is heard.
    let mut byte = [0; 1];
    for one in &mut silent {
      assert_eq!(timeout(Duration::from_secs(5), one.read(&mut byte)).await.expect("it was kept").unwrap_or(0), 0);
    }
    let mut much = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let _ = much.write_all(&vec![b'a'; MAX_HEAD * 2]).await;
    assert_eq!(timeout(Duration::from_secs(5), much.read(&mut byte)).await.expect("it was kept").unwrap_or(0), 0);
    let tab = tokio::spawn(async move { ask("127.0.0.1", port, &format!("GET /auth/callback?code=x&state={STATE}")).await });
    assert!(matches!(task.await.unwrap(), Ok(Came::Address(_))));
    tab.abort();
  }

  #[tokio::test]
  async fn a_no_at_the_makers_page_is_no_address() {
    let sign = quick();
    let (asked, port) = page_for("127.0.0.1");
    let (task, shuts) = begun(sign, "main", asked).await;
    let said = ask("127.0.0.1", port, &format!("GET /auth/callback?error=access_denied&state={STATE}")).await;
    assert!(said.contains(">Not approved. Back to Vocorum.</p>"), "{said}");
    assert_eq!(task.await.unwrap(), Ok(Came::Refused(format!("http://127.0.0.1:{port}/auth/callback?error=access_denied&state={STATE}"))));
    assert_eq!(sign.next("main", at("127.0.0.1", port), "shed-pc".into()).await, Ok(Came::Ended("stopped")));
    sleep(Duration::from_millis(200)).await;
    assert_eq!(shuts.load(Ordering::SeqCst), 1);
  }

  #[tokio::test]
  async fn the_same_tab_goes_on_to_the_next_computer_also_at_the_same_port() {
    let sign = quick();
    let (first, port) = page_for("localhost");
    let (task, shuts) = begun(sign, "main", first).await;
    let answer = format!("GET /callback?code=x&state={STATE}");
    let ask_first = answer.clone();
    let tab = tokio::spawn(async move { ask("localhost", port, &ask_first).await });
    assert!(matches!(task.await.unwrap(), Ok(Came::Address(_))));
    // The page of another hub does not get into it.
    assert_eq!(sign.next("hub-1", at("localhost", port), "shed-pc".into()).await, Ok(Came::Ended("stopped")));
    let task = tokio::spawn(sign.next("main", at("localhost", port), "shed-pc".into()));
    let said = tab.await.unwrap();
    assert!(said.starts_with("HTTP/1.1 302 Found\r\nlocation: https://other-maker.example/authorize?") && !said.contains("Approved"), "{said}");
    assert_eq!(shuts.load(Ordering::SeqCst), 0);
    // It listened before the tab was sent on.
    assert_eq!(sign.next("main", at("localhost", port), "attic-pc".into()).await, Err("BUSY"));
    let tab = tokio::spawn(async move { ask("localhost", port, &answer).await });
    assert!(matches!(task.await.unwrap(), Ok(Came::Address(_))));
    assert!(tab.await.unwrap().contains("Approved for shed-pc."));
    sleep(Duration::from_millis(200)).await;
    assert_eq!(shuts.load(Ordering::SeqCst), 1);
    assert_eq!(sign.next("main", at("localhost", port), "attic-pc".into()).await, Ok(Came::Ended("time")));
  }

  /// Else his network could knock, and Windows' firewall would ask him whether it may.
  #[tokio::test]
  async fn it_listens_on_this_device_alone() {
    for host in ["localhost", "127.0.0.1"] {
      let ears = listen(&page_for(host).0.to).await.unwrap();
      assert!(!ears.is_empty() && ears.iter().all(|ear| ear.local_addr().unwrap().ip().is_loopback()), "{host}");
    }
  }

  #[tokio::test]
  async fn localhost_is_heard_at_both_of_its_addresses() {
    if TcpListener::bind((Ipv6Addr::LOCALHOST, 0)).await.is_err() {
      return;
    }
    let sign = quick();
    let (asked, port) = page_for("localhost");
    let (task, _) = begun(sign, "main", asked).await;
    let tab = tokio::spawn(async move { send("::1", port, &format!("GET /callback?code=x&state={STATE} HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n")).await });
    assert!(matches!(task.await.unwrap(), Ok(Came::Address(_))));
    tab.abort();
  }

  #[tokio::test]
  async fn it_ends_when_he_stops_it_or_the_page_is_gone_and_not_for_another_page() {
    let sign = quick();
    let (asked, port) = page_for("127.0.0.1");
    let (task, shuts) = begun(sign, "main", asked).await;
    sign.stop("hub-1");
    sleep(Duration::from_millis(100)).await;
    assert!(!task.is_finished() && !nobody(port).await);
    sign.stop("main");
    assert_eq!(task.await.unwrap(), Ok(Came::Ended("stopped")));
    assert!(nobody(port).await);
    assert_eq!(shuts.load(Ordering::SeqCst), 1);
  }

  /// iOS does not close a page that it is still bringing up: it would stand there with nobody listening.
  #[tokio::test]
  async fn one_stopped_while_its_page_comes_up_is_closed_once_it_is_there() {
    for taken in [false, true] {
      let sign = quick();
      let (asked, port) = page_for("127.0.0.1");
      let _other = if taken { Some(TcpListener::bind(("127.0.0.1", port)).await.unwrap()) } else { None };
      let (there, closed) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
      let (up, comes) = oneshot::channel::<()>();
      let (opened, seen, count) = (there.clone(), there.clone(), closed.clone());
      let open = move |_, _| async move {
        let _ = comes.await;
        opened.store(1, Ordering::SeqCst);
        Ok(())
      };
      let task = tokio::spawn(sign.begin("main", asked, "garden-pc".into(), open, move |_| {
        count.fetch_add(seen.load(Ordering::SeqCst), Ordering::SeqCst);
      }));
      sleep(Duration::from_millis(700)).await;
      sign.stop("main");
      up.send(()).unwrap();
      assert_eq!(task.await.unwrap(), Ok(Came::Ended("stopped")), "taken: {taken}");
      assert_eq!(closed.load(Ordering::SeqCst), 1, "taken: {taken}");
    }
  }

  #[tokio::test]
  async fn one_stopped_before_the_tab_goes_on_leaves_no_page_also_at_a_taken_port() {
    let sign = quick();
    let (first, port) = page_for("127.0.0.1");
    let (task, shuts) = begun(sign, "main", first).await;
    let tab = tokio::spawn(async move { ask("127.0.0.1", port, &format!("GET /auth/callback?code=x&state={STATE}")).await });
    assert!(matches!(task.await.unwrap(), Ok(Came::Address(_))));
    let _other = TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    let turn = sign.ears.lock().await;
    let task = tokio::spawn(sign.next("main", at("127.0.0.1", port), "shed-pc".into()));
    sleep(Duration::from_millis(100)).await;
    sign.stop("main");
    drop(turn);
    assert_eq!(task.await.unwrap(), Ok(Came::Ended("stopped")));
    assert!(tab.await.unwrap().contains("Approved for garden-pc."));
    sleep(Duration::from_millis(200)).await;
    assert_eq!(shuts.load(Ordering::SeqCst), 1);
  }

  /// A call that is made, how often one began, and what ends it.
  fn made(sign: &'static SignIn, page: &'static str, what: &str, first_way: bool, began: &Arc<AtomicUsize>) -> (Task, oneshot::Sender<Answer>) {
    let ((tell, told), began, what) = (oneshot::channel(), began.clone(), what.to_string());
    let task = tokio::spawn(sign.once(page, what, first_way, || Ok(()), move |()| async move {
      began.fetch_add(1, Ordering::SeqCst);
      told.await.unwrap()
    }));
    (task, tell)
  }

  #[tokio::test]
  async fn a_call_sent_once_more_begins_nothing_and_gets_the_same_answer() {
    let address = || Ok(Came::Address("http://127.0.0.1/".into()));
    // After ten minutes in another app the page has not heard of that either.
    for late in [Ok(Came::Address("http://127.0.0.1/".into())), Ok(Came::Refused("http://127.0.0.1/".into())), Ok(Came::Ended("time"))] {
      let (sign, began) = (quick(), Arc::new(AtomicUsize::new(0)));
      let (one, tell) = made(sign, "main", "page a", true, &began);
      tell.send(late.clone()).unwrap();
      assert_eq!(one.await.unwrap(), late);
      let again = timeout(Duration::from_secs(2), made(sign, "main", "page a", false, &began).0).await;
      assert_eq!((again.ok().map(|again| again.unwrap()), began.load(Ordering::SeqCst)), (Some(late), 1));
    }
    for late in [false, true] {
      let (sign, began) = (quick(), Arc::new(AtomicUsize::new(0)));
      let (one, tell) = made(sign, "main", "page a", true, &began);
      sleep(Duration::from_millis(50)).await;
      if late {
        tell.send(address()).unwrap();
        assert_eq!(one.await.unwrap(), address());
        assert_eq!(made(sign, "main", "page a", false, &began).0.await.unwrap(), address());
      } else {
        let (again, _) = made(sign, "main", "page a", false, &began);
        sleep(Duration::from_millis(50)).await;
        assert!(!again.is_finished());
        tell.send(address()).unwrap();
        assert_eq!((one.await.unwrap(), again.await.unwrap()), (address(), address()));
      }
      assert_eq!(began.load(Ordering::SeqCst), 1, "late: {late}");
      // Tauri sends a call again only once: this one he asked for.
      let _again = made(sign, "main", "page a", false, &began);
      sleep(Duration::from_millis(50)).await;
      assert_eq!(began.load(Ordering::SeqCst), 2, "late: {late}");
    }
  }

  #[tokio::test]
  async fn a_page_that_may_not_ask_takes_no_answer_from_the_one_that_waits() {
    let (sign, began) = (quick(), Arc::new(AtomicUsize::new(0)));
    let address = || Ok(Came::Address("http://127.0.0.1/".into()));
    let (one, tell) = made(sign, "main", "page a", true, &began);
    sleep(Duration::from_millis(50)).await;
    for (page, why) in [("hub-1", "NOT_HERE"), ("main", "NOT_IN_FRONT")] {
      let refused = sign.once(page, "page b".into(), true, || Err::<(), _>(why), |()| async { unreachable!() }).await;
      assert_eq!(refused, Err(why));
    }
    let (again, _) = made(sign, "main", "page a", false, &began);
    sleep(Duration::from_millis(50)).await;
    assert_eq!((again.is_finished(), began.load(Ordering::SeqCst)), (false, 1));
    tell.send(address()).unwrap();
    assert_eq!((one.await.unwrap(), again.await.unwrap()), (address(), address()));
  }

  #[tokio::test]
  async fn what_he_asks_for_again_himself_begins() {
    let (sign, began) = (quick(), Arc::new(AtomicUsize::new(0)));
    let mut open = Vec::new();
    for (count, (page, what, first_way)) in [
      // Where the first way is not there at all every call comes the other.
      ("main", "page a", false),
      ("main", "page a", false),
      ("main", "page a", true),
      // "Open again".
      ("main", "page a", true),
      ("main", "page b", false),
      ("main", "next a", false),
      ("hub-1", "page a", false),
    ].into_iter().enumerate() {
      open.push(made(sign, page, what, first_way, &began));
      sleep(Duration::from_millis(50)).await;
      assert_eq!(began.load(Ordering::SeqCst), count + 1, "{page} {what} {first_way}");
    }
    // The page has heard how this one ended.
    for came in [Ok(Came::Closed), Ok(Came::Taken), Err("NO_BROWSER")] {
      let before = began.load(Ordering::SeqCst);
      let (one, tell) = made(sign, "main", "page c", true, &began);
      tell.send(came).unwrap_or_default();
      let _ = one.await.unwrap();
      open.push(made(sign, "main", "page c", false, &began));
      sleep(Duration::from_millis(50)).await;
      assert_eq!(began.load(Ordering::SeqCst), before + 2);
    }
  }

  #[tokio::test]
  async fn it_ends_after_its_time() {
    let ms = Duration::from_millis;
    let sign: &'static SignIn = Box::leak(Box::new(SignIn::new(Limits { whole: ms(300), next: ms(100), reads: ms(1), head: ms(100) })));
    let (asked, port) = page_for("127.0.0.1");
    let (task, shuts) = begun(sign, "main", asked).await;
    assert_eq!(task.await.unwrap(), Ok(Came::Ended("time")));
    assert!(nobody(port).await);
    assert_eq!(shuts.load(Ordering::SeqCst), 1);
    assert_eq!((LIMITS.whole.as_secs(), LIMITS.next.as_secs()), (600, 5));
  }

  #[tokio::test]
  async fn a_second_one_takes_the_place_of_the_first_at_the_same_port() {
    let sign = quick();
    let (first, port) = page_for("localhost");
    let (one, shuts) = begun(sign, "main", first).await;
    let (two, _) = begun(sign, "main", at("localhost", port)).await;
    assert_eq!(one.await.unwrap(), Ok(Came::Ended("replaced")));
    // The second may end before it opens anything: then nobody else closes the first one's page.
    assert_eq!(shuts.load(Ordering::SeqCst), 1);
    let tab = tokio::spawn(async move { ask("localhost", port, &format!("GET /callback?code=x&state={STATE}")).await });
    assert!(matches!(two.await.unwrap(), Ok(Came::Address(_))));
    tab.abort();
  }

  #[tokio::test]
  async fn a_port_another_program_has_is_said_and_the_page_opened() {
    // One that listens on every address of the device, too; Windows' firewall asks about that one.
    for there in ["127.0.0.1:0", "0.0.0.0:0"].into_iter().take(if cfg!(windows) { 1 } else { 2 }) {
      let other = TcpListener::bind(there).await.unwrap();
      let port = other.local_addr().unwrap().port();
      let sign = quick();
      let (task, _) = begun(sign, "main", at("localhost", port)).await;
      assert_eq!(task.await.unwrap(), Ok(Came::Taken), "{there}");
      assert_eq!(sign.next("main", at("localhost", port), "shed-pc".into()).await, Ok(Came::Ended("stopped")));
    }
  }

  #[tokio::test]
  async fn without_a_browser_it_is_over_at_once() {
    let sign = quick();
    let (asked, port) = page_for("127.0.0.1");
    assert_eq!(sign.begin("main", asked, "garden-pc".into(), |_, _| async { Err("NO_BROWSER") }, |_| ()).await, Err("NO_BROWSER"));
    assert!(nobody(port).await);
  }

  #[tokio::test]
  async fn a_page_he_closed_is_said_and_an_older_one_ends_nothing() {
    let sign = quick();
    let (asked, port) = page_for("127.0.0.1");
    let (task, shuts) = begun(sign, "main", asked).await;
    sign.closed(0);
    sleep(Duration::from_millis(100)).await;
    assert!(!task.is_finished());
    sign.closed(1);
    assert_eq!(task.await.unwrap(), Ok(Came::Closed));
    assert!(nobody(port).await);
    assert_eq!(sign.next("main", at("127.0.0.1", port), "shed-pc".into()).await, Ok(Came::Closed));
    assert_eq!(shuts.load(Ordering::SeqCst), 0);
  }

  #[tokio::test]
  async fn after_another_app_it_listens_anew() {
    let sign = quick();
    let (asked, port) = page_for("127.0.0.1");
    let (task, _) = begun(sign, "main", asked).await;
    sleep(Duration::from_millis(100)).await;
    sign.back.notify_waiters();
    sleep(Duration::from_millis(300)).await;
    let tab = tokio::spawn(async move { ask("127.0.0.1", port, &format!("GET /auth/callback?code=x&state={STATE}")).await });
    assert!(matches!(task.await.unwrap(), Ok(Came::Address(_))));
    tab.abort();
  }

  #[test]
  fn the_computers_name_is_only_a_name() {
    let said = approved("<b>\"a&b\"</b>\r\nx");
    assert!(said.contains("Approved for &lt;b&gt;&quot;a&amp;b&quot;&lt;/b&gt;  x. Back to Vocorum."), "{said}");
    assert!(approved(" \n").contains(">Approved. Back to Vocorum.<") && approved(&"x".repeat(500)).contains(&format!(" {}. ", "x".repeat(64))));
  }
}
