// Files that are still going up when he puts the iPhone or iPad away. iOS stops the app half a minute later, so what the
// hub lacks of each is written into a file of its own and given to iOS as one request (Away.swift). Back in the app,
// iOS lets go of them and the app goes on from what the hub has by then. The hub passes over bytes it has already
// (`again=1`), since iOS sends the same request again after a cut line.
//
// The app's own uploads (parts.rs) are here for as long as they run. A file the page sends itself is put aside by the
// page (`away_keep`): nobody else can read it, and the page stands still while the app is away.

#![cfg_attr(not(target_os = "ios"), allow(dead_code))]

use std::collections::HashMap;
use std::future::Future;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::watch;

use crate::homes::Home;

const PATH: &str = "/client/uploads/parts/";
/// A piece of a file the page puts aside.
const PIECE: usize = 1024 * 1024;

struct Up {
  home: Home,
  upload: String,
  file: PathBuf,
  /// Where the file begins in the upload: the page puts aside only what the hub lacks.
  from: u64,
  size: u64,
  have: AtomicU64,
  /// iOS has it.
  handed: AtomicBool,
  /// How often it was handed over: he can leave, come back and leave again while the file is still being written.
  times: AtomicU64,
}

impl Up {
  fn new(home: &Home, upload: &str, file: &Path, from: u64, size: u64, have: u64) -> Arc<Up> {
    Arc::new(Up { home: home.clone(), upload: upload.into(), file: file.into(), from, size, have: have.into(), handed: false.into(), times: 0.into() })
  }

  fn hand(&self, to_ios: bool) {
    self.handed.store(to_ios, Ordering::SeqCst);
    turned();
  }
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

  /// One request of it, only while the app sends it itself: dropped when iOS takes it over, and made again after that.
  /// The hub then says where it is.
  pub async fn here<T, F: Future<Output = T>>(&self, request: impl Fn() -> F) -> T {
    here(|| self.0.handed.load(Ordering::SeqCst), request).await
  }
}

impl Drop for Going {
  fn drop(&mut self) {
    ups().remove(&name(&self.0.home, &self.0.upload));
    turned();
  }
}

async fn here<T, F: Future<Output = T>>(handed: impl Fn() -> bool, request: impl Fn() -> F) -> T {
  let mut turn = turns().subscribe();
  loop {
    while handed() {
      let _ = turn.changed().await;
    }
    let taken = async {
      while !handed() {
        let _ = turn.changed().await;
      }
    };
    tokio::select! {
      biased;
      _ = taken => {}
      said = request() => return said,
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
  let mut kept = std::fs::OpenOptions::new().create(true).write(true).truncate(at == 0).open(file)?;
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
#[cfg(target_os = "ios")]
async fn stopped(name: &str) -> Result<(), String> {
  let (tell, told) = tokio::sync::oneshot::channel();
  vocorum_photos::away::stop(name, move || drop(tell.send(())));
  tokio::time::timeout(Duration::from_secs(5), told).await.map_err(|_| "iOS still has the file.".to_string())?.map_err(|e| e.to_string())
}
#[cfg(not(target_os = "ios"))]
async fn stopped(_name: &str) -> Result<(), String> {
  Ok(())
}

/// A part of a file the page itself sends, as it passes through the app: `PUT <PATH><id>?at=<n>`. The page runs on for
/// some seconds after he left, and at the hub a newer part ends the one before it: so it goes only while iOS does not have
/// the file, as the app's own do. The hub then says where it is, and the page goes on from there. `taken`: the hub took it.
pub async fn part<T, F: Future<Output = T>>(home: &Home, path_and_query: &str, length: usize, request: impl Fn() -> F, taken: impl Fn(&T) -> bool) -> T {
  let part = path_and_query.strip_prefix(PATH).and_then(|rest| rest.split_once('?'));
  let Some((name, query)) = part.map(|(upload, query)| (name(home, upload), query)) else { return request().await };
  let said = here(|| ups().get(&name).is_some_and(|up| up.handed.load(Ordering::SeqCst)), request).await;
  if let Some(at) = query.split('&').find_map(|part| part.strip_prefix("at=")?.parse::<u64>().ok()).filter(|_| taken(&said)) {
    if let Some(up) = ups().get(&name) {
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

/// `file` from `at` on, into `rest`.
fn cut(file: &Path, at: u64, rest: &Path) -> std::io::Result<()> {
  if let Some(folder) = rest.parent() {
    std::fs::create_dir_all(folder)?;
  }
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

#[cfg(target_os = "ios")]
mod ios {
  use std::collections::HashSet;

  use serde_json::json;
  use tauri::AppHandle;
  use vocorum_photos::away::{self, News};

  use super::*;

  static AWAY: AtomicBool = AtomicBool::new(false);
  /// How often he has left.
  static LEAVINGS: AtomicU64 = AtomicU64::new(0);

  pub fn watch(app: &AppHandle) {
    crate::homes::shell(app).all().iter().for_each(tidy);
    let app = app.clone();
    away::watch(move |news| match news {
      News::Away(true) => {
        AWAY.store(true, Ordering::SeqCst);
        let leaving = LEAVINGS.fetch_add(1, Ordering::SeqCst) + 1;
        may_come();
        tauri::async_runtime::spawn(left(app.clone(), leaving));
      }
      News::Away(false) => {
        AWAY.store(false, Ordering::SeqCst);
        // iOS says of each file that it has let go of it (`Over`). Should it not, the app does not wait for ever.
        tauri::async_runtime::spawn(async {
          tokio::time::sleep(Duration::from_secs(5)).await;
          if !AWAY.load(Ordering::SeqCst) {
            ups().values().for_each(|up| up.hand(false));
          }
        });
      }
      News::Over(which) => {
        if let Some(up) = ups().get(&which) {
          up.hand(false);
        }
      }
    });
  }

  /// Everything that is whole goes to iOS, and what the page is still putting aside as soon as it is whole: the app stays
  /// awake for that as long as iOS lets it.
  async fn left(app: AppHandle, leaving: u64) {
    let (mut hold, mut given) = (None, HashSet::new());
    while AWAY.load(Ordering::SeqCst) && LEAVINGS.load(Ordering::SeqCst) == leaving {
      // Asked first: a file that becomes whole after this is found below or in the next round.
      let more = still_coming();
      let going: Vec<_> = ups().iter().filter(|(name, up)| up.have.load(Ordering::SeqCst) < up.size && !given.contains(*name)).map(|(name, up)| (name.clone(), up.clone())).collect();
      if hold.is_none() && (more || !going.is_empty()) {
        hold = Some(crate::photos::held(&app).await);
      }
      futures_util::future::join_all(going.iter().map(|(_, up)| give(up))).await;
      given.extend(going.into_iter().map(|(name, _)| name));
      if !more {
        break;
      }
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
  }

  async fn give(up: &Arc<Up>) {
    // First of all, so that no part is on its way while it is asked how far the hub is.
    up.hand(true);
    let time = up.times.fetch_add(1, Ordering::SeqCst) + 1;
    let rest = rest_of(&folder(&up.home), &up.upload);
    if let Err(why) = hand_over(up, time, &rest).await {
      eprintln!("[vocorum] away: a file stays with the app: {why}");
      let _ = std::fs::remove_file(rest);
      // Unless he has left once more since: then that hand-over has it.
      if up.times.load(Ordering::SeqCst) == time {
        up.hand(false);
      }
    }
  }

  async fn hand_over(up: &Arc<Up>, time: u64, rest: &Path) -> Result<(), String> {
    let hub = up.home.signed_in().ok_or("not signed in")?;
    let token = hub.token().await.map_err(|e| e.message())?;
    let (have, file) = (up.have.load(Ordering::SeqCst), up.file.clone());
    let (to, at) = (rest.to_path_buf(), have.checked_sub(up.from).ok_or("the hub has less than the page put aside")?);
    tokio::task::spawn_blocking(move || cut(&file, at, &to)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    let config = &hub.config;
    let job = json!({
      "upload": name(&up.home, &up.upload),
      "url": format!("https://{}{PATH}{}?at={have}&again=1", config.socket()?, up.upload),
      "host": config.name,
      "ca": config.ca_der,
      "file": rest,
      "headers": {
        "Host": config.origin().trim_start_matches("https://"),
        "Authorization": format!("Bearer {token}"),
        crate::hub::KEY_HEADER: config.key_id,
        "Content-Type": "application/octet-stream",
      },
    });
    // Written while the page put the file aside anew: these are not its bytes.
    if !ups().get(&name(&up.home, &up.upload)).is_some_and(|now| Arc::ptr_eq(now, up)) {
      return Err("it is over, or began anew".into());
    }
    if !AWAY.load(Ordering::SeqCst) || up.times.load(Ordering::SeqCst) != time || !away::send(&job) {
      return Err("he is back".into());
    }
    eprintln!("[vocorum] away: iOS sends the last {} of {} bytes", up.size - have, up.size);
    Ok(())
  }
}
#[cfg(target_os = "ios")]
pub use ios::watch;

#[cfg(test)]
mod tests {
  use super::*;

  #[tokio::test]
  async fn a_request_ends_when_ios_takes_the_file_and_is_made_again_when_he_is_back() {
    let (handed, asked) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicU64::new(0)));
    let hand = |to_ios| {
      handed.store(to_ios, Ordering::SeqCst);
      turned();
    };
    let (theirs, count) = (handed.clone(), asked.clone());
    let going = tokio::spawn(async move {
      here(|| theirs.load(Ordering::SeqCst), || {
        let n = count.fetch_add(1, Ordering::SeqCst);
        async move {
          if n == 0 {
            std::future::pending::<()>().await;
          }
          n
        }
      }).await
    });
    let until = |n| {
      let asked = asked.clone();
      async move { while asked.load(Ordering::SeqCst) < n { tokio::task::yield_now().await } }
    };
    until(1).await;
    hand(true);
    for _ in 0..50 {
      tokio::task::yield_now().await;
    }
    assert!(asked.load(Ordering::SeqCst) == 1 && !going.is_finished());
    hand(false);
    assert_eq!(going.await.unwrap(), 1);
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
