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

fn fallback_file(dir: &Path, account: &str) -> PathBuf {
  dir.join(format!("device-key-{account}"))
}

pub fn put(dir: &Path, account: &str, secret: &[u8]) -> Result<(), String> {
  if in_own_folder() {
    return write_private(&fallback_file(dir, account), secret);
  }
  let native = native_store().and_then(|_| keyring_core::Entry::new(SERVICE, account).and_then(|e| e.set_secret(secret)).map_err(|e| e.to_string()));
  match native {
    Ok(()) => Ok(()),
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
    Ok(()) => keyring_core::Entry::new(SERVICE, account)
      .and_then(|e| e.get_secret())
      .map_err(|e| if refuses(&e) { Unreadable::Refused(e.to_string()) } else { Unreadable::Gone(e.to_string()) }),
    Err(error) => Err(Unreadable::Gone(error)),
  };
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
  }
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
