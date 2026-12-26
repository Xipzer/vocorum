// What is still on its way to the hub when he puts the iPhone or iPad away. The app goes on with it by itself for as long
// as iOS lets it run (`busy`, `awake`: about half a minute, less where nothing is under way). What is not there by then iOS
// sends: a request that carries a file's rest, or anything else with a body, made while the app is still in front, for iOS
// puts off for hours what an app asks for from the background (Away.swift). It stands there until the app has stopped
// sending the same thing: at the hub a newer request ends the one before it, so there is one sender at a time. Back in the
// app, iOS lets go of it and the app goes on from what the hub has by then. The hub passes over bytes it has already
// (`again=1`), since iOS sends the same request again after a cut line.
//
// The app's own uploads (parts.rs) are here for as long as they run. A file the page sends itself is put aside by the
// page (`away_keep`): nobody else can read it, and the page stands still while the app is away.

#![cfg_attr(not(target_os = "ios"), allow(dead_code))]

use std::collections::HashMap;
use std::future::Future;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use serde_json::{json, Value};
use tokio::sync::watch;

use crate::homes::Home;

const PATH: &str = "/client/uploads/parts/";
/// A piece of a file the page puts aside.
const PIECE: usize = 1024 * 1024;

/// What iOS is asked to do with the file it is given, which begins at this place of the upload. An error: why not, in fixed
/// words and numbers, for the hub's log.
type Ask = Box<dyn Fn(u64, PathBuf) -> BoxFuture<'static, Result<Value, String>> + Send + Sync>;

struct Up {
  name: String,
  file: PathBuf,
  /// Where the file begins in the upload: the page puts aside only what the hub lacks.
  from: u64,
  size: u64,
  have: AtomicU64,
  ask: Ask,
  /// Where the rest of it is written, under what name.
  rest: (PathBuf, String),
  /// The last one that was, and the place it begins at.
  written: Mutex<Option<(u64, PathBuf)>>,
  /// iOS has a request of it.
  given: AtomicBool,
  /// It is iOS's turn: the app sends nothing of it.
  handed: AtomicBool,
  /// The leaving in which iOS was last asked.
  tried: AtomicU64,
}

impl Up {
  fn new(home: &Home, upload: &str, file: &Path, from: u64, size: u64, have: u64) -> Arc<Up> {
    let (of, id, named) = (home.clone(), upload.to_string(), name(home, upload));
    let ask = move |at, rest: PathBuf| {
      let (of, name, path) = (of.clone(), named.clone(), format!("{PATH}{id}?at={at}&again=1"));
      Box::pin(async move { asks(&of, &name, "PUT", &path, "application/octet-stream", &rest).await }) as BoxFuture<'static, _>
    };
    Up::of(name(home, upload), file, from, size, have, Box::new(ask), (folder(home), upload.into()))
  }

  fn of(name: String, file: &Path, from: u64, size: u64, have: u64, ask: Ask, rest: (PathBuf, String)) -> Arc<Up> {
    Arc::new(Up { name, file: file.into(), from, size, have: have.into(), ask, rest, written: None.into(), given: false.into(), handed: false.into(), tried: 0.into() })
  }

  fn hand(&self, to_ios: bool) {
    self.handed.store(to_ios, Ordering::SeqCst);
    turned();
  }

  /// The app got nowhere with it. Whether iOS has it now.
  fn give_way(&self) -> bool {
    let given = self.given.load(Ordering::SeqCst);
    if given && !self.handed.load(Ordering::SeqCst) {
      self.hand(true);
      system::go(&self.name);
    }
    given
  }
}

impl Drop for Up {
  fn drop(&mut self) {
    if let Some((_, file)) = self.written.get_mut().unwrap_or_else(|e| e.into_inner()).take() {
      let _ = std::fs::remove_file(file);
    }
  }
}

/// A request to `home` as iOS makes it: `body` is a file, and goes when the app itself is gone.
async fn asks(home: &Home, name: &str, method: &str, path: &str, content_type: &str, body: &Path) -> Result<Value, String> {
  let hub = home.signed_in().ok_or("not signed in")?;
  let token = hub.token().await.map_err(|e| format!("no sign-in: {}", e.reason().unwrap_or("other")))?;
  let config = &hub.config;
  Ok(json!({
    "name": name,
    "method": method,
    "url": format!("https://{}{path}", config.socket().map_err(|_| "no address")?),
    "host": config.name,
    "ca": config.ca_der,
    "file": body,
    "headers": {
      "Host": config.origin().trim_start_matches("https://"),
      "Authorization": format!("Bearer {token}"),
      crate::hub::KEY_HEADER: config.key_id,
      "Content-Type": content_type,
    },
  }))
}

/// Told whenever a file goes to iOS, comes back, or is not here any more.
fn turns() -> &'static watch::Sender<()> {
  static TURNS: OnceLock<watch::Sender<()>> = OnceLock::new();
  TURNS.get_or_init(Default::default)
}

fn turned() {
  turns().send_replace(());
}

/// By `name`: two hubs may call an upload alike.
fn all() -> &'static Mutex<HashMap<String, Arc<Up>>> {
  static ALL: OnceLock<Mutex<HashMap<String, Arc<Up>>>> = OnceLock::new();
  ALL.get_or_init(Default::default)
}

fn ups() -> std::sync::MutexGuard<'static, HashMap<String, Arc<Up>>> {
  all().lock().unwrap_or_else(|e| e.into_inner())
}

/// When the page last brought a piece, of any file, or he left. It puts one file aside after the other, and begins only
/// once the hub knows the message: so after a whole file, and after his leaving, the next piece may be on its way.
static LAST: Mutex<Option<Instant>> = Mutex::new(None);

fn may_come() {
  *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
}

/// A page that brings nothing for a while has stopped.
fn still_coming() -> bool {
  LAST.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|last| last.elapsed() < Duration::from_secs(3))
}

fn name(home: &Home, upload: &str) -> String {
  format!("{} {upload}", home.label)
}

/// It stands in an address and in a file's name.
fn is_id(upload: &str) -> bool {
  (1..=80).contains(&upload.len()) && upload.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// An upload of the app's own, for as long as it runs.
pub struct Going(Arc<Up>);

impl Going {
  pub fn new(home: &Home, upload: &str, file: &Path, size: u64, have: u64) -> Going {
    let up = Up::new(home, upload, file, 0, size, have);
    ups().insert(name(home, upload), up.clone());
    Going(up)
  }

  pub fn has(&self, have: u64) {
    self.0.have.store(have, Ordering::SeqCst);
  }

  /// One request of it, only while the app sends it itself: dropped when it is iOS's turn, and made again after that.
  /// The hub then says where it is. `lost`: the hub was not reached.
  pub async fn here<T, F: Future<Output = T>>(&self, lost: impl Fn(&T) -> bool, request: impl Fn() -> F) -> T {
    here(|| self.0.handed.load(Ordering::SeqCst), |said| lost(said) && self.0.give_way(), request).await
  }
}

impl Drop for Going {
  fn drop(&mut self) {
    let mut ups = ups();
    // Another try of the same upload may stand in its place by now.
    if ups.get(&self.0.name).is_some_and(|now| Arc::ptr_eq(now, &self.0)) {
      ups.remove(&self.0.name);
      if self.0.given.load(Ordering::SeqCst) {
        system::stop(&self.0.name, || ());
      }
    }
    drop(ups);
    turned();
  }
}

/// `to_ios`: what the request said leaves it to iOS.
async fn here<T, F: Future<Output = T>>(handed: impl Fn() -> bool, to_ios: impl Fn(&T) -> bool, request: impl Fn() -> F) -> T {
  let mut turn = turns().subscribe();
  loop {
    if handed() {
      let _still = Counted::new(&STILL);
      while handed() {
        let _ = turn.changed().await;
      }
    }
    let taken = async {
      while !handed() {
        let _ = turn.changed().await;
      }
    };
    tokio::select! {
      biased;
      _ = taken => {}
      said = request() => if !to_ios(&said) {
        return said;
      },
    }
  }
}

// MARK: files the page sends itself

fn folder(home: &Home) -> PathBuf {
  home.dir.join("away")
}

/// A piece of a file whose upload the hub calls `upload`, at its place. `from`: the place of the first piece. With the
/// last one the file can go on without the page.
pub fn keep(home: &Home, upload: &str, from: u64, at: u64, size: u64, bytes: &[u8]) -> Result<(), String> {
  if !is_id(upload) || bytes.len() > PIECE || at < from || at + bytes.len() as u64 > size {
    return Err("Not a piece of an upload.".into());
  }
  let file = folder(home).join(format!("{upload}.kept"));
  let name = name(home, upload);
  if at == from {
    // A page that began anew, from another place than the one before: what stood here is not the file any more.
    forget(&mut ups(), &name, &file);
  }
  let length = add(&file, at - from, bytes).map_err(|e| e.to_string())?;
  if from + length == size {
    ups().entry(name).or_insert_with(|| Up::new(home, upload, &file, from, size, from));
  }
  may_come();
  if AWAY.load(Ordering::SeqCst) {
    stay_awake();
  }
  Ok(())
}

/// Not one of the app's own.
fn forget(ups: &mut HashMap<String, Arc<Up>>, name: &str, kept: &Path) {
  if ups.get(name).is_some_and(|up| up.file == kept) {
    ups.remove(name);
    turned();
  }
}

/// The file's length now. A piece that does not follow the last one is refused.
fn add(file: &Path, at: u64, bytes: &[u8]) -> std::io::Result<u64> {
  if let Some(folder) = file.parent() {
    std::fs::create_dir_all(folder)?;
  }
  if at == 0 {
    // Not written over: iOS may still have the one before under a name of its own (`rest_for`).
    let _ = std::fs::remove_file(file);
  }
  let mut kept = std::fs::OpenOptions::new().create(true).append(true).open(file)?;
  if kept.seek(SeekFrom::End(0))? != at {
    return Err(std::io::Error::other("a piece is missing"));
  }
  kept.write_all(bytes)?;
  Ok(at + bytes.len() as u64)
}

/// The upload is over, or not wanted any more. When this answers, iOS sends nothing of it: what he took back must not
/// arrive after all. The app's own uploads go on; the page ends them by their token.
pub async fn let_go(home: &Home, upload: &str) -> Result<(), String> {
  if !is_id(upload) {
    return Err("Not an upload.".into());
  }
  let kept = folder(home).join(format!("{upload}.kept"));
  forget(&mut ups(), &name(home, upload), &kept);
  let _ = std::fs::remove_file(kept);
  stopped(&name(home, upload)).await
}

/// iOS may have it from an earlier start of the app too.
async fn stopped(name: &str) -> Result<(), String> {
  let (tell, told) = tokio::sync::oneshot::channel();
  system::stop(name, move || tell.send(()).unwrap_or_default());
  tokio::time::timeout(Duration::from_secs(5), told).await.map_err(|_| "iOS still has the file.".to_string())?.map_err(|e| e.to_string())
}

/// What the page itself writes to an upload in parts, as it passes through the app; a part is `PUT <PATH><id>?at=<n>`. The
/// page runs on for some seconds after he left, and at the hub a newer part ends the one before it: so it goes only while it
/// is not iOS's turn, as the app's own do, and before the app sleeps it is ended. The hub then says where it is, and the page
/// goes on from there. `taken`: the hub took it; `lost`: the hub was not reached.
pub async fn part<T, F: Future<Output = T>>(home: &Home, path_and_query: &str, length: usize, request: impl Fn() -> F, taken: impl Fn(&T) -> bool, lost: impl Fn(&T) -> bool) -> T {
  let part = path_and_query.strip_prefix(PATH).and_then(|rest| rest.split_once('?'));
  let Some((name, query)) = part.map(|(upload, query)| (name(home, upload), query)) else { return here(sleeping, |_| false, request).await };
  let up = || ups().get(&name).cloned();
  let said = here(|| sleeping() || up().is_some_and(|up| up.handed.load(Ordering::SeqCst)), |said| lost(said) && up().is_some_and(|up| up.give_way()), request).await;
  if let Some(at) = query.split('&').find_map(|part| part.strip_prefix("at=")?.parse::<u64>().ok()).filter(|_| taken(&said)) {
    if let Some(up) = up() {
      up.have.fetch_max(at + length as u64, Ordering::SeqCst);
    }
  }
  said
}

/// What a page left here that has ended since: it puts its files aside anew. What iOS was given goes away when iOS says
/// that it is over; it gives up after seven days.
pub fn tidy(home: &Home) {
  for file in std::fs::read_dir(folder(home)).into_iter().flatten().flatten() {
    let old = || file.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|t| t.as_secs() > 8 * 24 * 3600);
    if file.path().extension().is_some_and(|e| e == "kept") || old() {
      let _ = std::fs::remove_file(file.path());
    }
  }
}

// MARK: he leaves, and is back

/// A name of its own each time: iOS may still be reading what an earlier start of the app gave it of the same upload, and
/// other bytes put in its place would become part of his file.
fn rest_of(folder: &Path, upload: &str) -> PathBuf {
  static NEXT: AtomicU64 = AtomicU64::new(0);
  let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
  folder.join(format!("{upload}-{now}-{}.rest", NEXT.fetch_add(1, Ordering::SeqCst)))
}

/// The rest of it as a file of iOS's own, for the hub has `have`; and the place it begins at. What lies here already serves
/// again (the file itself, or the rest of the last leaving), as long as no more than a sixteenth goes up twice, which the hub
/// passes over. So he leaves within a second of Send, or pulls down Control Centre, and no film is written for that; and iOS
/// is asked while the app is still in front.
fn rest_for(up: &Up, have: u64) -> std::io::Result<(u64, PathBuf)> {
  let to = rest_of(&up.rest.0, &up.rest.1);
  std::fs::create_dir_all(&up.rest.0)?;
  // Another name for the same bytes, or a copy, which on the iPhone's disk is a clone.
  let same = |file: &Path| std::fs::hard_link(file, &to).or_else(|_| std::fs::copy(file, &to).map(drop));
  let mut written = up.written.lock().unwrap_or_else(|e| e.into_inner());
  let mut here = vec![(up.from, up.file.clone())];
  here.extend(written.clone());
  here.retain(|(at, _)| *at <= have && have - at <= (up.size - have) / 16);
  if let Some((at, file)) = here.into_iter().max_by_key(|(at, _)| *at) {
    return same(&file).map(|()| (at, to.clone()));
  }
  if let Some((_, old)) = written.take() {
    let _ = std::fs::remove_file(old);
  }
  let rest = to.with_extension("kept");
  if let Err(e) = cut(&up.file, have - up.from, &rest).and_then(|()| same(&rest)) {
    let _ = std::fs::remove_file(rest);
    return Err(e);
  }
  *written = Some((have, rest));
  Ok((have, to))
}

/// `file` from `at` on, into `rest`.
fn cut(file: &Path, at: u64, rest: &Path) -> std::io::Result<()> {
  let (mut from, mut to) = (std::fs::File::open(file)?, std::fs::File::create(rest)?);
  from.seek(SeekFrom::Start(at))?;
  let mut piece = vec![0u8; PIECE];
  loop {
    match from.read(&mut piece)? {
      0 => return Ok(()),
      n => to.write_all(&piece[..n])?,
    }
  }
}

/// From the moment he begins to leave until the app is in front again. A pull of Control Centre counts: whether he goes on
/// from there to another app shows only when it is too late to ask iOS for anything.
static AWAY: AtomicBool = AtomicBool::new(false);
/// The app is in the background.
static GONE: AtomicBool = AtomicBool::new(false);
/// iOS is about to stop the app, or has.
static SLEEPS: AtomicBool = AtomicBool::new(false);
/// How often he has left.
static LEAVINGS: AtomicU64 = AtomicU64::new(0);
/// `awake` runs.
static AWAKE: AtomicBool = AtomicBool::new(false);
/// What the app writes to a hub just now, and how many of those wait because it is iOS's turn.
static BUSY: AtomicUsize = AtomicUsize::new(0);
static STILL: AtomicUsize = AtomicUsize::new(0);

struct Counted(&'static AtomicUsize);

impl Counted {
  fn new(of: &'static AtomicUsize) -> Counted {
    of.fetch_add(1, Ordering::SeqCst);
    Counted(of)
  }
}

impl Drop for Counted {
  fn drop(&mut self) {
    self.0.fetch_sub(1, Ordering::SeqCst);
  }
}

/// Something of his on its way to a hub: the app runs on for it when he leaves, for as long as this is kept.
pub struct Busy(#[allow(dead_code)] Counted);

pub fn busy() -> Busy {
  let busy = Busy(Counted::new(&BUSY));
  if AWAY.load(Ordering::SeqCst) {
    stay_awake();
  }
  busy
}

impl Drop for Busy {
  fn drop(&mut self) {
    // The next step of the same thing (the message, once its voice note is up) follows on its heels.
    may_come();
  }
}

fn sleeping() -> bool {
  SLEEPS.load(Ordering::SeqCst)
}

/// Once the app is about to be stopped.
pub async fn sleeps() {
  let mut turn = turns().subscribe();
  while !sleeping() {
    let _ = turn.changed().await;
  }
}

/// `request`, ended by the app itself before it sleeps (None): one that is left open stands at the hub for minutes, and the
/// next one waits behind it.
pub async fn before_sleep<T>(request: impl Future<Output = T>) -> Option<T> {
  tokio::select! {
    biased;
    said = request => Some(said),
    _ = sleeps() => None,
  }
}

fn stay_awake() {
  if !sleeping() && !AWAKE.swap(true, Ordering::SeqCst) {
    system::hold();
    tauri::async_runtime::spawn(awake());
  }
}

/// While he is away and something is under way: the app is kept awake, and what is whole here and not yet at the hub gets a
/// request of iOS's own beside it, also what the page brings meanwhile.
async fn awake() {
  let more = || still_coming() || BUSY.load(Ordering::SeqCst) > STILL.load(Ordering::SeqCst);
  loop {
    while AWAY.load(Ordering::SeqCst) && !sleeping() {
      // Asked first: a file that becomes whole after this is found below or in the next round.
      let (more, leaving) = (more(), LEAVINGS.load(Ordering::SeqCst));
      let going: Vec<_> = ups().values().filter(|up| up.have.load(Ordering::SeqCst) < up.size && up.tried.load(Ordering::SeqCst) != leaving).cloned().collect();
      futures_util::future::join_all(going.iter().map(|up| give(up, leaving))).await;
      if !more && GONE.load(Ordering::SeqCst) {
        break;
      }
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    if sleeping() {
      // The last words get out: that a request is ended, and the app's to iOS.
      tokio::time::sleep(Duration::from_secs(1)).await;
    } else if AWAY.load(Ordering::SeqCst) {
      // Nobody here sends any more.
      to_ios(|up| up.given.load(Ordering::SeqCst));
    }
    // Back in the app, Away.swift has ended it already; he may have left again since.
    if sleeping() || AWAY.load(Ordering::SeqCst) {
      system::rest();
    }
    AWAKE.store(false, Ordering::SeqCst);
    if !AWAY.load(Ordering::SeqCst) || sleeping() || !more() || AWAKE.swap(true, Ordering::SeqCst) {
      return;
    }
    system::hold();
  }
}

/// From here on iOS sends these.
fn to_ios(which: impl Fn(&Up) -> bool) {
  ups().values().filter(|up| which(up)).for_each(|up| up.handed.store(true, Ordering::SeqCst));
  turned();
  // Also those whose upload is not known here any more.
  system::go("");
}

/// The app has them again.
fn from_ios(which: impl Fn(&Up) -> bool) {
  ups().values().filter(|up| which(up)).for_each(|up| up.handed.store(false, Ordering::SeqCst));
  turned();
}

async fn give(up: &Arc<Up>, leaving: u64) {
  up.tried.store(leaving, Ordering::SeqCst);
  if let Err(why) = hand_over(up, leaving).await {
    if let Some(why) = why {
      tell(&up.name, &format!("not made: {why}; {} of {} bytes left", up.size - up.have.load(Ordering::SeqCst), up.size));
    }
  }
}

/// iOS gets a request for the rest of it, beside the app, which goes on. An error: why not; none, where it is not needed any more.
async fn hand_over(up: &Arc<Up>, leaving: u64) -> Result<(), Option<String>> {
  let (of, have) = (up.clone(), up.have.load(Ordering::SeqCst));
  if have < up.from {
    return Err(Some("the hub has less than the page put aside".into()));
  }
  let written = tokio::task::spawn_blocking(move || rest_for(&of, have)).await.map_err(|_| "not written".to_string())?;
  let (at, rest) = written.map_err(|e| format!("not written: {:?} {}", e.kind(), e.raw_os_error().unwrap_or(0)))?;
  let asked = given_to_ios(up, leaving, (up.ask)(at, rest.clone()).await);
  if asked.is_err() {
    let _ = std::fs::remove_file(rest);
  }
  asked
}

fn given_to_ios(up: &Arc<Up>, leaving: u64, job: Result<Value, String>) -> Result<(), Option<String>> {
  let job = job?;
  let ups = ups();
  // It is up meanwhile, or the page put the file aside anew: these are not its bytes. Or he is back.
  if !ups.get(&up.name).is_some_and(|now| Arc::ptr_eq(now, up)) || !AWAY.load(Ordering::SeqCst) || LEAVINGS.load(Ordering::SeqCst) != leaving {
    return Err(None);
  }
  up.given.store(true, Ordering::SeqCst);
  if !system::send(&job) {
    up.given.store(false, Ordering::SeqCst);
    return Err(Some("not understood".into()));
  }
  // The app went to sleep over it.
  if up.handed.load(Ordering::SeqCst) {
    system::go(&up.name);
  }
  Ok(())
}

/// A line about what became of a request, for the hub's log of this device: counts and codes, in the signs the hub keeps
/// and no longer than it keeps them (src/ui-bundles.ts). What matters most stands first.
fn tell(which: &str, line: &str) {
  let line: String = line.chars().filter(|c| c.is_ascii_alphanumeric() || " .,:;()-".contains(*c)).take(200).collect();
  if !line.is_empty() {
    eprintln!("[vocorum] away: {line}");
    system::tell(which, line);
  }
}

fn leaves() {
  if !AWAY.swap(true, Ordering::SeqCst) {
    LEAVINGS.fetch_add(1, Ordering::SeqCst);
  }
  may_come();
  stay_awake();
}

fn gone() {
  GONE.store(true, Ordering::SeqCst);
  leaves();
}

/// iOS stops the app in some seconds.
fn ends() {
  SLEEPS.store(true, Ordering::SeqCst);
  to_ios(|_| true);
}

/// On the screen, and perhaps still behind the lock or a question of the system.
fn front() {
  GONE.store(false, Ordering::SeqCst);
  SLEEPS.store(false, Ordering::SeqCst);
  from_ios(|up| !up.given.load(Ordering::SeqCst));
}

fn back() {
  AWAY.store(false, Ordering::SeqCst);
  front();
  // iOS says of each request that it has let go of it (`over`). Should it not, the app does not wait for ever.
  tauri::async_runtime::spawn(async {
    tokio::time::sleep(Duration::from_secs(5)).await;
    if !AWAY.load(Ordering::SeqCst) {
      from_ios(|_| true);
    }
  });
}

/// iOS sends it, unasked: it had a line to the hub already.
fn began(which: &str) {
  if let Some(up) = ups().get(which) {
    up.hand(true);
  }
}

/// iOS is done with it, however it ended.
fn over(which: &str) {
  if let Some(up) = ups().get(which) {
    up.given.store(false, Ordering::SeqCst);
    up.hand(false);
  }
}

#[cfg(target_os = "ios")]
mod system {
  use std::sync::OnceLock;

  use tauri::AppHandle;
  pub use vocorum_photos::away::{go, hold, rest, send, stop};
  use vocorum_photos::away::{self, News};

  static APP: OnceLock<AppHandle> = OnceLock::new();

  pub fn watch(app: &AppHandle) {
    crate::homes::shell(app).all().iter().for_each(super::tidy);
    let _ = APP.set(app.clone());
    away::watch(|news| match news {
      News::Leaves => super::leaves(),
      News::Gone => super::gone(),
      News::Ends => super::ends(),
      News::Front => super::front(),
      News::Back => super::back(),
      News::Began(which) => super::began(&which),
      News::Over(which, line) => {
        super::over(&which);
        super::tell(&which, &line);
      }
    });
  }

  pub fn tell(which: &str, line: String) {
    let label = which.split(' ').next().unwrap_or_default();
    let Some(home) = APP.get().and_then(|app| crate::homes::shell(app).of(label)) else { return };
    tauri::async_runtime::spawn(async move { crate::reports::event(&home, "sent-on", line).await });
  }
}
#[cfg(target_os = "ios")]
pub use system::watch;

#[cfg(not(target_os = "ios"))]
mod system {
  /// What a test asks after.
  #[cfg(test)]
  pub static SAID: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

  fn note(_said: String) {
    #[cfg(test)]
    SAID.lock().unwrap().push(_said);
  }

  pub fn send(job: &serde_json::Value) -> bool {
    note(format!("send {}", job["name"].as_str().unwrap_or_default()));
    true
  }
  pub fn go(which: &str) {
    note(format!("go {which}").trim().into());
  }
  pub fn stop(which: &str, done: impl FnOnce() + Send + 'static) {
    note(format!("stop {which}"));
    done();
  }
  pub fn hold() {
    note("hold".into());
  }
  pub fn rest() {
    note("rest".into());
  }
  pub fn tell(_which: &str, line: String) {
    note(format!("tell {line}"));
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// He leaves and comes back for the whole app: one test at a time.
  async fn alone() -> tokio::sync::MutexGuard<'static, ()> {
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let one = ONE.lock().await;
    back();
    within(4, || !AWAKE.load(Ordering::SeqCst)).await;
    ups().clear();
    *LAST.lock().unwrap() = None;
    system::SAID.lock().unwrap().clear();
    one
  }

  fn said() -> Vec<String> {
    system::SAID.lock().unwrap().clone()
  }

  fn has(what: &str) -> bool {
    said().iter().any(|said| said == what)
  }

  async fn within(seconds: u64, is: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(seconds);
    while !is() {
      assert!(Instant::now() < until, "not within {seconds} s: {:?}", said());
      tokio::time::sleep(Duration::from_millis(5)).await;
    }
  }

  async fn done<T>(runs: tokio::task::JoinHandle<T>) -> T {
    tokio::time::timeout(Duration::from_secs(5), runs).await.unwrap_or_else(|_| panic!("it stands still: {:?}", said())).unwrap()
  }

  /// An upload of ten bytes of which the hub has four.
  fn film(name: &str) -> Going {
    let folder = std::env::temp_dir().join(format!("vocorum-leaves-{}-{name}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("film"), b"0123456789").unwrap();
    let ask: Ask = Box::new({
      let name = name.to_string();
      move |_, _| {
        let name = name.clone();
        Box::pin(async move { Ok(json!({ "name": name })) })
      }
    });
    let up = Up::of(name.into(), &folder.join("film"), 0, 10, 4, ask, (folder, "u".into()));
    ups().insert(name.into(), up.clone());
    Going(up)
  }

  /// The app's own request for it, which answers once it is `done`; and how often it was made.
  fn sends(going: &Arc<Going>, done: &Arc<AtomicBool>, lost: bool) -> (tokio::task::JoinHandle<bool>, Arc<AtomicU64>) {
    let (made, going, done) = (Arc::new(AtomicU64::new(0)), going.clone(), done.clone());
    let count = made.clone();
    let runs = tokio::spawn(async move {
      let _busy = busy();
      going.here(|lost| *lost, || {
        let (n, done) = (count.fetch_add(1, Ordering::SeqCst), done.clone());
        async move {
          while !done.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(5)).await;
          }
          lost && n == 0
        }
      }).await
    });
    (runs, made)
  }

  #[tokio::test]
  async fn he_leaves_and_the_app_goes_on_until_ios_ends_it_and_then_ios_sends() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("a")), Arc::new(AtomicBool::new(false)));
    let (runs, made) = sends(&going, &there, false);
    within(2, || made.load(Ordering::SeqCst) == 1).await;
    leaves();
    // While the app is still in front.
    within(2, || has("send a")).await;
    gone();
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(!going.0.handed.load(Ordering::SeqCst) && !has("go") && !has("rest"), "{:?}", said());
    ends();
    assert!(going.0.handed.load(Ordering::SeqCst) && has("go"));
    within(2, || has("rest")).await;
    there.store(true, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!runs.is_finished(), "two send one file");
    front();
    back();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!runs.is_finished(), "iOS has not let go of it");
    over("a");
    assert!(!done(runs).await);
    assert_eq!(made.load(Ordering::SeqCst), 2);
  }

  #[tokio::test]
  async fn what_the_app_brings_there_itself_ios_never_sends_and_nothing_keeps_the_app_awake() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("b")), Arc::new(AtomicBool::new(false)));
    let (runs, made) = sends(&going, &there, false);
    leaves();
    gone();
    within(2, || has("send b")).await;
    // Longer than the time in which something new may begin.
    tokio::time::sleep(Duration::from_millis(3300)).await;
    assert!(!has("rest"), "{:?}", said());
    there.store(true, Ordering::SeqCst);
    done(runs).await;
    drop(going);
    assert_eq!((made.load(Ordering::SeqCst), has("stop b")), (1, true));
    within(4, || has("rest")).await;
    let said = said();
    assert!(said.iter().position(|s| s == "stop b") < said.iter().position(|s| s == "go"), "{said:?}");
    assert!(!sleeping(), "what the page begins in a call goes on");
  }

  #[tokio::test]
  async fn a_look_at_control_centre_cuts_nothing_and_he_may_leave_again_at_once() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("c")), Arc::new(AtomicBool::new(false)));
    let (runs, made) = sends(&going, &there, false);
    leaves();
    within(2, || has("send c")).await;
    back();
    leaves();
    gone();
    within(2, || said().iter().filter(|s| *s == "send c").count() == 2).await;
    there.store(true, Ordering::SeqCst);
    done(runs).await;
    assert_eq!(made.load(Ordering::SeqCst), 1);
  }

  #[tokio::test]
  async fn a_line_that_is_gone_leaves_it_to_ios_and_no_two_send_it() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("d")), Arc::new(AtomicBool::new(false)));
    let (runs, made) = sends(&going, &there, true);
    leaves();
    gone();
    within(2, || has("send d")).await;
    there.store(true, Ordering::SeqCst);
    within(2, || has("go d")).await;
    assert_eq!((made.load(Ordering::SeqCst), runs.is_finished()), (1, false));
    // iOS began another by itself.
    let other = film("e");
    began("e");
    assert!(other.0.handed.load(Ordering::SeqCst));
    over("d");
    assert!(!done(runs).await);
  }

  #[tokio::test]
  async fn why_ios_was_not_asked_is_said_in_words_the_hub_keeps_and_the_app_goes_on() {
    let _one = alone().await;
    let going = film("f");
    std::fs::remove_file(&going.0.file).unwrap();
    leaves();
    within(2, || said().iter().any(|s| s.starts_with("tell"))).await;
    let line = said().into_iter().find(|s| s.starts_with("tell")).unwrap();
    assert_eq!(line, "tell not made: not written: NotFound 2; 6 of 10 bytes left");
    assert!(line.chars().all(|c| c.is_ascii_alphanumeric() || " .,:;()-".contains(c)));
    assert!(!going.0.handed.load(Ordering::SeqCst) && !going.0.given.load(Ordering::SeqCst));
  }

  #[tokio::test]
  async fn a_line_for_the_hub_has_only_what_the_hub_keeps_of_it() {
    let _one = alone().await;
    tell("f x", &format!("status 200, no error_; {}", "let go 25 s; ".repeat(40)));
    let line = said().pop().unwrap();
    assert!(line.starts_with("tell status 200, no error; let go") && line.len() == 205, "{line}");
  }

  #[cfg(unix)]
  #[tokio::test]
  async fn ios_gets_a_name_for_what_lies_here_and_a_new_file_only_where_too_much_would_go_twice() {
    use std::os::unix::fs::MetadataExt;
    let _one = alone().await;
    let folder = std::env::temp_dir().join(format!("vocorum-rest-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let film: Vec<u8> = (0..100).collect();
    std::fs::write(folder.join("film"), &film).unwrap();
    let up = Up::of("r".into(), &folder.join("film"), 0, 100, 0, Box::new(|_, _| Box::pin(async { Err(String::new()) })), (folder.clone(), "u".into()));
    let of = |have| {
      let (at, rest) = rest_for(&up, have).unwrap();
      assert_eq!(std::fs::read(&rest).unwrap(), film[at as usize..]);
      let is = std::fs::metadata(&rest).unwrap().ino();
      std::fs::remove_file(rest).unwrap();
      (at, is)
    };
    let itself = std::fs::metadata(folder.join("film")).unwrap().ino();
    assert_eq!([of(0), of(5)], [(0, itself); 2]);
    let half = of(50);
    assert!(half.0 == 50 && half.1 != itself);
    // Control Centre, a little later.
    assert_eq!(of(52), half);
    assert_eq!(of(80).0, 80);
    // The page puts the file aside anew: what iOS has stays as it is.
    let (_, given) = rest_for(&up, 0).unwrap();
    add(&folder.join("film"), 0, b"other").unwrap();
    assert_eq!(std::fs::read(given).unwrap(), film);
    drop(up);
    assert!(!std::fs::read_dir(&folder).unwrap().flatten().any(|f| f.path().extension().is_some_and(|e| e == "kept")));
    std::fs::remove_dir_all(folder).unwrap();
  }

  #[tokio::test]
  async fn a_message_on_its_way_keeps_the_app_awake_and_is_ended_before_it_sleeps() {
    let _one = alone().await;
    let sent = tokio::spawn(async {
      let _busy = busy();
      before_sleep(tokio::time::sleep(Duration::from_millis(3500))).await
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    leaves();
    gone();
    tokio::time::sleep(Duration::from_millis(3200)).await;
    assert!(has("hold") && !has("rest"), "{:?}", said());
    assert_eq!(done(sent).await, Some(()));
    let stands = tokio::spawn(before_sleep(std::future::pending::<()>()));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!stands.is_finished());
    ends();
    assert_eq!(done(stands).await, None);
  }

  #[tokio::test]
  async fn another_try_of_an_upload_is_not_forgotten_with_the_one_before() {
    let _one = alone().await;
    let (first, second) = (film("g"), film("g"));
    drop(first);
    assert!(Arc::ptr_eq(ups().get("g").unwrap(), &second.0));
  }

  #[test]
  fn a_file_is_put_aside_piece_by_piece_and_only_its_end_is_handed_over() {
    let folder = std::env::temp_dir().join(format!("vocorum-away-{}", std::process::id()));
    let (kept, rest) = (folder.join("u.kept"), folder.join("u.rest"));
    assert_eq!(add(&kept, 0, b"abcd").unwrap(), 4);
    assert!(add(&kept, 5, b"f").is_err());
    assert_eq!(add(&kept, 4, b"efgh").unwrap(), 8);
    cut(&kept, 5, &rest).unwrap();
    assert_eq!(std::fs::read(&rest).unwrap(), b"fgh");
    // From the start again: a page that began anew.
    assert_eq!(add(&kept, 0, b"xy").unwrap(), 2);
    assert_eq!(std::fs::read(&kept).unwrap(), b"xy");
    std::fs::remove_dir_all(folder).unwrap();
  }

  #[test]
  fn what_ios_reads_is_never_written_over() {
    let folder = Path::new("away");
    let (one, two) = (rest_of(folder, "u"), rest_of(folder, "u"));
    assert_ne!(one, two);
    assert!([one, two].iter().all(|rest| rest.parent() == Some(folder) && rest.extension().is_some_and(|e| e == "rest")));
  }

  #[test]
  fn an_upload_is_named_by_the_hub_and_nothing_else_becomes_a_file() {
    assert!(is_id("a3F-_9") && !is_id("") && !is_id("../secret") && !is_id("a/b") && !is_id(&"a".repeat(81)));
  }
}
