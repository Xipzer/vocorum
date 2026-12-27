//! A page moves at the screen's full rate. WebKit holds what a page draws itself (a slide, a panel that follows the
//! mouse) near 60 pictures a second, on a faster screen too. The switch for that is not public: it is found by its name in
//! WebKit's list of features, and a WebKit without it goes on near 60.
//!
//! What came of it stands on the page as `data-full-rate`: "off" where nothing holds it back, else why not. On the iPhone
//! and the iPad FrameRate.swift does the same.

use tauri::{Builder, Wry};

/// Called once, before the first web view is made.
pub fn start(builder: Builder<Wry>) -> Builder<Wry> {
  #[cfg(target_os = "macos")]
  let builder = {
    mac::before_web_views();
    let tell = |page: &tauri::Webview<Wry>, load: &tauri::webview::PageLoadPayload<'_>| {
      if load.event() == tauri::webview::PageLoadEvent::Finished {
        let _ = page.eval(format!("document.documentElement.dataset.fullRate = '{}'", mac::said()));
      }
    };
    builder.plugin(tauri::plugin::Builder::<Wry>::new("full-rate").on_page_load(tell).build())
  };
  builder
}

#[cfg(target_os = "macos")]
mod mac {
  use objc2::rc::Retained;
  use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
  use objc2::{msg_send, sel};
  use objc2_foundation::{NSProcessInfo, NSString};
  use std::sync::{Mutex, OnceLock};

  const NEAR_60: &str = "PreferPageRenderingUpdatesNear60FPSEnabled";

  type Getter = unsafe extern "C-unwind" fn(*mut AnyObject, Sel) -> *mut AnyObject;

  static WEBKITS_OWN: OnceLock<Getter> = OnceLock::new();
  static OUTCOME: Mutex<&str> = Mutex::new("preferences not asked for");

  /// WebKit settles a page's rate as it makes the web view, and does not look at the switch again when it is turned later.
  /// So every configuration hands out its preferences with the switch off: wry and WebKit both ask for them on the way to a
  /// web view. Not a configuration of the app's own given to Tauri (`with_webview_configuration`): with one, wry passes over
  /// `data_store_identifier`, and the pages of two hubs would share a store.
  pub fn before_web_views() {
    let Some(method) = AnyClass::get(c"WKWebViewConfiguration").and_then(|class| class.instance_method(sel!(preferences))) else { return };
    unsafe {
      if WEBKITS_OWN.set(std::mem::transmute::<Imp, Getter>(method.implementation())).is_ok() {
        method.set_implementation(std::mem::transmute::<Getter, Imp>(preferences));
      }
    }
  }

  unsafe extern "C-unwind" fn preferences(configuration: *mut AnyObject, name: Sel) -> *mut AnyObject {
    let preferences = WEBKITS_OWN.get().unwrap()(configuration, name);
    if let Some(preferences) = preferences.as_ref() {
      *OUTCOME.lock().unwrap() = turn_off(preferences);
    }
    preferences
  }

  /// "off", or why not.
  unsafe fn turn_off(preferences: &AnyObject) -> &'static str {
    let class = preferences.class();
    if !msg_send![class, respondsToSelector: sel!(_features)] {
      return "no feature list";
    }
    let knows = |name: Sel| -> bool { msg_send![preferences, respondsToSelector: name] };
    if !knows(sel!(_setEnabled:forFeature:)) || !knows(sel!(_isEnabledForFeature:)) {
      return "no setter";
    }
    let Some(features): Option<Retained<AnyObject>> = msg_send![class, _features] else { return "no feature list" };
    let count: usize = msg_send![&features, count];
    let near_60 = (0..count).find_map(|at| {
      let feature: Retained<AnyObject> = msg_send![&features, objectAtIndex: at];
      if !msg_send![&feature, respondsToSelector: sel!(key)] {
        return None;
      }
      let key: Option<Retained<NSString>> = msg_send![&feature, key];
      (key?.to_string() == NEAR_60).then_some(feature)
    });
    let Some(near_60) = near_60 else { return "no such feature" };
    let on = || -> bool { msg_send![preferences, _isEnabledForFeature: &*near_60] };
    if on() {
      let _: () = msg_send![preferences, _setEnabled: false, forFeature: &*near_60];
    }
    if on() { "still near 60" } else { "off" }
  }

  /// In Low Power Mode WebKit halves the rate whatever the switch says.
  pub fn said() -> String {
    let saves = NSProcessInfo::processInfo().isLowPowerModeEnabled();
    format!("{}{}", OUTCOME.lock().unwrap(), if saves { "; Low Power Mode on" } else { "" })
  }
}
