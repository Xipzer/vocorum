// The approval key: a second key, made at pairing, that the OS only uses after
// asking the person (Touch ID or Face ID in the Secure Enclave, Windows Hello on
// Windows). The hub accepts request approvals only with it. Linux has no such
// check, so Linux apps pair without one and approve with a passkey in a browser.

#[cfg(target_os = "macos")]
mod imp {
  // The Enclave's sealed piece travels in the tag the app keeps, "<tag>.<piece>": without an Apple team the
  // keychain takes no such key (enclave.rs), so Macs paired before 0.2.96 have none.
  use super::{Created, No, B64};
  use crate::enclave;
  use base64::Engine;

  pub fn create(tag: &str) -> Result<Created, String> {
    let made = enclave::make(true).map_err(|_| "This Mac has no Secure Enclave to keep an approval key in".to_string())?;
    Ok(Created { key: B64.encode(made.point).into(), tag: format!("{tag}.{}", B64.encode(&made.piece)) })
  }

  pub fn sign(tag: &str, message: &[u8], reason: &str) -> Result<serde_json::Map<String, serde_json::Value>, No> {
    let piece = tag.split_once('.').and_then(|(_, piece)| B64.decode(piece).ok()).ok_or(No::Gone)?;
    match enclave::sign(&piece, message, reason) {
      Ok(signature) => Ok([("signature".to_string(), B64.encode(signature).into())].into_iter().collect()),
      // A locked Mac, or an Enclave that does not answer, uses no piece either: it is gone only if a new key can be made.
      Err(enclave::No::Gone) if enclave::make(true).is_ok() => Err(No::Gone),
      Err(_) => Err("Not confirmed.".to_string().into()),
    }
  }

  // The piece is of no use without this Mac, and goes with the app's own record of the hub.
  pub fn delete(_: &str) {}
}

#[cfg(target_os = "ios")]
mod imp {
  use security_framework::access_control::{ProtectionMode, SecAccessControl};
  use security_framework::item::{ItemClass, ItemSearchOptions, Location, Reference, SearchResult};
  use security_framework::key::{Algorithm, GenerateKeyOptions, KeyType, SecKey, Token};
  use security_framework_sys::access_control::{kSecAccessControlPrivateKeyUsage, kSecAccessControlUserPresence};
  use security_framework_sys::base::errSecItemNotFound;

  fn label(tag: &str) -> String {
    format!("dev.xipz.vocorum.approval.{tag}")
  }

  use super::{Created, No, B64};
  use base64::Engine;

  // An uncompressed P-256 point (65 bytes) for the hub.
  pub fn create(tag: &str) -> Result<Created, String> {
    let access = SecAccessControl::create_with_protection(Some(ProtectionMode::AccessibleWhenPasscodeSetThisDeviceOnly), kSecAccessControlPrivateKeyUsage | kSecAccessControlUserPresence)
      .map_err(|e| e.to_string())?;
    let mut options = GenerateKeyOptions::default();
    options
      .set_key_type(KeyType::ec_sec_prime_random())
      .set_size_in_bits(256)
      .set_token(Token::SecureEnclave)
      .set_label(label(tag))
      .set_location(Location::DataProtectionKeychain)
      .set_access_control(access);
    let key = SecKey::new(&options).map_err(|e| e.to_string())?;
    let public = key.public_key().and_then(|k| k.external_representation()).ok_or("no public key")?;
    Ok(Created { key: B64.encode(public.to_vec()).into(), tag: tag.to_string() })
  }

  // An authentication context whose reason the system shows in the Touch ID or Face ID prompt.
  fn context(reason: &str) -> core_foundation::base::CFType {
    use core_foundation::base::TCFType;
    let context = unsafe { objc2_local_authentication::LAContext::new() };
    unsafe { context.setLocalizedReason(&objc2_foundation::NSString::from_str(reason)) };
    let raw = objc2::rc::Retained::into_raw(context) as core_foundation::base::CFTypeRef;
    unsafe { core_foundation::base::CFType::wrap_under_create_rule(raw) }
  }

  fn find(tag: &str, reason: &str) -> Result<SecKey, No> {
    let mut search = ItemSearchOptions::new();
    search.class(ItemClass::key()).label(&label(tag)).load_refs(true).local_authentication_context(Some(context(reason)));
    // A locked iPhone answers "not now" (errSecInteractionNotAllowed), not this.
    let results = search.search().map_err(|e| if e.code() == errSecItemNotFound { No::Gone } else { e.to_string().into() })?;
    results
      .into_iter()
      .find_map(|r| match r {
        SearchResult::Ref(Reference::Key(key)) => Some(key),
        _ => None,
      })
      .ok_or(No::Gone)
  }

  // ECDSA P-256 with SHA-256, DER encoded. The system asks for Touch ID, Face ID or the password.
  pub fn sign(tag: &str, message: &[u8], reason: &str) -> Result<serde_json::Map<String, serde_json::Value>, No> {
    let signature = find(tag, reason)?.create_signature(Algorithm::ECDSASignatureMessageX962SHA256, message).map_err(|e| format!("Not confirmed: {e}"))?;
    Ok([("signature".to_string(), B64.encode(signature).into())].into_iter().collect())
  }

  pub fn delete(tag: &str) {
    if let Ok(key) = find(tag, "forget this hub") {
      let _ = key.delete();
    }
  }
}

#[cfg(windows)]
mod imp {
  // A Windows Hello passkey (webauthn.dll, ES256) for the relying party vocorum.app: Windows gives apps
  // P-256 behind Hello only this way (KeyCredentialManager keys are RSA). It signs WebAuthn assertions,
  // so an approval carries authenticatorData and clientDataJSON with the signature, and the client
  // data's challenge is the SHA-256 of the approval message (the hub checks both). The tag kept in the
  // config is "<tag>.<credential id>"; a tag with no dot is an older RSA key, still used to sign.
  use super::{Created, No, B64};
  use base64::Engine;
  use sha2::{Digest, Sha256};
  use windows::core::{HSTRING, PCWSTR};
  use windows::Win32::Foundation::NTE_NOT_FOUND;
  use windows::Win32::Networking::WindowsWebServices::*;
  use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

  const RP_ID: &str = "vocorum.app";
  const ORIGIN: &str = "https://vocorum.app";

  fn hello_missing() -> String {
    "Windows Hello isn't set up on this PC. Set it up in Windows Settings, or approve in a browser.".into()
  }

  fn client_data(kind: &str, challenge: &[u8]) -> Vec<u8> {
    serde_json::json!({ "type": kind, "challenge": B64.encode(challenge), "origin": ORIGIN, "crossOrigin": false }).to_string().into_bytes()
  }

  // The x and y of the EC2 key in the COSE map that ends the attested credential data.
  fn cose_point(cose: &[u8]) -> Option<Vec<u8>> {
    // Reads one CBOR head: (major type, value), moving `at` past it.
    fn head(b: &[u8], at: &mut usize) -> Option<(u8, u64)> {
      let first = *b.get(*at)?;
      *at += 1;
      let (major, info) = (first >> 5, first & 0x1f);
      let value = match info {
        0..=23 => info as u64,
        24 | 25 | 26 | 27 => {
          let n = 1usize << (info - 24);
          let bytes = b.get(*at..*at + n)?;
          *at += n;
          bytes.iter().fold(0u64, |v, &x| (v << 8) | x as u64)
        }
        _ => return None,
      };
      Some((major, value))
    }
    let mut at = 0;
    let (major, count) = head(cose, &mut at)?;
    if major != 5 {
      return None;
    }
    let (mut x, mut y, mut kty, mut alg) = (None, None, None, None);
    for _ in 0..count {
      let (kmajor, kvalue) = head(cose, &mut at)?;
      let key: i64 = match kmajor {
        0 => kvalue as i64,
        1 => -1 - kvalue as i64,
        _ => return None,
      };
      let (vmajor, vvalue) = head(cose, &mut at)?;
      let int = match vmajor {
        0 => Some(vvalue as i64),
        1 => Some(-1 - vvalue as i64),
        _ => None,
      };
      let bytes = if vmajor == 2 || vmajor == 3 {
        let v = cose.get(at..at + vvalue as usize)?;
        at += vvalue as usize;
        Some(v)
      } else {
        None
      };
      match key {
        1 => kty = int,
        3 => alg = int,
        -2 => x = bytes,
        -3 => y = bytes,
        _ => {}
      }
    }
    let (x, y) = (x?, y?);
    if kty != Some(2) || alg != Some(-7) || x.len() != 32 || y.len() != 32 {
      return None;
    }
    Some([&[4u8][..], x, y].concat())
  }

  // The credential's public key from authenticator data with attested credential data.
  fn public_point(auth: &[u8]) -> Option<Vec<u8>> {
    if auth.len() < 55 || auth[32] & 0x40 == 0 {
      return None;
    }
    let id_len = u16::from_be_bytes([auth[53], auth[54]]) as usize;
    cose_point(auth.get(55 + id_len..)?)
  }

  pub fn create(tag: &str) -> Result<Created, String> {
    unsafe {
      if !WebAuthNIsUserVerifyingPlatformAuthenticatorAvailable().map(|b| b.as_bool()).unwrap_or(false) {
        return Err(hello_missing());
      }
      let rp_id = HSTRING::from(RP_ID);
      let rp_name = HSTRING::from("Vocorum");
      let user_name = HSTRING::from(format!("Vocorum approval {tag}"));
      let user_display = HSTRING::from("Vocorum approvals on this PC");
      let mut user_id = tag.as_bytes().to_vec();
      let rp = WEBAUTHN_RP_ENTITY_INFORMATION { dwVersion: WEBAUTHN_RP_ENTITY_INFORMATION_CURRENT_VERSION, pwszId: PCWSTR(rp_id.as_ptr()), pwszName: PCWSTR(rp_name.as_ptr()), pwszIcon: PCWSTR::null() };
      let user = WEBAUTHN_USER_ENTITY_INFORMATION {
        dwVersion: WEBAUTHN_USER_ENTITY_INFORMATION_CURRENT_VERSION,
        cbId: user_id.len() as u32,
        pbId: user_id.as_mut_ptr(),
        pwszName: PCWSTR(user_name.as_ptr()),
        pwszIcon: PCWSTR::null(),
        pwszDisplayName: PCWSTR(user_display.as_ptr()),
      };
      let mut param = WEBAUTHN_COSE_CREDENTIAL_PARAMETER { dwVersion: WEBAUTHN_COSE_CREDENTIAL_PARAMETER_CURRENT_VERSION, pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY, lAlg: WEBAUTHN_COSE_ALGORITHM_ECDSA_P256_WITH_SHA256 };
      let params = WEBAUTHN_COSE_CREDENTIAL_PARAMETERS { cCredentialParameters: 1, pCredentialParameters: &mut param };
      let mut challenge = [0u8; 32];
      getrandom::fill(&mut challenge).map_err(|e| e.to_string())?;
      let mut client = client_data("webauthn.create", &challenge);
      let client_data = WEBAUTHN_CLIENT_DATA { dwVersion: WEBAUTHN_CLIENT_DATA_CURRENT_VERSION, cbClientDataJSON: client.len() as u32, pbClientDataJSON: client.as_mut_ptr(), pwszHashAlgId: WEBAUTHN_HASH_ALGORITHM_SHA_256 };
      let mut options: WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS = std::mem::zeroed();
      options.dwVersion = WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS_VERSION_1;
      options.dwTimeoutMilliseconds = 120_000;
      options.dwAuthenticatorAttachment = WEBAUTHN_AUTHENTICATOR_ATTACHMENT_PLATFORM;
      options.dwUserVerificationRequirement = WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED;
      options.dwAttestationConveyancePreference = WEBAUTHN_ATTESTATION_CONVEYANCE_PREFERENCE_NONE;
      let made = WebAuthNAuthenticatorMakeCredential(GetForegroundWindow(), &rp, &user, &params, &client_data, Some(&options))
        .map_err(|e| format!("Windows Hello did not make the key: {}", e.message()))?;
      let attestation = &*made;
      let auth = std::slice::from_raw_parts(attestation.pbAuthenticatorData, attestation.cbAuthenticatorData as usize).to_vec();
      let id = std::slice::from_raw_parts(attestation.pbCredentialId, attestation.cbCredentialId as usize).to_vec();
      WebAuthNFreeCredentialAttestation(Some(made));
      let point = public_point(&auth).ok_or("Windows Hello made a key of a kind Vocorum can't use")?;
      Ok(Created { key: serde_json::json!({ "kind": "webauthn-es256", "publicKey": B64.encode(point) }), tag: format!("{tag}.{}", B64.encode(id)) })
    }
  }

  /// Windows found no such key. Over Remote Desktop it can ask the Hello of the computer he sits at, which never had it: only
  /// at this computer itself is the key gone.
  fn not_here() -> No {
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_REMOTESESSION};
    if unsafe { GetSystemMetrics(SM_REMOTESESSION) } == 0 { No::Gone } else {
      "This device's approval key can't be used over Remote Desktop. Approve in a browser instead.".to_string().into()
    }
  }

  // Windows Hello asks for the PIN, face or finger, in its own words.
  pub fn sign(tag: &str, message: &[u8], _: &str) -> Result<serde_json::Map<String, serde_json::Value>, No> {
    let Some((_, id)) = tag.split_once('.') else {
      let signature = rsa::sign(tag, message)?;
      return Ok([("signature".to_string(), B64.encode(signature).into())].into_iter().collect());
    };
    let mut id = B64.decode(id).map_err(|e| e.to_string())?;
    unsafe {
      let rp_id = HSTRING::from(RP_ID);
      let mut client = client_data("webauthn.get", &Sha256::digest(message));
      let client_data = WEBAUTHN_CLIENT_DATA { dwVersion: WEBAUTHN_CLIENT_DATA_CURRENT_VERSION, cbClientDataJSON: client.len() as u32, pbClientDataJSON: client.as_mut_ptr(), pwszHashAlgId: WEBAUTHN_HASH_ALGORITHM_SHA_256 };
      let mut credential = WEBAUTHN_CREDENTIAL { dwVersion: WEBAUTHN_CREDENTIAL_CURRENT_VERSION, cbId: id.len() as u32, pbId: id.as_mut_ptr(), pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY };
      let mut options: WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS = std::mem::zeroed();
      options.dwVersion = WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_1;
      options.dwTimeoutMilliseconds = 120_000;
      options.CredentialList = WEBAUTHN_CREDENTIALS { cCredentials: 1, pCredentials: &mut credential };
      options.dwAuthenticatorAttachment = WEBAUTHN_AUTHENTICATOR_ATTACHMENT_PLATFORM;
      options.dwUserVerificationRequirement = WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED;
      let got = WebAuthNAuthenticatorGetAssertion(GetForegroundWindow(), &rp_id, &client_data, Some(&options)).map_err(|e| if e.code() == NTE_NOT_FOUND { not_here() } else { "Not confirmed with Windows Hello.".to_string().into() })?;
      let assertion = &*got;
      let auth = std::slice::from_raw_parts(assertion.pbAuthenticatorData, assertion.cbAuthenticatorData as usize).to_vec();
      let signature = std::slice::from_raw_parts(assertion.pbSignature, assertion.cbSignature as usize).to_vec();
      WebAuthNFreeAssertion(got);
      Ok(
        [("signature", B64.encode(signature)), ("authenticatorData", B64.encode(auth)), ("clientDataJSON", B64.encode(&client))]
          .into_iter()
          .map(|(k, v)| (k.to_string(), v.into()))
          .collect(),
      )
    }
  }

  pub fn delete(tag: &str) {
    match tag.split_once('.') {
      // Windows 11 lets an app remove its passkey; older Windows keeps it, unused.
      Some((_, id)) => {
        if let Ok(id) = B64.decode(id) {
          unsafe {
            if WebAuthNGetApiVersionNumber() >= WEBAUTHN_API_VERSION_4 {
              let _ = WebAuthNDeletePlatformCredential(&id);
            }
          }
        }
      }
      None => rsa::delete(tag),
    }
  }

  // The RSA keys of apps paired before the move to P-256 (KeyCredentialManager, RSA 2048): signing
  // only, until those apps pair again.
  mod rsa {
    use super::No;
    use windows::core::HSTRING;
    use windows::Security::Credentials::{KeyCredentialManager, KeyCredentialStatus};
    use windows::Security::Cryptography::CryptographicBuffer;

    fn name(tag: &str) -> HSTRING {
      HSTRING::from(format!("Vocorum approval {tag}"))
    }

    // RSA PKCS#1 v1.5 with SHA-256.
    pub fn sign(tag: &str, message: &[u8]) -> Result<Vec<u8>, No> {
      let opened = KeyCredentialManager::OpenAsync(&name(tag)).and_then(|op| op.join()).map_err(|e| e.to_string())?;
      match opened.Status().map_err(|e| e.to_string())? {
        KeyCredentialStatus::Success => {}
        KeyCredentialStatus::NotFound => return Err(super::not_here()),
        _ => return Err("Windows Hello can't use this device's approval key now. Approve in a browser instead.".to_string().into()),
      }
      let data = CryptographicBuffer::CreateFromByteArray(message).map_err(|e| e.to_string())?;
      let signed = opened.Credential().and_then(|c| c.RequestSignAsync(&data)).and_then(|op| op.join()).map_err(|e| e.to_string())?;
      if signed.Status().map_err(|e| e.to_string())? != KeyCredentialStatus::Success {
        return Err("Not confirmed with Windows Hello.".to_string().into());
      }
      let mut out = windows::core::Array::<u8>::new();
      CryptographicBuffer::CopyToByteArray(&signed.Result().map_err(|e| e.to_string())?, &mut out).map_err(|e| e.to_string())?;
      Ok(out.to_vec())
    }

    pub fn delete(tag: &str) {
      let _ = KeyCredentialManager::DeleteAsync(&name(tag)).and_then(|op| op.join());
    }
  }
}

#[cfg(not(any(target_os = "macos", target_os = "ios", windows)))]
mod imp {
  use super::{Created, No};
  pub fn create(_: &str) -> Result<Created, String> {
    Err("no approval key on this system".into())
  }
  pub fn sign(_: &str, _: &[u8], _: &str) -> Result<serde_json::Map<String, serde_json::Value>, No> {
    Err("This device can't approve requests. Approve with a passkey in a browser instead.".to_string().into())
  }
  pub fn delete(_: &str) {}
}

#[allow(dead_code)]
const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::URL_SAFE_NO_PAD;

// A new approval key: what the hub stores for it (its register "approvalKey") and the tag this app
// keeps to find it again.
pub struct Created {
  pub key: serde_json::Value,
  pub tag: String,
}

#[derive(Debug, PartialEq)]
pub enum No {
  /// The key cannot be found on this device any more; no other press finds it.
  #[cfg_attr(not(any(target_os = "macos", target_os = "ios", windows)), allow(dead_code))]
  Gone,
  /// Not this time, in these words: refused, cancelled, locked.
  Said(String),
}

impl From<String> for No {
  fn from(said: String) -> No {
    No::Said(said)
  }
}

// sign asks him with `reason` ("Vocorum is trying to <reason>") and gives the fields an approval carries besides challengeId and keyId: the signature, and on
// Windows the WebAuthn authenticatorData and clientDataJSON it signed.
pub use imp::{create, delete, sign};
