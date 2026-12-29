//! What had come of a new page as the line broke, or as iOS stopped the app: it is kept, and the next check goes on from there.
//! A slow line would never bring a page otherwise: each time it began anew, and was cut at the same place.
//!
//! Each thing lies under the sum it has once it is whole, so a newer page takes what it has in common with the one that was begun.

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::bundles::hex;

/// What came of one thing, as far as it came.
pub struct Begun {
  file: PathBuf,
  bytes: Vec<u8>,
  out: Option<File>,
}

impl Begun {
  pub fn at(file: PathBuf) -> Begun {
    Begun { bytes: std::fs::read(&file).unwrap_or_default(), file, out: None }
  }

  /// Where the hub is asked to go on.
  pub fn has(&self) -> usize {
    self.bytes.len()
  }

  /// The answer begins at its first byte: what is here goes.
  pub fn anew(&mut self) {
    self.bytes.clear();
    self.out = None;
    let _ = std::fs::remove_file(&self.file);
  }

  pub fn came(&mut self, part: &[u8]) {
    self.bytes.extend_from_slice(part);
    if self.out.is_none() {
      let _ = self.file.parent().map(std::fs::create_dir_all);
      self.out = File::options().create(true).append(true).open(&self.file).ok();
    }
    // A full disk leaves a hole in it, and its sum says so.
    let _ = self.out.as_mut().map(|out| out.write_all(part));
  }

  pub fn whole(self) -> Vec<u8> {
    self.bytes
  }
}

pub fn is(bytes: &[u8], sum: &str) -> bool {
  hex(&Sha256::digest(bytes)) == sum
}

/// The one with this sum, if all of it came.
pub fn whole(folder: &Path, sum: &str) -> Option<Vec<u8>> {
  std::fs::read(folder.join(sum)).ok().filter(|bytes| is(bytes, sum))
}

pub fn keep(folder: &Path, sum: &str, bytes: &[u8]) {
  if is(bytes, sum) && std::fs::create_dir_all(folder).is_ok() {
    let _ = std::fs::write(folder.join(sum), bytes);
  }
}

/// Only what `wanted` names stays: the rest was of a page that is not the newest any more.
pub fn only(folder: &Path, wanted: impl Fn(&str) -> bool) {
  for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
    if !wanted(&entry.file_name().to_string_lossy()) {
      let _ = std::fs::remove_file(entry.path());
    }
  }
}
