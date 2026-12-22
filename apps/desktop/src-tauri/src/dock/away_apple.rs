// The docked chats shut when a Mac goes to sleep and when an iPhone or iPad locks. (A Mac's own screen lock and
// Windows: lock.rs, which hears those already.)

use std::ptr::NonNull;
use std::sync::Arc;

use block2::RcBlock;
use objc2_foundation::{NSNotification, NSNotificationCenter, NSNotificationName};

pub type Away = Arc<dyn Fn() + Send + Sync>;

// Heard on the thread that says it, before the system goes on. Kept as long as the app runs.
fn hear(center: &NSNotificationCenter, name: &NSNotificationName, then: impl Fn() + 'static) {
  let block = RcBlock::new(move |_: NonNull<NSNotification>| then());
  std::mem::forget(unsafe { center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block) });
}

#[cfg(target_os = "macos")]
pub fn watch(away: Away, _open: impl Fn() -> bool + 'static) {
  use objc2_app_kit::{NSWorkspace, NSWorkspaceWillSleepNotification};
  hear(&NSWorkspace::sharedWorkspace().notificationCenter(), unsafe { NSWorkspaceWillSleepNotification }, move || away());
}

// The system says that the device locked about ten seconds after it did, and only to an app that runs; one it has
// suspended hears it as the first thing when it is woken. So with chats open the app asks to run on for a moment
// (some 30 seconds at most) when he leaves it.
#[cfg(target_os = "ios")]
pub fn watch(away: Away, open: impl Fn() -> bool + 'static) {
  use objc2::MainThreadMarker;
  use objc2_foundation::NSString;
  use objc2_ui_kit::*;
  use std::cell::Cell;
  use std::rc::Rc;

  let staying = Rc::new(Cell::new(unsafe { UIBackgroundTaskInvalid }));
  let done = {
    let staying = staying.clone();
    move || {
      let task = staying.replace(unsafe { UIBackgroundTaskInvalid });
      if let (true, Some(main)) = (task != unsafe { UIBackgroundTaskInvalid }, MainThreadMarker::new()) {
        UIApplication::sharedApplication(main).endBackgroundTask(task);
      }
    }
  };
  let center = NSNotificationCenter::defaultCenter();
  hear(&center, unsafe { UIApplicationDidEnterBackgroundNotification }, {
    let done = done.clone();
    move || {
      let Some(main) = MainThreadMarker::new().filter(|_| open()) else { return };
      done();
      let over = RcBlock::new(done.clone());
      let app = UIApplication::sharedApplication(main);
      staying.set(app.beginBackgroundTaskWithName_expirationHandler(Some(&NSString::from_str("Vocorum docked chats")), Some(&over)));
    }
  });
  hear(&center, unsafe { UIApplicationWillEnterForegroundNotification }, done.clone());
  // Both: whichever an app that was suspended hears first.
  for name in unsafe { [UIApplicationProtectedDataWillBecomeUnavailable, UIApplicationProtectedDataDidBecomeAvailable] } {
    let (away, done) = (away.clone(), done.clone());
    hear(&center, name, move || {
      away();
      done();
    });
  }
}
