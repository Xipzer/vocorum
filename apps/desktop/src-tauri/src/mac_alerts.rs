//! Alerts on a Mac. The app hands them to macOS itself: the library under the notification plugin tells of a press only while
//! it waits for that one alert, and an alert it makes carries nothing. Here each one carries the link it opens (events.rs,
//! press_link), so a press leads to its chat however old it is, also when it is what starts the app.

use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{class, define_class, msg_send, AnyThread, DefinedClass};
use objc2_app_kit::{NSApplicationDidFinishLaunchingNotification, NSApplicationLaunchUserNotificationKey, NSImage};
#[allow(deprecated)]
use objc2_foundation::{NSDictionary, NSNotification, NSNotificationCenter, NSString, NSUserNotification, NSUserNotificationCenter, NSUserNotificationCenterDelegate};
use tauri::{AppHandle, Url};

use crate::homes::{shell, Home};

/// What an alert carries: the key of its link.
const OPENS: &str = "opens";

#[derive(Default)]
pub struct Alert {
  /// Which it is (`name`); none for one that nothing takes away.
  pub name: Option<String>,
  pub title: String,
  pub body: String,
  pub picture: Option<PathBuf>,
  pub opens: Option<String>,
}

/// macOS knows an alert by its hub and the hub's own id of it.
pub fn name(home: &Home, id: &str) -> String {
  format!("{}/{id}", home.id())
}

/// A program that is no app bundle has none.
#[allow(deprecated)]
fn center() -> Option<Retained<NSUserNotificationCenter>> {
  unsafe { msg_send![class!(NSUserNotificationCenter), defaultUserNotificationCenter] }
}

#[allow(deprecated)]
fn made(alert: &Alert) -> Retained<NSUserNotification> {
  let new = NSUserNotification::new();
  new.setIdentifier(alert.name.as_deref().map(NSString::from_str).as_deref());
  new.setTitle(Some(&NSString::from_str(&alert.title)));
  new.setInformativeText(Some(&NSString::from_str(&alert.body)));
  new.setHasActionButton(false);
  if let Some(link) = &alert.opens {
    let link: Retained<AnyObject> = NSString::from_str(link).into();
    unsafe { new.setUserInfo(Some(&NSDictionary::from_retained_objects(&[&*NSString::from_str(OPENS)], &[link]))) };
  }
  let picture = alert.picture.as_ref().and_then(|file| NSImage::initWithContentsOfFile(NSImage::alloc(), &NSString::from_str(file.to_str()?)));
  if let Some(picture) = picture {
    let _: () = unsafe { msg_send![&new, setContentImage: &*picture] };
  }
  new
}

#[allow(deprecated)]
fn link_in(alert: &NSUserNotification) -> Option<String> {
  let link = alert.userInfo()?.objectForKey(&NSString::from_str(OPENS))?;
  Some(link.downcast_ref::<NSString>()?.to_string())
}

pub fn show(app: &AppHandle, alert: Alert) {
  let _ = app.run_on_main_thread(move || match center() {
    #[allow(deprecated)]
    Some(center) => center.deliverNotification(&made(&alert)),
    None => eprintln!("[vocorum] an alert was not shown: this program is no app to macOS"),
  });
}

#[allow(deprecated)]
pub fn take(app: &AppHandle, name: String) {
  let _ = app.run_on_main_thread(move || {
    let Some(center) = center() else { return };
    for one in center.deliveredNotifications().iter().filter(|one| one.identifier().is_some_and(|at| at.to_string() == name)) {
      center.removeDeliveredNotification(&one);
    }
  });
}

struct Hears {
  pressed: Box<dyn Fn(Option<String>) + Send + Sync>,
  /// Whether the one of this name was over before macOS had it.
  over: Box<dyn Fn(&str) -> bool + Send + Sync>,
}

define_class!(
  #[unsafe(super(NSObject))]
  #[name = "VocorumAlerts"]
  #[ivars = Hears]
  struct Ear;

  unsafe impl NSObjectProtocol for Ear {}

  #[allow(deprecated)]
  unsafe impl NSUserNotificationCenterDelegate for Ear {
    #[unsafe(method(userNotificationCenter:didDeliverNotification:))]
    fn shown(&self, center: Option<&NSUserNotificationCenter>, alert: &NSUserNotification) {
      if alert.identifier().is_some_and(|name| (self.ivars().over)(&name.to_string())) {
        if let Some(center) = center { center.removeDeliveredNotification(alert) }
      }
    }

    #[unsafe(method(userNotificationCenter:didActivateNotification:))]
    fn pressed(&self, center: Option<&NSUserNotificationCenter>, alert: &NSUserNotification) {
      let link = link_in(alert);
      if let Some(center) = center { center.removeDeliveredNotification(alert) }
      (self.ivars().pressed)(link);
    }
  }
);

impl Ear {
  fn new(hears: Hears) -> Retained<Self> {
    let ear = Self::alloc().set_ivars(hears);
    unsafe { msg_send![super(ear), init] }
  }
}

/// The press that started the app comes with the notice that it has launched, which may be before this app can follow it.
struct Start {
  app: Option<AppHandle>,
  kept: Option<Option<String>>,
}
static START: Mutex<Start> = Mutex::new(Start { app: None, kept: None });

fn start() -> std::sync::MutexGuard<'static, Start> {
  START.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Before the app runs.
pub fn before() {
  #[allow(deprecated)]
  let heard = RcBlock::new(|notice: std::ptr::NonNull<NSNotification>| {
    let alert = unsafe { notice.as_ref() }.userInfo().and_then(|with| with.objectForKey(unsafe { NSApplicationLaunchUserNotificationKey }));
    let Some(link) = alert.as_deref().and_then(|alert| alert.downcast_ref::<NSUserNotification>()).map(link_in) else { return };
    let app = start().app.clone();
    match app {
      Some(app) => follow(&app, link),
      None => start().kept = Some(link),
    }
  });
  // Kept as long as the app runs.
  std::mem::forget(unsafe { NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(Some(NSApplicationDidFinishLaunchingNotification), None, None, &heard) });
}

/// The app can follow a press from here on.
pub fn ready(app: &AppHandle) {
  let (pressed, over) = (app.clone(), app.clone());
  let ear = Ear::new(Hears {
    pressed: Box::new(move |link| follow(&pressed, link)),
    over: Box::new(move |name| name.split_once('/').is_some_and(|(hub, id)| !shell(&over).all().iter().any(|home| home.id() == hub && home.stands.has(id)))),
  });
  if let Some(center) = center() {
    #[allow(deprecated)]
    unsafe { center.setDelegate(Some(ProtocolObject::from_ref(&*ear))) };
  }
  // macOS does not hold it.
  std::mem::forget(ear);
  let kept = {
    let mut start = start();
    start.app = Some(app.clone());
    start.kept.take()
  };
  if let Some(link) = kept {
    follow(app, link);
  }
}

fn follow(app: &AppHandle, link: Option<String>) {
  match link.and_then(|link| Url::parse(&link).ok()) {
    Some(link) => crate::take_link(app, [link]),
    None => crate::show_main(app),
  }
}

#[cfg(test)]
#[allow(deprecated)]
mod tests {
  use std::sync::Arc;

  use super::*;

  fn alert(opens: Option<&str>) -> Retained<NSUserNotification> {
    made(&Alert { name: Some("own/a".into()), title: "Sam".into(), body: "Hello".into(), opens: opens.map(str::to_string), ..Default::default() })
  }

  // None is shown: macOS's part, telling of a press, is done by hand.
  #[test]
  fn a_press_says_what_its_alert_opens_and_one_that_was_over_is_heard_of() {
    let heard = Arc::new(Mutex::new(Vec::new()));
    let (links, names) = (heard.clone(), heard.clone());
    let ear = Ear::new(Hears {
      pressed: Box::new(move |link| links.lock().unwrap().push(link)),
      over: Box::new(move |name| { names.lock().unwrap().push(Some(name.into())); true }),
    });
    let none: Option<&NSUserNotificationCenter> = None;
    for link in [Some("vocorum://open/h/abababababababab/c/1234567890/2234567890"), Some("vocorum://open/x/usage"), None] {
      let _: () = unsafe { msg_send![&*ear, userNotificationCenter: none, didActivateNotification: &*alert(link)] };
    }
    let _: () = unsafe { msg_send![&*ear, userNotificationCenter: none, didDeliverNotification: &*alert(None)] };
    let said = |text: &str| Some(text.to_string());
    assert_eq!(*heard.lock().unwrap(), [said("vocorum://open/h/abababababababab/c/1234567890/2234567890"), said("vocorum://open/x/usage"), None, said("own/a")]);
  }

  #[test]
  fn the_press_that_starts_the_app_is_kept_until_it_can_be_followed() {
    before();
    let tell = |with: Option<&NSDictionary>| unsafe { NSNotificationCenter::defaultCenter().postNotificationName_object_userInfo(NSApplicationDidFinishLaunchingNotification, None, with) };
    tell(None);
    assert!(start().kept.is_none());
    let pressed: Retained<AnyObject> = alert(Some("vocorum://open/c/1234567890")).into();
    let with = NSDictionary::from_retained_objects(&[unsafe { NSApplicationLaunchUserNotificationKey }], &[pressed]);
    tell(Some(unsafe { with.cast_unchecked() }));
    assert_eq!(start().kept.take(), Some(Some("vocorum://open/c/1234567890".to_string())));
  }
}
