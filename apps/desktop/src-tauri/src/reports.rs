// What the app tells the hub about itself: POST /client/ui/report (the hub's src/ui-bundles.ts). The hub
// keeps each device's last reports for its owner and writes them to its log, so a record outlives the app.
//
//   loaded | refused | fell-back                  a UI bundle (bundles.rs)
//   page-lost | page-recovered | gave-up          the page's process ended, and what the app did (page.rs)
//   process-failed                                another process of the web view failed (page.rs, Windows)
//   page-new                                      he came back to another page than the one he left (stay.rs, iOS)
//   memory-warning                                iOS said memory is short (photos.rs, MemoryWarning.swift)
//   crash                                         the app ended in his hands (stay.rs), and what iOS knows of it (Endings.swift)
//   sent-on                                       what became of a request iOS was given for the time he is away, or why
//                                                 there was none (away.rs, Away.swift)
//   update-waits                                  an update nobody asked for has waited a day or more for
//                                                 the key store to give the device key (updates.rs)
//
// A reason is fixed words and numbers, never anything a person wrote: the hub keeps only letters, digits,
// spaces and . , : ; ( ) - of it.
//
// A shell event must not be lost because the hub could not be reached when it happened (a page lost while
// the phone was off the network is exactly the one wanted): it waits here, in memory, a handful at most,
// and goes when the hub next greets the event stream (HELLO, events.rs), with how long ago it happened.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Instant;

use serde_json::{json, Value};

use crate::hub::HubError;
use crate::homes::Home;

// How many events wait for the hub; a newer one takes the oldest one's place.
const WAITING: usize = 8;

struct Event {
  status: &'static str,
  reason: String,
  at: Instant,
}

#[derive(Default)]
struct Waiting(VecDeque<Event>);

impl Waiting {
  fn add(&mut self, event: Event) {
    while self.0.len() >= WAITING {
      self.0.pop_front();
    }
    self.0.push_back(event);
  }

  fn next(&mut self) -> Option<Event> {
    self.0.pop_front()
  }

  // One that could not be sent goes back to the front, unless newer ones filled the list meanwhile.
  fn put_back(&mut self, event: Event) {
    if self.0.len() < WAITING {
      self.0.push_front(event);
    }
  }
}

#[derive(Default)]
pub struct Reports {
  waiting: Mutex<Waiting>,
  // One sender at a time, so the hub gets the events in the order they happened.
  sending: tokio::sync::Mutex<()>,
}

/// False only when the hub could not be reached (or failed): the same report may be sent again. With no
/// hub to tell (not paired, signed out) or an answer that will not change (an older hub does not know
/// the status), there is nothing to wait for.
async fn post(home: &Home, body: &Value) -> bool {
  let Some(hub) = home.signed_in() else { return true };
  let mut headers = reqwest::header::HeaderMap::new();
  headers.insert(reqwest::header::CONTENT_TYPE, reqwest::header::HeaderValue::from_static("application/json"));
  match hub.send(reqwest::Method::POST, "/client/ui/report", headers, body.to_string().into_bytes()).await {
    Ok(response) => !response.status().is_server_error(),
    Err(HubError::Unreachable(_)) => false,
    Err(_) => true,
  }
}

/// A report about a UI bundle (bundles.rs): sent once, now.
pub async fn send(home: &Home, body: Value) {
  post(home, &body).await;
}

/// Something that happened to the shell itself: sent now, or kept for the next HELLO.
pub async fn event(home: &Home, status: &'static str, reason: String) {
  if let Ok(mut waiting) = home.reports.waiting.lock() {
    waiting.add(Event { status, reason, at: Instant::now() });
  }
  flush(home).await;
}

/// Sends what waits, oldest first, and stops at the first one the hub cannot be reached for.
pub async fn flush(home: &Home) {
  let _one = home.reports.sending.lock().await;
  loop {
    let Some(event) = home.reports.waiting.lock().ok().and_then(|mut w| w.next()) else { return };
    let body = json!({
      "status": event.status,
      "reason": event.reason,
      "seq": home.bundles.running(),
      "commit": home.bundles.running_commit(),
      "ago": event.at.elapsed().as_secs(),
    });
    if !post(home, &body).await {
      if let Ok(mut waiting) = home.reports.waiting.lock() {
        waiting.put_back(event);
      }
      return;
    }
  }
}

/// The hub greeted the event stream: what waited for it goes now.
pub fn flush_soon(home: Home) {
  tauri::async_runtime::spawn(async move { flush(&home).await });
}

/// A memory warning's line: megabytes, whole.
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub fn memory(footprint_mb: u64, available_mb: u64) -> String {
  format!("footprint {footprint_mb} MB, available {available_mb} MB")
}

#[cfg(test)]
mod tests {
  use super::*;

  fn event(n: usize) -> Event {
    Event { status: "page-lost", reason: n.to_string(), at: Instant::now() }
  }

  #[test]
  fn a_handful_of_events_wait_for_the_hub_in_order_and_the_newest_are_kept() {
    let mut waiting = Waiting::default();
    for n in 0..3 {
      waiting.add(event(n));
    }
    // The hub cannot be reached: the first goes back to the front, and the order holds.
    let first = waiting.next().unwrap();
    assert_eq!(first.reason, "0");
    waiting.put_back(first);
    assert_eq!(waiting.0.iter().map(|e| e.reason.as_str()).collect::<Vec<_>>(), ["0", "1", "2"]);
    // More than a handful: the oldest go.
    for n in 3..12 {
      waiting.add(event(n));
    }
    assert_eq!(waiting.0.len(), WAITING);
    assert_eq!(waiting.0.front().unwrap().reason, "4");
    assert_eq!(waiting.0.back().unwrap().reason, "11");
    // One that was out while the list filled does not push a newer one away.
    let out = waiting.next().unwrap();
    waiting.add(event(12));
    waiting.put_back(out);
    assert_eq!(waiting.0.len(), WAITING);
    assert_eq!(waiting.0.front().unwrap().reason, "5");
    let mut sent = Vec::new();
    while let Some(e) = waiting.next() {
      sent.push(e.reason);
    }
    assert_eq!(sent, ["5", "6", "7", "8", "9", "10", "11", "12"]);
  }

  #[test]
  fn a_reason_is_words_and_numbers_the_hub_keeps_whole() {
    let kept = |text: &str| text.chars().all(|c| c.is_ascii_alphanumeric() || " .,:;()-".contains(c)) && text.len() <= 200;
    assert_eq!(memory(812, 140), "footprint 812 MB, available 140 MB");
    assert!(kept(&memory(u64::MAX, u64::MAX)));
  }
}
