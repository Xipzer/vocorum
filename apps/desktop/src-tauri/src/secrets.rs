// The device's private key lives in the OS secure store: Keychain on macOS and
// iOS, Credential Manager on Windows, the Secret Service on Linux. Linux
// desktops without a Secret Service (WSL, bare window managers) fall back to a
// 0600 file in the app's config folder, and the app says so in its logs.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const SERVICE: &str = "dev.xipz.vocorum";

static STORE: OnceLock<Result<(), String>> = OnceLock::new();

fn native_store() -> Result<(), String> {
  STORE
    .get_or_init(|| {
      #[cfg(target_os = "macos")]
      let store = apple_native_keyring_store::keychain::Store::new();
      #[cfg(target_os = "ios")]
      let store = apple_native_keyring_store::protected::Store::new();
      #[cfg(target_os = "windows")]
      let store = windows_native_keyring_store::Store::new();
      #[cfg(target_os = "linux")]
      let store = zbus_secret_service_keyring_store::Store::new();
      #[cfg(not(target_os = "android"))]
      return store.map(|s| keyring_core::set_default_store(s)).map_err(|e| e.to_string());
      #[cfg(target_os = "android")]
      Err("Android is not supported yet".to_string())
    })
    .clone()
}

// A preview build and a test profile (VOCORUM_DATA_DIR) keep their device key in a 0600
// file in their own folder: everything of theirs stays there, the person's keychain is
// never touched, and a locked keychain cannot stop them to ask for a password.
fn in_own_folder() -> bool {
  crate::PREVIEW || crate::data_dir().is_some()
}

/// How the device key's entry is made in the store. iOS: readable once the phone has been unlocked
/// since it started, so an app started while it is locked can still sign in, and never copied to
/// another device, in a backup or a phone-to-phone transfer: one device, one identity. (The store's
/// own choice there, "when unlocked", is neither: 19 Dec.) Elsewhere the store's own rules.
fn entry_modifiers(ios: bool) -> &'static [(&'static str, &'static str)] {
  if ios {
    &[("access-policy", "after-first-unlock-this-device-only")]
  } else {
    &[]
  }
}

fn entry(name: &str) -> keyring_core::Result<keyring_core::Entry> {
  let modifiers: std::collections::HashMap<&str, &str> = entry_modifiers(cfg!(target_os = "ios")).iter().copied().collect();
  if modifiers.is_empty() {
    keyring_core::Entry::new(SERVICE, name)
  } else {
    keyring_core::Entry::new_with_modifiers(SERVICE, name, &modifiers)
  }
}

/// Named places in a key store, as much of one as moving a key needs.
trait Slots {
  fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String>;
  fn set(&self, name: &str, secret: &[u8]) -> Result<(), String>;
  fn delete(&self, name: &str) -> Result<(), String>;
}

struct Native;

// Only in a build for the iOS Simulator, which no phone can run: VOCORUM_KEY_CUT=<n> makes the nth
// call to the store in this run of the app fail, so a test can stop the key's move at any step
// (cut short there, the move must be finished at the next start).
#[cfg(all(target_os = "ios", target_abi = "sim"))]
fn cut() -> Result<(), String> {
  static CALLS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
  let call = CALLS.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
  match std::env::var("VOCORUM_KEY_CUT").ok().and_then(|n| n.parse::<u32>().ok()) {
    Some(n) if n == call => Err("cut short for a test".into()),
    _ => Ok(()),
  }
}

#[cfg(not(all(target_os = "ios", target_abi = "sim")))]
fn cut() -> Result<(), String> {
  Ok(())
}

impl Slots for Native {
  fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
    cut()?;
    match entry(name).and_then(|e| e.get_secret()) {
      Ok(secret) => Ok(Some(secret)),
      Err(keyring_core::Error::NoEntry) => Ok(None),
      Err(error) => Err(error.to_string()),
    }
  }
  fn set(&self, name: &str, secret: &[u8]) -> Result<(), String> {
    cut()?;
    entry(name).and_then(|e| e.set_secret(secret)).map_err(|e| e.to_string())
  }
  fn delete(&self, name: &str) -> Result<(), String> {
    cut()?;
    match entry(name).and_then(|e| e.delete_credential()) {
      Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
      Err(error) => Err(error.to_string()),
    }
  }
}

fn spare_name(account: &str) -> String {
  format!("{account}.moving")
}

/// Saves the key again as entry_modifiers now makes it (a store keeps the rules an entry was first
/// made with, so the old one has to go and a new one be made). Whatever step fails or is cut short,
/// the key is still in the store: a copy is made and read back before the old entry is deleted, and
/// the copy goes only once the new entry has been read back. `spare` finds it after a cut. Only ever
/// run under the lock of `settle`: two of these through each other are what loses a key.
fn rewrite(slots: &impl Slots, account: &str, secret: &[u8]) -> Result<(), String> {
  let spare = spare_name(account);
  slots.set(&spare, secret)?;
  if slots.get(&spare)?.as_deref() != Some(secret) {
    return Err("the copy of the device key did not read back".into());
  }
  slots.delete(account)?;
  slots.set(account, secret)?;
  if slots.get(account)?.as_deref() != Some(secret) {
    return Err("the device key did not read back".into());
  }
  slots.delete(&spare)
}

/// The copy a rewrite left behind when it was cut short.
fn spare(slots: &impl Slots, account: &str) -> Option<Vec<u8>> {
  slots.get(&spare_name(account)).ok().flatten()
}

// One key's marker: MOVING from the moment its move may begin, MOVED once it has been saved by
// today's rules (entry_modifiers). Per key, not per folder: a folder's marker would also speak for a
// key that came into it later.
fn rules_file(dir: &Path, account: &str) -> PathBuf {
  dir.join(format!("device-key-rules-{account}"))
}

const MOVING: &[u8] = b"moving";
const MOVED: &[u8] = b"1";

fn moved(dir: &Path, account: &str) -> bool {
  std::fs::read(rules_file(dir, account)).is_ok_and(|state| state == MOVED)
}

// Written to last: the file and then its folder reach the disk before this returns.
fn mark(dir: &Path, account: &str, state: &[u8]) -> Result<(), String> {
  write_private(&rules_file(dir, account), state)?;
  #[cfg(unix)]
  std::fs::File::open(dir).and_then(|folder| folder.sync_all()).map_err(|e| e.to_string())?;
  Ok(())
}

/// What one run of the app holds about moving keys: the lock every move is made under, and the keys
/// this run has already tried. Two readers of one key (each Hub value reads it on its own, on any
/// thread) could otherwise run two moves through each other: one deletes the copy the other still
/// relies on, the other then deletes the entry, and an app killed at that point had the key in
/// neither place.
#[derive(Default)]
struct Moves(Mutex<HashSet<String>>);

fn moves() -> &'static Moves {
  static MOVES: OnceLock<Moves> = OnceLock::new();
  MOVES.get_or_init(Moves::default)
}

/// iOS: the key, saved by today's rules where that is still to do (a key saved by the old rule, once,
/// at a read that worked: the phone is unlocked then, the old rule gave the key at no other time), or
/// put back from its copy where a move was cut short after the old entry went. One reader at a time,
/// and the store is read again under the lock: what another reader did meanwhile is seen, not undone.
/// A key is tried once in a run of the app, whatever came of it, so a move that cannot finish is not
/// made again at every read. None: nothing of the key is to be had here now.
fn settle(moves: &Moves, slots: &impl Slots, dir: &Path, account: &str) -> Option<Vec<u8>> {
  let mut tried = moves.0.lock().unwrap_or_else(|e| e.into_inner());
  let held = slots.get(account).ok()?;
  let secret = match &held {
    Some(secret) => secret.clone(),
    None => spare(slots, account)?,
  };
  if (held.is_some() && moved(dir, account)) || !tried.insert(account.to_string()) {
    return Some(secret);
  }
  // A key that is in its place moves only if its marker can be written first: without the marker
  // nothing would ever say the move was done. A key that is only in the copy is put back regardless.
  if held.is_some() {
    if let Err(error) = mark(dir, account, MOVING) {
      eprintln!("[vocorum] the device key keeps its old rules: its marker cannot be written ({error})");
      return Some(secret);
    }
  }
  if let Err(error) = rewrite(slots, account, &secret).and_then(|()| mark(dir, account, MOVED)) {
    eprintln!("[vocorum] the device key keeps its old rules for now: {error}");
  }
  Some(secret)
}

fn fallback_file(dir: &Path, account: &str) -> PathBuf {
  dir.join(format!("device-key-{account}"))
}

pub fn put(dir: &Path, account: &str, secret: &[u8]) -> Result<(), String> {
  if in_own_folder() {
    return write_private(&fallback_file(dir, account), secret);
  }
  let native = native_store().and_then(|_| entry(account).and_then(|e| e.set_secret(secret)).map_err(|e| e.to_string()));
  match native {
    Ok(()) => {
      if cfg!(target_os = "ios") {
        if let Err(error) = mark(dir, account, MOVED) {
          eprintln!("[vocorum] the device key's marker cannot be written ({error})");
        }
      }
      Ok(())
    }
    Err(error) if cfg!(target_os = "linux") => {
      eprintln!("[vocorum] no Secret Service ({error}); keeping the device key in a 0600 file");
      write_private(&fallback_file(dir, account), secret)
    }
    Err(error) => Err(format!("Couldn't save this device's key in the keychain: {error}")),
  }
}

/// Why the device key could not be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unreadable {
  /// The store is there and does not give the key now (locked, a Mac in dark wake, no prompt possible).
  /// Nothing is wrong with the key: the store gives it once that has passed.
  Refused(String),
  /// The store is there and fails in a way that does not pass by itself: access denied, a keychain
  /// it cannot open, any other error of the system. Waiting cures nothing.
  Faulty(String),
  /// There is no key to wait for: none saved, one the store cannot make sense of, or no store at all.
  Gone(String),
}

impl Unreadable {
  pub fn message(&self) -> String {
    match self {
      Unreadable::Refused(why) => format!("The system key store does not give the device key now: {why}"),
      Unreadable::Faulty(why) => format!("The system key store cannot give the device key: {why}"),
      Unreadable::Gone(why) => format!("The device key is missing from the system keychain: {why}"),
    }
  }
}

/// The keychain's answers that mean "not now": it may not ask the person (the device is locked, or
/// nobody can be shown a prompt), or the Mac is in dark wake. Every other status is a fault that
/// stays: the passphrase refused or Deny chosen (-25293), a keychain file that is not valid (-25295)
/// or not there (-25294), and whatever else. Counting every error of every store as "not now" made
/// an update nobody asked for wait for a cure that never comes.
fn keychain_says_not_now(status: i32) -> bool {
  // errSecInteractionNotAllowed, errSecInteractionRequired, errSecInDarkWake, CSSMERR_CSP_IN_DARK_WAKE
  matches!(status, -25308 | -25315 | -25320 | -2147415834)
}

// The keychain's own status for what it failed with (macOS and iOS; no other store has one).
fn keychain_status(_cause: &(dyn std::error::Error + Send + Sync + 'static)) -> Option<i32> {
  #[cfg(target_vendor = "apple")]
  return _cause.downcast_ref::<security_framework::base::Error>().map(|e| e.code());
  #[cfg(not(target_vendor = "apple"))]
  None
}

/// Whether what the store failed with passes by itself, by system (std::env::consts::OS).
/// macOS: every error of the keychain, for now. The status a Mac that is locked with its lid closed
/// gives the app has not been read yet, and a Mac taken for faulty there updates itself and comes
/// back cut off from its hub, which is the worse of the two mistakes; the log line carries the
/// status, and once it has been read this becomes the line below it.
/// iOS: the keychain's status. Linux: the Secret Service's store sorts the locked collection and the
/// unlock prompt nobody answered under "no access" (`no_access`), and every other error of the
/// service is a fault. Windows keeps credentials open for as long as the person is signed in:
/// nothing there is "for now".
fn passes(system: &str, no_access: bool, status: Option<i32>) -> bool {
  match system {
    "macos" => true,
    "ios" => status.is_some_and(keychain_says_not_now),
    "linux" => no_access,
    _ => false,
  }
}

/// What a key store's error means for the device key. The words carry the keychain's status, so the
/// app's log says exactly what a device met.
fn unreadable(error: &keyring_core::Error) -> Unreadable {
  let (no_access, cause) = match error {
    keyring_core::Error::NoStorageAccess(cause) => (true, cause),
    keyring_core::Error::PlatformFailure(cause) => (false, cause),
    _ => return Unreadable::Gone(error.to_string()),
  };
  let status = keychain_status(cause.as_ref());
  let why = match status {
    Some(status) => format!("{error} (keychain status {status})"),
    None => error.to_string(),
  };
  if passes(std::env::consts::OS, no_access, status) { Unreadable::Refused(why) } else { Unreadable::Faulty(why) }
}

pub fn get(dir: &Path, account: &str) -> Result<Vec<u8>, Unreadable> {
  if in_own_folder() {
    return std::fs::read(fallback_file(dir, account)).map_err(|_| Unreadable::Gone("this profile's device key file is not there. Pair it again.".into()));
  }
  let native = match native_store() {
    Ok(()) => entry(account)
      .and_then(|e| e.get_secret())
      .map_err(|e| unreadable(&e)),
    Err(error) => Err(Unreadable::Gone(error)),
  };
  if cfg!(target_os = "ios") {
    let unsettled = match &native {
      Ok(_) => !moved(dir, account),
      Err(Unreadable::Gone(_)) => true,
      Err(_) => false,
    };
    if unsettled {
      if let Some(secret) = settle(moves(), &Native, dir, account) {
        return Ok(secret);
      }
    }
  }
  match native {
    Ok(secret) => Ok(secret),
    Err(error) => {
      let file = fallback_file(dir, account);
      if cfg!(target_os = "linux") && file.exists() {
        return std::fs::read(file).map_err(|e| Unreadable::Gone(e.to_string()));
      }
      Err(error)
    }
  }
}

pub fn delete(dir: &Path, account: &str) {
  if !in_own_folder() && native_store().is_ok() {
    if let Ok(entry) = keyring_core::Entry::new(SERVICE, account) {
      let _ = entry.delete_credential();
    }
    if cfg!(target_os = "ios") {
      let _ = Native.delete(&spare_name(account));
    }
  }
  let _ = std::fs::remove_file(rules_file(dir, account));
  let _ = std::fs::remove_file(fallback_file(dir, account));
}

pub fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  let tmp = path.with_extension("tmp");
  {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
      use std::os::unix::fs::OpenOptionsExt;
      options.mode(0o600);
    }
    let mut file = options.open(&tmp).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
  }
  std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
  use super::{Moves, Slots};
  use std::cell::{Cell, RefCell};
  use std::collections::HashMap;
  use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
  use std::sync::Mutex;
  use std::time::{Duration, Instant};

  #[test]
  fn the_iphone_key_is_readable_after_first_unlock_and_stays_on_this_device() {
    assert_eq!(super::entry_modifiers(true), &[("access-policy", "after-first-unlock-this-device-only")]);
    assert!(super::entry_modifiers(false).is_empty());
  }

  // A store whose `fail`th call from now fails (0: none), as a store does when the phone locks.
  #[derive(Default)]
  struct Fake {
    held: RefCell<HashMap<String, Vec<u8>>>,
    calls: Cell<u32>,
    fail: u32,
  }

  impl Fake {
    fn step(&self) -> Result<(), String> {
      self.calls.set(self.calls.get() + 1);
      if self.calls.get() == self.fail { Err("the store refused".into()) } else { Ok(()) }
    }
  }

  impl Slots for Fake {
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
      self.step().map(|()| self.held.borrow().get(name).cloned())
    }
    fn set(&self, name: &str, secret: &[u8]) -> Result<(), String> {
      self.step().map(|()| { self.held.borrow_mut().insert(name.into(), secret.to_vec()); })
    }
    fn delete(&self, name: &str) -> Result<(), String> {
      self.step().map(|()| { self.held.borrow_mut().remove(name); })
    }
  }

  #[test]
  fn a_key_saved_again_is_never_a_step_away_from_lost() {
    let key = b"0123456789abcdef0123456789abcdef".to_vec();
    let whole = Fake::default();
    whole.held.borrow_mut().insert("k".into(), key.clone());
    super::rewrite(&whole, "k", &key).unwrap();
    assert_eq!(*whole.held.borrow(), HashMap::from([("k".to_string(), key.clone())]));
    // Cut short at each of its steps in turn: the key is in its place or in the copy, and the next
    // read's rewrite from there ends with the key in its place alone.
    for fail in 1..=whole.calls.get() {
      let cut = Fake { fail, ..Default::default() };
      cut.held.borrow_mut().insert("k".into(), key.clone());
      assert!(super::rewrite(&cut, "k", &key).is_err(), "step {fail}");
      let left = cut.held.borrow().get("k").cloned().or_else(|| super::spare(&cut, "k"));
      assert_eq!(left.as_ref(), Some(&key), "step {fail}");
      super::rewrite(&cut, "k", &left.unwrap()).unwrap();
      assert_eq!(*cut.held.borrow(), HashMap::from([("k".to_string(), key.clone())]), "step {fail}");
    }
  }

  fn folder(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("vocorum-key-move-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
  }

  // One store that two readers of one app use at once. The app can be killed: from then on every
  // call of every reader fails, as nothing of a killed app runs on.
  #[derive(Default)]
  struct Shared {
    held: Mutex<HashMap<String, Vec<u8>>>,
    killed: AtomicBool,
  }

  // One reader. After its `pause`th call it stands still until `until` is set (or 300 ms are over);
  // at its `kill`th call the app is killed (0: never).
  struct Reader<'a> {
    store: &'a Shared,
    calls: AtomicU32,
    pause: u32,
    until: &'a AtomicBool,
    kill: u32,
  }

  impl Reader<'_> {
    fn step(&self) -> Result<(), String> {
      let call = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
      if call == self.kill {
        self.store.killed.store(true, Ordering::SeqCst);
      }
      if self.store.killed.load(Ordering::SeqCst) {
        return Err("the app was killed".into());
      }
      Ok(())
    }
    fn after(&self) {
      if self.calls.load(Ordering::SeqCst) == self.pause {
        let began = Instant::now();
        while !self.until.load(Ordering::SeqCst) && began.elapsed() < Duration::from_millis(300) {
          std::thread::sleep(Duration::from_millis(2));
        }
      }
    }
  }

  impl Slots for Reader<'_> {
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
      self.step()?;
      let found = self.store.held.lock().unwrap().get(name).cloned();
      self.after();
      Ok(found)
    }
    fn set(&self, name: &str, secret: &[u8]) -> Result<(), String> {
      self.step()?;
      self.store.held.lock().unwrap().insert(name.into(), secret.to_vec());
      self.after();
      Ok(())
    }
    fn delete(&self, name: &str) -> Result<(), String> {
      self.step()?;
      self.store.held.lock().unwrap().remove(name);
      self.after();
      Ok(())
    }
  }

  #[test]
  fn two_readers_moving_the_key_at_once_never_leave_it_in_neither_place() {
    let key = b"0123456789abcdef0123456789abcdef".to_vec();
    let dir = folder("two");
    let store = Shared::default();
    store.held.lock().unwrap().insert("k".into(), key.clone());
    let (run, never, done) = (Moves::default(), AtomicBool::new(false), AtomicBool::new(false));
    // The first reader reads the key (1), makes the copy (2), reads it back (3) and stands still there
    // while the second reader has its whole turn; then it deletes the entry (4), and the app is
    // killed as it makes the new one (5).
    let first = Reader { store: &store, calls: AtomicU32::new(0), pause: 3, until: &done, kill: 5 };
    let second = Reader { store: &store, calls: AtomicU32::new(0), pause: 0, until: &never, kill: 0 };
    std::thread::scope(|scope| {
      scope.spawn(|| super::settle(&run, &first, &dir, "k"));
      scope.spawn(|| {
        while first.calls.load(Ordering::SeqCst) < 3 {
          std::thread::sleep(Duration::from_millis(1));
        }
        super::settle(&run, &second, &dir, "k");
        done.store(true, Ordering::SeqCst);
      });
    });
    assert!(store.killed.load(Ordering::SeqCst));
    let left = {
      let held = store.held.lock().unwrap();
      held.get("k").or(held.get("k.moving")).cloned()
    };
    assert_eq!(left, Some(key.clone()), "the key is in neither place");
    // The next start of the app finishes the move.
    store.killed.store(false, Ordering::SeqCst);
    let next = Reader { store: &store, calls: AtomicU32::new(0), pause: 0, until: &never, kill: 0 };
    assert_eq!(super::settle(&Moves::default(), &next, &dir, "k"), Some(key.clone()));
    assert_eq!(*store.held.lock().unwrap(), HashMap::from([("k".to_string(), key)]));
    assert!(super::moved(&dir, "k"));
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn a_key_is_moved_once_and_each_key_has_its_own_marker() {
    let key = b"0123456789abcdef0123456789abcdef".to_vec();
    let dir = folder("once");
    let store = Fake::default();
    store.held.borrow_mut().insert("a".into(), key.clone());
    store.held.borrow_mut().insert("b".into(), key.clone());
    let run = Moves::default();
    assert_eq!(super::settle(&run, &store, &dir, "a"), Some(key.clone()));
    assert!(super::moved(&dir, "a"));
    // A second key in the same folder is not taken for moved because the first one is.
    assert!(!super::moved(&dir, "b"));
    let before = store.calls.get();
    assert_eq!(super::settle(&run, &store, &dir, "b"), Some(key.clone()));
    assert!(super::moved(&dir, "b") && store.calls.get() > before + 1);
    // Moved: a later read, in this run or the next, only reads.
    for run in [&run, &Moves::default()] {
      let before = store.calls.get();
      assert_eq!(super::settle(run, &store, &dir, "a"), Some(key.clone()));
      assert_eq!(store.calls.get(), before + 1);
    }
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn a_key_whose_marker_cannot_be_written_is_left_alone_and_a_move_that_fails_is_not_made_again_at_every_read() {
    let key = b"0123456789abcdef0123456789abcdef".to_vec();
    // A folder that cannot hold a marker: its path is a file.
    let dir = folder("unwritable").join("a-file");
    std::fs::write(&dir, b"").unwrap();
    let store = Fake::default();
    store.held.borrow_mut().insert("k".into(), key.clone());
    let run = Moves::default();
    for read in 1..=3 {
      assert_eq!(super::settle(&run, &store, &dir, "k"), Some(key.clone()));
      assert_eq!(store.calls.get(), read, "the entry was touched at read {read}");
    }
    std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    // A move the store cuts short (its 4th call: the delete of the old entry) is tried once in a run.
    let dir = folder("cut");
    let store = Fake { fail: 4, ..Default::default() };
    store.held.borrow_mut().insert("k".into(), key.clone());
    let run = Moves::default();
    assert_eq!(super::settle(&run, &store, &dir, "k"), Some(key.clone()));
    let before = store.calls.get();
    assert_eq!(super::settle(&run, &store, &dir, "k"), Some(key.clone()));
    assert_eq!(store.calls.get(), before + 1);
    // The next run of the app makes it again, and it is done.
    assert_eq!(super::settle(&Moves::default(), &store, &dir, "k"), Some(key.clone()));
    assert!(super::moved(&dir, "k"));
    assert_eq!(*store.held.borrow(), HashMap::from([("k".to_string(), key)]));
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn a_store_that_refuses_now_is_told_from_a_key_that_is_gone() {
    use super::Unreadable::{Faulty, Gone, Refused};
    let cause = || -> Box<dyn std::error::Error + Send + Sync> { Box::new(std::io::Error::other("the service said so")) };
    // "No access" (the Secret Service's locked collection) is for now where `passes` says so for the
    // system these tests run on (Linux, macOS), and a fault elsewhere (Windows).
    let no_access = super::unreadable(&keyring_core::Error::NoStorageAccess(cause()));
    if super::passes(std::env::consts::OS, true, None) {
      assert!(matches!(no_access, Refused(_)));
    } else {
      assert!(matches!(no_access, Faulty(_)));
    }
    assert!(matches!(super::unreadable(&keyring_core::Error::NoEntry), Gone(_)));
    assert!(matches!(super::unreadable(&keyring_core::Error::BadEncoding(vec![1, 2])), Gone(_)));
    assert!(Refused("x".into()).message().contains("does not give the device key now"));
    assert!(Faulty("x".into()).message().contains("cannot give the device key"));
    assert!(Gone("x".into()).message().contains("missing"));
  }

  #[test]
  fn a_fault_of_the_key_store_that_does_not_pass_by_itself_is_not_a_refusal_for_now() {
    let cause = || -> Box<dyn std::error::Error + Send + Sync> { Box::new(std::io::Error::other("the service failed")) };
    // Any other error of the store: nothing to wait for, except on macOS, where every keychain error
    // still counts as for now (`passes`); the test runs on the system it is built for.
    let other = super::unreadable(&keyring_core::Error::PlatformFailure(cause()));
    if std::env::consts::OS == "macos" {
      assert!(matches!(other, super::Unreadable::Refused(_)));
    } else {
      assert!(matches!(other, super::Unreadable::Faulty(_)));
    }
    // The keychain, by its status: locked or unable to ask, and in dark wake, are for now.
    for not_now in [-25308, -25315, -25320, -2147415834] {
      assert!(super::keychain_says_not_now(not_now), "{not_now}");
    }
    // Deny or a wrong passphrase, a keychain that is not valid, none, not available, cancelled,
    // a missing entitlement: these stay.
    for stays in [-25293, -25295, -25294, -25291, -128, -34018, -61] {
      assert!(!super::keychain_says_not_now(stays), "{stays}");
    }
    // By system. iOS: the keychain's status decides, however the store sorted the error.
    assert!(super::passes("ios", false, Some(-25308)));
    assert!(!super::passes("ios", true, Some(-25295)));
    assert!(!super::passes("ios", true, None));
    // macOS: every error of the keychain still counts as for now (see `passes`).
    assert!(super::passes("macos", false, Some(-25320)));
    assert!(super::passes("macos", false, Some(-25293)));
    assert!(super::passes("macos", true, None));
    // The Secret Service: its locked collection, and nothing else.
    assert!(super::passes("linux", true, None));
    assert!(!super::passes("linux", false, None));
    // Windows: nothing.
    assert!(!super::passes("windows", true, None));
    assert!(!super::passes("windows", false, None));
  }

  #[test]
  fn private_files_are_owner_only() {
    let dir = std::env::temp_dir().join(format!("vocorum-secrets-test-{}", std::process::id()));
    let path = dir.join("nested/key");
    super::write_private(&path, b"one").unwrap();
    super::write_private(&path, b"two").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"two");
    assert!(!path.with_extension("tmp").exists());
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }
    std::fs::remove_dir_all(dir).unwrap();
  }
}
