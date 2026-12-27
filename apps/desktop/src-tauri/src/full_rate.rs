//! A page moves at the screen's full rate. WebKit holds what a page draws itself (a slide, a panel that follows the
//! mouse) near 60 pictures a second, on a faster screen too: 60 at 120 Hz, 72 at 144. The switch for that is no documented
//! one: it is found by its name in WebKit's list of features, and a WebKit without it goes on near 60.
//!
//! What came of it stands on the page as `data-full-rate`: "off" where nothing holds it back, else why not. On the iPhone
//! and the iPad FrameRate.swift does the same.

#[cfg(target_os = "linux")]
use linux as webkit;
#[cfg(target_os = "macos")]
use mac as webkit;
use tauri::{Builder, Wry};

/// Called once, before the first web view is made.
pub fn start(builder: Builder<Wry>) -> Builder<Wry> {
  #[cfg(any(target_os = "macos", target_os = "linux"))]
  let builder = {
    let tell = |page: &tauri::Webview<Wry>, load: &tauri::webview::PageLoadPayload<'_>| {
      if load.event() == tauri::webview::PageLoadEvent::Finished {
        let _ = page.eval(format!("document.documentElement.dataset.fullRate = '{}'", webkit::said()));
      }
    };
    // Plugins are set up once GTK is there and before any web view is.
    let plugin = tauri::plugin::Builder::<Wry>::new("full-rate").setup(|_, _| {
      webkit::before_web_views();
      Ok(())
    });
    builder.plugin(plugin.on_page_load(tell).build())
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

#[cfg(target_os = "linux")]
mod linux {
  use gtk::glib::translate::{from_glib_borrow, Borrowed, IntoGlib};
  use gtk::glib::{gobject_ffi, StaticType};
  use std::ffi::{c_char, c_int, c_void, CStr};
  use std::sync::{Mutex, OnceLock};

  const NEAR_60: &CStr = c"PreferPageRenderingUpdatesNear60FPS";

  type Constructed = unsafe extern "C" fn(*mut gobject_ffi::GObject);

  static WEBKITS_OWN: OnceLock<Constructed> = OnceLock::new();
  static OUTCOME: Mutex<&str> = Mutex::new("settings not made");

  /// Here too a page's rate is settled as its web view is made: turned 5 ms later, the switch did nothing any more. A
  /// further hub's page is made from a command's thread, where `with_webview` can come as late. So WebKit's class for a web
  /// view's settings hands out each with the switch off, and with the rest of what the app wants of a page (`linux_media`).
  pub fn before_web_views() {
    unsafe {
      let class = gobject_ffi::g_type_class_ref(webkit2gtk::Settings::static_type().into_glib()).cast::<gobject_ffi::GObjectClass>();
      let Some(own) = (*class).constructed else { return };
      if WEBKITS_OWN.set(own).is_ok() {
        (*class).constructed = Some(constructed);
      }
    }
  }

  unsafe extern "C" fn constructed(settings: *mut gobject_ffi::GObject) {
    WEBKITS_OWN.get().unwrap()(settings);
    *OUTCOME.lock().unwrap() = turn_off(settings.cast());
    let settings: Borrowed<webkit2gtk::Settings> = from_glib_borrow(settings.cast::<webkit2gtk::ffi::WebKitSettings>());
    crate::linux_media(&settings);
  }

  /// "off", or why not. The calls came with WebKitGTK 2.42. They are looked up as the app runs, since an app linked to them
  /// would not start with an older one.
  unsafe fn turn_off(settings: *mut c_void) -> &'static str {
    type Any = *mut c_void;
    macro_rules! call {
      ($name:literal, $type:ty) => {{
        let found = libc::dlsym(libc::RTLD_DEFAULT, $name.as_ptr());
        if found.is_null() {
          return "no feature list";
        }
        std::mem::transmute::<Any, $type>(found)
      }};
    }
    let all = call!(c"webkit_settings_get_all_features", unsafe extern "C" fn() -> Any);
    let length = call!(c"webkit_feature_list_get_length", unsafe extern "C" fn(Any) -> usize);
    let at = call!(c"webkit_feature_list_get", unsafe extern "C" fn(Any, usize) -> Any);
    let let_go = call!(c"webkit_feature_list_unref", unsafe extern "C" fn(Any));
    let name = call!(c"webkit_feature_get_identifier", unsafe extern "C" fn(Any) -> *const c_char);
    let is_on = call!(c"webkit_settings_get_feature_enabled", unsafe extern "C" fn(Any, Any) -> c_int);
    let set = call!(c"webkit_settings_set_feature_enabled", unsafe extern "C" fn(Any, Any, c_int));

    let features = all();
    let outcome = match (0..length(features)).map(|i| at(features, i)).find(|&feature| CStr::from_ptr(name(feature)) == NEAR_60) {
      None => "no such feature",
      Some(near_60) => {
        set(settings, near_60, 0);
        if is_on(settings, near_60) == 0 { "off" } else { "still near 60" }
      }
    };
    let_go(features);
    outcome
  }

  pub fn said() -> &'static str {
    *OUTCOME.lock().unwrap()
  }

  #[cfg(test)]
  mod tests {
    use super::*;
    use gtk::glib::Object;
    use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt};

    #[test]
    fn webkit_makes_a_web_views_settings_with_the_switch_and_the_graphics_card_off() {
      let _before = Object::new::<webkit2gtk::Settings>();
      assert_eq!(said(), "settings not made");
      before_web_views();
      let made = Object::new::<webkit2gtk::Settings>();
      assert_eq!(said(), "off");
      assert_eq!(made.hardware_acceleration_policy(), HardwareAccelerationPolicy::Never);
    }
  }
}
