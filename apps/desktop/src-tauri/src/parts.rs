// A file goes to the hub in parts, and goes on where it stopped (the hub's /client/uploads/parts): on a phone that
// loses its line or is put away in the middle, one request for the whole file began at its first byte each time
// (a picture took 17 minutes). The file's own hash is in the upload's name there, so another try, also after a
// new start of the app, finds what the hub has of it already. The page's own name for the upload (web/src/upload-parts.ts)
// is in it, so the same photo in another message is another upload; it gives none where the hub takes no parts.
//
// Each part is a request of its own, sent again if it fails.

// Only the iPhone and iPad app reads a photo library; the tests run everywhere.
#![cfg_attr(not(target_os = "ios"), allow(dead_code))]

use std::collections::VecDeque;
use std::future::Future;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE};
use reqwest::{Method, StatusCode};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::Notify;

use crate::away;
use crate::homes::Home;
use crate::hub::HubError;
use crate::in_order::{locked, At, Locked};
use crate::photos::{UploadFailure, CANCELLED};
use crate::protocol::over_lines;
use crate::taken_back::TakenBack;

const SMALLEST: usize = 256 * 1024;
const LARGEST: usize = 4 * 1024 * 1024;
/// The smallest part in this time is 3 KB a second; slower than that nothing else works either.
const PART_LIMIT: Duration = Duration::from_secs(90);
const TRIES: u32 = 3;

pub struct File<'a> {
  pub path: &'a Path,
  pub size: u64,
  pub content_type: &'a str,
  /// Percent-encoded, as in x-filename.
  pub name: &'a str,
  /// The page's name for this upload.
  pub key: &'a str,
  /// Of what it holds, where that is known already.
  pub hash: Option<Sha256>,
  /// Kept until the hub has named the upload.
  pub begins: Option<away::Begins>,
  pub place: &'a away::Place,
  /// iOS may get it to begin at once as he leaves: the page says so.
  pub early: bool,
}

/// What the page wants of an upload as it ends a try of it.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum End {
  /// It tries again itself, by a clock that does not know that the app slept: what iOS has of it goes on.
  #[default]
  GoesOn,
  /// Nothing more goes up of it until the page begins it again, then from what the hub has: he has left without sending it.
  Rests,
  /// He took it back.
  Unwanted,
}

/// Ends an upload on its way.
#[derive(Default)]
pub struct Stop {
  told: Notify,
  how: Mutex<End>,
  /// He took it back, perhaps after it was ended to go on later.
  unwanted: AtomicBool,
}

impl Stop {
  pub fn end(&self, how: End) {
    *self.how.lock().unwrap_or_else(|e| e.into_inner()) = how;
    self.unwanted.fetch_or(how == End::Unwanted, Ordering::SeqCst);
    // One notice is kept for an upload that is between two waits.
    self.told.notify_one();
  }

  /// Waits for that, and says how.
  pub async fn ended(&self) -> End {
    self.told.notified().await;
    *self.how.lock().unwrap_or_else(|e| e.into_inner())
  }

  /// What `of` brings, unless the upload is ended first. The end is looked at first: with both there, chance would let one that
  /// was ended before it began begin all the same.
  pub async fn waits<T>(&self, of: impl Future<Output = T>) -> Result<T, UploadFailure> {
    tokio::select! {
      biased;
      _ = self.ended() => Err(CANCELLED.into()),
      got = of => Ok(got),
    }
  }
}

/// The tries that run, by their token: two of one where the web view broke off the page's call, which it then sends once more
/// (calls.rs).
#[derive(Default)]
struct Stops {
  run: Vec<(String, Arc<Stop>)>,
  ended: VecDeque<Ended>,
}

/// One of the last tries that were ended. The end may be here before the try, and the call that is sent once more after it.
struct Ended {
  token: String,
  how: End,
  ran: bool,
}

fn stops() -> Locked<'static, Stops> {
  static STOPS: OnceLock<Mutex<Stops>> = OnceLock::new();
  locked(At::Stops, STOPS.get_or_init(Default::default))
}

/// One try of an upload, which `end` ends by its token. `name`: the page's own name for the upload, the same in each try of it.
pub async fn tries<T, F: Future<Output = T>>(way: &impl Way, token: &str, name: Option<&str>, run: impl FnOnce(Arc<Stop>) -> F) -> T {
  let stop = Arc::new(Stop::default());
  let again = {
    let mut stops = stops();
    let ended = stops.ended.iter().filter(|one| one.token == token);
    let again = ended.fold(false, |ran, one| {
      stop.end(one.how);
      ran || one.ran
    });
    stops.run.push((token.into(), stop.clone()));
    again
  };
  // One that was ended does not take the place of the try after it.
  if let Some(name) = name.filter(|_| !again) {
    way.back().tries(name, token);
  }
  let done = run(stop.clone()).await;
  stops().run.retain(|(_, one)| !Arc::ptr_eq(one, &stop));
  if stop.unwanted.load(Ordering::SeqCst) {
    take_back(way, token);
  }
  done
}

/// He may take it back, or let it rest, also when this try has ended before. Whether it still ran.
pub fn end(way: &impl Way, token: &str, how: End) -> bool {
  let runs = {
    let mut stops = stops();
    let ran = stops.run.iter().filter(|(of, _)| of == token).map(|(_, stop)| stop.end(how)).count() > 0;
    stops.ended.push_back(Ended { token: token.into(), how, ran });
    if stops.ended.len() > 100 {
      stops.ended.pop_front();
    }
    ran
  };
  match how {
    End::Unwanted if !runs => take_back(way, token),
    // The line broke as he left, and iOS has what was left of it.
    End::Rests if !runs => drop(way.back().upload_of(token).map(|upload| away::rests(way.label(), &upload))),
    _ => {}
  }
  runs
}

fn take_back(way: &impl Way, token: &str) {
  if way.back().end(token) {
    way.say();
  }
}

/// What an upload needs of the hub it goes to.
pub trait Way: Clone + Send + Sync + 'static {
  fn label(&self) -> &str;
  fn back(&self) -> &TakenBack;
  /// The hub is told of what he took back.
  fn say(&self);
  fn going(&self, upload: &str, file: &File<'_>, have: u64) -> away::Going;
  fn ask(&self, method: Method, path: String, headers: HeaderMap, body: bytes::Bytes) -> impl Future<Output = Result<Value, UploadFailure>> + Send;
}

impl Way for Home {
  fn label(&self) -> &str {
    &self.label
  }

  fn back(&self) -> &TakenBack {
    &self.taken_back
  }

  fn say(&self) {
    crate::taken_back::say_soon(self);
  }

  fn going(&self, upload: &str, file: &File<'_>, have: u64) -> away::Going {
    away::Going::new(self, upload, file.path, file.size, have, file.place, file.early)
  }

  async fn ask(&self, method: Method, path: String, headers: HeaderMap, body: bytes::Bytes) -> Result<Value, UploadFailure> {
    ask(self, method, path, &headers, body).await
  }
}

fn id_of(begun: &Value) -> Option<String> {
  begun["id"].as_str().filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))).map(String::from)
}

/// The hub's Attachment. `sent`: the upload's id there, and how many bytes the hub has; none while others go first. That the
/// hub lets go of one he took back is not done here (`tries`).
pub async fn send(way: &impl Way, mut file: File<'_>, sent: impl Fn(&str, Option<u64>), stop: &Stop) -> Result<Value, UploadFailure> {
  let mut late = false;
  match goes(way, &mut file, &sent, stop, &mut late).await {
    // Only now the hub has heard that he took it back the time before, and let go of this one with that.
    Err(error) if late && error.status == Some(404) => goes(way, &mut file, &sent, stop, &mut late).await,
    done => done,
  }
}

/// `late`: whether a word that ends it may still come to the hub (`TakenBack::wanted`).
async fn goes(way: &impl Way, file: &mut File<'_>, sent: &impl Fn(&str, Option<u64>), stop: &Stop, late: &mut bool) -> Result<Value, UploadFailure> {
  let hash = match file.hash.clone() {
    Some(hash) => hash,
    None => {
      let path = file.path.to_path_buf();
      tokio::task::spawn_blocking(move || hash(&path)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?
    }
  };
  let key = called(hash, file.key);
  let mut headers = HeaderMap::new();
  for (name, value) in [("content-type", file.content_type), ("x-filename", file.name), ("x-size", &file.size.to_string()), ("x-upload-key", &format!("sha256-{key}"))] {
    headers.insert(name, HeaderValue::from_str(value).map_err(|e| e.to_string())?);
  }
  named(&mut headers, file.key);
  let key = format!("sha256-{key}");
  let turn = stop.waits(async {
    let turn = way.back().begins(file.key).await;
    away::may_begin(way.label(), &key).await;
    *late = way.back().wanted(&key).await;
    turn
  }).await?;
  // Not dropped with this try: it may have begun at the hub, and only the answer says under which id.
  let begins = tokio::spawn({
    let (way, name, key) = (way.clone(), file.key.to_string(), key.clone());
    async move {
      let begun = way.ask(Method::POST, "/client/uploads/parts".into(), headers, bytes::Bytes::new()).await;
      if way.back().begun(&name, begun.as_ref().ok().and_then(id_of).map(|id| (id, key))) {
        way.say();
      }
      (begun, turn)
    }
  });
  let (begun, turn) = stop.waits(begins).await?.map_err(|e| e.to_string())?;
  let begun = begun?;
  let id = id_of(&begun).ok_or("The hub answered with no upload.")?;
  let at = format!("/client/uploads/parts/{id}");
  let binary = HeaderMap::from_iter([(CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"))]);
  let had = have(&begun, 0);
  away::named(way.label(), &key, &id);
  let going = way.going(&id, file, had);
  drop(turn);
  drop(file.begins.take());
  sent(&id, None);
  let told = |has| {
    going.has(has);
    sent(&id, Some(has))
  };
  let sends = async {
    going.turn().await;
    rest(file, &at, had, &told, |method, to, body| {
      let (going, binary, body) = (&going, &binary, bytes::Bytes::from(body));
      let lost = |said: &Result<Value, UploadFailure>| said.as_ref().is_err_and(|e| e.status == Some(0));
      async move {
        let before = AtomicBool::new(false);
        going
          .here(lost, || {
            let again = before.swap(true, Ordering::SeqCst) && !body.is_empty();
            let (method, to, body) = (method.clone(), to.clone(), body.clone());
            async move {
              // Part of these bytes, or iOS's, may be there by now: the hub says where it is before they go a second time.
              if again {
                way.ask(method.clone(), to.clone(), binary.clone(), bytes::Bytes::new()).await?;
              }
              way.ask(method, to, binary.clone(), body).await
            }
          })
          .await
      }
    })
    .await
  };
  tokio::select! {
    done = sends => {
      if done.as_ref().is_err_and(|e| e.status == Some(0)) {
        going.leave();
      }
      if done.is_ok() {
        away::whole(way.label(), &id);
        way.back().whole(file.key);
      }
      done
    }
    how = stop.ended() => {
      if how == End::GoesOn {
        going.leave();
      }
      Err(CANCELLED.into())
    }
  }
}

/// He does not want this one: iOS sends nothing of it any more, and the hub lets go of what it has.
pub async fn let_go(home: &Home, id: String) -> Result<Value, UploadFailure> {
  let _ = away::let_go(home, &id).await;
  ask(home, Method::DELETE, format!("/client/uploads/parts/{id}"), &HeaderMap::new(), Vec::new()).await
}

/// The page's own name for the upload, by which the hub joins it to its message when the page is gone. One the hub does not
/// take (its src/upload-parts.ts `isKey`) is left out: the upload goes on without it.
fn named(headers: &mut HeaderMap, key: &str) {
  if (8..=100).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'_' | b'-')) {
    headers.extend(HeaderValue::from_str(key).ok().map(|key| (HeaderName::from_static("x-upload-named"), key)));
  }
}

/// `ask`: one request to the hub, with its answer.
async fn rest<F>(file: &File<'_>, at: &str, mut has: u64, sent: &impl Fn(u64), ask: impl Fn(Method, String, Vec<u8>) -> F) -> Result<Value, UploadFailure>
where
  F: std::future::Future<Output = Result<Value, UploadFailure>>,
{
  let mut size = SMALLEST;
  // The hub can say that it has less than it said before, or more (iOS sent on while he was away); not without an end.
  let mut corrected = 0;
  loop {
    sent(has.min(file.size));
    let (method, to, body) = if has < file.size {
      let (path, from) = (file.path.to_path_buf(), has);
      let part = tokio::task::spawn_blocking(move || read(path, from, size)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
      (Method::PUT, format!("{at}?at={has}"), part)
    } else {
      (Method::POST, format!("{at}/done"), Vec::new())
    };
    let (last, length, began) = (method == Method::POST, body.len(), Instant::now());
    match ask(method, to, body).await {
      Ok(attachment) if last => return Ok(attachment),
      Ok(answer) => {
        corrected = 0;
        has = have(&answer, has + length as u64);
        size = next(size, began.elapsed());
      }
      // Not where the hub is (an answer got lost on the way): on from there.
      Err(UploadFailure { status: Some(409), message }) if corrected < 20 => {
        corrected += 1;
        has = have(&serde_json::from_str(&message).unwrap_or_default(), 0);
      }
      Err(error) => return Err(error),
    }
  }
}

/// One request to the hub (`asked`), which goes on over a new line when the one it stands on is an old one.
async fn ask(home: &Home, method: Method, path: String, headers: &HeaderMap, body: impl Into<bytes::Bytes>) -> Result<Value, UploadFailure> {
  let body = body.into();
  asked(|| async {
    let hub = home.signed_in().ok_or_else(|| HubError::Other("Not signed in".into()))?;
    over_lines(home, hub, None, &method, &path, headers, &body).await.map(|(status, _, body)| (status, body))
  })
  .await
}

/// `one`: a request on whatever connection the app has by then. Again when the hub was not reached.
async fn asked<F>(one: impl Fn() -> F) -> Result<Value, UploadFailure>
where
  F: std::future::Future<Output = Result<(StatusCode, Vec<u8>), HubError>>,
{
  let mut tries = 0;
  loop {
    tries += 1;
    let answer = tokio::time::timeout(PART_LIMIT, one()).await.unwrap_or_else(|_| Err(HubError::Unreachable("Can't reach the hub. Check the connection and try again.".into())));
    match answer {
      Ok((status, body)) if status.is_success() => return Ok(serde_json::from_slice(&body).unwrap_or(Value::Null)),
      // Its words are where the hub is.
      Ok((StatusCode::CONFLICT, body)) => return Err(UploadFailure { status: Some(409), message: String::from_utf8_lossy(&body).into_owned() }),
      Ok((status, body)) => return Err(UploadFailure::answered(status, &body)),
      Err(HubError::Unreachable(_)) if tries < TRIES => tokio::time::sleep(Duration::from_secs(u64::from(tries))).await,
      Err(error) => return Err(error.into()),
    }
  }
}

fn have(answer: &Value, or: u64) -> u64 {
  answer["have"].as_u64().unwrap_or(or)
}

/// The next part's size: larger while one takes under a second, smaller when one takes long, so that little is lost
/// with a line that goes.
fn next(size: usize, took: Duration) -> usize {
  match took.as_millis() {
    0..1000 => (size * 2).min(LARGEST),
    1000..8000 => size,
    _ => (size / 2).max(SMALLEST),
  }
}

fn read(path: PathBuf, from: u64, size: usize) -> std::io::Result<Vec<u8>> {
  let mut file = std::fs::File::open(path)?;
  file.seek(SeekFrom::Start(from))?;
  let mut part = Vec::with_capacity(size);
  file.take(size as u64).read_to_end(&mut part)?;
  if part.is_empty() {
    return Err(std::io::Error::other("The file is shorter than it was."));
  }
  Ok(part)
}

fn called(mut hash: Sha256, key: &str) -> String {
  hash.update(key);
  hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn hash(path: &Path) -> std::io::Result<Sha256> {
  let (mut file, mut hash, mut piece) = (std::fs::File::open(path)?, Sha256::new(), vec![0u8; LARGEST]);
  loop {
    let n = file.read(&mut piece)?;
    if n == 0 {
      return Ok(hash);
    }
    hash.update(&piece[..n]);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::protocol::got;

  #[test]
  fn the_pages_name_goes_along_as_it_is_and_one_that_cannot_is_left_out() {
    let of = |key| {
      let mut headers = HeaderMap::new();
      named(&mut headers, key);
      headers.get("x-upload-named").map(|v| v.as_bytes().to_vec())
    };
    assert_eq!((of("box:9001-1"), of("a name\nof two lines"), of("short")), (Some(b"box:9001-1".to_vec()), None, None));
  }

  #[test]
  fn a_part_grows_on_a_fast_line_and_shrinks_on_a_slow_one_within_its_limits() {
    let fast = |size| next(size, Duration::from_millis(200));
    assert_eq!((fast(SMALLEST), fast(LARGEST), fast(LARGEST - 1)), (2 * SMALLEST, LARGEST, LARGEST));
    assert_eq!(next(2 * SMALLEST, Duration::from_secs(3)), 2 * SMALLEST);
    assert_eq!((next(2 * SMALLEST, Duration::from_secs(20)), next(SMALLEST, Duration::from_secs(80))), (SMALLEST, SMALLEST));
  }

  #[test]
  fn a_part_is_read_from_its_place_and_the_file_is_named_by_what_it_holds() {
    let path = std::env::temp_dir().join(format!("vocorum-parts-{}", std::process::id()));
    std::fs::write(&path, b"abcdefgh").unwrap();
    assert_eq!((read(path.clone(), 0, 3).unwrap(), read(path.clone(), 6, 3).unwrap()), (b"abc".to_vec(), b"gh".to_vec()));
    assert!(read(path.clone(), 8, 3).is_err());
    let hash = |key| called(hash(&path).unwrap(), key);
    assert_eq!(hash(""), "9c56cc51b374c3ba189210d5b6d4bf57790d351c96c47c02190ecf1e430635ab");
    assert_ne!(hash("another message"), hash(""));
    std::fs::remove_file(path).unwrap();
  }

  /// A hub that keeps the parts by the contract: one is taken only where the last one ended.
  #[derive(Default)]
  struct Hub {
    kept: std::cell::RefCell<Vec<u8>>,
    asked: std::cell::Cell<u32>,
  }

  impl Hub {
    /// `cut`: the request, counted from 1, that never gets there. `deaf`: the one whose answer is lost and which the app
    /// therefore sends again.
    async fn ask(&self, method: Method, to: String, body: Vec<u8>, cut: u32, deaf: u32) -> Result<Value, UploadFailure> {
      let n = self.asked.get() + 1;
      self.asked.set(n);
      if n == cut {
        return Err(UploadFailure { status: Some(0), message: "gone".into() });
      }
      let mut kept = self.kept.borrow_mut();
      if method == Method::POST {
        assert_eq!(to, "/up/done");
        return Ok(serde_json::json!({ "size": kept.len() }));
      }
      if to != format!("/up?at={}", kept.len()) {
        return Err(UploadFailure { status: Some(409), message: serde_json::json!({ "have": kept.len() }).to_string() });
      }
      kept.extend(&body);
      if n == deaf {
        // Sent again: the hub is past it by now.
        return Err(UploadFailure { status: Some(409), message: serde_json::json!({ "have": kept.len() }).to_string() });
      }
      Ok(serde_json::json!({ "have": kept.len() }))
    }
  }

  #[tokio::test]
  async fn an_upload_that_was_cut_goes_on_where_it_stopped_and_arrives_whole() {
    let whole: Vec<u8> = (0..3_000_000u32).map(|i| (i * 31 % 251) as u8).collect();
    let path = std::env::temp_dir().join(format!("vocorum-parts-whole-{}", std::process::id()));
    std::fs::write(&path, &whole).unwrap();
    let file = File { path: &path, size: whole.len() as u64, content_type: "image/jpeg", name: "a.jpg", key: "k", hash: None, begins: None, place: &away::place("own"), early: false };
    let (hub, told) = (Hub::default(), std::cell::RefCell::new(Vec::new()));
    let sent = |n| told.borrow_mut().push(n);
    let cut = rest(&file, "/up", 0, &sent, |m, to, body| hub.ask(m, to, body, 3, 0)).await;
    assert_eq!(cut.unwrap_err().status, Some(0));
    let had = hub.kept.borrow().len() as u64;
    assert!(had > 0 && had < file.size);
    told.borrow_mut().clear();
    let done = rest(&file, "/up", had, &sent, |m, to, body| hub.ask(m, to, body, 0, 4)).await.unwrap();
    assert_eq!(done["size"], file.size);
    assert!(*hub.kept.borrow() == whole);
    assert_eq!((told.borrow()[0], *told.borrow().last().unwrap()), (had, file.size));
    std::fs::remove_file(path).unwrap();
  }

  /// The hub on a line of its own, with the bytes `kept` that every line brings it. `carries`: how many of them this line
  /// takes before it says nothing any more and does not end either.
  async fn hub_on_a_line(kept: Arc<Mutex<Vec<u8>>>, mut carries: usize) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
      let mut open = Vec::new();
      while let Ok((mut socket, _)) = listener.accept().await {
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
          head.push(socket.read_u8().await.unwrap());
        }
        let head = String::from_utf8(head).unwrap().to_lowercase();
        let number = |after: &str| head.split_once(after).map_or(0, |(_, rest)| rest.split(|c: char| !c.is_ascii_digit()).next().unwrap().parse::<usize>().unwrap());
        let mut left = number("content-length: ");
        let follows = head.starts_with("post") || number("?at=") == kept.lock().unwrap().len();
        while left > 0 && carries > 0 {
          let mut bytes = vec![0; left.min(carries).min(64 * 1024)];
          let n = socket.read(&mut bytes).await.unwrap();
          (left, carries) = (left - n, carries - n);
          if follows {
            kept.lock().unwrap().extend(&bytes[..n]);
          }
        }
        if carries > 0 {
          let have = serde_json::json!({ "have": kept.lock().unwrap().len() }).to_string();
          let status = if follows { "200 OK" } else { "409 Conflict" };
          socket.write_all(format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{have}", have.len()).as_bytes()).await.unwrap();
        }
        open.push(socket);
      }
    });
    at
  }

  #[tokio::test]
  async fn a_part_that_stands_on_an_old_line_goes_on_over_the_new_one_from_what_the_hub_has() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let whole: Vec<u8> = (0..2_000_000u32).map(|i| (i * 31 % 251) as u8).collect();
    let path = std::env::temp_dir().join(format!("vocorum-parts-line-{}", std::process::id()));
    std::fs::write(&path, &whole).unwrap();
    let file = File { path: &path, size: whole.len() as u64, content_type: "image/jpeg", name: "a.jpg", key: "k", hash: None, begins: None, place: &away::place("own"), early: false };
    let kept = Arc::new(Mutex::new(Vec::new()));
    let (old, new) = (hub_on_a_line(kept.clone(), 1_000_000).await, hub_on_a_line(kept.clone(), usize::MAX).await);
    // The network changed as the line went silent, and the app has a new one.
    let now = || if kept.lock().unwrap().len() < 1_000_000 { old.clone() } else { new.clone() };
    let told = Mutex::new(Vec::new());
    let sent = |n| told.lock().unwrap().push(n);
    let sending = rest(&file, "/up", 0, &sent, |method, to, body| {
      let now = &now;
      let newer = move |old: &String| Some(now()).filter(|now| now != old);
      async move { asked(|| got(now(), Duration::from_millis(200), newer, |error| matches!(error, HubError::Unreachable(_)), |line: &String, _| over(line.clone(), method.clone(), to.clone(), body.clone()))).await }
    });
    let done = tokio::time::timeout(Duration::from_secs(10), sending).await.expect("it stood on the old line").unwrap();
    assert_eq!(done["have"], file.size);
    assert!(*kept.lock().unwrap() == whole);
    // Not a byte that had arrived went again: from the place where the line went silent, in the middle of a part.
    assert!(told.lock().unwrap().contains(&1_000_000));
    std::fs::remove_file(path).unwrap();
  }

  async fn over(line: String, method: Method, to: String, body: Vec<u8>) -> Result<(StatusCode, Vec<u8>), HubError> {
    let lost = |e: reqwest::Error| HubError::Unreachable(e.to_string());
    let answer = reqwest::Client::builder().no_proxy().build().unwrap().request(method, format!("{line}{to}")).body(body).send().await.map_err(lost)?;
    Ok((answer.status(), answer.bytes().await.map_err(lost)?.to_vec()))
  }

  #[tokio::test]
  async fn an_upload_that_is_ended_hears_what_the_page_wants_of_it() {
    let stop = Stop::default();
    for how in [End::GoesOn, End::Rests, End::Unwanted] {
      stop.end(how);
      assert_eq!(stop.ended().await, how);
    }
  }

  /// As a photo of the library waits for its turn, and then for its file (photos.rs), which only the phone's app is built with.
  #[tokio::test]
  async fn one_that_was_ended_before_its_turn_begins_nothing() {
    let turns = tokio::sync::Semaphore::new(1);
    for how in [End::GoesOn, End::Rests, End::Unwanted].repeat(20) {
      let (stop, began) = (Stop::default(), AtomicBool::new(false));
      stop.end(how);
      let turn = async {
        began.store(true, Ordering::SeqCst);
        turns.acquire().await
      };
      let ended = stop.waits(turn).await.err().map(|e| e.message);
      assert_eq!((ended.as_deref(), began.load(Ordering::SeqCst)), (Some(CANCELLED), false));
    }
    assert!(Stop::default().waits(turns.acquire()).await.is_ok());
  }

  #[tokio::test]
  async fn a_hub_that_never_agrees_where_it_is_ends_the_upload() {
    let path = std::env::temp_dir().join(format!("vocorum-parts-never-{}", std::process::id()));
    std::fs::write(&path, b"abc").unwrap();
    let file = File { path: &path, size: 3, content_type: "image/jpeg", name: "a.jpg", key: "k", hash: None, begins: None, place: &away::place("own"), early: false };
    let never = rest(&file, "/up", 0, &|_| (), |_, _, _| std::future::ready(Err(UploadFailure { status: Some(409), message: "{\"have\":0}".into() }))).await;
    assert_eq!(never.unwrap_err().status, Some(409));
    std::fs::remove_file(path).unwrap();
  }
}
