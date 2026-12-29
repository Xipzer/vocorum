//! The newest page is on an iPhone or iPad before he opens the app: iOS wakes the app for it now and then while it is away, for
//! half a minute, when it sees fit (Night.swift asks it to). The page is fetched and kept, and nothing else happens: it is
//! moved to when he comes back or starts the app, as always.
//!
//! Only his own hub is asked, over the way the app has anyway. On mobile data no more is fetched than what differs between two
//! pages; where he saves data or power, nothing.
//!
//! An app that iOS had ended is started without a window and without any of this: Night.swift counts those times.
//!
//! What came of a wake, and how often there was one, goes to the hub's log of this device: times, versions and counts.

#![cfg_attr(not(target_os = "ios"), allow(dead_code))]

use std::future::Future;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::sync::oneshot;

use crate::homes::Home;

/// Of the half minute iOS gives, so much for what comes over the line, from the moment of the wake. The rest is for putting a page
/// of some thousand files in its place, which nothing can stop half way, and for the word of it. What has come by then is kept.
const FETCHES: Duration = Duration::from_secs(20);
/// The word of how it went may take so long.
const SAYS: Duration = Duration::from_secs(3);
/// A whole page is six MB.
const WHOLE: usize = 8_000_000;
/// On mobile data, in one wake and in one day. What differs is 10 to 100 kB.
const MOBILE: usize = 300_000;
const MOBILE_DAY: usize = 1_000_000;
const SPENT: &str = "night-mobile";

/// What may come over the line now, and what has.
pub struct Purse {
  most: usize,
  /// Given to what is on its way, whether it has come or not.
  spent: AtomicUsize,
  came: AtomicUsize,
  over: AtomicBool,
}

/// One answer on its way. Of a packed one `left` is what goes over the line at most: unpacked it is more.
pub struct Coming<'a> {
  purse: &'a Purse,
  left: Option<usize>,
}

impl Coming<'_> {
  pub fn part(&mut self, bytes: usize) {
    let came = self.left.map_or(bytes, |left| left.min(bytes));
    self.left = self.left.map(|left| left - came);
    self.purse.came.fetch_add(came, SeqCst);
    if self.left.is_none() {
      self.purse.spent.fetch_add(came, SeqCst);
    }
  }

  pub fn whole(self) {
    self.purse.came.fetch_add(self.left.unwrap_or(0), SeqCst);
  }
}

impl Purse {
  pub fn new(most: usize) -> Purse {
    Purse { most, spent: AtomicUsize::new(0), came: AtomicUsize::new(0), over: AtomicBool::new(false) }
  }

  /// `size`: what the hub says that goes over the line, taken from here at once, for several may be on their way together. It did
  /// not say: how much there is room for, and each part is taken as it comes. An error: it is too much.
  pub fn allows(&self, size: Option<usize>) -> Result<Option<usize>, String> {
    let Some(size) = size else { return Ok(Some(self.most.saturating_sub(self.spent.load(SeqCst)))) };
    if self.spent.fetch_add(size, SeqCst).saturating_add(size) > self.most {
      self.spent.fetch_sub(size, SeqCst);
      self.over.store(true, SeqCst);
      return Err("more than may be fetched now".into());
    }
    Ok(None)
  }

  pub fn coming(&self, size: Option<usize>) -> Coming<'_> {
    Coming { purse: self, left: size }
  }
}

/// How the device is connected, as iOS says it at the wake.
#[derive(Clone, Copy)]
pub struct Way {
  /// Mobile data, or a hotspot of another phone's.
  pub mobile: bool,
  /// Low Data Mode or Low Power Mode.
  pub saves: bool,
}

impl Way {
  /// `costs`: iOS calls the way expensive, or mobile. `path`: what it goes over (NetworkPath.swift). A VPN's may name neither, only
  /// "other": it counts as mobile where no Wi-Fi and no cable is seen under it.
  #[cfg_attr(not(target_os = "ios"), allow(dead_code))]
  fn of(costs: bool, path: &str, saves: bool) -> Way {
    let free = path.split([' ', ',']).any(|kind| matches!(kind, "wifi" | "wired"));
    Way { mobile: costs || !free, saves }
  }
}

/// How much may be fetched; `today`: what was on mobile data already.
fn allowance(way: Way, today: usize) -> usize {
  match way {
    Way { saves: true, .. } => 0,
    Way { mobile: true, .. } => MOBILE.min(MOBILE_DAY.saturating_sub(today)),
    _ => WHOLE,
  }
}

/// What was fetched on mobile data on this day (`day`: since 1970), and one more.
fn spent(dir: &Path, day: u64, more: usize) -> usize {
  let kept = std::fs::read_to_string(dir.join(SPENT)).unwrap_or_default();
  let before = kept.split_once(' ').filter(|(of, _)| of.parse() == Ok(day)).and_then(|(_, bytes)| bytes.parse().ok()).unwrap_or(0);
  let now = before + more;
  if more > 0 {
    let _ = std::fs::write(dir.join(SPENT), format!("{day} {now}"));
  }
  now
}

fn day() -> u64 {
  std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs() / 86_400
}

/// The end of the wake that runs: iOS wants the app to stop before it is done.
static ENDS: Mutex<Option<oneshot::Sender<()>>> = Mutex::new(None);

pub fn ends() {
  if let Some(ends) = ENDS.lock().unwrap_or_else(|e| e.into_inner()).take() {
    let _ = ends.send(());
  }
}

/// One wake. The word that it ends is for this one alone: it goes with it, else the next one would stop as it begins.
struct Wake(oneshot::Receiver<()>);

impl Wake {
  /// None: one runs.
  fn begins() -> Option<Wake> {
    let mut ends = ENDS.lock().unwrap_or_else(|e| e.into_inner());
    // Of one that iOS ended the word is gone, and nobody listens where it is over.
    if ends.as_ref().is_some_and(|ends| !ends.is_closed()) {
      return None;
    }
    let (tells, hears) = oneshot::channel();
    *ends = Some(tells);
    Some(Wake(hears))
  }

  /// None: iOS ended it before that was done.
  async fn does<T>(&mut self, work: impl Future<Output = T>) -> Option<T> {
    tokio::select! {
      done = work => Some(done),
      _ = &mut self.0 => None,
    }
  }
}

/// What asking for the way took is gone from the wake's time too.
fn began(since: Duration) -> Instant {
  Instant::now().checked_sub(since).unwrap_or_else(Instant::now)
}

/// The app is awake, `since` then, and he is not here: whether a new page came.
pub async fn woken(home: Home, way: Way, since: Duration) -> bool {
  let today = spent(&home.dir, day(), 0);
  let purse = Purse::new(allowance(way, today));
  // A call that goes on needs the line it has.
  if purse.most == 0 || home.voice.busy() {
    return false;
  }
  let Some(mut wake) = Wake::begins() else { return false };
  let (began, before) = (began(since), home.bundles.newest());
  // iOS has cut the connections of before, and the first request would wait on one of them.
  if let Err(error) = home.renew().await {
    eprintln!("[vocorum] connections not renewed for the night: {error}");
  }
  let came = match wake.does(tokio::time::timeout(FETCHES.saturating_sub(began.elapsed()), crate::bundles::fetch(&home, &purse))).await {
    Some(Ok(Ok(()))) => None,
    Some(Ok(Err(_))) if purse.over.load(SeqCst) => Some("too much for this line"),
    Some(Ok(Err(_))) => Some("it did not come whole"),
    Some(Err(_)) => Some("out of time"),
    None => Some("ended by iOS"),
  };
  drop(wake);
  let bytes = purse.came.load(SeqCst);
  if way.mobile {
    spent(&home.dir, day(), bytes);
  }
  let after = home.bundles.newest();
  let line = line(before, after, came, bytes, began.elapsed(), way.mobile);
  let _ = tokio::time::timeout(SAYS, crate::reports::event(&home, "night", line)).await;
  after > before
}

fn line(before: u64, after: u64, failed: Option<&str>, bytes: usize, took: Duration, mobile: bool) -> String {
  let what = match failed {
    Some(why) => format!("not fetched, {why}; has {after}"),
    None if after > before => format!("fetched {after}; had {before}"),
    None => format!("nothing newer than {after}"),
  };
  format!("{what}; {} kB in {:.1} s, {}", bytes.div_ceil(1000), took.as_secs_f64(), if mobile { "mobile" } else { "wifi" })
}

/// He is back after an hour or more, or starts the app anew: how it went while he was away (Night.swift).
fn back(facts: &Value) -> Option<String> {
  let number = |key: &str| facts[key].as_u64();
  let word = |key: &str| facts[key].as_str().unwrap_or("unknown");
  let (woken, ended) = (number("woken")?, number("ended")?);
  let app = if facts["anew"] == true { "started anew" } else { "back" };
  Some(format!("{app} after {} min; asked: {}; refresh {}; power {}; woken {woken}, of these with the app ended {ended}", number("minutes")?, word("asked"), word("refresh"), word("power")))
}

pub async fn says(home: &Home, facts: &Value) {
  if let Some(line) = back(facts) {
    crate::reports::event(home, "night", line).await;
  }
}

/// From here on iOS's wakes are heard of.
#[cfg(target_os = "ios")]
pub fn watch(app: &tauri::AppHandle) {
  use vocorum_photos::night::{self, News};
  let app = app.clone();
  night::watch(move |news| match news {
    News::Woken { path, costs, saves, since } => {
      #[cfg(any(debug_assertions, target_abi = "sim"))]
      if std::env::var_os("VOCORUM_E2E_NIGHT").is_some() {
        crate::away::left_long_ago();
      }
      let (home, way) = (crate::homes::own(&app), Way::of(costs, &path, saves));
      tauri::async_runtime::spawn(async move { night::over(woken(home, way, since).await) });
    }
    News::Ends => ends(),
    News::Back(facts) => {
      let home = crate::homes::own(&app);
      tauri::async_runtime::spawn(async move { says(&home, &facts).await });
    }
  });
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  #[test]
  fn on_mobile_data_little_is_fetched_and_where_he_saves_nothing() {
    let way = |mobile, saves| Way { mobile, saves };
    assert_eq!(allowance(way(false, false), 0), WHOLE);
    // What was fetched on mobile data takes nothing from Wi-Fi.
    assert_eq!(allowance(way(false, false), MOBILE_DAY), WHOLE);
    assert_eq!([0, 800_000, 1_000_000, 2_000_000].map(|today| allowance(way(true, false), today)), [300_000, 200_000, 0, 0]);
    assert_eq!([way(true, true), way(false, true)].map(|way| allowance(way, 0)), [0, 0]);

    let purse = Purse::new(300);
    // Two on their way together are not both let through because neither has come.
    assert_eq!([purse.allows(Some(200)), purse.allows(Some(50))], [Ok(None), Ok(None)]);
    // What the hub does not say the size of is read as far as there is room.
    assert_eq!(purse.allows(None), Ok(Some(50)));
    assert!(!purse.over.load(SeqCst));
    assert!(purse.allows(Some(51)).is_err() && purse.over.load(SeqCst));
    // Said is what came and not what was asked for: of one that was cut its parts, of a packed one no more than goes over the line.
    let mut cut = purse.coming(Some(200));
    [30, 40].into_iter().for_each(|bytes| cut.part(bytes));
    drop(cut);
    assert_eq!(purse.came.load(SeqCst), 70);
    let mut packed = purse.coming(Some(50));
    [20, 400].into_iter().for_each(|bytes| packed.part(bytes));
    packed.whole();
    assert_eq!(purse.came.load(SeqCst), 120);
    // Whose size the hub does not say takes from what there is as it comes.
    purse.coming(None).part(30);
    assert_eq!((purse.came.load(SeqCst), purse.allows(None)), (150, Ok(Some(20))));
  }

  #[test]
  fn a_way_that_does_not_say_what_it_goes_over_counts_as_mobile_data() {
    let mobile = |costs, path| Way::of(costs, path, false).mobile;
    for path in ["up wifi", "up wifi,other", "up wired", "up wired,other"] {
      assert!(!mobile(false, path), "{path}");
      // Another phone's hotspot.
      assert!(mobile(true, path), "{path}");
    }
    for path in ["up cellular", "up cellular,other", "up other", "up ", "down ", ""] {
      assert!(mobile(false, path), "{path}");
    }
    assert!(Way::of(false, "up wifi", true).saves);
    // The time it took to say so is the wake's.
    assert!(began(Duration::from_secs(7)).elapsed() >= Duration::from_secs(7));
  }

  #[tokio::test]
  async fn the_word_that_a_wake_ends_is_not_left_for_the_next_one() {
    let mut wake = Wake::begins().unwrap();
    assert_eq!(wake.does(async { 1 }).await, Some(1));
    // iOS's word comes as it is through, and before it is over.
    ends();
    drop(wake);
    let mut next = Wake::begins().unwrap();
    assert!(Wake::begins().is_none(), "one at a time");
    assert_eq!(next.does(tokio::time::sleep(Duration::from_millis(20))).await, Some(()));
    ends();
    assert_eq!(next.does(std::future::pending::<()>()).await, None);
    drop(next);
    // With none there it is nobody's.
    ends();
    assert_eq!(Wake::begins().unwrap().does(tokio::time::sleep(Duration::from_millis(20))).await, Some(()));
  }

  #[test]
  fn what_a_day_took_of_mobile_data_is_kept_for_that_day() {
    let dir = std::env::temp_dir().join(format!("vocorum-night-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(spent(&dir, 20_000, 0), 0);
    assert_eq!(spent(&dir, 20_000, 700), 700);
    assert_eq!(spent(&dir, 20_000, 200), 900);
    assert_eq!(spent(&dir, 20_000, 0), 900);
    assert_eq!(spent(&dir, 20_001, 0), 0);
    std::fs::write(dir.join(SPENT), "broken").unwrap();
    assert_eq!(spent(&dir, 20_000, 5), 5);
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn what_is_said_of_a_night_is_words_and_numbers_the_hub_keeps_whole() {
    let took = Duration::from_millis(3_420);
    let facts = json!({ "minutes": 540, "asked": "yes", "refresh": "on", "power": "full", "woken": 3, "ended": 1, "anew": true });
    let lines = [
      line(752, 799, None, 58_210, took, false),
      line(799, 799, None, 0, took, true),
      line(752, 752, Some("too much for this line"), 400, took, true),
      back(&facts).unwrap(),
    ];
    assert_eq!(lines, [
      "fetched 799; had 752; 59 kB in 3.4 s, wifi",
      "nothing newer than 799; 0 kB in 3.4 s, mobile",
      "not fetched, too much for this line; has 752; 1 kB in 3.4 s, mobile",
      "started anew after 540 min; asked: yes; refresh on; power full; woken 3, of these with the app ended 1",
    ]);
    // src/ui-bundles.ts keeps these signs, and 400 of them.
    assert!(lines.iter().all(|line| line.len() <= 400 && line.chars().all(|c| c.is_ascii_alphanumeric() || " .,:;()-".contains(c))));
    assert_eq!(back(&json!({ "minutes": 540 })), None);
  }
}
