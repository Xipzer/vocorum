//! What the app fetches for itself, a new page above all, comes after what he waits for. It is asked for whenever the app
//! reaches its hub, which is just as he comes back to it and his chats load. So it waits until nothing of his has been on its
//! way for a while, goes over a connection of its own that brings little before that is read (`Hub::behind`), and stops
//! between two parts when something of his begins. A line that is never free gets it all the same, slowly, after two minutes.

use std::time::{Duration, Instant};

use crate::homes::Home;
use crate::line::Carried;

/// Nothing of his for this long: his chats have loaded, and what follows on their heels.
const QUIET: Duration = Duration::from_secs(2);
/// It waits no longer than this in all.
const PATIENCE: Duration = Duration::from_secs(120);
/// After that it leaves the line free for so many times as long as the last part took, whatever the line brings.
const SLOWLY: u32 = 3;
/// How soon it is seen that he does not wait any more.
const LOOK: Duration = Duration::from_millis(200);

pub struct GivesWay<'a> {
  idle: Box<dyn Fn() -> Duration + Send + Sync + 'a>,
  hurries: Box<dyn Fn() -> bool + Send + Sync + 'a>,
  quiet: Duration,
  until: Instant,
}

impl<'a> GivesWay<'a> {
  /// `since`: it has waited from then. `hurries`: he waits for this very thing.
  pub fn to(home: &'a Home, since: Instant, hurries: impl Fn() -> bool + Send + Sync + 'a) -> GivesWay<'a> {
    GivesWay::new(move || of_his(home), hurries, QUIET, since + PATIENCE)
  }

  fn new(idle: impl Fn() -> Duration + Send + Sync + 'a, hurries: impl Fn() -> bool + Send + Sync + 'a, quiet: Duration, until: Instant) -> GivesWay<'a> {
    GivesWay { idle: Box::new(idle), hurries: Box::new(hurries), quiet, until }
  }

  /// Until the line is free for the next part; `took`: how long the last one was waited for.
  pub async fn turn(&self, took: Duration) {
    let (began, slow) = (Instant::now(), took * SLOWLY);
    while !(self.hurries)() {
      let idle = (self.idle)();
      if idle >= self.quiet {
        return;
      }
      let left = if Instant::now() >= self.until { slow.saturating_sub(began.elapsed()) } else { self.quiet - idle };
      if left.is_zero() {
        return;
      }
      tokio::time::sleep(left.min(LOOK)).await;
    }
  }

  /// An answer to its last byte, each part in its turn and told to `each`. A packed one does not say how much it is: over `most` bytes it is let go.
  pub async fn whole(&self, mut answer: Carried, most: usize, mut each: impl FnMut(&[u8])) -> Result<bytes::Bytes, String> {
    let (mut bytes, mut took) = (Vec::new(), Duration::ZERO);
    loop {
      self.turn(took).await;
      let asked = Instant::now();
      let Some(part) = answer.chunk().await.map_err(|e| e.to_string())? else { return Ok(bytes.into()) };
      took = asked.elapsed();
      if part.len() > most - bytes.len() {
        return Err(format!("more than {most} bytes"));
      }
      each(&part);
      bytes.extend_from_slice(&part);
    }
  }
}

/// How long nothing of his has been on its way: no answer, nothing he sends, no call.
pub fn of_his(home: &Home) -> Duration {
  if crate::away::on_its_way() || home.voice.busy() {
    return Duration::ZERO;
  }
  home.hub().map_or(Duration::MAX, |hub| hub.line.idle())
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
  use std::sync::Mutex;

  const MS: Duration = Duration::from_millis(1);

  /// When each of ten parts had its turn. Each takes 10 ms to come.
  async fn parts(way: &GivesWay<'_>, after: impl Fn(usize)) -> Vec<Duration> {
    let (began, mut times) = (Instant::now(), Vec::new());
    for n in 0..10 {
      way.turn(if n == 0 { Duration::ZERO } else { 10 * MS }).await;
      times.push(began.elapsed());
      after(n);
    }
    times
  }

  #[tokio::test]
  async fn it_waits_for_what_is_on_its_way_and_stops_for_what_begins() {
    // None: an answer of his is on its way.
    let last = Mutex::new(None::<Instant>);
    let idle = || last.lock().unwrap().map_or(Duration::ZERO, |at| at.elapsed());
    let way = GivesWay::new(idle, || false, 200 * MS, Instant::now() + 60_000 * MS);
    let ends = |after: u32| async move { tokio::time::sleep(after * MS).await };
    let (times, ()) = tokio::join!(
      parts(&way, |n| if n == 4 { *last.lock().unwrap() = None }),
      async {
        ends(300).await;
        *last.lock().unwrap() = Some(Instant::now());
        ends(500).await;
        *last.lock().unwrap() = Some(Instant::now());
      }
    );
    assert!(times[0] >= 490 * MS && times[4] < 780 * MS, "{times:?}");
    assert!(times[5] >= 990 * MS && times[9] - times[5] < 100 * MS, "{times:?}");
  }

  #[tokio::test]
  async fn a_line_that_is_never_free_gets_it_slowly_and_one_he_waits_for_at_once() {
    let (began, pressed) = (Instant::now(), AtomicBool::new(false));
    let way = GivesWay::new(|| Duration::ZERO, || pressed.load(Relaxed), 200 * MS, Instant::now() + 400 * MS);
    let times = parts(&way, |_| ()).await;
    assert!(times[0] >= 400 * MS && times[9] - times[0] >= 270 * MS, "{times:?}");
    assert!(began.elapsed() < Duration::from_secs(5));
    let way = GivesWay::new(|| Duration::ZERO, || pressed.load(Relaxed), 200 * MS, Instant::now() + 60_000 * MS);
    let (times, ()) = tokio::join!(parts(&way, |_| ()), async {
      tokio::time::sleep(100 * MS).await;
      pressed.store(true, Relaxed);
    });
    assert!(times[0] >= 100 * MS && times[9] < 1000 * MS, "{times:?}");
    // Also in the middle of a slow one, after a part that took long to come.
    pressed.store(false, Relaxed);
    let (began, way) = (Instant::now(), GivesWay::new(|| Duration::ZERO, || pressed.load(Relaxed), 200 * MS, Instant::now()));
    tokio::join!(way.turn(20_000 * MS), async {
      tokio::time::sleep(100 * MS).await;
      pressed.store(true, Relaxed);
    });
    assert!(began.elapsed() < 5_000 * MS);
  }
}
