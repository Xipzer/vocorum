//! Where the window stood and how large it was: kept as he leaves it, and the next one opens there.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager, WebviewWindow};

use crate::homes::shell;

/// Left, top, width and height, in pixels. On Linux only the size counts.
pub type Place = (i32, i32, u32, u32);

#[derive(serde::Serialize, serde::Deserialize, Default, Clone, Copy, PartialEq, Debug)]
pub struct Frame {
  pub maximized: bool,
  /// Of a window that fills the screen, where it goes when it no longer does.
  pub place: Option<Place>,
}

fn file(dir: &Path) -> PathBuf {
  dir.join("window.json")
}

fn read(dir: &Path) -> Option<Frame> {
  serde_json::from_slice(&std::fs::read(file(dir)).ok()?).ok()
}

/// Its middle is on this screen.
fn on(screen: &Place, (x, y, width, height): Place) -> bool {
  let middle = (i64::from(x) + i64::from(width) / 2, i64::from(y) + i64::from(height) / 2);
  let (left, top) = (i64::from(screen.0), i64::from(screen.1));
  (left..left + i64::from(screen.2)).contains(&middle.0) && (top..top + i64::from(screen.3)).contains(&middle.1)
}

/// No larger than its screen, and its upper edge, by which he moves it, on it. From a screen that is gone it comes to the
/// middle of the first.
fn fit(place: Place, screens: &[Place]) -> Option<Place> {
  let same = screens.iter().find(|s| on(s, place));
  let screen = same.or(screens.first())?;
  let (width, height) = (place.2.min(screen.2), place.3.min(screen.3));
  if same.is_some() {
    return Some((place.0, place.1.max(screen.1), width, height));
  }
  Some((screen.0 + (screen.2 - width) as i32 / 2, screen.1 + (screen.3 - height) as i32 / 2, width, height))
}

/// How the last window was left, on the screens there are now.
pub fn kept(app: &AppHandle) -> Option<Frame> {
  let frame = read(&shell(app).dir)?;
  let of = |m: &tauri::Monitor| (m.position().x, m.position().y, m.size().width, m.size().height);
  let first = app.primary_monitor().ok().flatten();
  let screens: Vec<_> = first.iter().chain(&app.available_monitors().unwrap_or_default()).map(of).collect();
  Some(Frame { place: frame.place.and_then(|place| fit(place, &screens)), ..frame })
}

/// Writes down how it is now. A window in the taskbar, one that nobody sees and a Mac's that has a screen to itself say nothing.
pub fn note(window: &WebviewWindow) {
  let is = |f: fn(&WebviewWindow) -> tauri::Result<bool>, unknown: bool| f(window).unwrap_or(unknown);
  if is(|w| w.is_minimized(), true) || is(|w| w.is_fullscreen(), true) || !is(|w| w.is_visible(), false) {
    return;
  }
  let dir = &shell(window.app_handle()).dir;
  let was = read(dir);
  let now = if is(|w| w.is_maximized(), false) {
    let screen = window.current_monitor().ok().flatten().map(|m| (m.position().x, m.position().y, m.size().width, m.size().height));
    let place = was.and_then(|f| f.place).and_then(|place| screen.map_or(Some(place), |screen| fit(place, &[screen])));
    Frame { maximized: true, place }
  } else {
    let (Ok(at), Ok(size)) = (window.outer_position(), window.inner_size()) else { return };
    // On Linux the desktop places a window: what it says of the place there is off by its own frame, or made up.
    let at = if cfg!(target_os = "linux") { Default::default() } else { at };
    Frame { maximized: false, place: Some((at.x, at.y, size.width, size.height)) }
  };
  if was != Some(now) {
    if let Ok(bytes) = serde_json::to_vec(&now) {
      let _ = std::fs::write(file(dir), bytes);
    }
  }
}

/// He moved it or changed its size: noted once it rests.
pub fn moved(window: &WebviewWindow) {
  static LAST: AtomicU64 = AtomicU64::new(0);
  let mine = LAST.fetch_add(1, Ordering::Relaxed) + 1;
  let window = window.clone();
  tauri::async_runtime::spawn(async move {
    tokio::time::sleep(Duration::from_millis(600)).await;
    if LAST.load(Ordering::Relaxed) == mine {
      note(&window);
    }
  });
}

#[cfg(test)]
mod tests {
  use super::*;

  const MAIN: Place = (0, 0, 2560, 1440);
  const LEFT: Place = (-1920, 200, 1920, 1080);

  #[test]
  fn a_window_comes_back_where_it_was_and_never_where_nobody_sees_it() {
    let both = [MAIN, LEFT];
    for here in [(100, 80, 1400, 900), (-1800, 300, 1000, 800), (2000, 900, 900, 900)] {
      assert_eq!(fit(here, &both), Some(here));
    }
    // That screen is gone: the middle of the first.
    assert_eq!(fit((-1800, 300, 1000, 800), &[MAIN]), Some((780, 320, 1000, 800)));
    // A smaller screen than it was.
    assert_eq!(fit((0, 0, 2400, 1400), &[(0, 0, 1280, 720)]), Some((0, 0, 1280, 720)));
    // Its upper edge above the screen could not be taken hold of.
    assert_eq!(fit((100, -40, 1400, 900), &both), Some((100, 0, 1400, 900)));
    assert_eq!(fit((0, 0, 100, 100), &[]), None);
    assert!(fit((i32::MAX, i32::MIN, u32::MAX, u32::MAX), &both).is_some());
  }

  #[test]
  fn what_was_written_is_read_and_nothing_else() {
    let dir = std::env::temp_dir().join(format!("vocorum-frame-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(read(&dir), None);
    let frame = Frame { maximized: true, place: Some((-5, 7, 900, 700)) };
    std::fs::write(file(&dir), serde_json::to_vec(&frame).unwrap()).unwrap();
    assert_eq!(read(&dir), Some(frame));
    std::fs::write(file(&dir), "{\"maximized\":").unwrap();
    assert_eq!(read(&dir), None);
    std::fs::remove_dir_all(&dir).unwrap();
  }
}
