// Why something did not go, for the page: a code it has words for in his language, never a sentence from here. In the
// code an error is `code` or `code: detail`; the detail is for the log.

use serde_json::{json, Value};

const CODES: &[&str] = &[
  "shut", "not-confirmed", "docks-off", "other-hub-key", "store-copied", "hub-answer", "hub-away",
  "not-in-dock", "not-in-own", "already-compared", "no-codes", "ended", "bad-text", "undock-first", "own-stays",
  "busy", "too-many-codes", "nobody-left", "not-itself", "nothing-waits", "compare-again", "not-taken", "bad-label", "unknown-act", "no-confirmer", "other-side-starts", "not-from-here", "not-set-up",
  // A safety code that ended badly.
  "no-match", "stopped-there", "no-answer", "wrong-proof", "broken-step", "begun-again",
];

pub fn code(why: &str) -> String {
  let head = why.split(':').next().unwrap_or_default();
  if CODES.contains(&head) || head.strip_prefix("hub-").is_some_and(|n| n.parse::<u16>().is_ok()) { head.into() } else { "other".into() }
}

pub fn told(why: &str) -> Value {
  json!({ "code": code(why), "detail": why })
}

/// A dock out of step: `repair` when making it anew is the way out.
pub fn fault(why: &str, by: Option<&str>) -> Value {
  let (code, repair) = match why {
    "no message of this version" => ("newer-version", false),
    w if w.starts_with("stopped") => ("stopped", false),
    "changed by a removed device" => ("removed-device", true),
    "mail" => ("unreadable", true),
    _ => ("out-of-step", true),
  };
  json!({ "code": code, "by": by, "repair": repair, "detail": why })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn nobody_who_may_confirm_is_said_as_that() {
    let super::super::press::No::Failed(why) = super::super::press::answered((424, json!({ "error": "x" }))).unwrap_err() else { panic!() };
    assert_eq!(code(&why), "no-confirmer");
  }

  // Every reason written in these files is one the page can name.
  #[test]
  fn each_reason_has_a_code() {
    for source in [include_str!("desk.rs"), include_str!("own.rs"), include_str!("verify.rs"), include_str!("press.rs"), include_str!("shelf.rs")] {
      for start in ["Err(\"", "ok_or(\"", "ok_or_else(|| \"", "map_err(|_| \"", "failed(\""] {
        for (i, _) in source.match_indices(start) {
          let why = source[i + start.len()..].split('"').next().unwrap();
          assert_ne!(code(why), "other", "{why}");
        }
      }
    }
  }
}
