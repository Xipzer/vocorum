// What the app tells the hub about itself: POST /client/ui/report (the hub's src/ui-bundles.ts). The hub
// keeps each device's last reports for its owner and writes them to its log, so a record outlives the app.
//
//   loaded | refused | fell-back                  a UI bundle (bundles.rs)
//   page-lost | page-recovered | gave-up          the page's process ended, and what the app did (page.rs)
//   stood-still                                   the page answered nothing after he pressed or typed (hangs.rs)
//   process-failed                                another process of the web view failed (page.rs, Windows)
//   page-new                                      he came back to another page than the one he left (stay.rs, iOS)
//   memory-warning                                iOS said memory is short (photos.rs, MemoryWarning.swift)
//   crash                                         the app ended in his hands (stay.rs), and what iOS knows of it (Endings.swift)
//   day                                           what the app cost in a day, in iOS's own numbers (Endings.swift)
//   strain                                        where the app stood when iOS found it standing still, writing or working
//                                                 too much (Endings.swift)
//   sent-on                                       what became of a request iOS was given for the time he is away, or why
//                                                 there was none (away.rs, Away.swift)
//   still-picture                                 what a picture over the page took as he left (photos.rs, Leaving.swift)
//   night                                         a page fetched while nobody used the app, and how often iOS woke it
//                                                 for that (night.rs)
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
/// What iOS found of the app comes many at once: one gives way to anything else, and takes no other kind's place.
pub const STRAIN: &str = "strain";

struct Event {
  status: &'static str,
  reason: String,
  at: Instant,
}

#[derive(Default)]
struct Waiting(VecDeque<Event>);

impl Waiting {
  fn add(&mut self, event: Event) {
    if !self.room() {
      if event.status == STRAIN {
        return;
      }
      self.0.pop_front();
    }
    self.0.push_back(event);
  }

  /// Whether there is room for one more, made of the oldest that gives way.
  fn room(&mut self) -> bool {
    if self.0.len() >= WAITING {
      if let Some(at) = self.0.iter().position(|event| event.status == STRAIN) {
        self.0.remove(at);
      }
    }
    self.0.len() < WAITING
  }

  fn next(&mut self) -> Option<Event> {
    self.0.pop_front()
  }

  // One that could not be sent goes back to the front, unless newer ones filled the list meanwhile.
  fn put_back(&mut self, event: Event) {
    if self.0.len() < WAITING || event.status != STRAIN && self.room() {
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

fn body(home: &Home, event: &Event) -> Value {
  json!({
    "status": event.status,
    "reason": event.reason,
    "seq": home.bundles.running(),
    "commit": home.bundles.running_commit(),
    "ago": event.at.elapsed().as_secs(),
  })
}

/// Something that comes often and is worth no wait: it would take the place of what must not be lost.
#[cfg(target_os = "ios")]
pub async fn once(home: &Home, status: &'static str, reason: String) {
  post(home, &body(home, &Event { status, reason, at: Instant::now() })).await;
}

/// Sends what waits, oldest first, and stops at the first one the hub cannot be reached for.
pub async fn flush(home: &Home) {
  let _one = home.reports.sending.lock().await;
  loop {
    let Some(event) = home.reports.waiting.lock().ok().and_then(|mut w| w.next()) else { return };
    if !post(home, &body(home, &event)).await {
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

/// The numbers of a day (Endings.swift), as one line. What iOS did not give is left out: it is not a nought.
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub fn day(numbers: &Value) -> String {
  let word = |key: &str| numbers[key].as_str().unwrap_or("unknown").to_string();
  let whole = |of: &Value, name: &str, key: &str, unit: &str| of[key].as_f64().map(|n| format!("{name} {n:.0}{unit}"));
  let of = |name, key, unit| whole(numbers, name, key, unit);
  let group = |name: &str, parts: [Option<String>; 2]| {
    let parts = parts.into_iter().flatten().collect::<Vec<_>>().join(", ");
    (!parts.is_empty()).then(|| format!("{name}{parts}"))
  };
  let times = |name: &str, key: &str| {
    let of = &numbers[key];
    Some([whole(of, name, "count", "")?, whole(of, "mid", "mid", " ms")?, whole(of, "longest", "longest", " ms")?].join(", "))
  };
  let hitches = |name: &str, key: &str| numbers[key].as_f64().map(|n| format!("{name} {n:.1}"));
  let parts = [
    Some(word("version")),
    Some(format!("{} to {}", word("from"), word("to"))),
    group("", [of("processor", "cpu", " s"), of("gpu", "gpu", " s")]),
    group("", [of("front", "front", " s"), of("background", "background", " s")]),
    group("memory ", [of("peak", "peak", " MB"), of("suspended", "suspended", " MB")]),
    of("written", "written", " MB"),
    group("wifi ", [of("up", "wifiUp", " MB"), of("down", "wifiDown", " MB")]),
    group("mobile ", [of("up", "mobileUp", " MB"), of("down", "mobileDown", " MB")]),
    times("starts", "starts"),
    times("hangs", "hangs"),
    group("hitches ", [hitches("scrolling", "scrolling"), hitches("all", "moving")]).map(|line| line + " ms per s"),
  ];
  parts.into_iter().flatten().collect::<Vec<_>>().join("; ")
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
  fn what_ios_found_many_times_pushes_out_nothing_else() {
    let strain = |n: usize| Event { status: STRAIN, ..event(n) };
    let has = |waiting: &Waiting| waiting.0.iter().map(|e| format!("{} {}", e.status, e.reason)).collect::<Vec<_>>();
    let crash = || Event { status: "crash", ..event(0) };
    // As a start brings them, before the hub is there.
    let mut waiting = Waiting::default();
    waiting.add(crash());
    (1..14).for_each(|n| waiting.add(strain(n)));
    assert_eq!(has(&waiting), ["crash 0", "strain 7", "strain 8", "strain 9", "strain 10", "strain 11", "strain 12", "strain 13"]);
    // The crash was on its way to a hub that is not there, while they came.
    let mut waiting = Waiting::default();
    waiting.add(crash());
    let out = waiting.next().unwrap();
    (1..14).for_each(|n| waiting.add(strain(n)));
    waiting.put_back(out);
    assert_eq!((has(&waiting)[0].as_str(), waiting.0.len()), ("crash 0", WAITING));
    // One of them that was out has no place to come back to, nor has a new one among eight others.
    let mut waiting = Waiting::default();
    (0..WAITING).for_each(|n| waiting.add(event(n)));
    waiting.add(strain(1));
    waiting.put_back(strain(2));
    assert!(waiting.0.len() == WAITING && waiting.0.iter().all(|e| e.status != STRAIN));
  }

  #[test]
  fn a_day_is_one_line_of_the_numbers_ios_gave() {
    let times = json!({ "count": 3, "mid": 400.0, "longest": 899.6 });
    let all = json!({
      "version": "0.2.111", "from": "2026-12-25T00:00:00Z", "to": "2026-12-26T00:00:00Z",
      "cpu": 312.4, "gpu": 88.0, "front": 4021.0, "background": 812.0, "peak": 812.3, "suspended": 120.0,
      "written": 210.0, "wifiUp": 3.2, "wifiDown": 120.0, "mobileUp": 2.0, "mobileDown": 14.0,
      "starts": times, "hangs": times, "scrolling": 1.24, "moving": 0.8,
    });
    let line = day(&all);
    assert_eq!(line, "0.2.111; 2026-12-25T00:00:00Z to 2026-12-26T00:00:00Z; processor 312 s, gpu 88 s; front 4021 s, background 812 s; \
      memory peak 812 MB, suspended 120 MB; written 210 MB; wifi up 3 MB, down 120 MB; mobile up 2 MB, down 14 MB; \
      starts 3, mid 400 ms, longest 900 ms; hangs 3, mid 400 ms, longest 900 ms; hitches scrolling 1.2, all 0.8 ms per s");
    // The hub keeps every sign of it, and 400 of them (src/ui-bundles.ts).
    assert!(line.len() <= 400 && line.chars().all(|c| c.is_ascii_alphanumeric() || " .,:;()-".contains(c)), "{}", line.len());
    // What iOS did not give is not there; it is not a 0.
    let few = json!({ "version": "0.2.111", "from": "a", "to": "b", "gpu": 0.0, "mobileDown": 14.0, "hangs": null, "moving": 0.8 });
    assert_eq!(day(&few), "0.2.111; a to b; gpu 0 s; mobile down 14 MB; hitches all 0.8 ms per s");
  }

  #[test]
  fn a_reason_is_words_and_numbers_the_hub_keeps_whole() {
    let kept = |text: &str| text.chars().all(|c| c.is_ascii_alphanumeric() || " .,:;()-".contains(c)) && text.len() <= 200;
    assert_eq!(memory(812, 140), "footprint 812 MB, available 140 MB");
    assert!(kept(&memory(u64::MAX, u64::MAX)));
  }
}
