//! This device's key as signing in uses it: read from the key store (secrets.rs) and then kept in memory for as long as the
//! app runs. A session is renewed all the time, and a store that gave the key once may refuse it hours later: the keychain is
//! locked, the Mac is in dark wake, or the app's files were replaced under it and macOS no longer knows it as the one that
//! made the entry. Such an app was cut off from its hub until it was started again.
//!
//! The store may put a window before the person (the Mac's password after an update, the keyring's on Linux), and gives no
//! answer until it is closed. So nobody waits for that but who asked for it, one window at a time, and it comes up only
//! where he is: he pressed, or came to the app (`Why`). What the app asks by itself is quiet: a Mac asked for its key in the
//! night has nobody to show a window to, and one left standing would hold every request of the app behind it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use ed25519_dalek::SigningKey;

use crate::hub::note;
use crate::secrets::Unreadable;

/// Who wants the key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
  /// The app by itself, to sign in: once in `RETRY` where the store gave none.
  Clock,
  /// The device was unlocked or woken: at once, and still without a window.
  Open,
  /// He is at the app: with a window, unless he answered one within `RETRY`. A window that closes gives the app the focus
  /// again, and the next would be there at once.
  Here,
  /// He pressed for it: with a window, always.
  Press,
}

/// Between two reads that nobody asked for. The event stream alone tries every 15 s.
const RETRY: Duration = Duration::from_secs(60);
/// How long a sign-in waits for the store. The rest of the app waits behind it.
const PATIENCE: Duration = Duration::from_secs(3);
/// How long a read that may put a window up is waited for by the others: without one it is over by then.
const MOMENT: Duration = Duration::from_secs(1);
/// Not on an iPhone or iPad: iOS gives the key at any time once the phone was unlocked, so nothing is won there.
const STAYS: bool = cfg!(desktop);

/// The key's folder and entry.
type Place = (PathBuf, String);

#[derive(Default)]
struct Known {
  /// Wiped from memory as the last who holds it lets go of it (SigningKey does so itself).
  key: Option<Arc<SigningKey>>,
  /// Why the store gave none, and when it was asked.
  refusal: Option<(Unreadable, Instant)>,
  /// When he last closed a window without giving it.
  closed: Option<Instant>,
  /// How often the key was saved anew or deleted: a read that began before that does not bring the old one back.
  changes: u64,
}

pub struct Keys {
  /// Whether the store can be asked without a window. The keyring of a Linux desktop asks him whenever it is locked.
  quiet: bool,
  known: Mutex<HashMap<Place, Known>>,
  /// One read at a time: whether a window may come up is one switch for the whole app on a Mac. Taken before the read has a
  /// thread, so none pile up behind a store that does not answer.
  reads: Arc<tokio::sync::Mutex<()>>,
  /// Since when a read is out that may have put a window before him.
  window: Mutex<Option<Instant>>,
}

pub fn keys() -> &'static Keys {
  static KEYS: OnceLock<Keys> = OnceLock::new();
  KEYS.get_or_init(|| Keys::new(!cfg!(target_os = "linux")))
}

/// While a window may be up.
struct Window(&'static Keys);

impl Drop for Window {
  fn drop(&mut self) {
    *self.0.up() = None;
  }
}

fn he_is_asked() -> Unreadable {
  Unreadable::Withheld("the system has not answered yet, and may be asking for it".into())
}

fn whole(secret: Vec<u8>) -> Result<SigningKey, Unreadable> {
  let bytes: [u8; 32] = secret.as_slice().try_into().map_err(|_| Unreadable::Gone("what is saved there is damaged".into()))?;
  Ok(SigningKey::from_bytes(&bytes))
}

impl Keys {
  fn new(quiet: bool) -> Self {
    Keys { quiet, known: Default::default(), reads: Default::default(), window: Default::default() }
  }

  fn up(&self) -> MutexGuard<'_, Option<Instant>> {
    self.window.lock().unwrap_or_else(|e| e.into_inner())
  }

  /// Leave to read, with a window or without. The error: since when one may be up already.
  fn window(&'static self, may_ask: bool) -> Result<Option<Window>, Instant> {
    let mut up = self.up();
    match *up {
      Some(since) => Err(since),
      None if may_ask => {
        *up = Some(Instant::now());
        Ok(Some(Window(self)))
      }
      None => Ok(None),
    }
  }

  fn known(&self) -> MutexGuard<'_, HashMap<Place, Known>> {
    self.known.lock().unwrap_or_else(|e| e.into_inner())
  }

  async fn one_read(&self) -> Option<tokio::sync::OwnedMutexGuard<()>> {
    tokio::time::timeout(PATIENCE, self.reads.clone().lock_owned()).await.ok()
  }

  /// Whether to look for the key as he comes to the app or the device opens.
  pub fn missing(&self, dir: &Path, entry: &str) -> bool {
    let known = self.known();
    let known = known.get(&(dir.into(), entry.into()));
    known.is_none_or(|k| k.key.is_none()) && (STAYS || known.is_some_and(|k| k.refusal.is_some()))
  }

  /// The key, by `store` where this run does not have it yet. `store` is told whether it may put a window before him.
  pub async fn key(&'static self, dir: &Path, entry: &str, why: Why, store: impl FnOnce(bool) -> Result<Vec<u8>, Unreadable> + Send + 'static) -> Result<Arc<SigningKey>, Unreadable> {
    let place: Place = (dir.into(), entry.into());
    let his = matches!(why, Why::Here | Why::Press);
    let may_ask = his || !self.quiet;
    let window = loop {
      if let Some(known) = self.known().get(&place) {
        if let Some(key) = &known.key {
          return Ok(key.clone());
        }
        let waits = match why {
          Why::Clock => known.refusal.as_ref().is_some_and(|(_, at)| at.elapsed() < RETRY),
          Why::Here => known.closed.is_some_and(|at| at.elapsed() < RETRY),
          Why::Open | Why::Press => false,
        };
        if let Some((error, _)) = known.refusal.as_ref().filter(|_| waits) {
          return Err(error.clone());
        }
      }
      // As the app starts he is at it, and its first sign-in begins at the same moment: that is no window he has to answer.
      match self.window(may_ask) {
        Ok(window) => break window,
        Err(since) => drop(tokio::time::timeout(MOMENT.saturating_sub(since.elapsed()), self.reads.clone().lock_owned()).await.map_err(|_| he_is_asked())?),
      }
    };
    let Some(one) = self.one_read().await else { return Err(he_is_asked()) };
    let read = tokio::task::spawn_blocking(move || {
      // In this order: who waits for the read finds no window any more.
      let _until_read = (window, one);
      self.read(&place, may_ask, store)
    });
    if his {
      return read.await.unwrap_or_else(|e| Err(Unreadable::Faulty(e.to_string())));
    }
    // One that is late goes on, and leaves the key for the next who asks.
    match tokio::time::timeout(PATIENCE, read).await {
      Ok(read) => read.unwrap_or_else(|e| Err(Unreadable::Faulty(e.to_string()))),
      Err(_) => Err(he_is_asked()),
    }
  }

  fn read(&self, place: &Place, may_ask: bool, store: impl FnOnce(bool) -> Result<Vec<u8>, Unreadable>) -> Result<Arc<SigningKey>, Unreadable> {
    let changes = {
      let mut known = self.known();
      let known = known.entry(place.clone()).or_default();
      if let Some(key) = &known.key {
        return Ok(key.clone());
      }
      known.changes
    };
    let read = store(may_ask).and_then(whole).map(Arc::new);
    let mut known = self.known();
    let known = known.entry(place.clone()).or_default();
    if known.changes == changes {
      known.said(&place.0, read.as_ref().err());
      if may_ask {
        known.closed = matches!(read, Err(Unreadable::Withheld(_))).then(Instant::now);
      }
      known.key = read.as_ref().ok().filter(|_| STAYS).cloned();
    }
    read
  }

  /// Whether the store refuses the key now: a new process could not sign in, and an update nobody asked for waits. Asked of
  /// the store without a window, whatever key this run has.
  pub async fn refused(&'static self, dir: &Path, entry: &str, store: impl FnOnce(bool) -> Result<Vec<u8>, Unreadable> + Send + 'static) -> bool {
    // He is asked for it at this moment.
    if self.up().is_some() {
      return true;
    }
    // No answer is none that a new process could sign in with.
    let Some(one) = self.one_read().await else { return true };
    let place: Place = (dir.into(), entry.into());
    let asked = tokio::task::spawn_blocking(move || {
      let _one = one;
      let read = store(false);
      self.known().entry(place.clone()).or_default().said(&place.0, read.as_ref().err());
      holds_update(&read)
    });
    tokio::time::timeout(PATIENCE, asked).await.map_or(true, |asked| asked.unwrap_or(false))
  }

  /// The first step of handing the key to the build an update brings, with no other read beside it (`HandOver::before`).
  #[cfg(target_os = "macos")]
  pub fn hand_over<T>(&self, before: impl FnOnce() -> T) -> T {
    let _one = self.reads.blocking_lock();
    before()
  }

  /// Saves a key with no quiet read beside it: on a Mac that takes the whole app's leave to ask him, and a save into a
  /// locked keychain needs it. A read that does not end holds it up for `PATIENCE` only: one with a window has that leave.
  pub async fn saving<T>(&self, save: impl FnOnce() -> T) -> T {
    let _one = self.one_read().await;
    save()
  }

  /// The entry was saved anew or deleted: said after that is done, so who reads later finds nothing old in the store either.
  pub fn changed(&self, dir: &Path, entry: &str) {
    let mut known = self.known();
    let known = known.entry((dir.into(), entry.into())).or_default();
    *known = Known { changes: known.changes + 1, ..Default::default() };
  }
}

impl Known {
  /// What the store answered. Each new reason goes to the app's log, once: from the hub such a device is only silent.
  fn said(&mut self, dir: &Path, now: Option<&Unreadable>) {
    if let Some(line) = key_note(self.refusal.as_ref().map(|(error, _)| error), now, self.key.is_some()) {
      note(dir, &line);
    }
    self.refusal = now.filter(|error| !matches!(error, Unreadable::Gone(_))).map(|error| (error.clone(), Instant::now()));
  }
}

/// Whether what the key store answered holds back an update nobody asked for: only a refusal for now, or one that is the
/// person's to end. A key that is absent or damaged does not, and nor does a store that fails in a way that does not pass by
/// itself: that app cannot sign in whatever it does, waiting would keep every later update from it, and an update may be its
/// only cure.
fn holds_update(read: &Result<Vec<u8>, Unreadable>) -> bool {
  matches!(read, Err(Unreadable::Refused(_) | Unreadable::Withheld(_)))
}

/// What the app's log says when the key store changes its answer; nothing while it stays the same. `in_hand`: this run has
/// the key all the same.
fn key_note(before: Option<&Unreadable>, now: Option<&Unreadable>, in_hand: bool) -> Option<String> {
  let waits = if in_hand { "unattended updates wait until it can, signing in does not" } else { "signing in and unattended updates wait until it can" };
  match now {
    _ if before == now => None,
    Some(Unreadable::Faulty(why)) => Some(format!("the device key cannot be read ({why}): this does not pass by itself, so updates are not held back for it")),
    // A device that has no key is told by the page. In the log it ends what was said before.
    Some(Unreadable::Gone(why)) => before.map(|_| format!("the device key is not there any more ({why})")),
    Some(Unreadable::Refused(why) | Unreadable::Withheld(why)) => Some(format!("the device key cannot be read ({why}): {waits}")),
    None => Some("the device key can be read again".into()),
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::collections::VecDeque;

  /// A key store made up for a test: what it answers in turn, and whether it was allowed a window each time.
  #[derive(Clone, Default)]
  struct Store(Arc<Mutex<(VecDeque<Result<Vec<u8>, Unreadable>>, Vec<bool>)>>);

  impl Store {
    fn answers(answers: impl IntoIterator<Item = Result<Vec<u8>, Unreadable>>) -> Self {
      Store(Arc::new(Mutex::new((answers.into_iter().collect(), Vec::new()))))
    }
    fn asked(&self) -> Vec<bool> {
      self.0.lock().unwrap().1.clone()
    }
    fn read(&self) -> impl FnOnce(bool) -> Result<Vec<u8>, Unreadable> + Send + 'static {
      let store = self.clone();
      move |may_ask| {
        let mut store = store.0.lock().unwrap();
        store.1.push(may_ask);
        store.0.pop_front().expect("the store was asked once too often")
      }
    }
  }

  fn dark() -> Result<Vec<u8>, Unreadable> {
    Err(Unreadable::Refused("In dark wake, no UI possible (keychain status -25320)".into()))
  }
  fn locked() -> Result<Vec<u8>, Unreadable> {
    Err(Unreadable::Refused("User interaction is not allowed (keychain status -25308)".into()))
  }
  fn not_its_own() -> Result<Vec<u8>, Unreadable> {
    Err(Unreadable::Withheld("not correct (keychain status -25293)".into()))
  }
  fn closed() -> Result<Vec<u8>, Unreadable> {
    Err(Unreadable::Withheld("User canceled the operation (keychain status -128)".into()))
  }
  fn key(seed: u8) -> Result<Vec<u8>, Unreadable> {
    Ok(vec![seed; 32])
  }

  struct Run(&'static Keys, PathBuf);

  impl Run {
    fn new(name: &str) -> Self {
      let dir = std::env::temp_dir().join(format!("vocorum-device-key-{name}-{}", std::process::id()));
      let _ = std::fs::remove_dir_all(&dir);
      std::fs::create_dir_all(&dir).unwrap();
      Run(Box::leak(Box::new(Keys::new(true))), dir)
    }
    async fn get(&self, why: Why, store: &Store) -> Result<u8, Unreadable> {
      self.0.key(&self.1, "k", why, store.read()).await.map(|key| key.to_bytes()[0])
    }
    fn log(&self) -> Vec<String> {
      std::fs::read_to_string(self.1.join("shell.log")).unwrap_or_default().lines().map(|line| line[21..].to_string()).collect()
    }
    /// As if a minute were over.
    fn later(&self) {
      for known in self.0.known().values_mut() {
        known.refusal.iter_mut().for_each(|(_, at)| *at = at.checked_sub(RETRY).unwrap());
        known.closed.iter_mut().for_each(|at| *at = at.checked_sub(RETRY).unwrap());
      }
    }
  }

  impl Drop for Run {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.1);
    }
  }

  #[tokio::test]
  async fn the_key_is_read_once_in_a_run_and_what_the_store_says_later_does_not_matter() {
    let (run, store) = (Run::new("once"), Store::answers([key(1), locked(), not_its_own()]));
    for why in [Why::Clock, Why::Clock, Why::Open, Why::Here, Why::Press] {
      assert_eq!(run.get(why, &store).await, Ok(1));
    }
    assert_eq!(store.asked(), [false]);
    assert!(!run.0.missing(&run.1, "k"));
    // Whether a new process could read it is asked of the store all the same.
    assert!(run.0.refused(&run.1, "k", store.read()).await);
    assert!(run.0.refused(&run.1, "k", store.read()).await);
    assert_eq!((run.get(Why::Clock, &store).await, store.asked().len()), (Ok(1), 3));
    assert!(run.log().iter().all(|line| line.ends_with("signing in does not")), "{:?}", run.log());
    // Another hub's, and the same entry in another folder, are keys of their own.
    let other = Store::answers([key(2), key(3)]);
    assert_eq!(run.0.key(&run.1, "a1.k", Why::Clock, other.read()).await.unwrap().to_bytes(), [2; 32]);
    assert_eq!(run.0.key(&run.1.join("hub"), "k", Why::Clock, other.read()).await.unwrap().to_bytes(), [3; 32]);
  }

  #[tokio::test]
  async fn refused_in_dark_wake_at_the_first_read_it_goes_on_as_the_mac_opens_with_no_window_and_no_focus() {
    let (run, store) = (Run::new("dark"), Store::answers([dark(), dark(), key(1)]));
    assert_eq!(run.get(Why::Clock, &store).await, dark().map(|_| 0));
    // The night: once a minute at most, and never with a window.
    assert!(run.get(Why::Clock, &store).await.is_err());
    assert_eq!(store.asked().len(), 1);
    run.later();
    assert!(run.get(Why::Clock, &store).await.is_err());
    assert!(run.0.missing(&run.1, "k"));
    // Opened within that minute.
    assert_eq!(run.get(Why::Open, &store).await, Ok(1));
    assert_eq!(store.asked(), [false; 3]);
    assert_eq!(run.log().len(), 2);
    assert!(run.log()[0].contains("-25320") && run.log()[1].ends_with("can be read again"), "{:?}", run.log());
  }

  #[tokio::test]
  async fn a_mac_that_wants_to_ask_him_does_so_as_he_comes_to_the_app_or_presses_and_never_by_itself() {
    let (run, store) = (Run::new("asks"), Store::answers([dark(), locked(), locked(), not_its_own(), closed(), closed(), closed(), key(1)]));
    assert!(run.get(Why::Clock, &store).await.is_err());
    run.later();
    assert!(run.get(Why::Clock, &store).await.is_err());
    // Unlocked, the app in the background: quiet.
    assert!(run.get(Why::Open, &store).await.is_err());
    assert!(run.get(Why::Open, &store).await.is_err());
    assert_eq!(store.asked(), [false; 4]);
    // He comes to the app: one window. He closes it, which gives the app the focus again: no other.
    assert_eq!(run.get(Why::Here, &store).await, closed().map(|_| 0));
    assert!(run.get(Why::Here, &store).await.is_err());
    assert!(run.get(Why::Clock, &store).await.is_err());
    assert_eq!(store.asked()[4..], [true]);
    // Each press has one, and so has his coming back a minute later.
    assert!(run.get(Why::Press, &store).await.is_err());
    run.later();
    assert!(run.get(Why::Here, &store).await.is_err());
    assert_eq!(run.get(Why::Press, &store).await, Ok(1));
    assert_eq!(store.asked()[4..], [true; 4]);
    // Each reason is in the log with its status, once in a row.
    let said: Vec<_> = run.log().iter().map(|line| ["-25320", "-25308", "-25293", "-128", "again"].into_iter().find(|s| line.contains(s)).unwrap()).collect();
    assert_eq!(said, ["-25320", "-25308", "-25293", "-128", "again"]);
  }

  #[tokio::test]
  async fn nobody_waits_behind_a_window_that_stays_open_and_there_is_one_at_a_time() {
    let run = Run::new("window");
    let (answer, answered) = std::sync::mpsc::channel::<Result<Vec<u8>, Unreadable>>();
    let (up, is_up) = std::sync::mpsc::channel();
    let (keys, dir) = (run.0, run.1.clone());
    let window = tokio::spawn(async move {
      keys.key(&dir, "k", Why::Here, move |_| {
        up.send(()).unwrap();
        answered.recv().unwrap()
      }).await.map(|key| key.to_bytes()[0])
    });
    tokio::task::spawn_blocking(move || is_up.recv().unwrap()).await.unwrap();
    let never = Store::default();
    let began = Instant::now();
    for why in [Why::Clock, Why::Open, Why::Here, Why::Press] {
      assert_eq!(run.get(why, &never).await, Err(he_is_asked()));
    }
    assert!(run.0.refused(&run.1, "k", never.read()).await);
    assert!(began.elapsed() < PATIENCE, "it stood behind the window");
    answer.send(key(1)).unwrap();
    assert_eq!(window.await.unwrap(), Ok(1));
    assert_eq!(run.get(Why::Clock, &never).await, Ok(1));
  }

  // As the app starts he is at it, and its first sign-in is on its way at the same moment.
  #[tokio::test]
  async fn a_sign_in_beside_a_read_that_is_over_in_a_moment_waits_for_that_one() {
    for quiet in [true, false] {
      let run = Run(Box::leak(Box::new(Keys::new(quiet))), Run::new("beside").1.clone());
      std::fs::create_dir_all(&run.1).unwrap();
      let (keys, dir) = (run.0, run.1.clone());
      let (begun, has_begun) = std::sync::mpsc::channel();
      let first = tokio::spawn(async move {
        keys.key(&dir, "k", Why::Here, move |_| {
          begun.send(()).unwrap();
          std::thread::sleep(Duration::from_millis(80));
          key(1)
        }).await.map(|key| key.to_bytes()[0])
      });
      tokio::task::spawn_blocking(move || has_begun.recv().unwrap()).await.unwrap();
      assert_eq!(run.get(Why::Clock, &Store::default()).await, Ok(1), "quiet: {quiet}");
      assert_eq!(first.await.unwrap(), Ok(1));
    }
  }

  #[tokio::test]
  async fn a_key_is_saved_after_a_quiet_read_and_does_not_wait_for_a_window_to_be_closed() {
    let run = Run::new("saving");
    // The switch of a Mac: off while a quiet read is out.
    let allowed = Arc::new(Mutex::new(true));
    let (begun, has_begun) = std::sync::mpsc::channel();
    let (keys, dir, switch) = (run.0, run.1.clone(), allowed.clone());
    let quiet = tokio::spawn(async move {
      keys.key(&dir, "k", Why::Clock, move |_| {
        *switch.lock().unwrap() = false;
        begun.send(()).unwrap();
        std::thread::sleep(Duration::from_millis(80));
        *switch.lock().unwrap() = true;
        locked()
      }).await
    });
    tokio::task::spawn_blocking(move || has_begun.recv().unwrap()).await.unwrap();
    assert!(run.0.saving(|| *allowed.lock().unwrap()).await, "saved while nobody could be asked");
    assert!(quiet.await.unwrap().is_err());
    let (close, closes) = std::sync::mpsc::channel::<()>();
    let (up, is_up) = std::sync::mpsc::channel();
    let dir = run.1.clone();
    let window = tokio::spawn(async move {
      keys.key(&dir, "k", Why::Press, move |_| {
        up.send(()).unwrap();
        let _ = closes.recv();
        closed()
      }).await
    });
    tokio::task::spawn_blocking(move || is_up.recv().unwrap()).await.unwrap();
    tokio::time::timeout(PATIENCE * 3, run.0.saving(|| ())).await.expect("it waits for the window");
    close.send(()).unwrap();
    assert!(window.await.unwrap().is_err());
  }

  // The keyring on Linux. A focus behind its closed window asks no more, his press does.
  #[tokio::test]
  async fn a_store_that_always_asks_him_is_not_asked_again_as_its_window_closes() {
    let (run, store) = (Run(Box::leak(Box::new(Keys::new(false))), Run::new("keyring").1.clone()), Store::answers([closed(), key(1)]));
    std::fs::create_dir_all(&run.1).unwrap();
    assert!(run.get(Why::Clock, &store).await.is_err());
    assert!(run.get(Why::Here, &store).await.is_err());
    assert_eq!(store.asked().len(), 1);
    assert_eq!(run.get(Why::Press, &store).await, Ok(1));
  }

  #[tokio::test]
  async fn a_sign_in_does_not_wait_for_a_store_that_does_not_answer_and_the_key_is_there_once_it_did() {
    let run = Run::new("slow");
    let (answer, answered) = std::sync::mpsc::channel();
    let slow = run.0.key(&run.1, "k", Why::Clock, move |_| answered.recv().unwrap()).await;
    assert_eq!(slow.unwrap_err(), he_is_asked());
    // Nor does the next begin another read behind it, and an update waits.
    let never = Store::default();
    let (press, refused) = tokio::join!(run.get(Why::Press, &never), run.0.refused(&run.1, "k", never.read()));
    assert_eq!((press, refused), (Err(he_is_asked()), true));
    answer.send(key(1)).unwrap();
    let after = Store::answers([]);
    assert_eq!(run.get(Why::Open, &after).await, Ok(1));
  }

  #[tokio::test]
  async fn a_key_saved_anew_or_deleted_is_gone_from_memory_also_when_it_was_just_being_read() {
    let (run, store) = (Run::new("changed"), Store::answers([key(1), key(2), Err(Unreadable::Gone("no matching entry".into()))]));
    assert_eq!(run.get(Why::Clock, &store).await, Ok(1));
    run.0.changed(&run.1, "k");
    assert_eq!(run.get(Why::Clock, &store).await, Ok(2));
    run.0.changed(&run.1, "k");
    let (keys, dir) = (run.0, run.1.clone());
    let read = run.0.key(&run.1, "k", Why::Clock, move |_| {
      keys.changed(&dir, "k");
      key(3)
    }).await;
    assert_eq!(read.unwrap().to_bytes(), [3; 32]);
    assert!(matches!(run.get(Why::Clock, &store).await, Err(Unreadable::Gone(_))));
    assert!(matches!(whole(vec![0; 31]), Err(Unreadable::Gone(_))));
  }

  // In a run of its own with a folder of its own (VOCORUM_DATA_DIR), so that no key store of this computer is touched.
  #[test]
  fn what_ends_in_the_store_ends_in_memory() {
    use crate::secrets;
    const NAME: &str = "device_key::tests::what_ends_in_the_store_ends_in_memory";
    let Some(dir) = std::env::var_os("VOCORUM_DEVICE_KEY_TEST").map(PathBuf::from) else {
      let run = Run::new("store");
      // On Linux by the running program itself: another build may have taken its name meanwhile.
      let program = if cfg!(target_os = "linux") { "/proc/self/exe".into() } else { std::env::current_exe().unwrap() };
      let own = std::process::Command::new(program).args(["--exact", NAME]).env("VOCORUM_DATA_DIR", &run.1).env("VOCORUM_DEVICE_KEY_TEST", &run.1).output().unwrap();
      let said = String::from_utf8_lossy(&own.stdout).into_owned() + &String::from_utf8_lossy(&own.stderr);
      return assert!(own.status.success() && said.contains("1 passed"), "{said}");
    };
    let read = || {
      let of = dir.clone();
      tauri::async_runtime::block_on(keys().key(&dir, "k", Why::Press, move |may_ask| secrets::read(&of, "k", may_ask))).map(|key| key.to_bytes()[0])
    };
    secrets::put(&dir, "k", &[1; 32]).unwrap();
    assert_eq!(read(), Ok(1));
    // The store loses it, and the run goes on.
    std::fs::remove_file(dir.join("device-key-k")).unwrap();
    assert_eq!(read(), Ok(1));
    secrets::put(&dir, "k", &[2; 32]).unwrap();
    assert_eq!(read(), Ok(2));
    secrets::delete(&dir, "k");
    assert!(matches!(read(), Err(Unreadable::Gone(_))));
  }

  #[test]
  fn only_a_store_that_refuses_now_holds_an_update_nobody_asked_for() {
    assert!(holds_update(&dark()) && holds_update(&closed()));
    assert!(!holds_update(&Err(Unreadable::Gone("no matching entry".into()))));
    // A fault: waiting cures nothing, so nothing waits.
    assert!(!holds_update(&Err(Unreadable::Faulty("The specified keychain is not a valid keychain file.".into()))));
    assert!(!holds_update(&key(0)));
  }

  #[test]
  fn a_refusing_key_store_is_said_once_for_each_reason_and_its_return_once() {
    let (dark, locked, faulty) = (dark().unwrap_err(), locked().unwrap_err(), Unreadable::Faulty("not a valid keychain file".into()));
    assert!(key_note(None, Some(&dark), false).unwrap().contains("In dark wake"));
    assert_eq!(key_note(Some(&dark), Some(&dark), false), None);
    assert!(key_note(Some(&dark), Some(&locked), false).unwrap().ends_with("signing in and unattended updates wait until it can"));
    assert_eq!(key_note(Some(&dark), None, false).as_deref(), Some("the device key can be read again"));
    assert_eq!(key_note(None, None, false), None);
    // The key is in hand: only what waits is said to wait.
    assert!(key_note(None, Some(&dark), true).unwrap().ends_with("signing in does not"));
    assert!(key_note(Some(&dark), Some(&Unreadable::Gone("no entry".into())), false).unwrap().contains("not there any more"));
    assert_eq!(key_note(None, Some(&Unreadable::Gone("no entry".into())), false), None);
    // A fault that stays is said in its own words.
    assert!(key_note(Some(&dark), Some(&faulty), false).unwrap().contains("updates are not held back"));
    assert!(key_note(Some(&faulty), Some(&dark), false).unwrap().contains("wait until it can"));
  }
}
