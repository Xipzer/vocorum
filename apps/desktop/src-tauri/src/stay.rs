//! Why he came back to a new page (iPhone and iPad). iOS ends the page's process, or the whole app, while it is in the
//! background, and until now nothing said how often or after how long. As the app leaves the front it notes the time, what its
//! own process holds, what iOS says is still free, and two counts that stand in for the size of the page, which an app
//! cannot read on iOS: its age and the chats opened in it. When another page draws after that, one report `page-new` with
//! one cause goes to the hub (reports.rs):
//!
//!   ended    the page's process ended (page.rs `lost`)
//!   closed   the app itself started anew: by him or by iOS, which is not told apart
//!   update   the page went to a new interface (`ui_apply`, or another number runs)
//!   other    none of these: the page loaded itself again
//!
//! An app that ended while it was in his hands was not closed by him: a fault, or no memory left (a new version put in its
//! place does not count).
//! That is a report of its own (`crash`), with how long it can have been in front. What iOS knows of it comes beside it (Endings.swift).
//!
//! Numbers and fixed words only. The same page still there after five minutes away or more is a count, sent with the next one.

use serde_json::{json, Value};

const LONG: u64 = 5 * 60;

#[derive(Default, Clone, PartialEq, Debug)]
struct Away {
  at: u64,
  footprint: u64,
  available: u64,
  seq: Option<u64>,
  page_min: u64,
  chats: u64,
  // Only the file knows it: the app has started anew since.
  closed: bool,
  back: Option<u64>,
  ended: Option<u64>,
  update: bool,
}

#[derive(Default)]
struct Inner {
  drawn: Option<u64>,
  chats: u64,
  chat: Option<String>,
  away: Option<Away>,
  // Since when the app is in front, and the same of one that ended so, with its version.
  front: Option<u64>,
  fell: Option<(u64, String)>,
  version: String,
  // The line of a page that drew while the app was still in the background: told when he is back.
  drew: Option<Option<u64>>,
  kept: u64,
}

impl Inner {
  fn from_file(text: &str) -> Inner {
    let v: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let n = |key: &str| v.get(key).and_then(Value::as_u64);
    let away = n("at").map(|at| Away {
      at,
      footprint: n("footprint").unwrap_or(0),
      available: n("available").unwrap_or(0),
      seq: n("seq"),
      page_min: n("page_min").unwrap_or(0),
      chats: n("chats").unwrap_or(0),
      closed: true,
      ..Away::default()
    });
    let version = v.get("app").and_then(Value::as_str).unwrap_or_default();
    Inner { fell: n("front").map(|at| (at, version.into())), away, kept: n("kept").unwrap_or(0), ..Inner::default() }
  }

  /// What the file holds, read at the next start of the app.
  fn file(&self) -> String {
    let mut v = json!({ "kept": self.kept });
    if let Some(a) = &self.away {
      for (key, n) in [("at", Some(a.at)), ("footprint", Some(a.footprint)), ("available", Some(a.available)), ("seq", a.seq), ("page_min", Some(a.page_min)), ("chats", Some(a.chats))] {
        v[key] = json!(n);
      }
    }
    if let Some(front) = self.front {
      v["front"] = json!(front);
      v["app"] = json!(self.version);
    }
    v.to_string()
  }

  fn chat(&mut self, id: &str) {
    if self.chat.as_deref() != Some(id) {
      self.chat = Some(id.to_string());
      self.chats += 1;
    }
  }

  // He came back and it was the same page.
  fn same(&mut self) {
    if let Some(a) = self.away.take_if(|a| a.back.is_some()) {
      self.kept += u64::from(a.back.unwrap_or(a.at).saturating_sub(a.at) >= LONG);
    }
  }

  fn leave(&mut self, now: u64, footprint: u64, available: u64, seq: Option<u64>) {
    // A page that has not drawn yet has nothing to lose.
    let Some(drawn) = self.drawn else { return };
    self.same();
    self.away = Some(Away { at: now, footprint, available, seq, page_min: now.saturating_sub(drawn) / 60, chats: self.chats, ..Away::default() });
    self.drew = None;
  }

  fn back(&mut self, now: u64) -> Option<String> {
    let a = self.away.as_mut()?;
    a.back.get_or_insert(now);
    let seq = self.drew.take()?;
    self.line(now, seq)
  }

  // What happens to a page he has been back at for a while is not about his being away.
  // One that is on its way already, however slowly, is.
  fn settle(&mut self, now: u64) {
    if self.away.as_ref().filter(|a| !a.closed && !a.update && a.ended.is_none()).and_then(|a| a.back).is_some_and(|back| now.saturating_sub(back) > 15) {
      self.same();
    }
  }

  fn ended(&mut self, now: u64) {
    self.settle(now);
    if let Some(a) = self.away.as_mut() {
      a.ended.get_or_insert(now);
    }
  }

  fn update(&mut self, now: u64) {
    self.settle(now);
    if let Some(a) = self.away.as_mut() {
      a.update = true;
    }
  }

  /// A page has drawn: the report's line, if he left another one.
  fn drew(&mut self, now: u64, seq: Option<u64>) -> Option<String> {
    self.settle(now);
    (self.drawn, self.chats, self.chat) = (Some(now), 0, None);
    let a = self.away.as_ref()?;
    // An app that started draws for him; else he may still be away.
    if a.back.is_none() && !a.closed {
      self.drew = Some(seq);
      return None;
    }
    self.line(now, seq)
  }

  /// Told once, at the first moment in front. Another version ended because this one was put in its place.
  fn front(&mut self, now: u64, front: bool, version: &str) -> Option<String> {
    self.front = front.then_some(now);
    self.version = version.into();
    let (since, was) = self.fell.take_if(|_| front)?;
    (was == version).then(|| format!("ended in front; there for {} s at most", now.saturating_sub(since)))
  }

  fn line(&mut self, now: u64, seq: Option<u64>) -> Option<String> {
    let a = self.away.take()?;
    let cause = if a.ended.is_some() {
      "ended"
    } else if a.closed {
      "closed"
    } else if a.update || a.seq != seq {
      "update"
    } else {
      "other"
    };
    let back = a.back.unwrap_or(now);
    let mut line = format!("{cause}; away {} s, {}; page {} min, {} chats", back.saturating_sub(a.at), crate::reports::memory(a.footprint, a.available), a.page_min, a.chats);
    if let Some(ended) = a.ended.filter(|ended| *ended < back) {
      line += &format!("; ended after {} s", ended.saturating_sub(a.at));
    }
    line += &format!("; kept {}", std::mem::take(&mut self.kept));
    Some(line)
  }
}

#[cfg(target_os = "ios")]
pub use ios::*;

#[cfg(target_os = "ios")]
mod ios {
  use super::Inner;
  use crate::homes::Home;
  use std::path::Path;
  use std::sync::Mutex;

  const FILE: &str = "stay.json";

  pub struct Stay(Mutex<Inner>);

  impl Stay {
    pub fn new(dir: &Path) -> Stay {
      Stay(Mutex::new(Inner::from_file(&std::fs::read_to_string(dir.join(FILE)).unwrap_or_default())))
    }
  }

  fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs()
  }

  // `write`: only on the way in and out and when a line was made; never at a chat opened or as the page starts.
  fn with<T>(home: &Home, write: bool, act: impl FnOnce(&mut Inner) -> T) -> Option<T> {
    let mut inner = home.stay.0.lock().ok()?;
    let out = act(&mut inner);
    if write {
      if let Err(error) = std::fs::write(home.dir.join(FILE), inner.file()) {
        eprintln!("[vocorum] the page's stay is not kept: {error}");
      }
    }
    Some(out)
  }

  fn tell(home: &Home, line: Option<String>) {
    let Some(line) = line else { return };
    eprintln!("[vocorum] another page than the one he left: {line}");
    let home = home.clone();
    tauri::async_runtime::spawn(async move {
      with(&home, true, |_| ());
      crate::reports::event(&home, "page-new", line).await
    });
  }

  pub fn chat(home: &Home, id: &str) {
    with(home, false, |s| s.chat(id));
  }

  pub fn leave(home: &Home, footprint: u64, available: u64) {
    let seq = home.bundles.running();
    with(home, true, |s| s.leave(now(), footprint, available, seq));
  }

  pub fn back(home: &Home) {
    let line = with(home, false, |s| s.back(now())).flatten();
    tell(home, line);
  }

  pub fn front(home: &Home, front: bool) {
    let version = home.app.package_info().version.to_string();
    let Some(line) = with(home, true, |s| s.front(now(), front, &version)).flatten() else { return };
    eprintln!("[vocorum] the app before this one {line}");
    let home = home.clone();
    tauri::async_runtime::spawn(async move { crate::reports::event(&home, "crash", line).await });
  }

  pub fn ended(home: &Home) {
    with(home, false, |s| s.ended(now()));
  }

  pub fn update(home: &Home) {
    with(home, false, |s| s.update(now()));
  }

  pub fn drew(home: &Home) {
    let seq = home.bundles.running();
    let line = with(home, false, |s| s.drew(now(), seq)).flatten();
    tell(home, line);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn left() -> Inner {
    let mut s = Inner::default();
    assert_eq!(s.drew(0, Some(7)), None);
    for chat in ["1", "2", "2", "1"] {
      s.chat(chat);
    }
    s.leave(600, 210, 1890, Some(7));
    s
  }

  #[test]
  fn each_cause_once_and_two_in_their_order() {
    let mut s = left();
    s.ended(1440);
    assert_eq!(s.drew(1441, Some(7)), None, "he is still away");
    assert_eq!(s.back(1860).unwrap(), "ended; away 1260 s, footprint 210 MB, available 1890 MB; page 10 min, 3 chats; ended after 840 s; kept 0");
    assert_eq!(s.back(1861), None, "told once");

    // The process is found dead only as he comes back, and an update came with the new page.
    let mut s = left();
    s.back(1860);
    s.ended(1861);
    s.update(1861);
    assert!(s.drew(1863, Some(8)).unwrap().starts_with("ended; away 1260 s,"));

    let mut s = Inner::from_file(&left().file());
    assert!(s.drew(2000, Some(8)).unwrap().starts_with("closed; away 1400 s, footprint 210 MB, available 1890 MB; page 10 min, 3 chats; kept 0"));

    // A slow start is the same start, also when he leaves again before anything drew.
    let mut s = Inner::from_file(&left().file());
    s.back(2000);
    s.leave(2005, 1, 1, None);
    assert!(s.drew(2060, Some(8)).unwrap().starts_with("closed; away 1400 s,"));

    let mut s = left();
    s.back(700);
    assert!(s.drew(702, Some(8)).unwrap().starts_with("update; away 100 s,"));
    let mut s = left();
    s.back(700);
    assert!(s.drew(702, Some(7)).unwrap().starts_with("other; away 100 s,"));
  }

  #[test]
  fn the_same_page_is_a_count_and_what_comes_later_is_not_about_his_being_away() {
    let mut s = left();
    s.back(600 + LONG);
    s.leave(2000, 1, 1, Some(7));
    s.back(2010); // a short look elsewhere: no count
    s.leave(3000, 1, 1, Some(7));
    s.back(3000 + LONG);
    s.ended(3000 + LONG + 60); // the page ended in his hands, a minute after he was back
    assert_eq!(s.drew(3000 + LONG + 62, Some(7)), None);
    s.leave(9000, 1, 1, Some(7));
    // The count outlives the app too.
    let mut s = Inner::from_file(&s.file());
    assert!(s.drew(9001, Some(7)).unwrap().ends_with("0 chats; kept 2"));
  }

  #[test]
  fn an_app_that_ended_in_his_hands_says_so_once() {
    let mut s = Inner::default();
    assert_eq!(s.front(100, true, "1"), None);
    assert_eq!(Inner::from_file(&s.file()).front(150, true, "2"), None, "a new version was put in its place");
    let mut s = Inner::from_file(&s.file());
    assert_eq!(s.drew(149, Some(1)), None, "he had not left a page");
    assert_eq!(s.front(150, true, "1").unwrap(), "ended in front; there for 50 s at most");
    assert_eq!(s.front(151, false, "1"), None);
    // Closed from the switcher, or by iOS while he was away.
    assert_eq!(Inner::from_file(&s.file()).front(900, true, "1"), None);
    // Woken behind his back after such an end: it waits until he is there.
    s.front(1000, true, "1");
    let mut s = Inner::from_file(&s.file());
    assert_eq!(s.front(1500, false, "1"), None);
    assert!(s.front(1600, true, "1").is_some());
  }

  #[test]
  fn an_app_opened_for_the_first_time_says_nothing() {
    for text in ["", "{}", "not json", r#"{"kept":3}"#] {
      assert_eq!(Inner::from_file(text).drew(5, Some(1)), None);
    }
    let mut s = Inner::default();
    s.leave(5, 1, 1, None);
    assert_eq!((s.back(6), s.drew(7, None)), (None, None), "left before a page drew");
  }
}
