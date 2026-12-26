//! A file of a new page, made of the one the app has and what the hub sent of it (src/ui-difference.mjs makes that,
//! docs/ui-bundles.md says how it is written). Nothing here is believed: whoever asks checks the sum of what comes out.

use std::collections::HashMap;

/// A word of at most so many letters is a name: a build gives those out anew.
const NAME: usize = 3;

struct Rest<'a>(&'a [u8]);

impl<'a> Rest<'a> {
  fn take(&mut self, n: usize) -> Option<&'a [u8]> {
    let (taken, rest) = self.0.split_at_checked(n)?;
    self.0 = rest;
    Some(taken)
  }

  /// Seven bits a byte, the lowest first. Four bytes: no page is larger than that.
  fn number(&mut self) -> Option<usize> {
    let mut n = 0;
    for shift in [0, 7, 14, 21] {
      let byte = self.take(1)?[0];
      n |= usize::from(byte & 127) << shift;
      if byte < 128 {
        return Some(n);
      }
    }
    None
  }
}

fn word(byte: u8) -> bool {
  byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$'
}

/// The new file, of `most` bytes at most. None: this is not what makes it from `old`.
pub fn rebuild(old: &[u8], difference: &[u8], most: usize) -> Option<Vec<u8>> {
  let mut fresh = Rest(difference);
  let sizes = [fresh.number()?, fresh.number()?, fresh.number()?];
  let (mut steps, mut places) = (Rest(fresh.take(sizes[0])?), Rest(fresh.take(sizes[1])?));
  let mut names = fresh.take(sizes[2])?.split(|byte| *byte == b' ');
  let mut new = Vec::new();
  let put = |new: &mut Vec<u8>, bytes: &[u8]| (bytes.len() <= most - new.len()).then(|| new.extend_from_slice(bytes));
  // What each name became last, and how many become that again before one does not.
  let mut last = HashMap::new();
  let mut left = places.number();
  let mut at = 0_usize;
  while !steps.0.is_empty() {
    let (added, jump, size) = (steps.number()?, steps.number()?, steps.number()?);
    put(&mut new, fresh.take(added)?)?;
    let jump = if jump % 2 == 0 { jump as isize / 2 } else { -(jump as isize / 2) - 1 };
    let from = at.checked_add(added)?.checked_add_signed(jump)?;
    at = from.checked_add(size)?;
    for part in old.get(from..at)?.chunk_by(|a, b| word(*a) && word(*b)) {
      if part.len() > NAME || !word(part[0]) {
        put(&mut new, part)?;
        continue;
      }
      if left == Some(0) {
        last.insert(part, names.next()?);
        left = places.number();
      } else {
        left = left.map(|n| n - 1);
      }
      put(&mut new, last.get(part).copied().unwrap_or(part))?;
    }
  }
  put(&mut new, fresh.0)?;
  Some(new)
}

#[cfg(test)]
mod tests {
  use super::*;
  use base64::engine::general_purpose::STANDARD as B64;
  use base64::Engine;

  const MOST: usize = 1 << 20;

  #[derive(serde::Deserialize)]
  struct Case {
    what: String,
    old: String,
    now: String,
    difference: String,
  }

  /// What the hub's own code made (tests/ui-difference.test.ts holds it against this file).
  fn cases() -> Vec<Case> {
    serde_json::from_str(include_str!("../../../../tests/fixtures/ui-difference.json")).unwrap()
  }

  #[test]
  fn what_the_hub_makes_of_two_files_brings_the_new_one_back() {
    for case in cases() {
      let difference = B64.decode(&case.difference).unwrap();
      let new = rebuild(case.old.as_bytes(), &difference, MOST);
      assert_eq!(new.map(|new| String::from_utf8(new).unwrap()), Some(case.now.clone()), "{}", case.what);
      // Exactly as much room as it takes is enough, and one byte less is not.
      assert!(rebuild(case.old.as_bytes(), &difference, case.now.len()).is_some(), "{}", case.what);
      assert!(case.now.is_empty() || rebuild(case.old.as_bytes(), &difference, case.now.len() - 1).is_none(), "{}", case.what);
    }
  }

  #[test]
  fn one_that_is_damaged_ends_without_a_panic() {
    for case in cases() {
      let whole = B64.decode(&case.difference).unwrap();
      for at in 0..whole.len() {
        let _ = rebuild(case.old.as_bytes(), &whole[..at], MOST);
        for wrong in [0, 1, 127, 128, 255] {
          let mut bytes = whole.clone();
          bytes[at] = wrong;
          let _ = rebuild(case.old.as_bytes(), &bytes, MOST);
        }
      }
      // Another file than the one it was made from.
      for old in ["", "a", &case.now] {
        let _ = rebuild(old.as_bytes(), &whole, MOST);
      }
    }
    // Steps out of the old file: before it, behind it, longer than it, and a number without an end.
    for steps in [&[0, 1, 1][..], &[0, 8, 1], &[0, 0, 5], &[0, 0, 255, 255, 255, 255], &[1, 0, 0]] {
      let difference = [&[steps.len() as u8, 0, 0], steps].concat();
      assert_eq!(rebuild(b"four", &difference, MOST), None, "{steps:?}");
    }
    assert_eq!(rebuild(b"four", &[3, 0, 0, 0, 0, 4], MOST), Some(b"four".to_vec()));
    // Two names are to change, and one is given.
    assert_eq!(rebuild(b"a b", &[3, 2, 1, 0, 0, 3, 0, 0, b'c'], MOST), None);
  }
}
