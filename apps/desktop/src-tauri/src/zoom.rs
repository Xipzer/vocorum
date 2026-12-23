// The page's size: Ctrl (Cmd on a Mac) with plus, minus and 0, in Discord's steps from 50 to 200%, kept
// for the next window as Discord keeps it. Tauri's own zoom keys went in fifths up to ten times and forgot
// it whenever the window closed, which on a computer is each time the app goes to its tray.
//
//   macOS     the View menu's items: the menu sees the keys before the page.
//   Windows   WebView2's accelerator keys (felt.rs), so they work inside a Workspace page too. Ctrl and the
//             wheel stay WebView2's own; it says what they came to.
//   Linux     the page hears them (SCRIPT), as WebKitGTK has no hook for the app's keys.

use std::path::Path;
use tauri::{AppHandle, Manager};

const STEPS: [u32; 11] = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
const FILE: &str = "zoom";

#[cfg(target_os = "macos")]
pub const ITEMS: [(&str, &str, &str, i32); 3] = [("zoom-reset", "Actual Size", "CmdOrCtrl+0", 0), ("zoom-in", "Zoom In", "CmdOrCtrl+=", 1), ("zoom-out", "Zoom Out", "CmdOrCtrl+-", -1)];

#[cfg(target_os = "linux")]
pub const SCRIPT: &str = "if (window === window.top) addEventListener('keydown', (e) => {
  const way = { '=': 1, '+': 1, '-': -1, _: -1, 0: 0 }[e.key]
  if (way === undefined || !e.ctrlKey || e.altKey || e.metaKey) return
  e.preventDefault()
  window.__TAURI_INTERNALS__.invoke('zoom', { way })
}, true)";

/// One step up (1) or down (-1) from any size, or back to 100% (0).
fn step(percent: u32, way: i32) -> u32 {
  match way {
    0 => 100,
    1.. => STEPS.into_iter().find(|s| *s > percent).unwrap_or(200),
    _ => STEPS.into_iter().rev().find(|s| *s < percent).unwrap_or(50),
  }
}

fn kept(dir: &Path) -> u32 {
  std::fs::read_to_string(dir.join(FILE)).ok().and_then(|s| s.trim().parse().ok()).map_or(100, |p: u32| p.clamp(50, 200))
}

fn keep(dir: &Path, percent: u32) {
  if kept(dir) != percent {
    let _ = std::fs::write(dir.join(FILE), percent.to_string());
  }
}

pub fn turn(app: &AppHandle, way: i32) {
  let shell = crate::homes::shell(app);
  let dir = &shell.dir;
  let percent = step(kept(dir), way);
  keep(dir, percent);
  for window in shell.all().iter().filter_map(|home| home.window()) {
    let _ = window.set_zoom(f64::from(percent) / 100.0);
  }
}

#[tauri::command]
pub fn zoom(app: AppHandle, way: i32) {
  turn(&app, way.signum());
}

/// A new window at the size the last one had.
pub fn restore(window: &tauri::WebviewWindow) {
  let dir = crate::homes::shell(window.app_handle()).dir.clone();
  let percent = kept(&dir);
  if percent != 100 {
    let _ = window.set_zoom(f64::from(percent) / 100.0);
  }
  #[cfg(windows)]
  let _ = window.with_webview(move |webview| unsafe {
    let handler = webview2_com::ZoomFactorChangedEventHandler::create(Box::new(move |controller, _| {
      let Some(controller) = controller else { return Ok(()) };
      let mut factor = 1.0;
      controller.ZoomFactor(&mut factor)?;
      keep(&dir, ((factor * 100.0).round() as u32).clamp(50, 200));
      Ok(())
    }));
    let mut token = 0i64;
    let _ = webview.controller().add_ZoomFactorChanged(&handler, &mut token);
  });
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_steps_are_discord_s_and_end_where_its_do() {
    let walk = |from: u32, way: i32, n: usize| (0..n).fold(from, |p, _| step(p, way));
    assert_eq!((walk(100, 1, 1), walk(100, 1, 2), walk(100, 1, 40)), (110, 125, 200));
    assert_eq!((walk(100, -1, 1), walk(100, -1, 2), walk(100, -1, 40)), (90, 80, 50));
    assert_eq!(step(175, 0), 100);
    // From a size the wheel left between two steps.
    assert_eq!((step(133, 1), step(133, -1)), (150, 125));
  }

  #[test]
  fn a_size_is_kept_and_a_damaged_one_is_the_usual() {
    let dir = std::env::temp_dir().join(format!("vocorum-zoom-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut seen = vec![kept(&dir)];
    keep(&dir, 125);
    seen.push(kept(&dir));
    for damaged in ["", "a lot", "-3", "900"] {
      std::fs::write(dir.join(FILE), damaged).unwrap();
      seen.push(kept(&dir));
    }
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(seen, [100, 125, 100, 100, 100, 200]);
  }
}
