// The photo library of an iPhone or iPad, for the attach sheet: the Swift side (ios/Sources) asks
// PhotoKit, and the app's commands (src/photos.rs) call it through `Photos::call`. What the Swift side
// has to say by itself (a memory warning) is heard through `Photos::listen`.

use serde::{de::DeserializeOwned, Serialize};
use tauri::plugin::mobile::PluginInvokeError;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{Manager, Runtime};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_vocorum_photos);

pub struct Photos<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Photos<R> {
  /// Runs one of the Swift plugin's methods. The error is the text Swift rejected with.
  pub async fn call<T: DeserializeOwned>(&self, command: &str, payload: impl Serialize) -> Result<T, String> {
    self.0.run_mobile_plugin_async(command, payload).await.map_err(|e| match e {
      PluginInvokeError::InvokeRejected(r) => r.message.unwrap_or_else(|| "The photo library did not answer.".into()),
      other => other.to_string(),
    })
  }
}

impl<R: Runtime> Photos<R> {
  /// Hears one of the Swift plugin's own events (its `trigger`) in Rust: `heard` gets each one's data.
  /// The page has no part in it, so an event is heard while the page is loading or gone.
  pub async fn listen(&self, event: &str, heard: impl Fn(serde_json::Value) + Send + Sync + 'static) -> Result<(), String> {
    let handler = tauri::ipc::Channel::<serde_json::Value>::new(move |body| {
      if let tauri::ipc::InvokeResponseBody::Json(json) = body {
        if let Ok(data) = serde_json::from_str(&json) {
          heard(data);
        }
      }
      Ok(())
    });
    self.call::<serde_json::Value>("registerListener", serde_json::json!({ "event": event, "handler": handler })).await.map(|_| ())
  }
}

/// The calls of the page's own native parts (Page.swift), with its web view, on the main thread. Only an app with more
/// than one hub makes them.
#[cfg(target_os = "ios")]
pub mod page {
  use std::ffi::c_void;

  extern "C" {
    fn vocorum_page_front(webview: *const c_void);
    fn vocorum_page_leaves(webview: *const c_void);
    fn vocorum_page_gone(webview: *const c_void);
  }

  /// # Safety
  /// `webview` is a living WKWebView.
  pub unsafe fn front(webview: *const c_void) {
    vocorum_page_front(webview)
  }

  /// # Safety
  /// `webview` is a living WKWebView.
  pub unsafe fn leaves(webview: *const c_void) {
    vocorum_page_leaves(webview)
  }

  /// # Safety
  /// `webview` is a living WKWebView.
  pub unsafe fn gone(webview: *const c_void) {
    vocorum_page_gone(webview)
  }
}

/// Whether "Lock Vocorum" covers the app (Lock.swift): what stands below the cover he does not see.
#[cfg(target_os = "ios")]
pub mod lock {
  use std::sync::atomic::{AtomicBool, Ordering};
  use std::sync::OnceLock;

  static COVERED: AtomicBool = AtomicBool::new(false);
  static TOLD: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

  pub fn covered() -> bool {
    COVERED.load(Ordering::SeqCst)
  }

  /// `told` runs at each change of `covered`, and once now: the cover may stand already.
  pub fn watch(told: impl Fn() + Send + Sync + 'static) {
    TOLD.get_or_init(|| Box::new(told))();
  }

  #[no_mangle]
  extern "C" fn vocorum_lock_covers(covered: bool) {
    COVERED.store(covered, Ordering::SeqCst);
    if let Some(told) = TOLD.get() {
      told();
    }
  }
}

/// The colour the web view shows before the page draws (the app's ground.rs), as 0xRRGGBB.
static GROUND: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// Read by the Swift side (Keyboard.fallback) when the web view is made.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn vocorum_photos_ground() -> u32 {
  GROUND.load(std::sync::atomic::Ordering::Relaxed)
}

pub fn init<R: Runtime>(ground: [u8; 3]) -> TauriPlugin<R> {
  GROUND.store(u32::from_be_bytes([0, ground[0], ground[1], ground[2]]), std::sync::atomic::Ordering::Relaxed);
  Builder::new("vocorum-photos")
    .setup(|app, api| {
      #[cfg(target_os = "ios")]
      app.manage(Photos(api.register_ios_plugin(init_plugin_vocorum_photos)?));
      let _ = (app, api);
      Ok(())
    })
    .build()
}
