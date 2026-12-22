// On Linux the docked chats shut when the screen locks or the computer goes to sleep. logind says both; a desktop that
// locks by itself says so on the session's bus. (Mac, Windows, iPhone: lock.rs.)

use std::sync::Arc;

use zbus::blocking::{connection::Builder, Connection, MessageIterator};
use zbus::{message::Type, zvariant::OwnedFd, MatchRule};

pub type Away = Arc<dyn Fn() + Send + Sync>;

struct Sign {
  system: bool,
  interface: Option<&'static str>,
  member: &'static str,
  /// The signal carries whether it begins or ends.
  says: bool,
}

const SIGNS: [Sign; 3] = [
  Sign { system: true, interface: Some("org.freedesktop.login1.Manager"), member: "PrepareForSleep", says: true },
  Sign { system: true, interface: Some("org.freedesktop.login1.Session"), member: "Lock", says: false },
  // GNOME, KDE, Cinnamon, MATE and Xfce each under a name of their own.
  Sign { system: false, interface: None, member: "ActiveChanged", says: true },
];

pub fn watch(away: Away) {
  for sign in SIGNS {
    let away = away.clone();
    let _ = std::thread::Builder::new().name("away".into()).spawn(move || {
      let bus = if sign.system { Builder::system() } else { Builder::session() };
      // Without that bus (a bare window manager) there is nothing to hear.
      if let Err(error) = bus.and_then(|b| b.build()).and_then(|bus| follow(&bus, &sign, &away)) {
        eprintln!("[vocorum] {} is not heard: {error}", sign.member);
      }
    });
  }
}

// While this is held, logind lets the computer sleep only once it is given back, or after its own few seconds.
// Without it the chats would shut only when the computer wakes.
fn delay(bus: &Connection) -> Option<OwnedFd> {
  let asked = bus.call_method(Some("org.freedesktop.login1"), "/org/freedesktop/login1", Some("org.freedesktop.login1.Manager"), "Inhibit", &("sleep", "Vocorum", "Docked chats shut first", "delay"));
  asked.and_then(|answer| answer.body().deserialize()).map_err(|error| eprintln!("[vocorum] sleep does not wait for the docked chats: {error}")).ok()
}

fn follow(bus: &Connection, sign: &Sign, away: &Away) -> zbus::Result<()> {
  let mut rule = MatchRule::builder().msg_type(Type::Signal).member(sign.member)?;
  if let Some(interface) = sign.interface {
    rule = rule.interface(interface)?;
  }
  let heard = MessageIterator::for_match_rule(rule.build(), bus, None)?;
  let sleeps = sign.member == "PrepareForSleep";
  let mut held = sleeps.then(|| delay(bus)).flatten();
  for message in heard {
    let message = message?;
    let ours = message.header().interface().is_some_and(|i| sign.interface.is_some() || i.as_str().ends_with("ScreenSaver"));
    let begins = !sign.says || message.body().deserialize::<bool>().unwrap_or(false);
    if ours && begins {
      away();
      drop(held.take());
    } else if ours && sleeps && held.is_none() {
      held = delay(bus);
    }
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::{BufRead, BufReader, Read};
  use std::os::unix::net::UnixStream;
  use std::process::{Command, Stdio};
  use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
  use std::sync::mpsc;
  use std::time::Duration;

  struct Bus(std::process::Child, String);

  impl Bus {
    // One of its own: the real one has listeners of the desktop.
    fn new() -> Option<Self> {
      let mut daemon = Command::new("dbus-daemon").args(["--session", "--nofork", "--print-address"]).stdout(Stdio::piped()).spawn().ok()?;
      let mut address = String::new();
      BufReader::new(daemon.stdout.take()?).read_line(&mut address).ok()?;
      Some(Self(daemon, address.trim().into()))
    }

    fn connect(&self) -> Builder<'_> {
      Builder::address(self.1.as_str()).unwrap()
    }
  }

  impl Drop for Bus {
    fn drop(&mut self) {
      let _ = self.0.kill();
      let _ = self.0.wait();
    }
  }

  struct Logind(std::sync::Mutex<mpsc::Sender<UnixStream>>);

  #[zbus::interface(name = "org.freedesktop.login1.Manager")]
  impl Logind {
    fn inhibit(&self, what: &str, _who: &str, _why: &str, mode: &str) -> OwnedFd {
      assert_eq!((what, mode), ("sleep", "delay"));
      let (ours, theirs) = UnixStream::pair().unwrap();
      ours.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
      self.0.lock().unwrap().send(ours).unwrap();
      std::os::fd::OwnedFd::from(theirs).into()
    }
  }

  #[test]
  fn the_computer_sleeps_only_after_the_chats_are_shut() {
    let Some(daemon) = Bus::new() else { return eprintln!("no dbus-daemon here: skipped") };
    let (hold, holds) = mpsc::channel();
    let logind = daemon.connect().name("org.freedesktop.login1").unwrap().serve_at("/org/freedesktop/login1", Logind(std::sync::Mutex::new(hold))).unwrap().build().unwrap();
    let shut = Arc::new(AtomicBool::new(false));
    let away: Away = Arc::new({
      let shut = shut.clone();
      move || {
        std::thread::sleep(Duration::from_millis(200));
        shut.store(true, SeqCst);
      }
    });
    let listening = daemon.connect().build().unwrap();
    std::thread::spawn(move || follow(&listening, &SIGNS[0], &away));
    let say = |on: bool| logind.emit_signal(None::<&str>, "/org/freedesktop/login1", "org.freedesktop.login1.Manager", "PrepareForSleep", &on).unwrap();
    // Twice: after waking it is held again.
    for _ in 0..2 {
      let mut held = holds.recv_timeout(Duration::from_secs(5)).unwrap();
      shut.store(false, SeqCst);
      say(true);
      assert_eq!(held.read(&mut [0]).unwrap(), 0);
      assert!(shut.load(SeqCst));
      say(false);
    }
  }

  #[test]
  fn a_screen_that_locks_shuts_and_one_that_opens_does_not() {
    let Some(daemon) = Bus::new() else { return eprintln!("no dbus-daemon here: skipped") };
    let connect = || daemon.connect().build().unwrap();
    let (tell, told) = mpsc::channel();
    let tell = std::sync::Mutex::new(tell);
    let away: Away = Arc::new(move || tell.lock().unwrap().send(()).unwrap());
    let (listening, desktop) = (connect(), connect());
    std::thread::spawn(move || follow(&listening, &SIGNS[2], &away));
    let say = |interface: &str, on: bool| desktop.emit_signal(None::<&str>, "/org/gnome/ScreenSaver", interface, "ActiveChanged", &on).unwrap();
    let mut heard = false;
    for _ in 0..50 {
      say("org.gnome.ScreenSaver", true);
      if told.recv_timeout(Duration::from_millis(100)).is_ok() {
        heard = true;
        break;
      }
    }
    assert!(heard);
    while told.recv_timeout(Duration::from_millis(200)).is_ok() {}
    say("org.gnome.ScreenSaver", false);
    say("org.example.Other", true);
    assert!(told.recv_timeout(Duration::from_millis(500)).is_err());
  }
}
