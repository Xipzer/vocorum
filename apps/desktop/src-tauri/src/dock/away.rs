// On Linux the docked chats shut when the screen locks or the computer goes to sleep. logind says both; a desktop that
// locks by itself says so on the session's bus. (Mac, Windows, iPhone: lock.rs.)

use std::sync::Arc;

use zbus::blocking::{connection::Builder, Connection, MessageIterator};
use zbus::{message::Type, MatchRule};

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

fn follow(bus: &Connection, sign: &Sign, away: &Away) -> zbus::Result<()> {
  let mut rule = MatchRule::builder().msg_type(Type::Signal).member(sign.member)?;
  if let Some(interface) = sign.interface {
    rule = rule.interface(interface)?;
  }
  for message in MessageIterator::for_match_rule(rule.build(), bus, None)? {
    let message = message?;
    let ours = message.header().interface().is_some_and(|i| sign.interface.is_some() || i.as_str().ends_with("ScreenSaver"));
    if ours && (!sign.says || message.body().deserialize::<bool>().unwrap_or(false)) {
      away();
    }
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::{BufRead, BufReader};
  use std::process::{Command, Stdio};
  use std::sync::mpsc;
  use std::time::Duration;

  // On a bus of its own: the real one has listeners of the desktop.
  #[test]
  fn a_screen_that_locks_shuts_and_one_that_opens_does_not() {
    let Ok(mut daemon) = Command::new("dbus-daemon").args(["--session", "--nofork", "--print-address"]).stdout(Stdio::piped()).spawn() else {
      return eprintln!("no dbus-daemon here: skipped");
    };
    let mut address = String::new();
    BufReader::new(daemon.stdout.take().unwrap()).read_line(&mut address).unwrap();
    let connect = || Builder::address(address.trim()).unwrap().build().unwrap();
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
    daemon.kill().unwrap();
    daemon.wait().unwrap();
  }
}
