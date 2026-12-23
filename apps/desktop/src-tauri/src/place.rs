//! Where a link or a tapped alert takes the window: a conversation, and a message in it. The page hears
//! it as its address's hash, set from here (eval). An eval before the page's document has loaded is lost
//! (a cold start by a link or by an alert's tap), so until the page says it is loaded (ui_loaded) the
//! place is kept: the first window opens on it (build_main's query), or the page goes there once loaded.

use std::sync::Mutex;

#[derive(Default)]
pub struct Place(Mutex<Inner>);

#[derive(Default)]
struct Inner {
  loaded: bool,
  kept: Option<(String, Option<String>)>,
}

/// The page's hash for a conversation and a message in it (App.tsx follows it).
pub fn hash(channel: &str, message: Option<&str>) -> String {
  match message {
    Some(m) => format!("#/c/{channel}/{m}"),
    None => format!("#/c/{channel}"),
  }
}

fn id(s: &str) -> bool {
  !s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit())
}

impl Place {
  /// Go to `channel` (and `message`): the hash to set now, when a window's page has said it is loaded;
  /// else None, and the place is kept for the next page. Ids that are not Discord's go nowhere.
  pub fn go(&self, channel: String, message: Option<String>, window: bool) -> Option<String> {
    if !id(&channel) {
      return None;
    }
    let message = message.filter(|m| id(m));
    let mut inner = self.0.lock().ok()?;
    if inner.loaded && window {
      inner.kept = None;
      return Some(hash(&channel, message.as_deref()));
    }
    inner.kept = Some((channel, message));
    None
  }

  /// The same for the next page, unless one is kept already: a link he pressed goes before an alert that just came.
  pub fn offer(&self, channel: String, message: Option<String>) {
    if let Ok(mut inner) = self.0.lock() {
      if inner.kept.is_none() && id(&channel) {
        inner.kept = Some((channel, message.filter(|m| id(m))));
      }
    }
  }

  /// The page has said it is loaded: the kept place's hash, once.
  pub fn loaded(&self) -> Option<String> {
    let mut inner = self.0.lock().ok()?;
    inner.loaded = true;
    inner.kept.take().map(|(c, m)| hash(&c, m.as_deref()))
  }

  /// A new document is coming (the window is built, the page is loaded again) or the window is gone:
  /// nothing is set until the page says it is loaded.
  pub fn unloaded(&self) {
    if let Ok(mut inner) = self.0.lock() {
      inner.loaded = false;
    }
  }

  /// The kept place, for the first window's address (build_main).
  pub fn take(&self) -> Option<(String, Option<String>)> {
    self.0.lock().ok()?.kept.take()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const C: &str = "1111111111111111111";
  const M: &str = "2222222222222222222";

  #[test]
  fn a_place_before_the_page_has_loaded_waits_for_it() {
    let p = Place::default();
    // A cold start: the window exists, its first document is still loading.
    assert_eq!(p.go(C.into(), Some(M.into()), true), None);
    assert_eq!(p.loaded(), Some(format!("#/c/{C}/{M}")));
    assert_eq!(p.loaded(), None, "once");
  }

  #[test]
  fn a_place_with_no_window_opens_the_first_window_on_it() {
    let p = Place::default();
    assert_eq!(p.go(C.into(), None, false), None);
    assert_eq!(p.take(), Some((C.into(), None)));
    assert_eq!(p.loaded(), None);
  }

  #[test]
  fn a_loaded_page_goes_at_once_until_a_new_document_comes() {
    let p = Place::default();
    p.loaded();
    assert_eq!(p.go(C.into(), None, true), Some(format!("#/c/{C}")));
    p.unloaded();
    assert_eq!(p.go(C.into(), Some(M.into()), true), None);
    assert_eq!(p.loaded(), Some(format!("#/c/{C}/{M}")));
    // Loaded, but the window is gone: kept for the next one.
    assert_eq!(p.go(C.into(), None, false), None);
    assert_eq!(p.take(), Some((C.into(), None)));
  }

  #[test]
  fn ids_that_are_not_discords_go_nowhere() {
    let p = Place::default();
    p.loaded();
    assert_eq!(p.go("x\"; alert(1)".into(), None, true), None);
    assert_eq!(p.go(C.into(), Some("abc".into()), true), Some(format!("#/c/{C}")));
    assert_eq!(p.take(), None);
  }
}
