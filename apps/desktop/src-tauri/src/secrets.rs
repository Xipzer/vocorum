// The device's private key lives in the OS secure store: Keychain on macOS and
// iOS, Credential Manager on Windows, the Secret Service on Linux. Linux
// desktops without a Secret Service (WSL, bare window managers) fall back to a
// 0600 file in the app's config folder, and the app says so in its logs.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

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
/// the copy goes only once the new entry has been read back. `spare` finds it after a cut.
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

// Set once this install's key has been saved by today's rules (entry_modifiers).
fn rules_file(dir: &Path) -> PathBuf {
  dir.join("device-key-rules")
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
        let _ = std::fs::write(rules_file(dir), b"1");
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
  /// Nothing is wrong with the key: the store may give it later.
  Refused(String),
  /// There is no key to wait for: none saved, one the store cannot make sense of, or no store at all.
  Gone(String),
}

impl Unreadable {
  pub fn message(&self) -> String {
    match self {
      Unreadable::Refused(why) => format!("The system key store does not give the device key now: {why}"),
      Unreadable::Gone(why) => format!("The device key is missing from the system keychain: {why}"),
    }
  }
}

/// Whether a key store's error is a refusal for now, and not a missing or unusable entry.
fn refuses(error: &keyring_core::Error) -> bool {
  matches!(error, keyring_core::Error::NoStorageAccess(_) | keyring_core::Error::PlatformFailure(_))
}

pub fn get(dir: &Path, account: &str) -> Result<Vec<u8>, Unreadable> {
  if in_own_folder() {
    return std::fs::read(fallback_file(dir, account)).map_err(|_| Unreadable::Gone("this profile's device key file is not there. Pair it again.".into()));
  }
  let native = match native_store() {
    Ok(()) => entry(account)
      .and_then(|e| e.get_secret())
      .map_err(|e| if refuses(&e) { Unreadable::Refused(e.to_string()) } else { Unreadable::Gone(e.to_string()) }),
    Err(error) => Err(Unreadable::Gone(error)),
  };
  // iOS: a key saved before 19 Dec is saved again by today's rules, once, at a read that worked (the
  // phone is unlocked then: the old rule gave the key at no other time). A rewrite that was cut short
  // after the old entry went is finished from its copy.
  if cfg!(target_os = "ios") {
    let secret = match &native {
      Ok(secret) if !rules_file(dir).exists() => Some(secret.clone()),
      Err(Unreadable::Gone(_)) => spare(&Native, account),
      _ => None,
    };
    if let Some(secret) = secret {
      match rewrite(&Native, account, &secret) {
        Ok(()) => {
          let _ = std::fs::write(rules_file(dir), b"1");
        }
        Err(error) => eprintln!("[vocorum] the device key keeps its old rules for now: {error}"),
      }
      return Ok(secret);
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
  let _ = std::fs::remove_file(rules_file(dir));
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
  use super::Slots;
  use std::cell::{Cell, RefCell};
  use std::collections::HashMap;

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

  #[test]
  fn a_store_that_refuses_now_is_told_from_a_key_that_is_gone() {
    let locked = || -> Box<dyn std::error::Error + Send + Sync> { Box::new(std::io::Error::other("In dark wake, no UI possible")) };
    assert!(super::refuses(&keyring_core::Error::NoStorageAccess(locked())));
    assert!(super::refuses(&keyring_core::Error::PlatformFailure(locked())));
    assert!(!super::refuses(&keyring_core::Error::NoEntry));
    assert!(!super::refuses(&keyring_core::Error::BadEncoding(vec![1, 2])));
    assert!(super::Unreadable::Refused("x".into()).message().contains("does not give the device key now"));
    assert!(super::Unreadable::Gone("x".into()).message().contains("missing"));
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
