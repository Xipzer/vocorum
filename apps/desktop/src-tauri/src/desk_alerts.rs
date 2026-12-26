// Alerts on a Linux desktop, said on its bus (org.freedesktop.Notifications). The plugin the other systems use names them
// after the program's file, "vocorum-app", and never says which app of the desktop they belong to, so its icon was missing.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, OnceLock};

use gtk::gio::{self, prelude::*};
use gtk::glib::{Error, Variant, VariantDict, VariantTy};

const NAME: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
/// NotificationClosed: its time on the screen was over. The desktop may still have it in its list.
const EXPIRED: u32 = 1;

#[derive(Clone, Default, Debug, PartialEq)]
pub struct Alert {
  pub title: String,
  pub body: String,
  /// Its chat and its own place there (events.rs, toast_place): a further alert of the same place takes it.
  pub place: (String, String),
  /// The hub, the chat and the message a press opens.
  pub opens: Option<(String, String, Option<String>)>,
  /// A file with the picture of who wrote (alert_picture.rs).
  pub picture: Option<PathBuf>,
}

enum Ask {
  Show(Alert),
  Clear(String),
  Take((String, String)),
}

/// What stands on the desktop, by the desktop's number.
type Shown = Arc<Mutex<HashMap<u32, Alert>>>;

// In the order they came, on a thread of its own: a desktop that is slow to answer holds nothing else up.
static ASKS: OnceLock<Sender<Ask>> = OnceLock::new();

fn ask(what: Ask) {
  if let Some(asks) = ASKS.get() {
    let _ = asks.send(what);
  }
}

pub fn show(alert: Alert) {
  ask(Ask::Show(alert));
}

/// Takes a chat's alerts away.
pub fn clear(group: String) {
  ask(Ask::Clear(group));
}

/// Takes the alert of this place away.
pub fn take(place: (String, String)) {
  ask(Ask::Take(place));
}

/// From the main thread, where `pressed` is called too.
pub fn start(app_name: &str, pressed: impl Fn(Alert) + 'static) {
  let bus = match gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) {
    Ok(bus) => bus,
    Err(error) => return eprintln!("[vocorum] no alerts on this desktop: {error}"),
  };
  let shown = Shown::default();
  let hear = |signal: &str, heard: Box<dyn Fn(&Variant)>| {
    bus.signal_subscribe(Some(NAME), Some(NAME), Some(signal), Some(PATH), None, gio::DBusSignalFlags::NONE, move |_, _, _, _, _, said| heard(said));
  };
  let known = shown.clone();
  hear("ActionInvoked", Box::new(move |said| {
    let alert = said.get::<(u32, String)>().and_then(|(id, _)| known.lock().ok()?.get(&id).cloned());
    if let Some(alert) = alert {
      pressed(alert);
    }
  }));
  let known = shown.clone();
  hear("NotificationClosed", Box::new(move |said| {
    if let (Some((id, why)), Ok(mut known)) = (said.get::<(u32, u32)>(), known.lock()) {
      if why != EXPIRED {
        known.remove(&id);
      }
    }
  }));
  let (asks, asked) = channel();
  let app_name = app_name.to_string();
  std::thread::spawn(move || {
    let call = |method: &str, said: Option<Variant>, back: &str| -> Result<Variant, Error> {
      bus.call_sync(Some(NAME), PATH, NAME, method, said.as_ref(), VariantTy::new(back).ok(), gio::DBusCallFlags::NONE, 10_000, gio::Cancellable::NONE)
    };
    let mut markup = None;
    for what in asked {
      let there = |fits: &dyn Fn(&Alert) -> bool| shown.lock().map(|s| s.iter().filter(|(_, a)| fits(a)).map(|(id, _)| *id).collect::<Vec<u32>>()).unwrap_or_default();
      let close = |fits: &dyn Fn(&Alert) -> bool| {
        for id in there(fits) {
          let _ = call("CloseNotification", Some((id,).to_variant()), "()");
          if let Ok(mut shown) = shown.lock() {
            shown.remove(&id);
          }
        }
      };
      match what {
        Ask::Clear(group) => close(&|a| a.place.0 == group),
        Ask::Take(place) => close(&|a| a.place == place),
        Ask::Show(alert) => {
          let markup = *markup.get_or_insert_with(|| call("GetCapabilities", None, "(as)").ok().and_then(|c| c.get::<(Vec<String>,)>()).is_some_and(|(can,)| can.iter().any(|c| c == "body-markup")));
          let before = there(&|a| a.place == alert.place).into_iter().max().unwrap_or(0);
          match call("Notify", Some(words(&app_name, before, &alert, markup, loose())), "(u)").map(|id| id.get::<(u32,)>()) {
            Ok(Some((id,))) => {
              if let Ok(mut shown) = shown.lock() {
                shown.remove(&before);
                shown.insert(id, alert);
              }
            }
            Ok(None) => {}
            Err(error) => eprintln!("[vocorum] an alert was not shown: {error}"),
          }
        }
      }
    }
  });
  let _ = ASKS.set(asks);
}

/// An AppImage is a file the desktop knows nothing of: neither the app's entry nor its icon by name.
fn loose() -> bool {
  std::env::var_os("APPIMAGE").is_some()
}

fn words(app_name: &str, before: u32, alert: &Alert, markup: bool, loose: bool) -> Variant {
  let hints = VariantDict::new(None);
  hints.insert("desktop-entry", app_name);
  hints.insert("category", "im.received");
  let picture = alert.picture.as_ref().and_then(|file| tauri::image::Image::from_path(file).ok());
  let icon = || tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png")).ok().filter(|_| loose);
  if let Some(image) = picture.or_else(icon) {
    let (width, height) = (image.width() as i32, image.height() as i32);
    hints.insert("image-data", (width, height, width * 4, true, 8i32, 4i32, image.rgba().to_vec()));
  }
  // Only a desktop that reads markup there takes a "<" for one.
  let body = if markup { alert.body.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;") } else { alert.body.clone() };
  (app_name, before, env!("CARGO_PKG_NAME"), alert.title.as_str(), body, vec!["default", "Open"], hints, -1i32).to_variant()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn an_alert_says_which_app_it_is_from_and_what_place_it_takes() {
    let alert = Alert { title: "Sam in #kitchen".into(), body: "1 < 2 & <b>so on</b>".into(), ..Default::default() };
    let said = words("Vocorum", 7, &alert, true, false);
    assert_eq!(said.type_().as_str(), "(susssasa{sv}i)");
    assert_eq!((said.child_value(0).str(), said.child_value(1).get::<u32>()), (Some("Vocorum"), Some(7)));
    assert_eq!(said.child_value(3).str(), Some("Sam in #kitchen"));
    assert_eq!(said.child_value(4).str(), Some("1 &lt; 2 &amp; &lt;b&gt;so on&lt;/b&gt;"));
    let hints = VariantDict::new(Some(&said.child_value(6)));
    assert_eq!(hints.lookup::<String>("desktop-entry").unwrap().as_deref(), Some("Vocorum"));
    assert!(!hints.contains("image-data"));
    assert_eq!(words("Vocorum", 0, &alert, false, false).child_value(4).str(), Some(alert.body.as_str()));
  }

  #[test]
  fn from_an_appimage_the_icon_goes_with_the_alert() {
    let hints = VariantDict::new(Some(&words("Vocorum", 0, &Alert::default(), false, true).child_value(6)));
    let icon = hints.lookup_value("image-data", None).unwrap();
    assert_eq!((icon.type_().as_str(), icon.child_value(6).n_children()), ("(iiibiiay)", 128 * 128 * 4));
  }

  #[test]
  fn the_picture_of_who_wrote_goes_with_the_alert_and_the_icon_without_one() {
    let folder = crate::kept::tests::Folder::new("desk-picture");
    std::fs::create_dir_all(&folder.0).unwrap();
    let file = folder.0.join("a.png");
    image::RgbaImage::from_pixel(2, 2, image::Rgba([1, 2, 3, 128])).save(&file).unwrap();
    let image = |picture: &std::path::Path, loose| {
      let alert = Alert { picture: Some(picture.into()), ..Default::default() };
      VariantDict::new(Some(&words("Vocorum", 0, &alert, false, loose).child_value(6))).lookup_value("image-data", None)
    };
    for loose in [false, true] {
      let said = image(&file, loose).unwrap();
      assert_eq!(said.get::<(i32, i32, i32, bool, i32, i32, Vec<u8>)>(), Some((2, 2, 8, true, 8, 4, [1, 2, 3, 128].repeat(4))));
    }
    // Gone meanwhile.
    let gone = folder.0.join("b.png");
    assert!(image(&gone, false).is_none() && image(&gone, true).is_some());
  }
}
