//! A link the app pairs from by itself. When the link starts the app, the hub may have answered before the page is there
//! to hear it (an event sent to a page that has not loaded is lost). So what the link came to is kept until the page has
//! read it: it hears the event or asks as it opens, whichever comes first.

use std::sync::Mutex;

#[derive(Default)]
pub struct Handed(Mutex<Stands>);

#[derive(Default)]
enum Stands {
  #[default]
  Nothing,
  /// With the hub of this short name.
  Pairs(String),
  /// It came to nothing: the words the page has not read yet.
  Failed(String),
}

impl Handed {
  fn stands(&self) -> std::sync::MutexGuard<'_, Stands> {
    self.0.lock().unwrap_or_else(|e| e.into_inner())
  }

  pub fn begins(&self, hub: &str) {
    *self.stands() = Stands::Pairs(hub.into());
  }

  pub fn fails(&self, words: &str) {
    *self.stands() = Stands::Failed(words.into());
  }

  /// This device has a hub: what went wrong before is of no use to anybody.
  pub fn over(&self) {
    *self.stands() = Stands::Nothing;
  }

  /// The hub's short name while the app pairs with it.
  pub fn hub(&self) -> Option<String> {
    match &*self.stands() {
      Stands::Pairs(hub) => Some(hub.clone()),
      _ => None,
    }
  }

  /// Why the last link came to nothing, for the page that says it now: once.
  pub fn failure(&self) -> Option<String> {
    let mut stands = self.stands();
    match std::mem::take(&mut *stands) {
      Stands::Failed(words) => Some(words),
      other => {
        *stands = other;
        None
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::Handed;

  const USED: &str = "BAD_CODE: Pairing code already used";

  #[test]
  fn a_failure_waits_for_the_page_and_is_said_once() {
    let link = Handed::default();
    assert_eq!((link.hub(), link.failure()), (None, None));
    link.begins("attic");
    // The page opens meanwhile: it hears of the hub, and asking takes nothing away.
    assert_eq!((link.failure(), link.hub().as_deref()), (None, Some("attic")));
    link.fails(USED);
    // Nobody listened. The page that opens later has the words, and one that is loaded again does not say them again.
    assert_eq!((link.hub(), link.failure().as_deref(), link.failure()), (None, Some(USED), None));
  }

  #[test]
  fn a_newer_link_or_a_hub_lets_go_of_an_old_failure() {
    let link = Handed::default();
    link.fails(USED);
    link.begins("attic");
    assert_eq!((link.failure(), link.hub().as_deref()), (None, Some("attic")));
    link.fails(USED);
    link.over();
    assert_eq!((link.failure(), link.hub()), (None, None));
  }
}
