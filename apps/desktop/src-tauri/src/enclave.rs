// The Mac's Secure Enclave, through mac/Enclave.swift (CryptoKit has no other door). A key is a sealed piece the
// app keeps itself; using it asks for Touch ID or the password.

use std::ffi::{c_char, CString};

extern "C" {
  fn vocorum_enclave_make(signs: bool, quiet: bool, out: *mut u8, room: usize, count: *mut usize, point: *mut u8) -> i32;
  fn vocorum_enclave_sign(piece: *const u8, length: usize, message: *const u8, size: usize, reason: *const c_char, quiet: bool, out: *mut u8, room: usize, count: *mut usize) -> i32;
  fn vocorum_enclave_seal(point: *const u8, secret: *const u8, out: *mut u8, room: usize, count: *mut usize) -> i32;
  fn vocorum_enclave_open(piece: *const u8, length: usize, sealed: *const u8, size: usize, reason: *const c_char, quiet: bool, secret: *mut u8) -> i32;
}

#[derive(Debug, PartialEq)]
pub enum No {
  /// Refused or cancelled, or nobody could be asked: another press may do it.
  Refused,
  /// The piece is of no use on this Mac any more.
  Gone,
}

pub struct Made {
  pub piece: Vec<u8>,
  pub point: [u8; 65],
}

// The tests of this file never put a question on a screen.
const QUIET: bool = cfg!(test);

fn answer<T>(code: i32, value: T) -> Result<T, No> {
  match code {
    0 => Ok(value),
    2 => Err(No::Gone),
    _ => Err(No::Refused),
  }
}

fn bytes(call: impl FnOnce(*mut u8, usize, *mut usize) -> i32) -> Result<Vec<u8>, No> {
  let (mut out, mut count) = (vec![0u8; 1024], 0);
  answer(call(out.as_mut_ptr(), out.len(), &mut count), ())?;
  out.truncate(count);
  Ok(out)
}

fn words(reason: &str) -> CString {
  CString::new(reason.replace('\0', "")).unwrap_or_default()
}

/// A new key for signatures, or for sealing.
pub fn make(signs: bool) -> Result<Made, No> {
  let mut point = [0u8; 65];
  let piece = bytes(|out, room, count| unsafe { vocorum_enclave_make(signs, QUIET, out, room, count, point.as_mut_ptr()) })?;
  Ok(Made { piece, point })
}

/// ECDSA P-256 with SHA-256, DER. Asks "Vocorum is trying to <reason>".
pub fn sign(piece: &[u8], message: &[u8], reason: &str) -> Result<Vec<u8>, No> {
  let reason = words(reason);
  bytes(|out, room, count| unsafe { vocorum_enclave_sign(piece.as_ptr(), piece.len(), message.as_ptr(), message.len(), reason.as_ptr(), QUIET, out, room, count) })
}

#[cfg_attr(not(feature = "dock"), allow(dead_code))] // vault.rs uses it
pub fn seal(point: &[u8; 65], secret: &[u8; 32]) -> Result<Vec<u8>, No> {
  bytes(|out, room, count| unsafe { vocorum_enclave_seal(point.as_ptr(), secret.as_ptr(), out, room, count) })
}

/// Fills `secret`. Asks like `sign`.
pub fn open(piece: &[u8], sealed: &[u8], reason: &str, secret: &mut [u8; 32]) -> Result<(), No> {
  let reason = words(reason);
  answer(unsafe { vocorum_enclave_open(piece.as_ptr(), piece.len(), sealed.as_ptr(), sealed.len(), reason.as_ptr(), QUIET, secret.as_mut_ptr()) }, ())
}

#[cfg(test)]
mod tests {
  use super::*;

  // On a Mac with an Enclave. Nobody is asked, so nothing may open.
  #[test]
  fn nothing_opens_without_the_person() {
    let sealing = make(false).unwrap();
    let sealed = seal(&sealing.point, &[7; 32]).unwrap();
    let mut out = [0; 32];
    assert_eq!(open(&sealing.piece, &sealed, "test", &mut out), Err(No::Refused));
    assert_eq!(out, [0; 32]);
    let signing = make(true).unwrap();
    assert_eq!(signing.point[0], 4);
    assert_eq!(sign(&signing.piece, b"words", "test"), Err(No::Refused));
  }

  #[test]
  fn a_piece_that_is_not_from_here_is_gone_and_not_refused() {
    let sealed = seal(&make(false).unwrap().point, &[7; 32]).unwrap();
    assert_eq!(open(&[1; 300], &sealed, "test", &mut [0; 32]), Err(No::Gone));
    assert_eq!(sign(&[1; 300], b"words", "test"), Err(No::Gone));
    assert_eq!(open(&make(false).unwrap().piece, &sealed[..60], "test", &mut [0; 32]), Err(No::Gone));
  }
}
