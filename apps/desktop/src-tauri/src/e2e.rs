//! Only in a debug build and one for the iOS Simulator, neither of which anyone is given: a test asks a hub's page, by
//! files. A WebDriver sees his own hub's page only, and there is none for the Mac's and iOS's web views.
//!
//! In the folder of `VOCORUM_E2E_DOOR` the test puts `ask-<n>.js`, whose first line names the page ("own", "further");
//! the page runs it and posts what came out to /app/e2e/answer/<n>, which is `answer-<n>.json` there. More words:
//! "app" shows the window, "close" is the button that closes it, "link" gives the app the address in the second line, "rested" says that the pages which only
//! rest have done so for long enough, "leave" is his leaving the computer (lock.rs), "face" with "yes" or "no" is his
//! answer to the lock's question from then on (at first "yes"), "tray" with a row's id chooses it in the tray's menu,
//! "windows" tells what windows the app has and which of them are in sight, "keys" asks an iPhone or iPad whether the page in front has the keyboard,
//! "press" is a click on the page in front, on a computer, "layers" with "read" what the system must draw of the window there, and with "cost" what a picture of it takes (Layers.swift).

use std::path::PathBuf;
use std::time::Duration;

use tauri::AppHandle;

use crate::homes::shell;

fn folder() -> Option<PathBuf> {
  std::env::var_os("VOCORUM_E2E_DOOR").map(PathBuf::from)
}

pub fn start(app: &AppHandle) {
  let (Some(dir), app) = (folder(), app.clone()) else { return };
  std::thread::spawn(move || loop {
    std::thread::sleep(Duration::from_millis(100));
    for file in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
      let name = file.file_name().to_string_lossy().into_owned();
      let Some(n) = name.strip_prefix("ask-").and_then(|n| n.strip_suffix(".js")) else { continue };
      let ask = std::fs::read_to_string(file.path()).unwrap_or_default();
      let _ = std::fs::remove_file(file.path());
      let (page, script) = ask.split_once('\n').unwrap_or_default();
      if page == "rested" {
        crate::hubs::give_back(&app);
        answer(n, b"{}");
        continue;
      }
      #[cfg(any(target_os = "macos", windows))]
      if page == "leave" || page == "face" {
        if page == "face" {
          *FACE.lock().unwrap() = script.trim() == "yes";
        } else {
          let on = app.clone();
          let _ = app.run_on_main_thread(move || crate::lock::leave(&on));
        }
        answer(n, b"{}");
        continue;
      }
      #[cfg(target_os = "ios")]
      if page == "keys" {
        let n = n.to_string();
        let told = shell(&app).front().window().is_some_and(|window| window.with_webview(move |web| unsafe {
          let web: *mut objc2::runtime::AnyObject = web.inner().cast();
          let window: *mut objc2::runtime::AnyObject = objc2::msg_send![web, window];
          let key: bool = !window.is_null() && objc2::msg_send![window, isKeyWindow];
          answer(&n, format!("{{\"v\":{key}}}").as_bytes());
        }).is_ok());
        if !told {
          eprintln!("[vocorum] no page is in front");
        }
        continue;
      }
      #[cfg(all(target_os = "ios", target_abi = "sim"))]
      if page == "layers" {
        let (what, to) = (std::ffi::CString::new(script.trim()), std::ffi::CString::new(dir.join(format!("answer-{n}.json")).to_string_lossy().as_bytes()));
        if let (Ok(what), Ok(to), Some(window)) = (what, to, shell(&app).front().window()) {
          let _ = window.with_webview(move |web| unsafe { vocorum_photos::page::layers(web.inner().cast_const(), &what, &to) });
        }
        continue;
      }
      // The rows of the tray's menu, or one of them chosen.
      #[cfg(desktop)]
      if page == "tray" {
        if !script.trim().is_empty() {
          let (on, row) = (app.clone(), script.trim().to_string());
          let _ = app.run_on_main_thread(move || crate::tray_row(&on, &row));
        }
        let rows = tauri::Manager::try_state::<crate::UpdateMenu>(&app).and_then(|m| m.menu.items().ok()).unwrap_or_default();
        let words: Vec<_> = rows.iter().filter_map(|row| row.as_menuitem().and_then(|row| row.text().ok())).collect();
        answer(n, serde_json::json!({ "v": words }).to_string().as_bytes());
        continue;
      }
      #[cfg(desktop)]
      if page == "press" {
        press(&app);
        answer(n, b"{}");
        continue;
      }
      #[cfg(desktop)]
      if page == "windows" {
        let (on, n) = (app.clone(), n.to_string());
        let _ = app.run_on_main_thread(move || answer(&n, serde_json::json!({ "v": windows(&on) }).to_string().as_bytes()));
        continue;
      }
      // As the tray, the Dock and an alert do it, and the system with a link he presses.
      if page == "app" || page == "link" {
        let (app, link) = (app.clone(), tauri::Url::parse(script).ok());
        let _ = app.clone().run_on_main_thread(move || if let Some(link) = link { crate::take_link(&app, [link]) } else { crate::show_main(&app) });
        answer(n, b"{}");
        continue;
      }
      #[cfg(desktop)]
      if page == "close" {
        if let Some(window) = tauri::Manager::get_webview_window(&app, crate::MAIN) {
          let _ = window.close();
        }
        answer(n, b"{}");
        continue;
      }
      let home = shell(&app).all().into_iter().find(|h| h.is_own() == (page == "own") && h.window().is_some());
      match home {
        Some(home) => home.eval(script),
        None => answer(n, b"{\"none\":true}"),
      }
    }
  });
}

/// A click on the page in front, given to its web view as GTK gives it one. A page that stands still takes none from a driver.
#[cfg(target_os = "linux")]
fn press(app: &AppHandle) {
  use gtk::gdk::{self, ffi, prelude::SeatExt};
  use gtk::glib::translate::{ToGlibPtr, ToGlibPtrMut};
  use gtk::prelude::WidgetExt;
  let _ = shell(app).front().window().map(|window| window.with_webview(|web| {
    let view = web.inner();
    let pointer = gdk::Display::default().and_then(|display| display.default_seat()).and_then(|seat| seat.pointer());
    let (Some(on), Some(pointer)) = (view.window(), pointer) else { return };
    for kind in [gdk::EventType::ButtonPress, gdk::EventType::ButtonRelease] {
      let mut event = gdk::Event::new(kind);
      unsafe {
        let raw: *mut ffi::GdkEvent = event.to_glib_none_mut().0;
        let button = raw.cast::<ffi::GdkEventButton>();
        (*button).window = on.to_glib_full();
        ((*button).x, (*button).y, (*button).button) = (700.0, 12.0, 1);
        ffi::gdk_event_set_device(raw, pointer.to_glib_none().0);
      }
      view.event(&event);
    }
  }));
}

/// The same by AppKit's own queue of events for this app.
#[cfg(target_os = "macos")]
fn press(app: &AppHandle) {
  use objc2::{class, msg_send, runtime::AnyObject};
  use objc2_foundation::NSPoint;
  let _ = shell(app).front().frame().map(|window| window.with_webview(|web| unsafe {
    let window: *mut AnyObject = msg_send![web.inner().cast::<AnyObject>(), window];
    let number: isize = msg_send![window, windowNumber];
    let shared: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
    // NSEventType: the left button down, and up.
    for kind in [1usize, 2] {
      let event: *mut AnyObject = msg_send![class!(NSEvent), mouseEventWithType: kind, location: NSPoint::new(700.0, 12.0), modifierFlags: 0usize,
        timestamp: 0f64, windowNumber: number, context: std::ptr::null_mut::<AnyObject>(), eventNumber: 0isize, clickCount: 1isize, pressure: 1f32];
      let _: () = msg_send![shared, postEvent: event, atStart: false];
    }
  }));
}

/// The same by a message to this app's own window.
#[cfg(windows)]
fn press(app: &AppHandle) {
  use windows::core::BOOL;
  use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
  use windows::Win32::UI::WindowsAndMessaging::{EnumChildWindows, GetClassNameW, PostMessageW, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE};
  unsafe extern "system" fn each(child: HWND, _: LPARAM) -> BOOL {
    let mut name = [0u16; 64];
    let length = GetClassNameW(child, &mut name) as usize;
    if String::from_utf16_lossy(&name[..length]) == "Chrome_RenderWidgetHostHWND" {
      let at = LPARAM(12 << 16 | 700);
      for (what, button) in [(WM_MOUSEMOVE, 0), (WM_LBUTTONDOWN, 1), (WM_LBUTTONUP, 0)] {
        let _ = PostMessageW(Some(child), what, WPARAM(button), at);
      }
    }
    true.into()
  }
  if let Some(Ok(window)) = shell(app).front().frame().map(|window| window.hwnd()) {
    let _ = unsafe { EnumChildWindows(Some(window), Some(each), LPARAM(0)) };
  }
}

/// The titles of the app's windows, each with whether it is in sight.
#[cfg(all(desktop, not(target_os = "macos")))]
fn windows(app: &AppHandle) -> Vec<(String, bool)> {
  tauri::Manager::webview_windows(app).values().map(|w| (w.title().unwrap_or_default(), w.is_visible().unwrap_or(false))).collect()
}

/// AppKit's own list: a window that was closed and is still held is on it, though Tauri has forgotten it. The tray's icon is one
/// too, without a height.
#[cfg(target_os = "macos")]
fn windows(_: &AppHandle) -> Vec<(String, bool)> {
  use objc2::{class, msg_send, rc::Retained, runtime::AnyObject};
  use objc2_foundation::{NSRect, NSString};
  unsafe {
    let shared: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
    let all: Retained<AnyObject> = msg_send![&*shared, windows];
    let count: usize = msg_send![&*all, count];
    (0..count)
      .filter_map(|i| {
        let window: Retained<AnyObject> = msg_send![&*all, objectAtIndex: i];
        let (title, visible, frame): (Retained<NSString>, bool, NSRect) = (msg_send![&*window, title], msg_send![&*window, isVisible], msg_send![&*window, frame]);
        (frame.size.height > 0.0).then(|| (title.to_string(), visible))
      })
      .collect()
  }
}

#[cfg(any(target_os = "macos", windows))]
static FACE: std::sync::Mutex<bool> = std::sync::Mutex::new(true);

/// What the test answers in his place to the lock's question: with a test the system never asks. None: no test.
#[cfg(any(target_os = "macos", windows))]
pub fn face() -> Option<bool> {
  folder().map(|_| *FACE.lock().unwrap())
}

/// A link for his browser, from an app that is under test: `opened` in the folder has it, a line for each, and his browser
/// hears nothing. On Linux the test puts a program in the opener's place.
#[cfg(any(target_os = "macos", windows))]
pub fn opened(url: &str) -> bool {
  use std::io::Write;
  let Some(dir) = folder() else { return false };
  let file = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("opened"));
  if file.and_then(|mut file| writeln!(file, "{url}")).is_err() {
    eprintln!("[vocorum] the test does not hear what would have been opened");
  }
  true
}

/// Safari's page in a Simulator finds the made-up AI maker at `VOCORUM_E2E_MAKER`, a port on this device's loopback.
#[cfg(all(target_os = "ios", target_abi = "sim"))]
pub fn maker(mut url: tauri::Url) -> tauri::Url {
  let port = std::env::var("VOCORUM_E2E_MAKER").ok().and_then(|port| port.parse().ok());
  if let Some(port) = port.filter(|_| url.host_str().is_some_and(|host| host.ends_with(".example"))) {
    let _ = (url.set_host(Some("127.0.0.1")), url.set_port(Some(port)));
  }
  url
}

/// Written whole, or the test reads half of it.
pub fn answer(n: &str, body: &[u8]) {
  let Some(dir) = folder().filter(|_| n.bytes().all(|b| b.is_ascii_digit())) else { return };
  let new = dir.join(format!("answer-{n}.new"));
  if std::fs::write(&new, body).is_ok() {
    let _ = std::fs::rename(new, dir.join(format!("answer-{n}.json")));
  }
}

/// A Mac with its lid closed, or another window over this one, says the page is not seen: here only the app decides it.
#[cfg(all(target_os = "macos", debug_assertions))]
pub fn seen(window: &tauri::WebviewWindow) {
  if folder().is_some() {
    let _ = window.with_webview(|web| unsafe {
      let web: *mut objc2::runtime::AnyObject = web.inner().cast();
      let _: () = objc2::msg_send![web, _setWindowOcclusionDetectionEnabled: false];
    });
  }
}
