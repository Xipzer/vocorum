// The key of this device's docked chats (docs: dock-protocol, 6e): 32 bytes, in memory only while the chats are
// open. On a Mac it lies in the app's folder, sealed to a key in the Mac's Secure Enclave (enclave.rs); on an
// iPhone or iPad it is a keychain entry of the app's own, for this device only. Both give it only after Touch
// ID, Face ID or the code, and each opening is one question. On Windows and Linux his hub keeps it (dock.rs).
//
// A key that is no use any more never takes the chats' file with it: that is his to decide.

use std::path::Path;
use zeroize::Zeroizing;

pub type Key = Zeroizing<[u8; 32]>;

/// How an opening ended. Nothing in here is ever handed to the page.
pub enum Unlock {
  Open(Key),
  /// He said no, or could not be asked now.
  Refused,
  /// There is no such key here, or it can never be used again.
  Gone,
}

pub const REASON: &str = "open your docked chats";

/// A new key for a store that is about to be made. Fails where there is one already.
pub fn make(dir: &Path) -> Result<Key, String> {
  if has(dir) {
    return Err("This device has a key for docked chats already.".into());
  }
  let mut key = Key::default();
  getrandom::fill(key.as_mut_slice()).map_err(|e| e.to_string())?;
  imp::keep(dir, &key)?;
  Ok(key)
}

pub use imp::{forget, has};

/// `reason`: what the system says it is for, `REASON` with the hub's name (`Home::asks`).
pub fn unlock(dir: &Path, reason: &str) -> Unlock {
  imp::unlock(dir, reason)
}

/// At a start: a key whose store is gone (the app was deleted and put back; a keychain outlives that) opens
/// nothing any more. A store that only cannot be looked at now keeps its key: without it those chats are lost.
pub fn tidy(dir: &Path, store: &Path) {
  if matches!(store.try_exists(), Ok(false)) && has(dir) {
    forget(dir);
  }
}

#[cfg(target_os = "macos")]
mod imp {
  use super::{Key, Unlock};
  use crate::enclave;
  use base64::{engine::general_purpose::STANDARD, Engine};
  use std::io::Write;
  use std::os::unix::fs::OpenOptionsExt;
  use std::path::{Path, PathBuf};

  fn file(dir: &Path) -> PathBuf {
    dir.join("docks.key")
  }

  pub fn has(dir: &Path) -> bool {
    file(dir).exists()
  }

  /// Two lines: the Enclave's piece, and the key sealed to it.
  pub fn keep(dir: &Path, key: &Key) -> Result<(), String> {
    let no = |_| "This Mac could not make a key for docked chats.".to_string();
    let made = enclave::make(false).map_err(no)?;
    let sealed = enclave::seal(&made.point, key).map_err(no)?;
    let text = format!("{}\n{}\n", STANDARD.encode(&made.piece), STANDARD.encode(&sealed));
    let half = file(dir).with_extension("new");
    let _ = std::fs::remove_file(&half);
    let write = || -> std::io::Result<()> {
      let mut out = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&half)?;
      out.write_all(text.as_bytes())?;
      out.sync_all()?;
      std::fs::rename(&half, file(dir))
    };
    write().map_err(|e| e.to_string())
  }

  pub fn unlock(dir: &Path, reason: &str) -> Unlock {
    let text = match std::fs::read_to_string(file(dir)) {
      Ok(text) => text,
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Unlock::Gone,
      Err(_) => return Unlock::Refused,
    };
    let mut lines = text.lines().map(|l| STANDARD.decode(l));
    let (Some(Ok(piece)), Some(Ok(sealed))) = (lines.next(), lines.next()) else { return Unlock::Gone };
    let mut key = Key::default();
    match enclave::open(&piece, &sealed, reason, &mut key) {
      Ok(()) => Unlock::Open(key),
      Err(enclave::No::Refused) => Unlock::Refused,
      Err(enclave::No::Gone) => Unlock::Gone,
    }
  }

  pub fn forget(dir: &Path) {
    let _ = std::fs::remove_file(file(dir));
  }

  #[cfg(test)]
  mod tests {
    use super::super::*;

    #[test]
    fn the_key_is_kept_sealed_and_asks_for_the_person() {
      let dir = std::env::temp_dir().join(format!("vocorum-vault-{}", std::process::id()));
      std::fs::create_dir_all(&dir).unwrap();
      assert!(matches!(unlock(&dir, "a test"), Unlock::Gone));
      let key = make(&dir).unwrap();
      assert!(*key != [0; 32] && has(&dir) && make(&dir).is_err());
      use std::os::unix::fs::PermissionsExt;
      assert_eq!(std::fs::metadata(dir.join("docks.key")).unwrap().permissions().mode() & 0o777, 0o600);
      // A test asks nobody, so this is a refusal and not a lost key.
      assert!(matches!(unlock(&dir, "a test"), Unlock::Refused));
      std::fs::write(dir.join("docks.key"), "AAAA\nAAAA\n").unwrap();
      assert!(matches!(unlock(&dir, "a test"), Unlock::Gone));
      tidy(&dir, &dir.join("no-store"));
      assert!(!has(&dir));
      let _ = std::fs::remove_dir_all(&dir);
    }
  }
}

#[cfg(target_os = "ios")]
mod imp {
  use super::{Key, Unlock};
  use core_foundation::base::{CFType, CFTypeRef, TCFType};
  use core_foundation::boolean::CFBoolean;
  use core_foundation::data::CFData;
  use core_foundation::dictionary::CFDictionary;
  use core_foundation::string::{CFString, CFStringRef};
  use security_framework::access_control::{ProtectionMode, SecAccessControl};
  use security_framework_sys::access_control::kSecAccessControlUserPresence;
  use security_framework_sys::base::{errSecItemNotFound, errSecSuccess};
  use security_framework_sys::item::*;
  use security_framework_sys::keychain_item::{SecItemAdd, SecItemCopyMatching, SecItemDelete};
  use std::path::Path;

  /// errSecInteractionNotAllowed: it is there, and would ask him first (the crate names it for a Mac only).
  const ASKS_FIRST: i32 = -25308;

  extern "C" {
    static kSecUseAuthenticationContext: CFStringRef;
  }

  fn word(name: CFStringRef) -> CFString {
    unsafe { CFString::wrap_under_get_rule(name) }
  }

  fn entry(more: Vec<(CFString, CFType)>) -> CFDictionary<CFString, CFType> {
    let (class, service, account) = unsafe { (word(kSecClass), word(kSecAttrService), word(kSecAttrAccount)) };
    let mut pairs = vec![
      (class, word(unsafe { kSecClassGenericPassword }).as_CFType()),
      (service, CFString::new("dev.xipz.vocorum.docks").as_CFType()),
      (account, CFString::new("store").as_CFType()),
    ];
    pairs.extend(more);
    CFDictionary::from_CFType_pairs(&pairs)
  }

  /// Looks the entry up. `asks`: the question's words, or none to look without asking.
  fn look(asks: Option<&str>) -> (i32, Option<CFData>) {
    use objc2_local_authentication::LAContext;
    let context = unsafe { LAContext::new() };
    match asks {
      Some(reason) => unsafe { context.setLocalizedReason(&objc2_foundation::NSString::from_str(reason)) },
      None => unsafe { context.setInteractionNotAllowed(true) },
    }
    let given = unsafe { CFType::wrap_under_get_rule(objc2::rc::Retained::as_ptr(&context) as CFTypeRef) };
    let query = entry(vec![(word(unsafe { kSecUseAuthenticationContext }), given), (word(unsafe { kSecReturnData }), CFBoolean::true_value().as_CFType())]);
    let mut found: CFTypeRef = std::ptr::null();
    let status = unsafe { SecItemCopyMatching(query.as_concrete_TypeRef(), &mut found) };
    unsafe { context.invalidate() };
    let data = (status == errSecSuccess && !found.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(found) }.downcast_into::<CFData>()).flatten();
    (status, data)
  }

  pub fn has(_: &Path) -> bool {
    let (status, _) = look(None);
    status == errSecSuccess || status == ASKS_FIRST
  }

  pub fn keep(_: &Path, key: &Key) -> Result<(), String> {
    let access = SecAccessControl::create_with_protection(Some(ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly), kSecAccessControlUserPresence).map_err(|e| e.to_string())?;
    let new = entry(vec![(word(unsafe { kSecAttrAccessControl }), access.as_CFType()), (word(unsafe { kSecValueData }), CFData::from_buffer(key.as_slice()).as_CFType())]);
    match unsafe { SecItemAdd(new.as_concrete_TypeRef(), std::ptr::null_mut()) } {
      status if status == errSecSuccess => Ok(()),
      status => Err(format!("This device could not keep a key for docked chats ({status}).")),
    }
  }

  pub fn unlock(_: &Path, reason: &str) -> Unlock {
    match look(Some(reason)) {
      (_, Some(data)) if data.len() == 32 => {
        let mut key = Key::default();
        key.copy_from_slice(data.bytes());
        Unlock::Open(key)
      }
      (status, None) if status != errSecItemNotFound => Unlock::Refused,
      _ => Unlock::Gone,
    }
  }

  pub fn forget(_: &Path) {
    unsafe { SecItemDelete(entry(vec![]).as_concrete_TypeRef()) };
  }
}
