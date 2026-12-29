// The page's size: Ctrl (Cmd on a Mac) with plus, minus and 0, in Discord's steps from 50 to 200%, kept
// for the next window as Discord keeps it. Tauri's own zoom keys went in fifths up to ten times and forgot
// it whenever the window closed, which on a computer is each time the app goes to its tray.
//
//   macOS     the View menu's items: the menu sees the keys before the page.
//   Windows   WebView2's accelerator keys (felt.rs), so they work inside a Workspace page too. Ctrl and the
//             wheel stay WebView2's own; it says what they came to.
//   Linux     the page hears them (SCRIPT), as WebKitGTK has no hook for the app's keys.
//
// On a Mac the window's own three buttons keep their size over the page, so the page has to know its own (`--page-zoom`,
// 51-title-bar.css). It cannot find it out: WebKit tells it no width of the window, and its devicePixelRatio is the screen's
// times this. So each document of the app's page is handed out with the number in it (`told`), before anything is drawn.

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
    put(&window, percent);
  }
}

/// The page at this size, and on a Mac its bar with it.
fn put(window: &tauri::WebviewWindow, percent: u32) {
  let _ = window.set_zoom(f64::from(percent) / 100.0);
  #[cfg(target_os = "macos")]
  let _ = window.eval(says(percent));
}

#[cfg(any(target_os = "macos", test))]
fn says(percent: u32) -> String {
  format!("document.documentElement?.style.setProperty('--page-zoom', '{}')", f64::from(percent) / 100.0)
}

/// Said once more to a page that is there: a step taken while it was on its way reached the page before it.
#[cfg(target_os = "macos")]
pub fn loaded(webview: &tauri::Webview) {
  let _ = webview.eval(says(kept(&crate::homes::shell(webview.app_handle()).dir)));
}

/// An answer to the app's own page: a document gets the size it is shown at.
#[cfg(target_os = "macos")]
pub fn told(app: &AppHandle, mut answer: tauri::http::Response<std::borrow::Cow<'static, [u8]>>) -> tauri::http::Response<std::borrow::Cow<'static, [u8]>> {
  if answer.headers().get("content-type").is_some_and(|kind| kind.as_bytes().starts_with(b"text/html")) {
    if let Some(html) = sized(answer.body(), kept(&crate::homes::shell(app).dir)) {
      *answer.body_mut() = html.into();
    }
  }
  answer
}

/// The document with its size on the `html` element. None: it is the usual one, which nobody has to say.
#[cfg(any(target_os = "macos", test))]
fn sized(html: &[u8], percent: u32) -> Option<Vec<u8>> {
  const TAG: &[u8] = b"<html";
  let after = html.windows(TAG.len()).position(|w| w.eq_ignore_ascii_case(TAG))? + TAG.len();
  if percent == 100 || !html.get(after).is_some_and(|b| *b == b'>' || b.is_ascii_whitespace()) {
    return None;
  }
  let size = format!(" style=\"--page-zoom:{}\"", f64::from(percent) / 100.0);
  Some([&html[..after], size.as_bytes(), &html[after..]].concat())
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
    put(window, percent);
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

  #[test]
  fn a_document_is_handed_out_with_its_size_and_nothing_else_of_it_changes() {
    let page = include_str!("../../../../web/index.html");
    let as_sent = |html: &str, percent| sized(html.as_bytes(), percent).map(|b| String::from_utf8(b).unwrap());
    for (percent, says) in [(50, "0.5"), (67, "0.67"), (75, "0.75"), (110, "1.1"), (125, "1.25"), (200, "2")] {
      let sent = as_sent(page, percent).unwrap();
      let ours = format!(" style=\"--page-zoom:{says}\"");
      assert!(sent.contains(&format!("<html{ours} lang=")), "{percent}");
      assert_eq!(sent.replacen(&ours, "", 1), page);
      assert!(super::says(percent).ends_with(&format!("'--page-zoom', '{says}')")));
    }
    assert_eq!(as_sent("<HTML>", 50).unwrap(), "<HTML style=\"--page-zoom:0.5\">");
    assert_eq!((as_sent(page, 100), as_sent("<!doctype html><htmlx>", 50), as_sent("<body>", 50), as_sent("<html", 50)), (None, None, None, None));
  }

  /// A step back to the usual size has to be said: the page still holds the one before.
  #[test]
  fn the_usual_size_is_said_at_a_step() {
    assert!(says(100).ends_with("'--page-zoom', '1')"));
  }
}
