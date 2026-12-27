// The one connection the app's requests to the hub share, and what comes over it. A weak line stands behind a long
// answer for seconds: a line that is only full must not be taken for a dead one, and nothing may be asked over a new
// connection while the one there is still brings bytes. The new one gets no further than its first packets on such a
// line, and a question that waited for it was never put to the hub at all.

use std::ops::Deref;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

use tokio::sync::watch;

/// A connection nothing was asked over for this long, and nothing came over, is let go: the network may have changed under
/// it with nothing to say so. (Not the client's own limit, which counts from the last question also while its answer comes.)
const KEPT: Duration = Duration::from_secs(30);

/// What was on its way when somebody looked is no word of the line as it is now: a device that slept finds what had
/// arrived before.
const OLD_NEWS: Duration = Duration::from_secs(1);

/// While the hub's events are not there, a connection over which nothing came for this long is not asked again.
const TRUSTED: Duration = Duration::from_secs(2);

/// After an answer and then this long nothing the line was gone once more. The page asks at least every three seconds at first.
const GONE_AGAIN: Duration = Duration::from_secs(4);

/// As much of what goes up as the hub lets a connection bring before it has taken any of it (HTTP/2's own first window). An
/// answer to what is asked behind that waits until the line has carried it, at SLOWEST bytes a second or more (as the page
/// reckons, `unseen` in web/src/api.ts).
const AHEAD: usize = 64 * 1024;
const SLOWEST: usize = 2 * 1024;

/// When something last came.
#[derive(Clone)]
pub struct Heard(Arc<Ear>);

struct Ear {
  /// Of the answers to requests.
  last: Mutex<Instant>,
  /// Of the sockets, to the byte: a long word of the hub is known here long before it is whole.
  socket: Mutex<Instant>,
  /// How many things of more than BIG are on their way up.
  up: AtomicUsize,
  /// Bytes of all that is on its way up, AHEAD at most of each.
  ahead: AtomicUsize,
  /// Goes up when something comes after a silence.
  again: watch::Sender<u64>,
  /// The hub's events ended and are not there again.
  lost: AtomicBool,
  /// When the hub first answered since then.
  back: Mutex<Option<Instant>>,
  /// The first word on the hub's event stream; None while that is not there.
  greeted: watch::Sender<Option<Instant>>,
}

impl Heard {
  pub fn new() -> Heard {
    Heard(Arc::new(Ear { last: Mutex::new(Instant::now()), socket: Mutex::new(Instant::now()), up: AtomicUsize::new(0), ahead: AtomicUsize::new(0), again: watch::Sender::new(0), lost: AtomicBool::new(false), back: Mutex::new(None), greeted: watch::Sender::new(None) }))
  }
  pub fn now(&self) {
    let before = std::mem::replace(&mut *lock(&self.0.last), Instant::now());
    if before.elapsed() >= OLD_NEWS {
      self.0.again.send_modify(|times| *times += 1);
    }
    let mut back = lock(&self.0.back);
    if self.lost() && (back.is_none() || before.elapsed() >= GONE_AGAIN) {
      *back = Some(Instant::now());
    }
  }
  /// Changes when something comes after a silence: the line is there again. Not at every part of what goes on coming.
  pub fn again(&self) -> watch::Receiver<u64> {
    self.0.again.subscribe()
  }
  pub fn set_lost(&self, lost: bool) {
    if lost {
      self.0.greeted.send_replace(None);
    }
    if !self.0.lost.swap(lost, Ordering::Relaxed) && lost {
      *lock(&self.0.back) = None;
    }
  }
  /// The hub's first word on its event stream has come.
  pub fn greets(&self) {
    self.0.greeted.send_replace(Some(Instant::now()));
  }
  /// The hub's first word after `began`, once it is there.
  pub async fn greeted_since(&self, began: Instant) -> Instant {
    let mut greeted = self.0.greeted.subscribe();
    let at = greeted.wait_for(|at| at.is_some_and(|at| at > began)).await.ok().and_then(|at| *at);
    at.expect("the sender is held")
  }
  pub fn lost(&self) -> bool {
    self.0.lost.load(Ordering::Relaxed)
  }
  /// How long ago the hub first answered something, its events being lost.
  pub fn back(&self) -> Option<Duration> {
    lock(&self.0.back).map(|at| at.elapsed())
  }
  pub fn silent(&self) -> Duration {
    lock(&self.0.last).elapsed()
  }
  /// Something came over a socket.
  pub fn on_socket(&self) {
    *lock(&self.0.socket) = Instant::now();
  }
  /// How long nothing at all came: neither an answer nor a byte on a socket.
  pub fn quiet(&self) -> Duration {
    self.silent().min(lock(&self.0.socket).elapsed())
  }
  /// Something of `size` goes up for as long as this is held. What goes up on a weak line holds back every answer.
  pub fn goes_up(&self, size: usize) -> GoesUp {
    let up = GoesUp { ear: self.0.clone(), big: usize::from(size >= BIG), ahead: size.min(AHEAD) };
    self.0.up.fetch_add(up.big, Ordering::Relaxed);
    self.0.ahead.fetch_add(up.ahead, Ordering::Relaxed);
    up
  }
  pub fn is_going_up(&self) -> bool {
    self.0.up.load(Ordering::Relaxed) > 0
  }
  /// Whether the line has brought something since `look`, and not only what was there already.
  pub fn since(&self, look: Instant) -> bool {
    *lock(&self.0.last) > look + OLD_NEWS
  }
  /// What `of` gives, for as long as anything comes; None once nothing did for `silence`.
  pub async fn unless_silent<T>(&self, silence: Duration, of: impl std::future::Future<Output = T>) -> Option<T> {
    let began = Instant::now();
    tokio::pin!(of);
    loop {
      let left = silence.saturating_sub(self.silent().min(began.elapsed()));
      if left.is_zero() {
        return None;
      }
      if let Ok(done) = tokio::time::timeout(left, &mut of).await {
        return Some(done);
      }
    }
  }
}

const BIG: usize = 32 * 1024;

pub struct GoesUp {
  ear: Arc<Ear>,
  big: usize,
  ahead: usize,
}

impl Drop for GoesUp {
  fn drop(&mut self) {
    self.ear.up.fetch_sub(self.big, Ordering::Relaxed);
    self.ear.ahead.fetch_sub(self.ahead, Ordering::Relaxed);
  }
}

struct Shared {
  client: Option<reqwest::Client>,
  made: Instant,
  /// Questions whose answer is not here to its last byte.
  open: usize,
  used: Instant,
  watched: bool,
}

type Make = dyn Fn() -> Result<reqwest::Client, String> + Send + Sync;

pub struct Line {
  make: Box<Make>,
  shared: Arc<Mutex<Shared>>,
  pub heard: Heard,
}

fn lock<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
  of.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Line {
  pub fn new(make: impl Fn() -> Result<reqwest::Client, String> + Send + Sync + 'static) -> Result<Line, String> {
    let client = Some(make()?);
    let shared = Shared { client, made: Instant::now(), open: 0, used: Instant::now(), watched: false };
    Ok(Line { make: Box::new(make), shared: Arc::new(Mutex::new(shared)), heard: Heard::new() })
  }

  /// The client to ask with. Its connection stays for as long as what comes with it is held. While the hub's events are
  /// lost, one made before the line was there again may have died with it: what is asked now goes over a new one, and what
  /// already waits there goes on waiting.
  pub fn take(&self) -> Result<(reqwest::Client, Over), String> {
    let mut shared = lock(&self.shared);
    if self.heard.lost() && shared.made.elapsed() >= TRUSTED && self.heard.silent() >= TRUSTED {
      shared.client = None;
    }
    let client = match &shared.client {
      Some(client) => client.clone(),
      None => {
        shared.made = Instant::now();
        shared.client.insert((self.make)()?).clone()
      }
    };
    shared.open += 1;
    Ok((client, Over { shared: self.shared.clone(), heard: self.heard.clone() }))
  }

  /// How long nothing has been asked over it; none at all while an answer is on its way.
  pub fn idle(&self) -> Duration {
    let shared = lock(&self.shared);
    if shared.open > 0 { Duration::ZERO } else { shared.used.elapsed() }
  }

  /// Whether an answer is on its way.
  pub fn in_use(&self) -> bool {
    lock(&self.shared).open > 0
  }
}

/// One question on its way, to the last byte of its answer.
pub struct Over {
  shared: Arc<Mutex<Shared>>,
  heard: Heard,
}

impl Over {
  pub fn carries(self, response: reqwest::Response) -> Carried {
    self.heard.now();
    Carried { response, over: self }
  }
}

impl Drop for Over {
  fn drop(&mut self) {
    let mut shared = lock(&self.shared);
    shared.open -= 1;
    shared.used = Instant::now();
    if shared.open == 0 && !std::mem::replace(&mut shared.watched, true) {
      tauri::async_runtime::spawn(let_go(Arc::downgrade(&self.shared), KEPT));
    }
  }
}

async fn let_go(shared: Weak<Mutex<Shared>>, kept: Duration) {
  let mut left = kept;
  loop {
    tokio::time::sleep(left).await;
    let Some(shared) = shared.upgrade() else { return };
    let mut shared = lock(&shared);
    left = kept.saturating_sub(shared.used.elapsed());
    if shared.open > 0 || left.is_zero() {
      if shared.open == 0 {
        shared.client = None;
      }
      shared.watched = false;
      return;
    }
  }
}

/// The client asks for every answer packed and unpacks it. Not a part of a file, which cannot be unpacked alone, and not a
/// HEAD, whose length is what was asked for.
pub async fn send(request: reqwest::RequestBuilder) -> reqwest::Result<reqwest::Response> {
  let (http, request) = request.build_split();
  let mut request = request?;
  if request.method() == reqwest::Method::HEAD || request.headers().contains_key(reqwest::header::RANGE) {
    request.headers_mut().insert(reqwest::header::ACCEPT_ENCODING, reqwest::header::HeaderValue::from_static("identity"));
  }
  http.execute(request).await
}

/// Returns once the connection is dead on which something waits since `began`: the hub has said its first word on a new event
/// stream since, and what is `asked` on the old connection stays without an answer for `limit`. HTTP/2 answers that beside a
/// request the hub still works on, and behind what goes up: then the line lives and nothing ends, and it is asked anew
/// after as long again. A hub that stands still greets nobody. HTTP/1.1 (a hub of before) asks it over a connection of its
/// own, so there nothing ends here; the system's own proof (hub.rs PROVES) does.
pub async fn died<F: std::future::Future>(heard: &Heard, began: Instant, limit: Duration, asked: impl Fn() -> F) {
  while !silent(heard, began, limit, &asked).await {
    tokio::time::sleep(limit).await;
  }
}

/// `died`, asked once.
pub async fn silent<F: std::future::Future>(heard: &Heard, began: Instant, limit: Duration, asked: impl Fn() -> F) -> bool {
  loop {
    let greeted = heard.greeted_since(began).await;
    let waits = limit + Duration::from_secs((heard.0.ahead.load(Ordering::Relaxed).min(AHEAD) / SLOWEST) as u64);
    if tokio::time::timeout(waits, asked()).await.is_ok() {
      return false;
    }
    // Else the stream broke off meanwhile: it counts from the next one.
    if *heard.0.greeted.borrow() == Some(greeted) {
      return true;
    }
  }
}

/// An answer of the hub as it comes in.
pub struct Carried {
  response: reqwest::Response,
  over: Over,
}

impl Deref for Carried {
  type Target = reqwest::Response;
  fn deref(&self) -> &reqwest::Response {
    &self.response
  }
}

impl Carried {
  pub async fn chunk(&mut self) -> reqwest::Result<Option<bytes::Bytes>> {
    let part = self.response.chunk().await?;
    self.over.heard.now();
    Ok(part)
  }

  /// To its last byte. No size limit: the web view takes an answer whole, so a large file asked for without a range is held
  /// once in memory while it passes. `each` is told of every part.
  pub async fn whole(mut self, each: impl Fn()) -> reqwest::Result<Vec<u8>> {
    let mut bytes = Vec::with_capacity(self.content_length().unwrap_or(0).min(64 << 20) as usize);
    while let Some(part) = self.chunk().await? {
      each();
      bytes.extend_from_slice(&part);
    }
    Ok(bytes)
  }

  pub async fn bytes(self) -> reqwest::Result<bytes::Bytes> {
    self.whole(|| ()).await.map(Into::into)
  }

  pub async fn json<T: serde::de::DeserializeOwned>(self) -> reqwest::Result<T> {
    let Carried { response, over: _over } = self;
    response.json().await
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[tokio::test]
  async fn a_connection_is_dead_only_once_the_hub_greets_on_another_and_a_question_stays_open_on_it() {
    const LIMIT: Duration = Duration::from_millis(300);
    let heard = Heard::new();
    let asked = AtomicUsize::new(0);
    let never = || {
      asked.fetch_add(1, Ordering::Relaxed);
      std::future::pending::<()>()
    };
    let lives = |of| tokio::time::timeout(LIMIT * 4, of);
    // It greeted before, and has not since: it stands still, or is not there.
    heard.greets();
    let began = Instant::now();
    assert!(lives(died(&heard, began, LIMIT, never)).await.is_err());
    assert_eq!(asked.load(Ordering::Relaxed), 0);
    // It works on the request for long, and answers beside that.
    heard.greets();
    let answers = tokio::time::timeout(LIMIT * 4, died(&heard, began, LIMIT, || std::future::ready(())));
    assert!(answers.await.is_err());
    let at = Instant::now();
    died(&heard, began, LIMIT, never).await;
    assert!((LIMIT..LIMIT * 3).contains(&at.elapsed()));
    assert!(silent(&heard, began, LIMIT, never).await);
    assert!(!silent(&heard, began, LIMIT, || std::future::ready(())).await);
    // The new stream broke off as the question was open: it counts from the next greeting.
    let at = Instant::now();
    let breaks = async {
      tokio::time::sleep(LIMIT / 2).await;
      heard.set_lost(true);
      tokio::time::sleep(LIMIT * 2).await;
      heard.greets();
    };
    tokio::join!(died(&heard, began, LIMIT, never), breaks);
    assert!(at.elapsed() >= LIMIT * 7 / 2, "{:?}", at.elapsed());
    // What began since is on a line of its own time.
    assert!(lives(died(&heard, Instant::now(), LIMIT, never)).await.is_err());
    // Behind what goes up the answer takes as long as a slow line needs for that.
    let up = heard.goes_up(5 * 1024);
    assert!(!heard.is_going_up());
    let at = Instant::now();
    died(&heard, began, LIMIT, never).await;
    assert!(at.elapsed() >= Duration::from_secs(2));
    drop(up);
    let at = Instant::now();
    died(&heard, began, LIMIT, never).await;
    assert!(at.elapsed() < Duration::from_secs(1));
  }
  use tokio::io::{AsyncReadExt, AsyncWriteExt};

  fn client() -> Result<reqwest::Client, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder().no_proxy().build().map_err(|e| e.to_string())
  }

  #[test]
  fn the_first_answer_since_the_events_were_lost_is_kept_until_the_line_is_gone_once_more() {
    let heard = Heard::new();
    let ago = |ms| *lock(&heard.0.last) = Instant::now() - Duration::from_millis(ms);
    heard.now();
    assert!(heard.back().is_none());
    heard.set_lost(true);
    assert!(heard.back().is_none());
    heard.now();
    let first = *lock(&heard.0.back);
    // The next try failed, and the page has asked again.
    heard.set_lost(true);
    ago(3000);
    heard.now();
    assert_eq!(*lock(&heard.0.back), first);
    ago(5000);
    heard.now();
    assert_ne!(*lock(&heard.0.back), first);
    heard.set_lost(false);
    assert!(heard.back().is_some());
    heard.set_lost(true);
    assert!(heard.back().is_none());
  }

  /// A hub that answers in ten parts, `step` apart.
  async fn hub(step: Duration) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = format!("http://{}/", listener.local_addr().unwrap());
    tokio::spawn(async move {
      while let Ok((mut socket, _)) = listener.accept().await {
        tokio::spawn(async move {
          let _ = socket.read(&mut [0; 4096]).await;
          let _ = socket.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 1000\r\n\r\n").await;
          for _ in 0..10 {
            tokio::time::sleep(step).await;
            let _ = socket.write_all(&[7; 100]).await;
          }
          std::future::pending::<()>().await;
        });
      }
    });
    at
  }

  #[tokio::test]
  async fn a_connection_is_let_go_when_nothing_uses_it_and_never_under_an_answer() {
    let line = Line::new(client).unwrap();
    let has = || lock(&line.shared).client.is_some();
    let (_, over) = line.take().unwrap();
    assert!(line.in_use());
    let watch = || tokio::time::timeout(Duration::from_secs(5), let_go(Arc::downgrade(&line.shared), Duration::from_millis(50)));
    // However long the answer takes: the watch ends, and the next answer's end begins a new one.
    watch().await.unwrap();
    assert!(has() && !lock(&line.shared).watched);
    drop(over);
    assert!(!line.in_use() && lock(&line.shared).watched);
    watch().await.unwrap();
    assert!(!has());
    line.take().unwrap();
    assert!(has());
  }

  #[test]
  fn a_line_is_idle_from_the_end_of_its_last_answer() {
    let _in_its_runtime = tauri::async_runtime::handle();
    let line = Line::new(client).unwrap();
    let (_, one) = line.take().unwrap();
    let (_, other) = line.take().unwrap();
    std::thread::sleep(Duration::from_millis(30));
    drop(one);
    assert_eq!(line.idle(), Duration::ZERO);
    drop(other);
    assert!(line.idle() < Duration::from_millis(30));
    std::thread::sleep(Duration::from_millis(30));
    assert!(line.idle() >= Duration::from_millis(30));
  }

  #[tokio::test]
  async fn an_answer_holds_its_line_to_the_last_byte_and_says_that_it_comes() {
    let line = Line::new(client).unwrap();
    let (http, over) = line.take().unwrap();
    let answer = over.carries(http.get(hub(Duration::from_millis(30)).await).send().await.unwrap());
    let parts = std::cell::Cell::new(0);
    let began = Instant::now();
    let whole = answer.whole(|| parts.set(parts.get() + 1));
    tokio::pin!(whole);
    assert!(tokio::time::timeout(Duration::from_millis(100), &mut whole).await.is_err());
    assert!(line.in_use() && line.heard.silent() < began.elapsed());
    assert_eq!(whole.await.unwrap(), [7; 1000]);
    assert!(parts.get() > 1 && !line.in_use());
  }

  /// A hub that packs what it is asked for packed, as the real one does with every longer JSON, and says what it was asked.
  async fn packs() -> (String, tokio::sync::mpsc::UnboundedReceiver<String>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = format!("http://{}/", listener.local_addr().unwrap());
    let (tell, told) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
      while let Ok((mut socket, _)) = listener.accept().await {
        let mut asked = vec![0; 4096];
        let n = socket.read(&mut asked).await.unwrap();
        let asked = String::from_utf8_lossy(&asked[..n]).to_lowercase();
        let packs = asked.contains("accept-encoding:") && asked.contains("gzip");
        let _ = tell.send(asked);
        let mut body = "word ".repeat(1000).into_bytes();
        if packs {
          let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
          std::io::Write::write_all(&mut gz, &body).unwrap();
          body = gz.finish().unwrap();
        }
        let packed = if packs { "content-encoding: gzip\r\n" } else { "" };
        let _ = socket.write_all(format!("HTTP/1.1 200 OK\r\n{packed}content-length: {}\r\nconnection: close\r\n\r\n", body.len()).as_bytes()).await;
        let _ = socket.write_all(&body).await;
      }
    });
    (at, told)
  }

  #[tokio::test]
  async fn the_hub_is_asked_for_packed_answers_and_the_page_gets_them_unpacked() {
    let line = Line::new(client).unwrap();
    let (at, mut asked) = packs().await;
    let (http, over) = line.take().unwrap();
    let answer = over.carries(send(http.get(&at)).await.unwrap());
    let said = asked.recv().await.unwrap();
    assert!(said.lines().any(|line| line.starts_with("accept-encoding:") && line.contains("gzip") && line.contains("br")), "{said}");
    // The page must not hear that it was packed, nor how long it was then.
    assert!(answer.headers().get("content-encoding").is_none() && answer.headers().get("content-length").is_none());
    assert_eq!(answer.whole(|| ()).await.unwrap(), "word ".repeat(1000).into_bytes());
    // A part of a file and the length of one come as it lies there.
    for request in [http.get(&at).header("range", "bytes=0-9"), http.head(&at)] {
      let answer = send(request).await.unwrap();
      assert!(asked.recv().await.unwrap().contains("accept-encoding: identity"));
      assert_eq!(answer.headers()["content-length"], "5000");
    }
  }

  #[tokio::test]
  async fn a_slow_line_is_waited_for_and_a_silent_one_is_not() {
    let heard = Heard::new();
    let (bytes, silence) = (heard.clone(), Duration::from_millis(200));
    let comes = async move {
      for _ in 0..12 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        bytes.now();
      }
      "there"
    };
    assert_eq!(heard.unless_silent(silence, comes).await, Some("there"));
    let began = Instant::now();
    assert_eq!(heard.unless_silent(silence, std::future::pending::<()>()).await, None);
    assert!(began.elapsed() < Duration::from_secs(2));
  }

  #[test]
  fn only_what_ends_a_silence_says_that_the_line_is_there_again() {
    let heard = Heard::new();
    let news = heard.again();
    heard.now();
    heard.now();
    assert!(!news.has_changed().unwrap());
    *lock(&heard.0.last) = Instant::now() - OLD_NEWS;
    heard.now();
    assert!(news.has_changed().unwrap());
    assert!(!heard.again().has_changed().unwrap(), "to who looks later it is old");
  }

  #[test]
  fn while_the_events_are_lost_a_silent_connection_is_not_asked_again() {
    let _in_its_runtime = tauri::async_runtime::handle();
    let line = Line::new(client).unwrap();
    let old = Instant::now() - TRUSTED;
    let taken = |lost: bool, silent: bool| {
      let made = old - Duration::from_secs(1);
      lock(&line.shared).made = made;
      *lock(&line.heard.0.last) = if silent { old } else { Instant::now() };
      line.heard.set_lost(lost);
      line.take().unwrap();
      let now = lock(&line.shared).made;
      now != made
    };
    assert!(!taken(false, true), "a hub that is only slow");
    assert!(!taken(true, false), "a full line that still brings something");
    assert!(taken(true, true));
    // What is asked together goes over one.
    let made = lock(&line.shared).made;
    line.take().unwrap();
    assert_eq!(lock(&line.shared).made, made);
  }

  #[test]
  fn what_was_there_before_somebody_looked_says_nothing_of_the_line() {
    let heard = Heard::new();
    let look = Instant::now();
    heard.now();
    assert!(!heard.since(look));
    assert!(heard.since(look - OLD_NEWS - Duration::from_millis(1)));
  }
}
