//! Where the window stood and how large it was: kept as he leaves it, and the next one opens there.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager, WebviewWindow};

use crate::homes::shell;

/// Left, top, width and height, in pixels.
pub type Place = (i32, i32, u32, u32);

#[derive(serde::Serialize, serde::Deserialize, Default, Clone, Copy, PartialEq, Debug)]
pub struct Frame {
  pub maximized: bool,
  /// Of a window that fills the screen, where it goes when it no longer does.
  pub place: Option<Place>,
  /// Pixels to a point on the screen it stood on, 0 when not known: on another screen it looks as large as it did.
  #[serde(default)]
  pub scale: f64,
  /// Left and top are where it stood, not only the size counts (`placeable`). On Linux no version said it before this one did.
  #[serde(default = "elsewhere")]
  pub stood: bool,
}

fn elsewhere() -> bool {
  !cfg!(target_os = "linux")
}

#[cfg(target_os = "linux")]
static X11: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

/// Asked of the display once, at the start: it answers only on the main thread.
#[cfg(target_os = "linux")]
pub fn ask_display() {
  use gtk::gdk::{prelude::*, Display};
  let _ = X11.set(Display::default().is_some_and(|d| d.backend().is_x11()));
}

/// Whether the window can be placed here, and says where it stands. Under Wayland the desktop alone knows, and what the
/// window says is made up.
pub fn placeable() -> bool {
  #[cfg(target_os = "linux")]
  return X11.get().copied().unwrap_or(false);
  #[cfg(not(target_os = "linux"))]
  true
}

/// Where the window was asked to stand, and how far beside that it says it does. A window manager on Linux may count the
/// shadow it draws to its frame when it is asked and not when it is told: kept as said, the window crept at each start.
#[derive(Default)]
struct Aim {
  asked: Option<(i32, i32)>,
  beside: (i32, i32),
}

impl Aim {
  /// The place to ask for to have it stand where it says it stands.
  fn of(&mut self, (x, y): (i32, i32)) -> (i32, i32) {
    if let Some(asked) = self.asked.take() {
      self.beside = (x.saturating_sub(asked.0), y.saturating_sub(asked.1));
    }
    (x.saturating_sub(self.beside.0), y.saturating_sub(self.beside.1))
  }
}

static AIM: Mutex<Aim> = Mutex::new(Aim { asked: None, beside: (0, 0) });

/// A window was made, and asked to stand here or left to the desktop.
#[cfg(target_os = "linux")]
pub fn aimed(asked: Option<(i32, i32)>) {
  *AIM.lock().unwrap() = Aim { asked, ..Default::default() };
}

/// Where it stands now; its size alone where that is all there is to know.
pub fn stands(window: &WebviewWindow) -> Option<Place> {
  let size = window.inner_size().ok()?;
  if !placeable() {
    return Some((0, 0, size.width, size.height));
  }
  let at = window.outer_position().ok()?;
  let (x, y) = AIM.lock().unwrap().of((at.x, at.y));
  Some((x, y, size.width, size.height))
}

/// The system's menu of the window, where the pointer is: Restore, Move, Size, Minimise, Maximise, Close. A window without
/// the system's bar has it too, but only opens it for the keyboard (Alt+Space).
#[cfg(windows)]
pub fn system_menu(window: WebviewWindow) {
  use windows::Win32::Foundation::{LPARAM, POINT, WPARAM};
  use windows::Win32::UI::WindowsAndMessaging::{
    EnableMenuItem, GetCursorPos, GetSystemMenu, GetSystemMetrics, IsZoomed, PostMessageW, SetForegroundWindow, SetMenuDefaultItem, TrackPopupMenu, MF_BYCOMMAND, MF_ENABLED, MF_GRAYED,
    SC_CLOSE, SC_MAXIMIZE, SC_MOVE, SC_RESTORE, SC_SIZE, SM_MENUDROPALIGNMENT, TPM_LEFTALIGN, TPM_RETURNCMD, TPM_RIGHTALIGN, TPM_RIGHTBUTTON, WM_SYSCOMMAND,
  };
  // The menu holds its thread until it closes: not inside the page's own call, which came on it.
  std::thread::spawn(move || {
    let on = window.clone();
    let _ = window.run_on_main_thread(move || unsafe {
      let Ok(hwnd) = on.hwnd() else { return };
      let menu = GetSystemMenu(hwnd, false);
      let zoomed = IsZoomed(hwnd).as_bool();
      for (item, usable) in [(SC_RESTORE, zoomed), (SC_MOVE, !zoomed), (SC_SIZE, !zoomed), (SC_MAXIMIZE, !zoomed)] {
        let _ = EnableMenuItem(menu, item, MF_BYCOMMAND | if usable { MF_ENABLED } else { MF_GRAYED });
      }
      let _ = SetMenuDefaultItem(menu, SC_CLOSE, 0);
      let mut at = POINT::default();
      if GetCursorPos(&mut at).is_err() {
        return;
      }
      // A menu of a window that is not in front does not close at a click beside it.
      let _ = SetForegroundWindow(hwnd);
      let side = if GetSystemMetrics(SM_MENUDROPALIGNMENT) != 0 { TPM_RIGHTALIGN } else { TPM_LEFTALIGN };
      let chosen = TrackPopupMenu(menu, side | TPM_RIGHTBUTTON | TPM_RETURNCMD, at.x, at.y, None, hwnd, None);
      if chosen.0 != 0 {
        let _ = PostMessageW(Some(hwnd), WM_SYSCOMMAND, WPARAM(chosen.0 as usize), LPARAM(0));
      }
    });
  });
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
fn fit(place: Place, scale: f64, screens: &[(Place, f64)]) -> Option<Place> {
  let same = screens.iter().find(|(s, _)| on(s, place));
  let (screen, now) = same.or(screens.first())?;
  let grown = if scale > 0.0 && *now > 0.0 { now / scale } else { 1.0 };
  let sized = |pixels: u32, most: u32| ((f64::from(pixels) * grown).round() as u32).min(most);
  let (width, height) = (sized(place.2, screen.2), sized(place.3, screen.3));
  if same.is_some() {
    return Some((place.0, place.1.max(screen.1), width, height));
  }
  Some((screen.0 + (screen.2 - width) as i32 / 2, screen.1 + (screen.3 - height) as i32 / 2, width, height))
}

/// How the last window was left, on the screens there are now.
pub fn kept(app: &AppHandle) -> Option<Frame> {
  let frame = read(&shell(app).dir)?;
  let of = |m: &tauri::Monitor| ((m.position().x, m.position().y, m.size().width, m.size().height), m.scale_factor());
  let first = app.primary_monitor().ok().flatten();
  let screens: Vec<_> = first.iter().chain(&app.available_monitors().unwrap_or_default()).map(of).collect();
  Some(Frame { place: frame.place.and_then(|place| fit(place, frame.scale, &screens)), ..frame })
}

/// Writes down how it is now. A window in the taskbar, one that nobody sees and a Mac's that has a screen to itself say nothing.
pub fn note(window: &WebviewWindow) {
  let is = |f: fn(&WebviewWindow) -> tauri::Result<bool>, unknown: bool| f(window).unwrap_or(unknown);
  if is(|w| w.is_minimized(), true) || is(|w| w.is_fullscreen(), true) || !is(|w| w.is_visible(), false) {
    return;
  }
  let dir = &shell(window.app_handle()).dir;
  let was = read(dir);
  let scale = window.scale_factor().unwrap_or_default();
  let now = if is(|w| w.is_maximized(), false) {
    let screen = window.current_monitor().ok().flatten().map(|m| ((m.position().x, m.position().y, m.size().width, m.size().height), scale));
    let stood = was.map_or(placeable(), |f| f.stood);
    let place = was.and_then(|f| Some((f.place?, f.scale))).and_then(|(place, old)| screen.map_or(Some(place), |screen| fit(place, old, &[screen])));
    Frame { maximized: true, place, scale, stood }
  } else {
    let Some(place) = stands(window) else { return };
    Frame { maximized: false, place: Some(place), scale, stood: placeable() }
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
    let both = [(MAIN, 1.0), (LEFT, 1.0)];
    let fit = |place, screens: &[(Place, f64)]| super::fit(place, 1.0, screens);
    for here in [(100, 80, 1400, 900), (-1800, 300, 1000, 800), (2000, 900, 900, 900)] {
      assert_eq!(fit(here, &both), Some(here));
    }
    // That screen is gone: the middle of the first.
    assert_eq!(fit((-1800, 300, 1000, 800), &[(MAIN, 1.0)]), Some((780, 320, 1000, 800)));
    // A smaller screen than it was.
    assert_eq!(fit((0, 0, 2400, 1400), &[((0, 0, 1280, 720), 1.0)]), Some((0, 0, 1280, 720)));
    // Its upper edge above the screen could not be taken hold of.
    assert_eq!(fit((100, -40, 1400, 900), &both), Some((100, 0, 1400, 900)));
    assert_eq!(fit((0, 0, 100, 100), &[]), None);
    assert!(fit((i32::MAX, i32::MIN, u32::MAX, u32::MAX), &both).is_some());
  }

  #[test]
  fn on_a_screen_of_another_scale_it_looks_as_large_as_it_did() {
    // From a monitor to a laptop's own screen, and to one set to 150 %.
    assert_eq!(fit((-1800, 300, 1000, 800), 1.0, &[((0, 0, 3024, 1964), 2.0)]), Some((512, 182, 2000, 1600)));
    assert_eq!(fit((100, 80, 1000, 800), 1.0, &[(MAIN, 1.5)]), Some((100, 80, 1500, 1200)));
    assert_eq!(fit((100, 80, 2000, 1600), 2.0, &[(MAIN, 1.0)]), Some((100, 80, 1000, 800)));
    assert_eq!(fit((100, 80, 2000, 1400), 1.0, &[(MAIN, 2.0)]), Some((100, 80, 2560, 1440)));
    // Written before the scale was kept.
    assert_eq!(fit((100, 80, 1000, 800), 0.0, &[(MAIN, 2.0)]), Some((100, 80, 1000, 800)));
  }

  #[test]
  fn a_window_does_not_creep_where_the_desktop_says_another_place_than_it_was_given() {
    // It says 32 less than it was asked, as one does that counts its shadow.
    let says = |(x, y): (i32, i32)| (x - 32, y - 32);
    let mut place = (1370, 730);
    for _ in 0..10 {
      let mut aim = Aim { asked: Some(place), ..Default::default() };
      place = aim.of(says(place));
      assert_eq!(place, (1370, 730));
      // Moved by him: kept by as much.
      assert_eq!(aim.of(says((1400, 700))), (1400, 700));
    }
    // Left to the desktop: there is only what it says.
    assert_eq!(Aim::default().of((5, 6)), (5, 6));
  }

  #[test]
  fn what_was_written_is_read_and_nothing_else() {
    let dir = std::env::temp_dir().join(format!("vocorum-frame-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(read(&dir), None);
    let frame = Frame { maximized: true, place: Some((-5, 7, 900, 700)), scale: 1.5, stood: true };
    std::fs::write(file(&dir), serde_json::to_vec(&frame).unwrap()).unwrap();
    assert_eq!(read(&dir), Some(frame));
    // From a version that did not say whether it knew the place: on Linux none did.
    std::fs::write(file(&dir), r#"{"maximized":false,"place":[0,0,900,700],"scale":1.0}"#).unwrap();
    assert_eq!(read(&dir).unwrap().stood, !cfg!(target_os = "linux"));
    std::fs::write(file(&dir), "{\"maximized\":").unwrap();
    assert_eq!(read(&dir), None);
    std::fs::remove_dir_all(&dir).unwrap();
  }
}
