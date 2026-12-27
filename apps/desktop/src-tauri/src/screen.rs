//! Whether the screen of this computer is locked, or its display asleep: a window may keep the focus behind it, and its page
//! would go on saying that he reads. Every page is told with the window event "vocorum-screen", and asks for the state with
//! `screen_locked` (feature "screen-lock"). An iPhone and iPad hide the page by themselves.
//!
//! The lock of a Mac and of Windows is heard in lock.rs, which hears it for the app's own lock too. After sleep, and at the
//! start, the system is asked: what it said meanwhile may have reached nobody.

use std::sync::Mutex;

use tauri::{AppHandle, Manager};

#[derive(Default)]
struct Signs {
  locked: bool,
  /// A Mac's display sleeps, or a Linux desktop's screen saver lies over everything.
  dark: bool,
}

impl Signs {
  fn shut(&self) -> bool {
    self.locked || self.dark
  }

  /// True when nobody could read before and now somebody can, or the other way round.
  fn change(&mut self, change: impl FnOnce(&mut Signs)) -> bool {
    let was = self.shut();
    change(self);
    self.shut() != was
  }
}

#[derive(Default)]
pub struct Screen(Mutex<Signs>);

#[tauri::command]
pub fn screen_locked(screen: tauri::State<'_, Screen>) -> bool {
  screen.0.lock().unwrap_or_else(|e| e.into_inner()).shut()
}

/// Whether somebody could read it, as far as is known.
pub fn open(app: &AppHandle) -> bool {
  !app.state::<Screen>().0.lock().unwrap_or_else(|e| e.into_inner()).shut()
}

fn note(app: &AppHandle, change: impl FnOnce(&mut Signs)) {
  let news = app.state::<Screen>().0.lock().unwrap_or_else(|e| e.into_inner()).change(change);
  if open(app) {
    crate::homes::Home::key_may_be_there(app);
  }
  if news {
    for home in crate::homes::shell(app).all() {
      home.eval("window.dispatchEvent(new Event('vocorum-screen'))");
    }
  }
}

pub fn locked(app: &AppHandle, on: bool) {
  note(app, |signs| signs.locked = on);
}

/// Asks the system. One that cannot say leaves what was heard last.
#[cfg(any(target_os = "macos", windows))]
pub fn ask(app: &AppHandle) {
  if let Some(on) = system::locked() {
    locked(app, on);
  }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub use system::watch;

#[cfg(windows)]
mod system {
  use windows::core::PWSTR;
  use windows::Win32::System::RemoteDesktop::*;

  pub fn locked() -> Option<bool> {
    let (mut said, mut length) = (PWSTR::null(), 0);
    unsafe { WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut said, &mut length) }.ok()?;
    let whole = length as usize >= std::mem::size_of::<WTSINFOEXW>();
    let info = whole.then(|| unsafe { said.0.cast::<WTSINFOEXW>().read_unaligned() });
    unsafe { WTSFreeMemory(said.0.cast()) };
    let info = info.filter(|info| info.Level == 1)?;
    lock_of(unsafe { info.Data.WTSInfoExLevel1.SessionFlags } as u32)
  }

  /// (Windows 7 had the two the other way round; the app needs 10 or later.)
  pub fn lock_of(flags: u32) -> Option<bool> {
    match flags {
      WTS_SESSIONSTATE_LOCK => Some(true),
      WTS_SESSIONSTATE_UNLOCK => Some(false),
      _ => None,
    }
  }

  #[cfg(test)]
  mod tests {
    #[test]
    fn a_session_that_does_not_know_is_neither_locked_nor_open() {
      assert_eq!([0, 1, u32::MAX].map(super::lock_of), [Some(true), Some(false), None]);
    }
  }
}

#[cfg(target_os = "macos")]
mod system {
  use std::ptr::NonNull;

  use block2::RcBlock;
  use core_foundation::base::{CFType, TCFType};
  use core_foundation::boolean::CFBoolean;
  use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
  use core_foundation::number::CFNumber;
  use core_foundation::string::CFString;
  use objc2_app_kit::{NSWorkspace, NSWorkspaceScreensDidSleepNotification, NSWorkspaceScreensDidWakeNotification};
  use objc2_foundation::NSNotification;
  use tauri::AppHandle;

  /// The key is not in Apple's papers, as the names of the lock's notices are not (lock.rs). A session that is open has none.
  pub fn locked() -> Option<bool> {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
      fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
    }
    let session = unsafe { CGSessionCopyCurrentDictionary() };
    if session.is_null() {
      return None;
    }
    let session: CFDictionary<CFString, CFType> = unsafe { CFDictionary::wrap_under_create_rule(session) };
    let said = session.find(&CFString::new("CGSSessionScreenIsLocked"));
    Some(said.is_some_and(|on| on.downcast::<CFBoolean>().map_or_else(|| on.downcast::<CFNumber>().and_then(|n| n.to_i32()) == Some(1), bool::from)))
  }

  /// The display goes to sleep and wakes, also where no password is asked for after it.
  pub fn watch(app: &AppHandle) {
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    for (name, dark) in unsafe { [(NSWorkspaceScreensDidSleepNotification, true), (NSWorkspaceScreensDidWakeNotification, false)] } {
      let app = app.clone();
      let heard = RcBlock::new(move |_: NonNull<NSNotification>| {
        super::note(&app, |signs| {
          signs.dark = dark;
          if let (false, Some(on)) = (dark, locked()) {
            signs.locked = on;
          }
        });
      });
      // Kept as long as the app runs.
      std::mem::forget(unsafe { center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &heard) });
    }
  }

  #[cfg(test)]
  mod tests {
    #[test]
    fn the_session_is_read_without_a_fault() {
      // Over ssh there may be none; what it says is the computer's own.
      let _ = super::locked();
    }
  }
}

// logind keeps the lock of a session (GNOME, KDE and others set it); a desktop's screen saver says so on the session's bus.
// Where there is neither (WSL, a bare window manager) nothing is heard and the focus alone counts, as before.
#[cfg(target_os = "linux")]
mod system {
  use tauri::AppHandle;
  use zbus::blocking::{connection::Builder, Connection, MessageIterator};
  use zbus::zvariant::{OwnedObjectPath, OwnedValue};
  use zbus::{message::Type, MatchRule};

  const LOGIND: &str = "org.freedesktop.login1";
  const SESSION: &str = "org.freedesktop.login1.Session";

  pub fn watch(app: &AppHandle) {
    let (lock, saver) = (app.clone(), app.clone());
    let _ = std::thread::Builder::new().name("screen-lock".into()).spawn(move || Builder::system()?.build().and_then(|bus| hint(&bus, |on| super::locked(&lock, on))));
    let _ = std::thread::Builder::new().name("screen-saver".into()).spawn(move || Builder::session()?.build().and_then(|bus| savers(&bus, |on| super::note(&saver, |signs| signs.dark = on))));
  }

  fn property(bus: &Connection, session: &str, name: &str) -> zbus::Result<OwnedValue> {
    bus.call_method(Some(LOGIND), session, Some("org.freedesktop.DBus.Properties"), "Get", &(SESSION, name))?.body().deserialize()
  }

  /// `said` hears at the start whether the session is locked, and again at each word of logind that may have changed it. Its
  /// signals "Lock" and "Unlock" only ask the desktop to do so, so the state is always read; after sleep too.
  fn hint(bus: &Connection, said: impl Fn(bool)) -> zbus::Result<()> {
    let heard = MessageIterator::for_match_rule(MatchRule::builder().msg_type(Type::Signal).sender(LOGIND)?.build(), bus, None)?;
    // "auto": the one this app runs in, or the one on this person's screen. Its signals come from its own name.
    let id = String::try_from(property(bus, "/org/freedesktop/login1/session/auto", "Id")?)?;
    let session: OwnedObjectPath = bus.call_method(Some(LOGIND), "/org/freedesktop/login1", Some("org.freedesktop.login1.Manager"), "GetSession", &id)?.body().deserialize()?;
    let tell = || -> zbus::Result<()> {
      said(bool::try_from(property(bus, session.as_str(), "LockedHint")?)?);
      Ok(())
    };
    tell()?;
    for message in heard {
      let message = message?;
      let head = message.header();
      if head.path().is_some_and(|path| *path == *session) || head.member().is_some_and(|member| member == "PrepareForSleep") {
        // One answer that does not come (a computer just awake) must not end the listening.
        let _ = tell();
      }
    }
    Ok(())
  }

  /// GNOME, KDE, Cinnamon, MATE and Xfce each under a name of their own.
  fn savers(bus: &Connection, said: impl Fn(bool)) -> zbus::Result<()> {
    for message in MessageIterator::for_match_rule(MatchRule::builder().msg_type(Type::Signal).member("ActiveChanged")?.build(), bus, None)? {
      let message = message?;
      if message.header().interface().is_some_and(|interface| interface.as_str().ends_with("ScreenSaver")) {
        if let Ok(on) = message.body().deserialize() {
          said(on);
        }
      }
    }
    Ok(())
  }

  #[cfg(test)]
  mod tests {
    use super::*;
    use crate::screen::tests::Bus;
    use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
    use std::sync::{mpsc, Arc};
    use std::time::Duration;

    struct Manager;
    #[zbus::interface(name = "org.freedesktop.login1.Manager")]
    impl Manager {
      fn get_session(&self, id: &str) -> OwnedObjectPath {
        assert_eq!(id, "c7");
        OwnedObjectPath::try_from("/org/freedesktop/login1/session/c7").unwrap()
      }
    }

    struct Session(Arc<AtomicBool>);
    #[zbus::interface(name = "org.freedesktop.login1.Session")]
    impl Session {
      #[zbus(property)]
      fn id(&self) -> String {
        "c7".into()
      }
      #[zbus(property)]
      fn locked_hint(&self) -> bool {
        self.0.load(SeqCst)
      }
    }

    #[test]
    fn the_session_s_lock_is_read_at_the_start_at_each_change_and_after_sleep() {
      let Some(daemon) = Bus::new() else { return eprintln!("no dbus-daemon here: skipped") };
      let hint_is = Arc::new(AtomicBool::new(true));
      let session = || Session(hint_is.clone());
      let logind = daemon.connect().name(LOGIND).unwrap()
        .serve_at("/org/freedesktop/login1", Manager).unwrap()
        .serve_at("/org/freedesktop/login1/session/auto", session()).unwrap()
        .serve_at("/org/freedesktop/login1/session/c7", session()).unwrap()
        .build().unwrap();
      let (tell, told) = mpsc::channel();
      let bus = daemon.connect().build().unwrap();
      std::thread::spawn(move || hint(&bus, |on| tell.send(on).unwrap()));
      let next = || told.recv_timeout(Duration::from_secs(5));
      // The app starts on a locked screen.
      assert_eq!(next(), Ok(true));
      let changed = |path: &str| {
        let news = std::collections::HashMap::from([("LockedHint", zbus::zvariant::Value::from(hint_is.load(SeqCst)))]);
        logind.emit_signal(None::<&str>, path, "org.freedesktop.DBus.Properties", "PropertiesChanged", &(SESSION, news, Vec::<&str>::new())).unwrap();
      };
      hint_is.store(false, SeqCst);
      changed("/org/freedesktop/login1/session/c7");
      assert_eq!(next(), Ok(false));
      // Somebody else's session on this computer.
      changed("/org/freedesktop/login1/session/c8");
      assert!(told.recv_timeout(Duration::from_millis(300)).is_err());
      // Asked to lock, on a desktop that does not: it stays open.
      logind.emit_signal(None::<&str>, "/org/freedesktop/login1/session/c7", SESSION, "Lock", &()).unwrap();
      assert_eq!(next(), Ok(false));
      // It locked or opened while the computer slept, and nobody said so.
      hint_is.store(true, SeqCst);
      logind.emit_signal(None::<&str>, "/org/freedesktop/login1", "org.freedesktop.login1.Manager", "PrepareForSleep", &false).unwrap();
      assert_eq!(next(), Ok(true));
    }

    #[test]
    fn a_desktop_s_screen_saver_is_heard_as_it_begins_and_ends() {
      let Some(daemon) = Bus::new() else { return eprintln!("no dbus-daemon here: skipped") };
      let (tell, told) = mpsc::channel();
      let (bus, desktop) = (daemon.connect().build().unwrap(), daemon.connect().build().unwrap());
      std::thread::spawn(move || savers(&bus, |on| tell.send(on).unwrap()));
      let say = |interface: &str, on: bool| desktop.emit_signal(None::<&str>, "/ScreenSaver", interface, "ActiveChanged", &on).unwrap();
      let heard = (0..50).any(|_| {
        say("org.freedesktop.ScreenSaver", true);
        told.recv_timeout(Duration::from_millis(100)) == Ok(true)
      });
      assert!(heard);
      while told.recv_timeout(Duration::from_millis(200)).is_ok() {}
      say("org.example.Other", true);
      say("org.gnome.ScreenSaver", false);
      assert_eq!(told.recv_timeout(Duration::from_secs(5)), Ok(false));
    }

    #[test]
    fn without_logind_nothing_is_said() {
      let Some(daemon) = Bus::new() else { return eprintln!("no dbus-daemon here: skipped") };
      assert!(hint(&daemon.connect().build().unwrap(), |_| panic!("nobody said it")).is_err());
    }
  }
}

#[cfg(test)]
pub(crate) mod tests {
  use super::Signs;

  #[test]
  fn it_is_news_only_when_somebody_can_read_again_or_nobody_can_any_more() {
    let mut screen = Signs::default();
    // A Mac: its display goes to sleep, and it locks a while after.
    assert!(screen.change(|s| s.dark = true));
    assert!(!screen.change(|s| s.locked = true));
    // It wakes to the lock.
    assert!(!screen.change(|s| s.dark = false) && screen.shut());
    assert!(screen.change(|s| s.locked = false) && !screen.shut());
    // The same word twice.
    assert!(!screen.change(|s| s.locked = false));
  }

  /// A bus of the test's own: the real one has listeners of the desktop.
  #[cfg(target_os = "linux")]
  pub struct Bus(std::process::Child, String);

  #[cfg(target_os = "linux")]
  impl Bus {
    pub fn new() -> Option<Self> {
      use std::io::BufRead;
      let mut daemon = std::process::Command::new("dbus-daemon").args(["--session", "--nofork", "--print-address"]).stdout(std::process::Stdio::piped()).spawn().ok()?;
      let mut address = String::new();
      std::io::BufReader::new(daemon.stdout.take()?).read_line(&mut address).ok()?;
      Some(Self(daemon, address.trim().into()))
    }

    pub fn connect(&self) -> zbus::blocking::connection::Builder<'_> {
      zbus::blocking::connection::Builder::address(self.1.as_str()).unwrap()
    }
  }

  #[cfg(target_os = "linux")]
  impl Drop for Bus {
    fn drop(&mut self) {
      let _ = self.0.kill();
      let _ = self.0.wait();
    }
  }
}
