// A hub's alerts that stand in this computer's list. The page asks which there are and says which are over (notify.ts,
// alertsOver: read elsewhere, answered, a call that no longer rings), and only those go: the shell decides nothing. An alert
// he has taken away himself stays named here, and taking it away once more does nothing.
//
// Windows and macOS keep an alert when the app ends, so which ones there are is kept too: ids, none of their words. A Linux
// desktop knows an alert by a number that may be another app's after a new start, so there only this run's are named.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;

const MOST: usize = 200;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Alert {
  /// The hub's own id of it. A chat's alerts share their tag, and a later one may stand in the place of an earlier one.
  pub id: String,
  tag: String,
  channel_id: String,
  message_id: Option<String>,
  kind: String,
  /// Its group and its own place there (events.rs, toast_place).
  pub place: (String, String),
  /// What the system calls it, where that is not its place (macOS).
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub named: Option<String>,
}

impl Alert {
  /// None: about no chat, so nothing the page knows of ends it, or from a hub that gives alerts no id.
  pub fn of(d: &Value, place: (String, String)) -> Option<Alert> {
    let text = |key: &str| d.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()).map(str::to_string);
    Some(Alert { id: text("alert_id")?, tag: text("tag").unwrap_or_default(), channel_id: text("channel_id")?, message_id: text("message_id"), kind: text("kind")?, place, named: None })
  }
}

pub struct Stands {
  file: Option<PathBuf>,
  list: Mutex<Vec<Alert>>,
}

impl Stands {
  pub fn new(dir: &Path) -> Stands {
    Stands::kept(cfg!(not(target_os = "linux")).then(|| dir.join("alerts-there.json")))
  }

  fn kept(file: Option<PathBuf>) -> Stands {
    let list = file.as_ref().and_then(|file| serde_json::from_slice(&std::fs::read(file).ok()?).ok()).unwrap_or_default();
    Stands { file, list: Mutex::new(list) }
  }

  fn list(&self) -> MutexGuard<'_, Vec<Alert>> {
    self.list.lock().unwrap_or_else(PoisonError::into_inner)
  }

  pub fn all(&self) -> Vec<Alert> {
    self.list().clone()
  }

  /// It is shown now, in the place of the one that stood there.
  pub fn add(&self, alert: Alert) {
    self.change(|list| {
      list.retain(|one| one.place != alert.place);
      list.push(alert);
      let over = list.len().saturating_sub(MOST);
      list.drain(..over);
    });
  }

  /// The system calls it this. False: it is over already.
  #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
  pub fn name(&self, id: &str, named: &str) -> bool {
    let mut there = false;
    self.change(|list| {
      if let Some(one) = list.iter_mut().find(|one| one.id == id) {
        one.named = Some(named.into());
        there = true;
      }
    });
    there
  }

  /// All of a chat's went.
  #[cfg_attr(target_os = "macos", allow(dead_code))]
  pub fn cleared(&self, group: &str) {
    self.change(|list| list.retain(|one| one.place.0 != group));
  }

  /// These are over: those of them that still stand.
  pub fn over(&self, ids: &[String]) -> Vec<Alert> {
    let mut gone = Vec::new();
    self.change(|list| {
      let (over, stay) = std::mem::take(list).into_iter().partition(|one| ids.contains(&one.id));
      (gone, *list) = (over, stay);
    });
    gone
  }

  /// This device leaves its hub: the next hub's page has no say over these.
  pub fn forget(&self) {
    self.change(Vec::clear);
  }

  fn change(&self, how: impl FnOnce(&mut Vec<Alert>)) {
    let mut list = self.list();
    let before = list.clone();
    how(&mut list);
    let Some(file) = self.file.as_ref().filter(|_| *list != before) else { return };
    let written = if list.is_empty() {
      std::fs::remove_file(file).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }).map_err(|e| e.to_string())
    } else {
      serde_json::to_vec(&*list).map_err(|e| e.to_string()).and_then(|text| crate::secrets::write_private(file, &text).map_err(|e| e.to_string()))
    };
    if let Err(error) = written {
      eprintln!("[vocorum] which alerts stand here was not kept: {error}");
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  fn alert(id: &str, chat: &str, at: &str) -> Alert {
    Alert::of(&json!({ "alert_id": id, "channel_id": chat, "message_id": at, "kind": "mention", "tag": chat }), (chat.into(), at.into())).unwrap()
  }
  fn ids(list: &[Alert]) -> Vec<&str> {
    list.iter().map(|one| one.id.as_str()).collect()
  }

  #[test]
  fn only_what_the_page_names_goes_and_never_what_took_its_place() {
    let stands = Stands::kept(None);
    for one in [alert("a", "1", "10"), alert("b", "1", "11"), alert("c", "2", "10")] {
      stands.add(one);
    }
    // While the page looked at "b", another alert came in its place.
    stands.add(alert("d", "1", "11"));
    assert_eq!(ids(&stands.over(&["a".into(), "b".into(), "never shown".into()])), ["a"]);
    assert_eq!(ids(&stands.all()), ["c", "d"]);
    assert!(stands.over(&["a".into()]).is_empty());
    stands.cleared("1");
    assert_eq!(ids(&stands.all()), ["c"]);
  }

  #[test]
  fn what_no_page_can_judge_is_not_named() {
    let none = |d: Value| Alert::of(&d, Default::default()).is_none();
    assert!(none(json!({ "alert_id": "a", "kind": "security", "channel_id": "", "tag": "terminal:desk" })));
    assert!(none(json!({ "alert_id": "a", "kind": "needs_you", "channel_id": "", "tag": "login:a", "url": "/#/x/usage" })));
    assert!(none(json!({ "kind": "mention", "channel_id": "1" })) && none(json!({ "alert_id": "a", "channel_id": "1" })));
  }

  #[test]
  fn they_are_known_after_a_start_until_this_device_leaves_the_hub() {
    let folder = crate::kept::tests::Folder::new("stands");
    std::fs::create_dir_all(&folder.0).unwrap();
    let file = folder.0.join("alerts-there.json");
    let stands = || Stands::kept(Some(file.clone()));
    stands().add(alert("a", "1", "10"));
    let later = stands();
    later.add(alert("b", "2", "20"));
    assert!(later.name("b", "x-1") && !later.name("z", "x-2"));
    assert_eq!(ids(&stands().all()), ["a", "b"]);
    assert_eq!(stands().over(&["b".into()])[0].named.as_deref(), Some("x-1"));
    stands().forget();
    assert!(folder.names().is_empty());
    std::fs::write(&file, "[{").unwrap();
    assert!(stands().all().is_empty());
  }

  #[test]
  fn no_more_than_two_hundred_are_named_and_the_oldest_goes() {
    let stands = Stands::kept(None);
    for n in 0..=MOST {
      stands.add(alert(&n.to_string(), "1", &n.to_string()));
    }
    let all = stands.all();
    assert_eq!((all.len(), all[0].id.as_str()), (MOST, "1"));
  }
}
