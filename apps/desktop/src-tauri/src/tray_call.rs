//! The tray says that a call runs, for as long as it does, and offers to leave it there: a call goes on with the window
//! closed (closing.rs), and a microphone is never open without a sign of it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use tauri::menu::{Menu, MenuItem};
use tauri::{AppHandle, Wry};

use crate::homes::shell;

static RUNS: AtomicBool = AtomicBool::new(false);
static MARK: OnceLock<fn(&AppHandle)> = OnceLock::new();

/// Whether the tray's mark has the green dot now.
#[allow(dead_code)]
pub fn runs() -> bool {
  RUNS.load(Ordering::Acquire)
}

/// Whoever draws other things on the tray's mark draws this too: `mark` is called when a call begins or ends, and asks `runs`.
#[allow(dead_code)]
pub fn mark_by(mark: fn(&AppHandle)) {
  let _ = MARK.set(mark);
}

/// Without one: a green dot. A Mac's mark is a template without colour, and has words beside it.
fn plain(app: &AppHandle) {
  let Some(tray) = app.tray_by_id("tray").filter(|_| !cfg!(target_os = "macos")) else { return };
  let picture = if runs() {
    tauri::image::Image::from_bytes(include_bytes!("../icons/tray-windows-call.png")).ok()
  } else if cfg!(windows) {
    tauri::image::Image::from_bytes(include_bytes!("../icons/tray-windows.png")).ok()
  } else {
    app.default_window_icon().cloned()
  };
  if let Some(picture) = picture {
    let _ = tray.set_icon(Some(picture));
  }
}

pub fn watch(app: &AppHandle, menu: &Menu<Wry>) -> tauri::Result<()> {
  let leave = MenuItem::with_id(app, "leave-call", "Leave Call", true, None::<&str>)?;
  let (app, menu) = (app.clone(), menu.clone());
  tauri::async_runtime::spawn(async move {
    loop {
      crate::voice::CHANGED.notified().await;
      let mut runs = false;
      for home in shell(&app).all() {
        runs |= home.voice.runs().await;
      }
      if RUNS.swap(runs, Ordering::AcqRel) == runs {
        continue;
      }
      // Below the version and Open.
      let _ = if runs { menu.insert(&leave, 2) } else { menu.remove(&leave) };
      if let Some(tray) = app.tray_by_id("tray") {
        let name = crate::app_name(&app);
        let _ = tray.set_tooltip(Some(if runs { format!("{name}: in a call") } else { name }));
        if cfg!(target_os = "macos") {
          let _ = tray.set_title(runs.then_some("In a call"));
        }
      }
      MARK.get().copied().unwrap_or(plain)(&app);
    }
  });
  Ok(())
}

/// He leaves it there: its page hears that he did.
pub fn leave(app: &AppHandle) {
  for home in shell(app).all() {
    tauri::async_runtime::spawn(async move { home.voice.give_way("").await });
  }
}
