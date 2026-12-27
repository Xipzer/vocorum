// What waits at a hub: the number of the list of hubs and of the app's icons. While its page counts, that is what it says;
// with none that counts (the window closed to the tray, another hub's page let go), what the hub says (BADGE).
//
// The page says it with the web's own call, navigator.setAppBadge(n) and clearAppBadge() (the same it makes in a browser
// that installs it as an app; App.tsx useAppBadge). The app's web views do not carry that call, on no system, so every
// page of the app gets it from SCRIPT and it arrives here as set_badge.

use std::sync::atomic::Ordering;

use tauri::plugin::{Builder, TauriPlugin};
use tauri::Wry;

use crate::homes::Home;

/// Every page the app makes gets the web's badge call, which its web views lack.
pub fn plugin() -> TauriPlugin<Wry> {
  Builder::new("waits").js_init_script(SCRIPT).build()
}

const SCRIPT: &str = r#"(() => {
  if (window !== window.top) return
  const send = (count) => {
    const internals = window.__TAURI_INTERNALS__
    if (!internals) return Promise.resolve()
    return internals.invoke('set_badge', { count }).then(() => undefined, () => undefined)
  }
  // As the web's: no number is a mark without one (shown as 1), 0 clears it.
  const set = (n) => {
    const count = n === undefined ? 1 : Math.floor(Number(n))
    if (!Number.isFinite(count) || count < 0) return Promise.reject(new TypeError('The badge must be a whole number of 0 or more.'))
    return send(Math.min(count, 1000000))
  }
  Object.defineProperty(navigator, 'setAppBadge', { value: set, configurable: true })
  Object.defineProperty(navigator, 'clearAppBadge', { value: () => send(0), configurable: true })
})()"#;

/// What is said of a hub's number.
#[derive(Clone, Copy)]
pub enum Said {
  Page(u32),
  /// The whole number for this device: once at each connection, and at each change.
  Hub(u32),
  /// An alert came that did not come before.
  Alert,
  PageGone,
  /// The connection is over. The next one may be to a hub that says no number.
  LineOver,
  /// This device leaves the hub.
  Left,
}

/// The number from now on, and the one place that decides it. `told`: the hub's newest on this connection. `counts`: a page
/// counts there, and what the hub said stands by for when it goes. `here`: this device is signed in at the hub.
fn next(now: u32, told: &mut Option<u32>, said: Said, counts: bool, here: bool) -> u32 {
  match said {
    Said::Page(count) if counts => return count,
    // A page's last word, heard when it is gone.
    Said::Page(count) => return told.unwrap_or(count),
    Said::Hub(count) if here => *told = Some(count),
    // An older hub says no number: one more.
    Said::Alert if here && !counts && told.is_none() => return now.saturating_add(1),
    Said::LineOver if here => *told = None,
    Said::LineOver | Said::Left => {
      *told = None;
      return 0;
    }
    _ => {}
  }
  told.filter(|_| !counts).unwrap_or(now)
}

pub fn heard(home: &Home, said: Said) {
  let changed = {
    let Ok(mut told) = home.told.lock() else { return };
    // Asked with `told` held: a page that goes meanwhile is heard of after this. One out of a computer's window goes on
    // counting, one out of a phone's may stand still.
    let counts = home.window().is_some() && (cfg!(desktop) || home.is_front());
    let now = home.unread.load(Ordering::Acquire);
    let next = next(now, &mut told, said, counts, home.signed_in().is_some());
    home.unread.store(next, Ordering::Release);
    #[cfg(target_os = "ios")]
    if matches!(said, Said::Page(_) | Said::Hub(_)) {
      home.counted.store(true, Ordering::Release);
    }
    next != now
  };
  if changed {
    return crate::hubs::changed(&home.app);
  }
  // While the app slept Apple may have put another number on the icon.
  #[cfg(target_os = "ios")]
  if matches!(said, Said::Page(_) | Said::Hub(_)) {
    crate::photos::icon_number(&home.app);
  }
}

/// The page's count, for its own hub.
#[tauri::command]
pub fn set_badge(home: Home, count: u32) {
  heard(&home, Said::Page(count));
}

#[cfg(test)]
mod tests {
  use super::{next, Said, SCRIPT};

  /// What stands after each, with `counts` while it is said.
  fn after(said: &[(Said, bool)]) -> Vec<u32> {
    let (mut now, mut told) = (0, None);
    said.iter().map(|(said, counts)| { now = next(now, &mut told, *said, *counts, true); now }).collect()
  }

  #[test]
  fn with_no_page_the_hub_says_the_number_and_no_alert_adds_to_it() {
    use Said::*;
    assert_eq!(after(&[(Hub(0), false), (Alert, false), (Hub(1), false), (Hub(2), false), (Alert, false), (Hub(0), false)]), [0, 0, 1, 2, 2, 0]);
    // An alert before the hub's first word: the word is the whole number.
    assert_eq!(after(&[(Alert, false), (Hub(1), false)]), [1, 1]);
  }

  #[test]
  fn while_a_page_counts_only_it_does_and_the_hubs_word_stands_as_it_goes() {
    use Said::*;
    assert_eq!(after(&[(Hub(3), false), (Hub(4), true), (Page(5), true), (Hub(6), true), (Alert, true), (PageGone, false)]), [3, 3, 5, 5, 5, 6]);
    // Gone and there again at once: the new page counts.
    assert_eq!(after(&[(Page(5), true), (Hub(6), true), (PageGone, true), (Page(2), true)]), [5, 5, 5, 2]);
    // Its last word comes after it is gone.
    assert_eq!(after(&[(Hub(6), true), (PageGone, false), (Page(5), false)]), [0, 6, 6]);
  }

  #[test]
  fn a_hub_that_says_no_number_has_each_alert_counted_also_after_one_that_did() {
    use Said::*;
    assert_eq!(after(&[(Page(2), true), (PageGone, false), (Alert, false), (Alert, false), (Page(3), true)]), [2, 2, 3, 4, 3]);
    assert_eq!(after(&[(Hub(4), false), (LineOver, false), (Alert, false), (Page(1), true), (PageGone, false)]), [4, 4, 5, 1, 1]);
  }

  #[test]
  fn a_hub_he_left_has_no_number_also_when_a_word_of_it_comes_late() {
    let mut told = Some(4);
    assert_eq!(next(4, &mut told, Said::Left, true, true), 0);
    assert_eq!([Said::Hub(5), Said::Alert, Said::PageGone].map(|said| next(0, &mut told, said, false, false)), [0; 3]);
    let mut told = Some(4);
    assert_eq!((next(4, &mut told, Said::LineOver, false, false), told), (0, None));
  }

  #[test]
  fn the_page_gets_the_webs_badge_call_in_its_top_window_only() {
    assert!(SCRIPT.contains("window !== window.top"));
    assert!(SCRIPT.contains("'setAppBadge'") && SCRIPT.contains("'clearAppBadge'"));
    assert!(SCRIPT.contains("invoke('set_badge'"));
  }
}
