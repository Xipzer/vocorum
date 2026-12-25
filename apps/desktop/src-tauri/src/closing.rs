//! He closes the window while a call runs or a file is still going up: the window goes out of sight and its page goes on, for
//! only the page has the microphone, the speaker and the rest of the file. Once nothing runs any more it closes as ever.

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::Duration;

use tauri::{AppHandle, CloseRequestApi, Manager};

use crate::homes::{shell, Home};
use crate::{hubs, MAIN};

/// Some Linux desktops have no tray, so an app whose window he closed goes on with nothing that could end it: Ctrl+Q does, as
/// in other programs there. The page hears it, as WebKitGTK has no hook for the app's keys.
#[cfg(target_os = "linux")]
pub const SCRIPT: &str = "if (window === window.top) addEventListener('keydown', (e) => {
  if (e.key !== 'q' || !e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.repeat) return
  e.preventDefault()
  window.__TAURI_INTERNALS__.invoke('window_control', { action: 'quit' })
}, true)";

static TUCKED: AtomicBool = AtomicBool::new(false);

/// The window from the moment it is let go until its page's things are put away. Shown in between it goes all the same, so one
/// that is asked for then is opened anew after it.
struct Leaves(AtomicU8);
const GOES: u8 = 1;
const WANTED: u8 = 2;
static LEAVES: Leaves = Leaves(AtomicU8::new(0));

impl Leaves {
  fn goes(&self) {
    let _ = self.0.compare_exchange(0, GOES, Ordering::SeqCst, Ordering::SeqCst);
  }

  fn wanted(&self) -> bool {
    self.0.compare_exchange(GOES, WANTED, Ordering::SeqCst, Ordering::SeqCst).map_or_else(|now| now == WANTED, |_| true)
  }

  fn gone(&self) -> bool {
    self.0.swap(0, Ordering::SeqCst) == WANTED
  }
}

/// The window is asked for: true while the one there is on its way out, and a new one comes after it.
pub fn comes_anew() -> bool {
  LEAVES.wanted()
}

/// The window and what its page had are gone: true when it has been asked for since it was let go.
pub fn gone() -> bool {
  LEAVES.gone()
}

/// How long nothing has run before the window goes: a message leaves right after its last file.
const QUIET: u8 = 5;

/// The window was closed, and is there only for what still runs.
pub fn tucked() -> bool {
  TUCKED.load(Ordering::SeqCst)
}

fn runs(app: &AppHandle) -> bool {
  shell(app).all().iter().any(|home| home.voice.busy() || home.sends.load(Ordering::Relaxed))
}

/// The page sends a file, or has none on its way any more (feature "close-waits").
#[tauri::command]
pub fn page_sends(home: Home, on: bool) {
  home.sends.store(on, Ordering::Relaxed);
}

pub fn asked(app: &AppHandle, api: &CloseRequestApi) {
  let Some(main) = app.get_webview_window(MAIN).filter(|_| runs(app)) else {
    TUCKED.store(false, Ordering::SeqCst);
    LEAVES.goes();
    // The further pages stand in this window: they go first.
    return hubs::close_pages(app);
  };
  api.prevent_close();
  if TUCKED.swap(true, Ordering::SeqCst) {
    return;
  }
  #[cfg(any(target_os = "macos", windows))]
  crate::lock::tuck(app, &main);
  #[cfg(target_os = "linux")]
  let _ = main.hide();
  let _ = main;
  let front = shell(app).front();
  tauri::async_runtime::spawn(async move { front.events.set_away(true).await });
  let app = app.clone();
  tauri::async_runtime::spawn(async move {
    let mut quiet = 0;
    while tucked() {
      tokio::time::sleep(Duration::from_secs(1)).await;
      quiet = if runs(&app) { 0 } else { quiet + 1 };
      if quiet < QUIET {
        continue;
      }
      let on = app.clone();
      let _ = app.run_on_main_thread(move || {
        if let Some(main) = on.get_webview_window(MAIN).filter(|_| TUCKED.swap(false, Ordering::SeqCst)) {
          LEAVES.goes();
          hubs::close_pages(&on);
          let _ = main.destroy();
        }
      });
      return;
    }
  });
}

/// He opens the app again: the same page, as it was.
pub fn back(app: &AppHandle) {
  if TUCKED.swap(false, Ordering::SeqCst) {
    let front = shell(app).front();
    tauri::async_runtime::spawn(async move { hubs::looks(&front).await });
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_window_asked_for_while_it_goes_comes_anew_once() {
    let leaves = Leaves(AtomicU8::new(0));
    assert!(!leaves.wanted() && !leaves.gone());
    leaves.goes();
    assert!(!leaves.gone());
    leaves.goes();
    assert!(leaves.wanted() && leaves.wanted());
    leaves.goes();
    assert!(leaves.gone());
    assert!(!leaves.wanted() && !leaves.gone());
  }
}
