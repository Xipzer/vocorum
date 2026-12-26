// What waits at a hub, as its page counts it, for the list of hubs.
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

/// The page's count, for its own hub.
#[tauri::command]
pub fn set_badge(home: Home, count: u32) {
  if home.unread.swap(count, Ordering::AcqRel) != count {
    crate::hubs::changed(&home.app);
  }
}

#[cfg(test)]
mod tests {
  use super::SCRIPT;

  #[test]
  fn the_page_gets_the_webs_badge_call_in_its_top_window_only() {
    assert!(SCRIPT.contains("window !== window.top"));
    assert!(SCRIPT.contains("'setAppBadge'") && SCRIPT.contains("'clearAppBadge'"));
    assert!(SCRIPT.contains("invoke('set_badge'"));
  }
}
