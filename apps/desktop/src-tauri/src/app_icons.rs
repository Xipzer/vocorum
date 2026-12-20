// App icon choices, as Discord's (web/src/app-icons.json is the list, the first its default; the tiles are
// web/public/icons/<id>.svg, painted for the apps by apps/desktop/scripts/icons.mjs).
//
// The page asks app_icons() -> { current, choices, scope } and set_app_icon({ id }) -> { current }.
// `choices` are the ids this build carries, so a new icon reaches an app with its next build. The
// choice is kept on the device and not sent to the hub.
// - iPhone and iPad (scope "home"): the Home Screen icon, one of the alternate icon sets AppIcon-<id>.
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
  let id = RETIRED.iter().find(|(old, _)| *old == id).map_or(id, |(_, twin)| *twin);
  IDS.iter().copied().find(|known| *known == id).ok_or_else(|| "UNKNOWN_ICON: this app was not built with that icon.".to_string())
}

#[cfg(desktop)]
mod imp {
  use super::*;
  use tauri::Manager;

  pub const SCOPE: &str = "running";

  fn file(app: &AppHandle) -> std::path::PathBuf {
    app.state::<crate::State>().dir.join("app-icon")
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

  #[cfg(not(target_os = "macos"))]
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

  pub async fn set(app: &AppHandle, id: &'static str) -> Result<(), String> {
    if id == IDS[0] {
      let _ = std::fs::remove_file(file(app));
    } else {
      std::fs::write(file(app), id).map_err(|e| e.to_string())?;
    }
    show(app, id);
    Ok(())
  }

  /// At start, and after a window is made: the kept choice is shown again.
  pub fn restore(app: &AppHandle) {
    if !supported() {
      return;
    }
    if let Some(id) = std::fs::read_to_string(file(app)).ok().and_then(|id| known(id.trim()).ok()).filter(|id| *id != IDS[0]) {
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
