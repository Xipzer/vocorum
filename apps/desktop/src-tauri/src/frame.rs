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
  /// How far beside the place it is asked for this desktop says a window stands (`Aim`). None: left and top are what the
  /// desktop said of a window nobody had placed. An older version did not tell the two apart.
  #[serde(default = "nothing")]
  pub beside: Beside,
  /// Its upper edge as it was kept, where it cannot be asked to stand: the shadow of a window at the top of the screen lies
  /// above it, and a desktop that is asked for that puts the window anywhere.
  #[serde(skip)]
  pub above: Option<i32>,
}

pub type Beside = Option<(i32, i32)>;

pub fn nothing() -> Beside {
  Some((0, 0))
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
struct Aim {
  asked: Option<(i32, i32)>,
  beside: Beside,
  #[cfg(any(target_os = "linux", test))]
  above: Option<i32>,
}

/// Wider than any shadow or bar: the desktop did not do as it was asked, and that says nothing.
const FAR: i32 = 128;

impl Aim {
  #[cfg(any(target_os = "linux", test))]
  fn new(asked: Option<(i32, i32)>, beside: Beside, above: Option<i32>) -> Aim {
    // Nothing beside it is also what a version that never looked has kept. One that is asked for its place shows it.
    Aim { asked, beside: beside.filter(|_| asked.is_some() || beside != nothing()), above }
  }

  /// The place to ask for to have it stand where it says it stands, as far as that is known.
  fn of(&mut self, at: (i32, i32)) -> ((i32, i32), Beside) {
    if let Some(asked) = self.asked.take() {
      self.beside = Some(less(at, asked)).filter(|(x, y)| x.saturating_abs() <= FAR && y.saturating_abs() <= FAR);
    }
    (less(at, self.beside.unwrap_or_default()), self.beside)
  }

  /// Its frame has come. One that was asked for a place the desktop had only said stands beside it: where to put it.
  #[cfg(any(target_os = "linux", test))]
  fn back(&mut self, at: (i32, i32)) -> Option<(i32, i32)> {
    let asked = self.asked.filter(|asked| self.beside.is_none() && *asked != at)?;
    self.of(at);
    let to = less((asked.0, self.above.unwrap_or(asked.1)), self.beside?);
    Some((to.0, if self.above.is_some() { to.1.max(asked.1) } else { to.1 })).filter(|to| *to != asked)
  }
}

fn less(a: (i32, i32), b: (i32, i32)) -> (i32, i32) {
  (a.0.saturating_sub(b.0), a.1.saturating_sub(b.1))
}

static AIM: Mutex<Aim> = Mutex::new(Aim {
  asked: None,
  beside: Some((0, 0)),
  #[cfg(any(target_os = "linux", test))]
  above: None,
});

/// A window was made, and asked to stand here or left to the desktop. `beside`: as it was kept with its place.
#[cfg(target_os = "linux")]
pub fn aimed(asked: Option<(i32, i32)>, beside: Beside, above: Option<i32>) {
  *AIM.lock().unwrap() = Aim::new(asked, beside, above);
}

/// Where it stands now; its size alone where that is all there is to know.
pub fn stands(window: &WebviewWindow) -> Option<(Place, Beside)> {
  let size = window.inner_size().ok()?;
  if !placeable() {
    return Some(((0, 0, size.width, size.height), nothing()));
  }
  let at = window.outer_position().ok()?;
  let ((x, y), beside) = AIM.lock().unwrap().of((at.x, at.y));
  Some(((x, y, size.width, size.height), beside))
}

/// The window manager has put its frame around the window: only then does the window say where it stands.
#[cfg(target_os = "linux")]
fn framed(window: &WebviewWindow) -> bool {
  use gtk::prelude::*;
  let Some(inner) = window.gtk_window().ok().and_then(|w| w.window()) else { return false };
  inner.frame_extents().width() > inner.width()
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

fn screens(app: &AppHandle) -> Vec<(Place, f64)> {
  let of = |m: &tauri::Monitor| ((m.position().x, m.position().y, m.size().width, m.size().height), m.scale_factor());
  let first = app.primary_monitor().ok().flatten();
  first.iter().chain(&app.available_monitors().unwrap_or_default()).map(of).collect()
}

/// The upper edge that `fit` has brought down on to its screen.
fn above(kept: Option<Place>, fits: Option<Place>) -> Option<i32> {
  kept.zip(fits).filter(|(kept, fits)| kept.0 == fits.0 && kept.1 < fits.1).map(|(kept, _)| kept.1)
}

/// How the last window was left, on the screens there are now.
pub fn kept(app: &AppHandle) -> Option<Frame> {
  let frame = read(&shell(app).dir)?;
  let place = frame.place.and_then(|place| fit(place, frame.scale, &screens(app)));
  Some(Frame { place, above: above(frame.place, place), ..frame })
}

/// The place an update wrote down, where the desktop will take it.
#[cfg(target_os = "linux")]
pub fn takes(app: &AppHandle, place: Place) -> (Place, Option<i32>) {
  let fits = fit(place, 0.0, &screens(app)).unwrap_or(place);
  (fits, above(Some(place), Some(fits)))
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
    let (stood, beside) = was.map_or((placeable(), AIM.lock().unwrap().beside), |f| (f.stood, f.beside));
    let place = was.and_then(|f| Some((f.place?, f.scale))).and_then(|(place, old)| screen.map_or(Some(place), |screen| fit(place, old, &[screen])));
    Frame { maximized: true, place, scale, stood, beside, above: None }
  } else {
    let Some((place, beside)) = stands(window) else { return };
    Frame { maximized: false, place: Some(place), scale, stood: placeable(), beside, above: None }
  };
  if was != Some(now) {
    if let Ok(bytes) = serde_json::to_vec(&now) {
      let _ = std::fs::write(file(dir), bytes);
    }
  }
}

/// He moved it or changed its size: noted once it rests.
pub fn moved(window: &WebviewWindow) {
  #[cfg(target_os = "linux")]
  if placeable() && framed(window) && !window.is_maximized().unwrap_or(true) {
    let back = window.outer_position().ok().and_then(|at| AIM.lock().unwrap().back((at.x, at.y)));
    if let Some((x, y)) = back {
      let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    }
  }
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

  /// A desktop that says 32 less than it was asked, as one does that counts its shadow. The window as it is made, and once
  /// it has come to rest: where it says it stands, and what is kept of it.
  fn started(kept: Option<((i32, i32), Beside)>, left: (i32, i32)) -> (Aim, (i32, i32)) {
    let says = |(x, y): (i32, i32)| (x - 32, y - 32);
    let mut aim = Aim::new(kept.map(|(place, _)| place), kept.and_then(|(_, beside)| beside), None);
    let mut at = kept.map_or(left, |(place, _)| says(place));
    if let Some(back) = aim.back(at) {
      at = says(back);
      assert_eq!(aim.back(at), None);
    }
    (aim, at)
  }

  #[test]
  fn a_window_does_not_creep_where_the_desktop_says_another_place_than_it_was_given() {
    let mut kept = ((1370, 730), nothing());
    for _ in 0..10 {
      let (mut aim, at) = started(Some(kept), (0, 0));
      assert_eq!(at, (1338, 698));
      kept = aim.of(at);
      assert_eq!(kept, ((1370, 730), Some((-32, -32))));
      // Moved by him: kept by as much.
      assert_eq!(aim.of((1400, 700)).0, (1432, 732));
    }
  }

  #[test]
  fn a_window_nobody_had_placed_comes_back_where_the_desktop_had_put_it() {
    let (mut aim, at) = started(None, (580, 298));
    let mut kept = aim.of(at);
    assert_eq!(kept, ((580, 298), None));
    for _ in 0..10 {
      let (mut aim, at) = started(Some(kept), (0, 0));
      assert_eq!(at, (580, 298));
      kept = aim.of(at);
      assert_eq!(kept, ((612, 330), Some((-32, -32))));
    }
    // Then one made to fill the screen, which is asked for no place, and made smaller there by him.
    // An older version did not say what the desktop adds.
    for beside in [kept.1, nothing(), None] {
      let (_, at) = started(Some(Aim::new(None, beside, None).of((40, 60))), (0, 0));
      assert_eq!(at, (40, 60), "{beside:?}");
    }
  }

  #[test]
  fn a_window_at_the_top_of_the_screen_comes_back_there_though_its_shadow_lies_above_it() {
    let (screen, kept) = ([(MAIN, 1.0)], (1467, -27, 1180, 780));
    let fits = fit(kept, 1.0, &screen).unwrap();
    // The desktop takes no place above the screen: it is asked for one on it, and put right from there.
    assert_eq!((fits.0, fits.1), (1467, 0));
    let mut aim = Aim::new(Some((1467, 0)), None, above(Some(kept), Some(fits)));
    assert_eq!(aim.back((1435, -32)), Some((1499, 5)));
    assert_eq!(aim.of((1467, -27)), ((1499, 5), Some((-32, -32))));
    // One that he had moved above it on a desktop that adds nothing stays where it can be taken hold of.
    assert_eq!(Aim::new(Some((1467, 0)), None, Some(-27)).back((1467, 0)), None);
    assert_eq!(Aim::new(Some((1467, 0)), None, Some(-27)).back((1466, -2)), Some((1468, 0)));
  }

  #[test]
  fn what_a_desktop_says_that_did_not_do_as_it_was_asked_is_not_taken_for_its_shadow() {
    assert_eq!(Aim::new(Some((1467, 0)), None, None).back((126, 211)), None);
    assert_eq!(Aim::new(Some((1467, 0)), nothing(), None).of((126, 211)), ((126, 211), None));
  }

  #[test]
  fn where_a_window_says_what_it_was_asked_nothing_is_added_or_moved() {
    let mut aim = AIM.lock().unwrap();
    assert_eq!(aim.of((5, 6)), ((5, 6), nothing()));
    assert_eq!(Aim::new(Some((5, 6)), None, None).back((5, 6)), None);
    // Kept by a version that did not say.
    assert_eq!(Aim::new(Some((5, 6)), nothing(), None).back((-27, -26)), None);
  }

  #[test]
  fn what_was_written_is_read_and_nothing_else() {
    let dir = std::env::temp_dir().join(format!("vocorum-frame-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(read(&dir), None);
    let frame = Frame { maximized: true, place: Some((-5, 7, 900, 700)), scale: 1.5, stood: true, beside: None, above: None };
    std::fs::write(file(&dir), serde_json::to_vec(&frame).unwrap()).unwrap();
    assert_eq!(read(&dir), Some(frame));
    // From a version that did not say whether it knew the place: on Linux none did.
    std::fs::write(file(&dir), r#"{"maximized":false,"place":[0,0,900,700],"scale":1.0}"#).unwrap();
    assert_eq!(read(&dir).unwrap().stood, !cfg!(target_os = "linux"));
    assert_eq!(read(&dir).unwrap().beside, nothing());
    std::fs::write(file(&dir), "{\"maximized\":").unwrap();
    assert_eq!(read(&dir), None);
    std::fs::remove_dir_all(&dir).unwrap();
  }
}
