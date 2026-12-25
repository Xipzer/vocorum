// Whether a socket to the hub still has a hub at its other end. The hub's own pings keep a line alive; this catches one
// that died without a word (sleep, a change of network): after 45 quiet seconds it is given up, so that whoever holds it
// opens it again over whatever path the device has now.

use std::time::{Duration, SystemTime};

use tokio::time::{interval, Interval, MissedTickBehavior};

/// How often the line is looked at, in how many rounds it is pinged, and the last one it may stay quiet: 45 s in all.
const ROUND: Duration = Duration::from_secs(if cfg!(desktop) { 5 } else { 15 });
const PING_ROUNDS: u64 = 15 / ROUND.as_secs();
const LAST_ROUND: u64 = 45 / ROUND.as_secs() - 1;
const AWAKE_ANSWER: Duration = Duration::from_secs(4);

/// How a connection ended on which nothing came any more, not even an answer to our pings.
pub const QUIET: &str = "no traffic for 45 seconds";

/// How long a write may stand still.
const STUCK: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 45 });

/// What is written on a line that died stands still once the system holds no more of it, a call's voice within seconds, and
/// with it whoever waits for both: the line is given up here too.
pub async fn sent<E: std::fmt::Display>(write: impl std::future::Future<Output = Result<(), E>>) -> Result<(), String> {
  tokio::time::timeout(STUCK, write).await.map_err(|_| QUIET)?.map_err(|e| e.to_string())
}

pub struct Pulse<C: Fn() -> SystemTime> {
  looks: Interval,
  quiet: u64,
  looked: SystemTime,
  clock: C,
}

impl Pulse<fn() -> SystemTime> {
  pub fn new() -> Self {
    Pulse::by(SystemTime::now)
  }
}

impl<C: Fn() -> SystemTime> Pulse<C> {
  pub fn by(clock: C) -> Self {
    let mut looks = interval(ROUND);
    looks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    looks.reset();
    Pulse { looks, quiet: 0, looked: clock(), clock }
  }

  /// Something came: `what`.
  pub fn heard<T>(&mut self, what: T) -> T {
    self.quiet = 0;
    what
  }

  /// Returns when the line is to be pinged, and with an error once it is dead.
  pub async fn due(&mut self) -> Result<(), String> {
    loop {
      self.looks.tick().await;
      // The computer slept: a Mac and Linux do not count that time, so a line that died in it would have its 45 s
      // from now. It answers at once, or is dropped.
      let now = (self.clock)();
      let slept = cfg!(desktop) && now.duration_since(self.looked).is_ok_and(|since| since > ROUND + Duration::from_secs(10));
      self.looked = now;
      self.quiet = if slept { LAST_ROUND } else { self.quiet + 1 };
      if self.quiet > LAST_ROUND {
        return Err(QUIET.into());
      }
      if slept {
        self.looks.reset_after(AWAKE_ANSWER);
      }
      if slept || self.quiet % PING_ROUNDS == 0 {
        return Ok(());
      }
    }
  }
}
