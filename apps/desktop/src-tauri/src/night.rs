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

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::homes::Home;

/// Of the half minute iOS gives, so much for what comes over the line. The rest is for putting a page of some thousand files
/// in its place, which nothing can stop half way.
const FETCHES: Duration = Duration::from_secs(15);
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
  spent: AtomicUsize,
  over: AtomicBool,
}

impl Purse {
  pub fn new(most: usize) -> Purse {
    Purse { most, spent: AtomicUsize::new(0), over: AtomicBool::new(false) }
  }

  /// `size`: what the hub says that goes over the line, taken from here at once, for several may be on their way together. It did
  /// not say: how much there is room for, and `paid` for what it was. An error: it is too much.
  pub fn allows(&self, size: Option<usize>) -> Result<Option<usize>, String> {
    let Some(size) = size else { return Ok(Some(self.most.saturating_sub(self.spent.load(SeqCst)))) };
    if self.spent.fetch_add(size, SeqCst).saturating_add(size) > self.most {
      self.spent.fetch_sub(size, SeqCst);
      self.over.store(true, SeqCst);
      return Err("more than may be fetched now".into());
    }
    Ok(None)
  }

  pub fn paid(&self, bytes: usize) {
    self.spent.fetch_add(bytes, SeqCst);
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

/// iOS wants the app to stop before it is done.
static ENDS: tokio::sync::Notify = tokio::sync::Notify::const_new();
static RUNS: AtomicBool = AtomicBool::new(false);

pub fn ends() {
  if RUNS.load(SeqCst) {
    ENDS.notify_one();
  }
}

/// The app is awake and he is not here: whether a new page came.
pub async fn woken(home: Home, way: Way) -> bool {
  let today = spent(&home.dir, day(), 0);
  let purse = Purse::new(allowance(way, today));
  // A call that goes on needs the line it has.
  if purse.most == 0 || home.voice.busy() || RUNS.swap(true, SeqCst) {
    return false;
  }
  // iOS has cut the connections of before, and the first request would wait on one of them.
  if let Err(error) = home.renew().await {
    eprintln!("[vocorum] connections not renewed for the night: {error}");
  }
  let (began, before) = (Instant::now(), home.bundles.newest());
  let came = tokio::select! {
    came = tokio::time::timeout(FETCHES, crate::bundles::fetch(&home, &purse)) => match came {
      Ok(Ok(())) => None,
      Ok(Err(_)) if purse.over.load(SeqCst) => Some("too much for this line"),
      Ok(Err(_)) => Some("it did not come whole"),
      Err(_) => Some("out of time"),
    },
    () = ENDS.notified() => Some("ended by iOS"),
  };
  RUNS.store(false, SeqCst);
  let bytes = purse.spent.load(SeqCst);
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
    News::Woken { mobile, saves } => {
      #[cfg(any(debug_assertions, target_abi = "sim"))]
      if std::env::var_os("VOCORUM_E2E_NIGHT").is_some() {
        crate::away::left_long_ago();
      }
      let home = crate::homes::own(&app);
      tauri::async_runtime::spawn(async move { night::over(woken(home, Way { mobile, saves }).await) });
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
