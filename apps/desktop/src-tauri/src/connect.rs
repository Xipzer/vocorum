//! `vocorum://connect/<letters>`: somebody of another Vocorum wants to write with him. Who has the letters can use them up, so
//! the app only keeps them, in memory, until the page has them: nothing is done with them, they are written nowhere and in no
//! error, and they are never taken for a pairing link. The page reads them in /app/info ("connectLink"), asks him, and says
//! `connect_taken`. A page that knows nothing of it is not disturbed.

use std::ops::RangeInclusive;
use std::sync::Mutex;

use tauri::Url;

use crate::homes::Home;

const LETTERS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const LONG: RangeInclusive<usize> = 90..=800;

/// A link of exactly this form; None is any other.
pub struct Link(String);

impl Link {
  pub fn of(url: &Url) -> Option<Link> {
    let letters = url.as_str().strip_prefix("vocorum://connect/")?.as_bytes();
    (LONG.contains(&letters.len()) && letters.iter().all(|b| LETTERS.contains(b))).then(|| Link(url.to_string()))
  }
}

/// The newest one that the page has not taken. Only his own hub's place ever holds one (lib.rs take_link).
#[derive(Default)]
pub struct Waiting(Mutex<Option<Link>>);

impl Waiting {
  pub fn put(&self, link: Link) {
    if let Ok(mut now) = self.0.lock() {
      *now = Some(link);
    }
  }

  pub fn link(&self) -> Option<String> {
    self.0.lock().ok()?.as_ref().map(|link| link.0.clone())
  }

  /// With `link` only that one: a newer one may have come since the page read it.
  fn taken(&self, link: Option<&str>) {
    if let Ok(mut now) = self.0.lock() {
      if link.is_none_or(|link| now.as_ref().is_some_and(|now| now.0 == link)) {
        *now = None;
      }
    }
  }
}

#[tauri::command]
pub fn connect_taken(home: Home, link: Option<String>) {
  home.connect.taken(link.as_deref());
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Made up, as long as one can be short.
  fn made(end: &str) -> String {
    format!("vocorum://connect/{}{end}", "Made-Up_".repeat(11))
  }

  fn link(text: &str) -> Option<Link> {
    Link::of(&Url::parse(text).unwrap())
  }

  #[test]
  fn only_a_link_of_the_exact_form_is_one() {
    let long = |n: usize| format!("vocorum://connect/{}", "a".repeat(n));
    for good in [made("01"), long(*LONG.start()), long(*LONG.end())] {
      assert_eq!(link(&good).map(|l| l.0), Some(good));
    }
    let good = made("01");
    for bad in [
      long(0),
      long(LONG.start() - 1),
      long(LONG.end() + 1),
      "vocorum://connect".into(),
      good.replace("://connect/", "://connect//"),
      good.replace("://connect", "://connect:1"),
      good.replace("://connect", "://a@connect"),
      good.replace("://connect", "://Connect"),
      good.replace("://connect", ":connect"),
      good.replace("://connect", ":/connect"),
      good.replace("://connect", "://pair"),
      good.replace("://connect", "://open"),
      good.replace("vocorum:", "https:"),
      good.replace("vocorum:", "xvocorum:"),
      made("/01"),
      made("%41"),
      made("0.1"),
      made("0 1"),
      made("0é1"),
    ] {
      assert!(link(&bad).is_none(), "{bad}");
    }
    for after in ["/", "/more", "?", "?x=1", "#", "#x", "=", "');alert(1)//"] {
      assert!(link(&format!("{good}{after}")).is_none(), "{after}");
    }
  }

  #[test]
  fn it_waits_until_it_is_taken_and_a_newer_one_replaces_it() {
    let (own, one, two) = (Waiting::default(), made("01"), made("02"));
    assert_eq!(own.link(), None);
    own.put(link(&one).unwrap());
    // Each load of the page reads it again.
    assert_eq!((own.link(), own.link()), (Some(one.clone()), Some(one)));
    own.put(link(&two).unwrap());
    assert_eq!(own.link(), Some(two));
    own.taken(None);
    assert_eq!(own.link(), None);
  }

  #[test]
  fn one_that_came_since_the_page_read_the_other_stays() {
    let (own, one, two) = (Waiting::default(), made("01"), made("02"));
    own.put(link(&one).unwrap());
    own.put(link(&two).unwrap());
    own.taken(Some(&one));
    assert_eq!(own.link().as_ref(), Some(&two));
    own.taken(Some(&two));
    assert_eq!(own.link(), None);
  }

  #[test]
  fn it_is_no_pairing_link_and_no_place_to_open() {
    let one = made("01");
    assert!(crate::hub::parse_link(&one).is_err_and(|error| !error.contains("Made-Up")));
    assert!(crate::open_link(&Url::parse(&one).unwrap()).is_none());
  }
}
