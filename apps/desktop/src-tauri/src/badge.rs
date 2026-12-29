// What waits for the person, on the app's icons, as Discord shows it: the count on the taskbar button
// (Windows: a red badge laid over it, icons/badge/<n>.png; a Mac: the Dock's own badge; Linux: the
// launcher's count, where the desktop has one) and a red dot in the opening of the tray's V. The tray is
// always the bare mark in one colour, whatever app icon the person chose: that one is the taskbar's
// (app_icons.rs), so the two are told apart at a glance. In a call the dot is green
// instead (tray_call.rs): what waits still stands on the taskbar button.
//
// What a hub's number is, waits.rs decides: what its page counts, and with no page (the window closed to the tray) what the
// hub says. Here all of them are added up and drawn; each change is heard of in hubs.rs, changed.

use std::sync::atomic::{AtomicU32, Ordering};

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{AppHandle, Manager, Wry};

/// Every window the app makes shows the count that waits.
pub fn plugin() -> TauriPlugin<Wry> {
  Builder::new("badge")
    .setup(|app, _| {
      app.manage(Badge::default());
      crate::tray_call::mark_by(mark);
      Ok(())
    })
    .on_webview_ready(|webview| restore(webview.app_handle()))
    .build()
}

/// The dot in the opening of the tray's V.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Dot {
  None,
  Waits,
  Call,
}

fn dot(count: u32) -> Dot {
  if crate::tray_call::runs() { Dot::Call } else if count > 0 { Dot::Waits } else { Dot::None }
}

#[derive(Default)]
pub struct Badge(AtomicU32);

/// The Windows overlay for a count: none, 1 to 9, or "9+".
#[cfg_attr(not(windows), allow(dead_code))]
pub fn overlay(count: u32) -> Option<&'static [u8]> {
  Some(match count {
    0 => return None,
    1 => include_bytes!("../icons/badge/1.png"),
    2 => include_bytes!("../icons/badge/2.png"),
    3 => include_bytes!("../icons/badge/3.png"),
    4 => include_bytes!("../icons/badge/4.png"),
    5 => include_bytes!("../icons/badge/5.png"),
    6 => include_bytes!("../icons/badge/6.png"),
    7 => include_bytes!("../icons/badge/7.png"),
    8 => include_bytes!("../icons/badge/8.png"),
    9 => include_bytes!("../icons/badge/9.png"),
    _ => include_bytes!("../icons/badge/10.png"),
  })
}

/// The Dock's label for a count, as Discord's: the number, and "99+" past it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn label(count: u32) -> Option<String> {
  match count {
    0 => None,
    1..=99 => Some(count.to_string()),
    _ => Some("99+".into()),
  }
}

/// The tray mark on a Mac and on Linux: (image, whether macOS may tint it as a template). With a dot,
/// which a template cannot carry: on a Mac then the white mark on a dark menu bar, the black one on a light one.
pub fn tray_image(dot: Dot, dark_menu_bar: bool) -> (&'static [u8], bool) {
  let mac = cfg!(target_os = "macos");
  match (dot, mac) {
    (Dot::None, true) => (include_bytes!("../icons/tray-template.png"), true),
    (Dot::None, false) => (include_bytes!("../icons/tray-windows.png"), false),
    (Dot::Call, true) if !dark_menu_bar => (include_bytes!("../icons/tray/black-call-48.png"), false),
    (Dot::Call, _) => (include_bytes!("../icons/tray/white-call-48.png"), false),
    (Dot::Waits, true) if !dark_menu_bar => (include_bytes!("../icons/tray-light-dot.png"), false),
    (Dot::Waits, _) => (include_bytes!("../icons/tray-windows-dot.png"), false),
  }
}

#[cfg(target_os = "macos")]
fn dark_menu_bar() -> bool {
  use objc2::runtime::AnyObject;
  use objc2::{class, msg_send};
  use objc2_foundation::NSString;
  // The menu bar follows the system's appearance (AppleInterfaceStyle is "Dark" in dark mode).
  unsafe {
    let defaults: *mut AnyObject = msg_send![class!(NSUserDefaults), standardUserDefaults];
    let key = NSString::from_str("AppleInterfaceStyle");
    let value: *mut NSString = msg_send![defaults, stringForKey: &*key];
    !value.is_null() && (*value).to_string() == "Dark"
  }
}

#[cfg(target_os = "linux")]
fn dark_menu_bar() -> bool {
  true
}

/// The tray mark on Windows, at the size its taskbar draws (or the next one up): white on a dark taskbar,
/// black on a light one.
#[cfg(any(windows, test))]
fn windows_tray(dot: Dot, light_taskbar: bool, size: u32) -> &'static [u8] {
  macro_rules! sizes {
    ($name:literal) => {
      [
        (16, &include_bytes!(concat!("../icons/tray/", $name, "-16.png"))[..]),
        (20, &include_bytes!(concat!("../icons/tray/", $name, "-20.png"))[..]),
        (24, &include_bytes!(concat!("../icons/tray/", $name, "-24.png"))[..]),
        (28, &include_bytes!(concat!("../icons/tray/", $name, "-28.png"))[..]),
        (32, &include_bytes!(concat!("../icons/tray/", $name, "-32.png"))[..]),
        (40, &include_bytes!(concat!("../icons/tray/", $name, "-40.png"))[..]),
        (48, &include_bytes!(concat!("../icons/tray/", $name, "-48.png"))[..]),
      ]
    };
  }
  let pictures = match (light_taskbar, dot) {
    (false, Dot::None) => sizes!("white"),
    (false, Dot::Waits) => sizes!("white-dot"),
    (false, Dot::Call) => sizes!("white-call"),
    (true, Dot::None) => sizes!("black"),
    (true, Dot::Waits) => sizes!("black-dot"),
    (true, Dot::Call) => sizes!("black-call"),
  };
  pictures.iter().find(|(n, _)| *n >= size).unwrap_or(&pictures[pictures.len() - 1]).1
}

#[cfg(windows)]
mod taskbar {
  use windows::core::w;
  use windows::Win32::System::Registry::{RegGetValueW, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY, REG_NOTIFY_CHANGE_LAST_SET, RRF_RT_REG_DWORD};
  use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
  use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, SM_CXSMICON};

  const COLOURS: windows::core::PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");

  /// Whether the taskbar is light. Windows from before the setting has a dark one.
  pub fn light() -> bool {
    let (mut on, mut len) = (0u32, 4u32);
    let read = unsafe { RegGetValueW(HKEY_CURRENT_USER, COLOURS, w!("SystemUsesLightTheme"), RRF_RT_REG_DWORD, None, Some((&raw mut on).cast()), Some(&mut len)) };
    read.is_ok() && on != 0
  }

  /// How large the taskbar draws a tray icon, by the scale of the screen it is on.
  pub fn icon_size() -> u32 {
    let dpi = unsafe { FindWindowW(w!("Shell_TrayWnd"), None).map(|bar| GetDpiForWindow(bar)) }.ok().filter(|dpi| *dpi > 0).unwrap_or(96);
    unsafe { GetSystemMetricsForDpi(SM_CXSMICON, dpi) }.max(16) as u32
  }

  /// Calls `changed` each time the person changes Windows' colours, for as long as the app runs.
  pub fn watch(changed: impl Fn() + Send + 'static) {
    std::thread::spawn(move || {
      let mut key = HKEY::default();
      if unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, COLOURS, None, KEY_NOTIFY, &mut key) }.is_err() {
        return;
      }
      while unsafe { RegNotifyChangeKeyValue(key, false, REG_NOTIFY_CHANGE_LAST_SET, None, false) }.is_ok() {
        changed();
      }
    });
  }
}

/// The tray as it should be now. Asked for again when the count, a call, Windows' colours or the screen's scale changes.
#[cfg(windows)]
pub fn redraw(app: &AppHandle) {
  if let (Some(badge), Some(tray)) = (app.try_state::<Badge>(), app.tray_by_id("tray")) {
    let dot = dot(badge.0.load(Ordering::Acquire));
    let _ = tray.set_icon(tauri::image::Image::from_bytes(windows_tray(dot, taskbar::light(), taskbar::icon_size())).ok());
  }
}

/// The tray follows Windows' light and dark taskbar.
#[cfg(windows)]
pub fn watch(app: &AppHandle) {
  let app = app.clone();
  taskbar::watch(move || redraw(&app));
}

/// A call began or ended.
fn mark(app: &AppHandle) {
  if let Some(badge) = app.try_state::<Badge>() {
    draw(app, badge.0.load(Ordering::Acquire));
  }
}

fn draw(app: &AppHandle, count: u32) {
  #[cfg(windows)]
  let _ = count;
  #[cfg(windows)]
  redraw(app);
  #[cfg(not(windows))]
  if let Some(tray) = app.tray_by_id("tray") {
    let (bytes, template) = tray_image(dot(count), dark_menu_bar());
    if let Ok(image) = tauri::image::Image::from_bytes(bytes) {
      let _ = tray.set_icon(Some(image));
      let _ = tray.set_icon_as_template(template);
    }
  }
}

fn show(app: &AppHandle, count: u32) {
  draw(app, count);
  #[cfg(not(target_os = "linux"))]
  for window in app.webview_windows().values() {
    #[cfg(windows)]
    let _ = window.set_overlay_icon(overlay(count).and_then(|bytes| tauri::image::Image::from_bytes(bytes).ok()));
    #[cfg(target_os = "macos")]
    let _ = window.set_badge_label(label(count));
  }
  #[cfg(target_os = "linux")]
  if let Err(error) = tell_launcher(&format!("{}.desktop", app.package_info().name), count) {
    eprintln!("[vocorum] the number on the launcher: {error}");
  }
}

// Said on the bus itself, which GNOME's dock in Ubuntu, KDE's taskbar and others hear, also with the window closed to the
// tray. Tauri's own way needs a library (libunity) that a desktop hardly has any more, and a window.
#[cfg(target_os = "linux")]
fn tell_launcher(desktop_file: &str, count: u32) -> Result<(), gtk::glib::Error> {
  use gtk::gio;
  gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)?.emit_signal(None, "/com/canonical/unity/launcherentry/1", "com.canonical.Unity.LauncherEntry", "Update", Some(&update(desktop_file, count)))
}

#[cfg(target_os = "linux")]
fn update(desktop_file: &str, count: u32) -> gtk::glib::Variant {
  use gtk::glib::{prelude::*, VariantDict};
  let said = VariantDict::new(None);
  said.insert("count", i64::from(count));
  said.insert("count-visible", count > 0);
  (format!("application://{desktop_file}"), said).to_variant()
}

/// What waits at all hubs of the app together.
pub fn recount(app: &AppHandle) {
  let count = sum(crate::shell(app).all().iter().filter(|h| h.hub().is_some()).map(|h| h.unread.load(Ordering::Acquire)));
  if let Some(badge) = app.try_state::<Badge>() {
    if badge.0.swap(count, Ordering::AcqRel) != count {
      show(app, count);
    }
  }
}

fn sum(counts: impl Iterator<Item = u32>) -> u32 {
  counts.fold(0, u32::saturating_add)
}

/// After a window is made (Windows keeps an overlay per window): the count shown again.
fn restore(app: &AppHandle) {
  if let Some(badge) = app.try_state::<Badge>() {
    let count = badge.0.load(Ordering::Acquire);
    if count > 0 {
      show(app, count);
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_icon_counts_all_hubs() {
    assert_eq!((sum([].into_iter()), sum([3].into_iter()), sum([3, 4].into_iter()), sum([u32::MAX, 1].into_iter())), (0, 3, 7, u32::MAX));
  }

  #[test]
  fn the_count_is_a_badge_of_one_to_nine_then_nine_plus_and_nothing_at_zero() {
    assert!(overlay(0).is_none());
    assert_eq!(overlay(1), Some(&include_bytes!("../icons/badge/1.png")[..]));
    assert_eq!(overlay(9), Some(&include_bytes!("../icons/badge/9.png")[..]));
    assert_eq!(overlay(10), overlay(4000));
    assert_ne!(overlay(9), overlay(10));
    assert_eq!((label(0), label(7), label(99), label(100)), (None, Some("7".into()), Some("99".into()), Some("99+".into())));
  }

  #[test]
  fn the_tray_mark_gets_the_red_dot_only_while_something_waits() {
    let (plain, _) = tray_image(Dot::None, true);
    let (dot, template) = tray_image(Dot::Waits, true);
    assert_ne!(plain, dot);
    assert!(![plain, dot].contains(&tray_image(Dot::Call, true).0));
    assert!(!template);
    assert_eq!(dot, &include_bytes!("../icons/tray-windows-dot.png")[..]);
    if cfg!(target_os = "macos") {
      assert_eq!(tray_image(Dot::None, false), (&include_bytes!("../icons/tray-template.png")[..], true));
      assert_eq!(tray_image(Dot::Waits, false).0, &include_bytes!("../icons/tray-light-dot.png")[..]);
    } else {
      assert_eq!(plain, &include_bytes!("../icons/tray-windows.png")[..]);
    }
  }

  // Whatever app icon was chosen, the tray on Windows is the mark in one colour, red only for what waits and green in a call.
  #[test]
  fn windows_tray_is_the_mark_in_one_colour_with_a_dot_that_touches_no_arm() {
    for (light, ink, state, full) in [(false, 255u8, Dot::Waits, [0xf2, 0x3f, 0x43, 255]), (true, 0u8, Dot::Waits, [0xf2, 0x3f, 0x43, 255]), (false, 255, Dot::Call, [0x23, 0xa5, 0x5a, 255]), (true, 0, Dot::Call, [0x23, 0xa5, 0x5a, 255])] {
      for size in [16u32, 20, 24, 28, 32, 40, 48] {
        let open = |dot| image::load_from_memory(windows_tray(dot, light, size)).unwrap().into_rgba8();
        let (plain, dot) = (open(Dot::None), open(state));
        assert_eq!((plain.width(), dot.width()), (size, size));
        assert!(plain.pixels().all(|p| p.0[3] == 0 || p.0[..3] == [ink; 3]), "{size}: one colour");
        let red = |x: u32, y: u32| { let p = dot.get_pixel(x, y).0; p[3] > 0 && p[..3] != [ink; 3] };
        let all: Vec<(u32, u32)> = (0..size * size).map(|i| (i % size, i / size)).filter(|(x, y)| red(*x, *y)).collect();
        let (left, right) = (all.iter().map(|p| p.0).min().unwrap(), all.iter().map(|p| p.0).max().unwrap());
        let (top, foot) = (all.iter().map(|p| p.1).min().unwrap(), all.iter().map(|p| p.1).max().unwrap());
        // In the middle from side to side, in the upper half, and large enough to see.
        assert_eq!(left + right, size - 1, "{size}: in the middle");
        assert!(foot < size / 2 && right - left + 1 >= size / 4, "{size}: {left}..{right}, {top}..{foot}");
        assert!(dot.get_pixel(size / 2, (top + foot) / 2).0 == full, "{size}: full colour");
        // The mark itself is as it was, and beside each red pixel there is none of its solid ink.
        for (x, y) in all {
          assert!(plain.get_pixel(x, y).0[3] == 0, "{size}: red on the mark at {x},{y}");
          assert!([(x - 1, y), (x + 1, y), (x, y + 1)].iter().all(|(x, y)| plain.get_pixel(*x, *y).0[3] < 200), "{size}: the dot touches the mark at {x},{y}");
        }
      }
    }
    assert_eq!(windows_tray(Dot::None, false, 17), windows_tray(Dot::None, false, 20));
    assert_eq!(windows_tray(Dot::None, false, 64), windows_tray(Dot::None, false, 48));
  }

  #[cfg(target_os = "linux")]
  #[test]
  fn the_launcher_hears_the_number_and_at_zero_that_there_is_none() {
    for count in [12, 0] {
      let said = update("Vocorum.desktop", count);
      assert_eq!(said.type_().as_str(), "(sa{sv})");
      assert_eq!(said.child_value(0).str(), Some("application://Vocorum.desktop"));
      let words = gtk::glib::VariantDict::new(Some(&said.child_value(1)));
      assert_eq!(words.lookup::<i64>("count").unwrap(), Some(count.into()));
      assert_eq!(words.lookup::<bool>("count-visible").unwrap(), Some(count > 0));
    }
  }
}
