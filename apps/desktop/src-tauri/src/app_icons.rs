// App icon choices, as Discord's (web/src/app-icons.json is the list, the first its default; the tiles are
// web/public/icons/<id>.svg, painted for the apps by apps/desktop/scripts/icons.mjs).
//
// The page asks app_icons() -> { current, choices, scope } and set_app_icon({ id }) -> { current }.
// `choices` are the ids this build carries, so a new icon reaches an app with its next build. The
// choice is kept on the device and not sent to the hub.
// - iPhone and iPad (scope "home"): the Home Screen icon, one of the alternate icons AppIcon-<id> (a set of pictures, or
//   for glass, which only they offer, a document iOS draws it from).
//   iOS tells the person each time that the icon changed.
// - Computers (scope "running"): the icon of the app's windows and its taskbar button, on a Mac its Dock
//   icon, while the app runs. The icon of the installed program (Finder, Start menu, a pinned
//   shortcut) stays the default. Under Wayland a window has no icon of its own, so the app does not
//   list the feature there.
// Errors start with a word: UNKNOWN_ICON, NOT_SUPPORTED.

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::app_icons_list::{IDS, RETIRED};

pub const FEATURE: &str = "app-icon";

pub fn supported() -> bool {
  #[cfg(target_os = "linux")]
  return std::env::var_os("WAYLAND_DISPLAY").is_none();
  #[cfg(not(target_os = "linux"))]
  true
}

// A choice that was taken out is read as its twin.
fn known(id: &str) -> Result<&'static str, String> {
  let id = RETIRED.chunks(2).find(|pair| pair[0] == id).map_or(id, |pair| pair[1]);
  IDS.iter().copied().find(|known| *known == id).ok_or_else(|| "UNKNOWN_ICON: this app was not built with that icon.".to_string())
}

#[cfg(desktop)]
mod imp {
  use super::*;
  #[cfg(not(target_os = "macos"))]
  use tauri::Manager;

  pub const SCOPE: &str = "running";

  fn file(app: &AppHandle) -> std::path::PathBuf {
    crate::homes::shell(app).dir.join("app-icon")
  }

  pub async fn current(app: &AppHandle) -> Result<&'static str, String> {
    Ok(std::fs::read_to_string(file(app)).ok().and_then(|id| known(id.trim()).ok()).unwrap_or(IDS[0]))
  }

  #[cfg(target_os = "macos")]
  fn show(app: &AppHandle, id: &'static str) {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    let bytes = crate::app_icons_list::image(id);
    let _ = app.run_on_main_thread(move || unsafe {
      let shared: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
      // nil puts the app's own icon back.
      let image: *mut AnyObject = match bytes {
        Some(bytes) => {
          let data: *mut AnyObject = msg_send![class!(NSData), dataWithBytes: bytes.as_ptr() as *const std::ffi::c_void, length: bytes.len()];
          let alloc: *mut AnyObject = msg_send![class!(NSImage), alloc];
          msg_send![alloc, initWithData: data]
        }
        None => std::ptr::null_mut(),
      };
      let _: () = msg_send![shared, setApplicationIconImage: image];
      if !image.is_null() {
        let _: () = msg_send![image, release];
      }
    });
  }

  #[cfg(target_os = "linux")]
  fn show(app: &AppHandle, id: &'static str) {
    let image = match crate::app_icons_list::image(id) {
      Some(bytes) => tauri::image::Image::from_bytes(bytes).ok(),
      None => app.default_window_icon().cloned(),
    };
    let Some(image) = image else { return };
    for window in app.webview_windows().values() {
      let _ = window.set_icon(image.clone());
    }
  }

  // A window on Windows has two icons: the small one (its title bar) and the big one (its taskbar button
  // and Alt+Tab). Tauri's set_icon sets only the small one (tauri-apps/tauri#15269), so the taskbar never
  // showed the choice. Both are set here, each drawn at the size this screen asks for.
  #[cfg(windows)]
  fn show(app: &AppHandle, id: &'static str) {
    let bytes = crate::app_icons_list::image(id).unwrap_or(include_bytes!("../icons/icon.png"));
    let Ok(image) = image::load_from_memory(bytes) else { return };
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
      for (label, window) in app.webview_windows() {
        if let Ok(hwnd) = window.hwnd() {
          set_window_icons(&label, hwnd.0 as isize, &image);
        }
      }
    });
  }

  #[cfg(windows)]
  fn set_window_icons(label: &str, hwnd: isize, image: &image::DynamicImage) {
    use std::collections::HashMap;
    use std::sync::Mutex;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
    use windows::Win32::UI::WindowsAndMessaging::{
      CreateIconFromResourceEx, DestroyIcon, SendMessageW, HICON, ICON_BIG, ICON_SMALL, LR_DEFAULTCOLOR, SM_CXICON, SM_CXSMICON, WM_SETICON,
    };
    // The window does not own the icons it is given: the last pair of each window is let go once replaced.
    static SHOWN: Mutex<Option<HashMap<String, Vec<isize>>>> = Mutex::new(None);
    let window = HWND(hwnd as *mut _);
    let mut now = Vec::new();
    for (slot, metric) in [(ICON_SMALL, SM_CXSMICON), (ICON_BIG, SM_CXICON)] {
      let size = unsafe { GetSystemMetricsForDpi(metric, GetDpiForWindow(window).max(96)) }.max(16);
      let Some(png) = sized(image, size as u32) else { continue };
      let Ok(icon) = (unsafe { CreateIconFromResourceEx(&png, true, 0x0003_0000, size, size, LR_DEFAULTCOLOR) }) else { continue };
      unsafe { SendMessageW(window, WM_SETICON, Some(WPARAM(slot as usize)), Some(LPARAM(icon.0 as isize))) };
      now.push(icon.0 as isize);
    }
    if now.len() < 2 {
      return;
    }
    let before = SHOWN.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(label.to_owned(), now);
    for icon in before.into_iter().flatten() {
      let _ = unsafe { DestroyIcon(HICON(icon as *mut _)) };
    }
  }

  /// The picture at exactly this many pixels, as a PNG (what Windows takes for an icon).
  #[cfg(any(windows, test))]
  pub(super) fn sized(image: &image::DynamicImage, size: u32) -> Option<Vec<u8>> {
    let mut png = std::io::Cursor::new(Vec::new());
    image.resize_exact(size, size, image::imageops::FilterType::Lanczos3).into_rgba8().write_to(&mut png, image::ImageFormat::Png).ok()?;
    Some(png.into_inner())
  }

  pub async fn set(app: &AppHandle, id: &'static str) -> Result<(), String> {
    if id == IDS[0] {
      let _ = std::fs::remove_file(file(app));
    } else {
      std::fs::write(file(app), id).map_err(|e| e.to_string())?;
    }
    show(app, id);
    Ok(())
  }

  /// At start, after a window is made, and on Windows when it moves to a screen of another sharpness: the
  /// kept choice is shown again. Windows needs the default too, as nothing else fills the taskbar's icon.
  pub fn restore(app: &AppHandle) {
    if !supported() {
      return;
    }
    let kept = std::fs::read_to_string(file(app)).ok().and_then(|id| known(id.trim()).ok()).filter(|id| *id != IDS[0]);
    if let Some(id) = kept.or(cfg!(windows).then_some(IDS[0])) {
      show(app, id);
    }
  }
}

#[cfg(target_os = "ios")]
mod imp {
  use super::*;

  pub const SCOPE: &str = "home";
  const PREFIX: &str = "AppIcon-";

  pub async fn current(app: &AppHandle) -> Result<&'static str, String> {
    // "" is the default icon; no answer at all where iOS lets no app change its icon.
    let name = crate::photos::plugin_text(app, "appIcon", json!({})).await?.ok_or("NOT_SUPPORTED: this device can't change the app's icon.")?;
    Ok(name.strip_prefix(PREFIX).and_then(|id| known(id).ok()).unwrap_or(IDS[0]))
  }

  pub async fn set(app: &AppHandle, id: &'static str) -> Result<(), String> {
    let name = (id != IDS[0]).then(|| format!("{PREFIX}{id}"));
    crate::photos::plugin_text(app, "setAppIcon", json!({ "name": name })).await.map(drop)
  }
}

#[cfg(not(any(desktop, target_os = "ios")))]
mod imp {
  use super::*;
  pub const SCOPE: &str = "home";
  pub async fn current(_: &AppHandle) -> Result<&'static str, String> {
    Err("NOT_SUPPORTED: this app can't change its icon.".into())
  }
  pub async fn set(_: &AppHandle, _: &'static str) -> Result<(), String> {
    Err("NOT_SUPPORTED: this app can't change its icon.".into())
  }
}

#[cfg(desktop)]
pub use imp::restore;

#[tauri::command]
pub async fn app_icons(app: AppHandle) -> Result<Value, String> {
  if !supported() {
    return Err("NOT_SUPPORTED: windows have no icon of their own on this desktop.".into());
  }
  Ok(json!({ "current": imp::current(&app).await?, "choices": IDS, "scope": imp::SCOPE }))
}

#[tauri::command]
pub async fn set_app_icon(app: AppHandle, id: String) -> Result<Value, String> {
  if !supported() {
    return Err("NOT_SUPPORTED: windows have no icon of their own on this desktop.".into());
  }
  let id = known(&id)?;
  imp::set(&app, id).await?;
  Ok(json!({ "current": imp::current(&app).await? }))
}

#[cfg(all(test, desktop, not(target_os = "macos")))]
mod tests {
  use super::*;

  // Every choice, the default too, at the sizes Windows asks for at 100, 125, 150, 200 and 300 percent.
  #[test]
  fn each_choice_is_drawn_at_the_size_the_screen_asks_for() {
    for id in IDS {
      let bytes = crate::app_icons_list::image(id).unwrap_or(include_bytes!("../icons/icon.png"));
      let image = image::load_from_memory(bytes).expect(id);
      for size in [16, 20, 24, 32, 40, 48, 64, 96] {
        let icon = image::load_from_memory(&imp::sized(&image, size).expect(id)).expect(id).into_rgba8();
        assert_eq!(icon.dimensions(), (size, size), "{id}");
        assert!(icon.get_pixel(0, 0)[3] < 16, "{id} at {size}: clear corner");
        // The mark or its ground: a good part of the picture is solid.
        let solid = icon.pixels().filter(|p| p[3] > 240).count() as u32;
        assert!(solid * 10 > size * size, "{id} at {size}: {solid} solid pixels");
      }
    }
  }
}
