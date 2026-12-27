// Why the app does not reach the hub, for the page: only what is known. A wrong reason sends him to the wrong computer.
// The client says of a connection that did not come in time only that, also where the hub's computer took it and the hub
// stands still. So while the page asks and gets no answer, one bare connection at a time is tried beside its questions.

use std::net::IpAddr;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use crate::hub::clock_ms;
use crate::line::Heard;
use crate::pairing::in_tailnet;

/// On an answer that the app gives in the hub's place.
pub const WHY: &str = "x-vocorum-why";

/// The hub's computer answers, and nothing listens there.
const REFUSED: &str = "refused";
/// Nothing came back in time.
const SILENT: &str = "silent";
/// The hub is reached over Tailscale, and this device has no way into a tailnet.
const OFF_TAILNET: &str = "off-tailnet";
/// This device has no network.
const OFFLINE: &str = "offline";

/// Nobody is called silent before this. A computer's Tailscale can need some seconds to find the way after a sleep.
pub const IN_TIME: Duration = Duration::from_secs(8);
/// A line that is only slow is not asked for a connection at every question.
const APART: Duration = Duration::from_secs(2);
/// How long what a try told holds, from its beginning: the page asks every 15 s at the least.
const HOLDS: i64 = 30_000;

/// What this device sends from (pairing::paths).
type Paths = [Option<IpAddr>; 4];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Told {
  Refused,
  Silent,
  /// The connection was made, or it failed in a way that says nothing of the hub's computer.
  Nothing,
}

/// One try for a connection, as it began.
#[derive(Clone, Copy)]
pub struct Try {
  began: Instant,
  // The other clock stands still while the device sleeps.
  at: i64,
  paths: Paths,
}

impl Try {
  pub fn new(began: Instant, paths: Paths) -> Try {
    Try { began, at: clock_ms() - began.elapsed().as_millis() as i64, paths }
  }

  fn age(&self) -> i64 {
    (clock_ms() - self.at).abs()
  }
}

/// What the try that began last told. The connections of one hub share it, also those that take the place of others.
#[derive(Default)]
pub struct Tries {
  last: Mutex<Option<(Try, Told)>>,
  knocks: Arc<tokio::sync::Mutex<()>>,
}

impl Tries {
  pub fn told(&self, by: Try, told: Told) {
    let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
    if last.is_none_or(|(before, _)| before.began <= by.began) {
      *last = Some((by, told));
    }
  }

  /// What was asked at `began` still has no answer. A refusal comes at once, so one of before is over.
  pub fn hangs(&self, began: Instant) {
    let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
    *last = last.filter(|(by, told)| *told != Told::Refused || by.began > began);
  }

  /// It holds until anything comes from the hub, on the network it was tried on.
  pub fn last(&self, heard: &Heard, paths: &Paths) -> Told {
    let last = *self.last.lock().unwrap_or_else(PoisonError::into_inner);
    last.filter(|(by, _)| by.began.elapsed() <= heard.quiet() && by.age() <= HOLDS && by.paths == *paths).map_or(Told::Nothing, |(_, told)| told)
  }

  /// One bare connection to the hub's computer, unless one is being tried already or just told nothing.
  pub fn knock(self: &Arc<Self>, to: std::net::SocketAddr, in_time: Duration) {
    let Ok(alone) = self.knocks.clone().try_lock_owned() else { return };
    let last = *self.last.lock().unwrap_or_else(PoisonError::into_inner);
    if last.is_some_and(|(by, told)| told == Told::Nothing && by.began.elapsed() < APART) {
      return;
    }
    let (tries, by) = (self.clone(), Try::new(Instant::now(), crate::pairing::paths(to)));
    tokio::spawn(async move {
      let told = match tokio::time::timeout(in_time, tokio::net::TcpStream::connect(to)).await {
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::ConnectionRefused => Told::Refused,
        // A device that slept meanwhile did not listen for all that time.
        Err(_) if by.age() < (in_time + Duration::from_secs(1)).as_millis() as i64 => Told::Silent,
        _ => Told::Nothing,
      };
      tries.told(by, told);
      drop(alone);
    });
  }
}

/// Whether the hub's computer turned the connection down.
pub fn refused(error: &reqwest::Error) -> bool {
  let mut source = std::error::Error::source(error);
  while let Some(error) = source {
    if error.downcast_ref::<std::io::Error>().is_some_and(|io| io.kind() == std::io::ErrorKind::ConnectionRefused) {
      return true;
    }
    source = error.source();
  }
  false
}

/// Whether nobody but the hub's computer answers at `hub`. In another house another computer has the same private address.
fn its_own(hub: IpAddr) -> bool {
  match hub {
    IpAddr::V4(ip) => !ip.is_private() && !ip.is_link_local(),
    IpAddr::V6(ip) => in_tailnet(hub) || !ip.is_unique_local() && !ip.is_unicast_link_local(),
  }
}

/// What this device knows by itself, without a try. `tailnet`: it has a way into one.
pub fn here(hub: IpAddr, paths: &Paths, tailnet: bool) -> Option<&'static str> {
  if !crate::events::way_out(paths) {
    return Some(OFFLINE);
  }
  (in_tailnet(hub) && !tailnet).then_some(OFF_TAILNET)
}

/// What is wrong here comes first: without its network or its Tailscale, what a try told is not about the hub.
pub fn why(hub: IpAddr, told: Told, paths: &Paths, tailnet: bool) -> Option<&'static str> {
  if let Some(here) = here(hub, paths, tailnet) {
    return Some(here);
  }
  // With another computer of the tailnet as the way to the internet, nothing tells whether there is a network under it.
  let [to_hub, _, internet @ ..] = paths;
  let on_a_network = [to_hub].into_iter().chain(internet).flatten().any(|ip| !in_tailnet(*ip));
  match told {
    Told::Refused if its_own(hub) => Some(REFUSED),
    Told::Silent if on_a_network => Some(SILENT),
    _ => None,
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const HUB: &str = "100.64.0.5";
  /// Towards the hub, into a tailnet, and to the internet by either kind of address.
  fn paths(of: [&str; 4]) -> Paths {
    of.map(|ip| ip.parse().ok())
  }
  fn ip(of: &str) -> IpAddr {
    of.parse().unwrap()
  }

  #[test]
  fn what_is_wrong_on_this_device_is_said_before_what_a_try_told() {
    let (home, tail) = ("192.0.2.9", "100.64.0.9");
    for told in [Told::Refused, Told::Silent, Told::Nothing] {
      // Tailscale is on and keeps its address, with no network under it.
      assert_eq!(why(ip(HUB), told, &paths([tail, tail, "", ""]), true), Some("offline"));
      assert_eq!(why(ip(HUB), told, &paths(["", "", "", ""]), false), Some("offline"));
      // Tailscale is off, and what stands at that address in the network here is not the hub.
      assert_eq!(why(ip(HUB), told, &paths([home, home, home, ""]), false), Some("off-tailnet"));
      assert_eq!(why(ip("fd7a:115c:a1e0::7"), told, &paths(["", "", home, ""]), false), Some("off-tailnet"));
    }
    let on = paths([tail, tail, home, ""]);
    assert_eq!(why(ip(HUB), Told::Refused, &on, true), Some("refused"));
    assert_eq!(why(ip(HUB), Told::Silent, &on, true), Some("silent"));
    assert_eq!(why(ip(HUB), Told::Nothing, &on, true), None);
  }

  #[test]
  fn a_hub_beside_tailscale_needs_none() {
    let here = paths(["192.0.2.9", "192.0.2.9", "192.0.2.9", ""]);
    assert_eq!(why(ip("198.51.100.7"), Told::Refused, &here, false), Some("refused"));
    assert_eq!(why(ip("198.51.100.7"), Told::Silent, &here, false), Some("silent"));
    // In a network without the internet it is reached all the same.
    assert_eq!(why(ip("10.0.0.2"), Told::Silent, &paths(["10.0.0.9", "", "", ""]), false), Some("silent"));
    // Who turns it down at an address of a home network may be another computer in another home.
    for private in ["10.0.0.7", "fd00::7", "fe80::7"] {
      assert_eq!(why(ip(private), Told::Refused, &here, false), None, "{private}");
    }
  }

  #[test]
  fn behind_an_exit_node_silence_is_not_said() {
    let through = paths(["100.64.0.9", "100.64.0.9", "100.64.0.9", ""]);
    assert_eq!(why(ip(HUB), Told::Silent, &through, true), None);
    assert_eq!(why(ip(HUB), Told::Refused, &through, true), Some("refused"));
  }

  #[test]
  fn the_try_that_began_last_counts_and_only_on_its_network_and_for_a_while() {
    let (tries, heard, here, there) = (Tries::default(), Heard::new(), paths(["192.0.2.9", "", "", ""]), paths(["192.0.2.10", "", "", ""]));
    std::thread::sleep(Duration::from_millis(5));
    let early = Try::new(Instant::now(), here);
    std::thread::sleep(Duration::from_millis(5));
    let late = Try::new(Instant::now(), here);
    tries.told(late, Told::Refused);
    // Its silence was longer than the other's no.
    tries.told(early, Told::Silent);
    assert_eq!(tries.last(&heard, &here), Told::Refused);
    assert_eq!(tries.last(&heard, &there), Told::Nothing);
    // The device slept since.
    tries.told(Try { at: late.at - HOLDS - 1000, ..late }, Told::Refused);
    assert_eq!(tries.last(&heard, &here), Told::Nothing);
    tries.told(late, Told::Refused);
    tries.hangs(early.began);
    assert_eq!(tries.last(&heard, &here), Told::Refused);
    tries.hangs(Instant::now());
    assert_eq!(tries.last(&heard, &here), Told::Nothing);
    tries.told(late, Told::Silent);
    tries.hangs(Instant::now());
    assert_eq!(tries.last(&heard, &here), Told::Silent);
    heard.now();
    assert_eq!(tries.last(&heard, &here), Told::Nothing);
  }
}
