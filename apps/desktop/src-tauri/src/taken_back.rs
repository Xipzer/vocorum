//! Photos of the phone's library he took back after their upload had begun: the hub is told to let go of them, or each stays
//! open there for a day, and it takes no more than 50 unfinished ones of a device. With the hub out of reach that word gets
//! lost, so it is written down here first and said again whenever the hub greets the app, until the hub has heard it.
//!
//! The same photo sent again after all is the same upload at the hub (parts.rs): from then on nothing here ends it, and a word
//! that is just on its way is waited for before the upload begins.

#![cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]

use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use tokio::sync::watch;

use crate::photos::UploadFailure;

#[derive(Default)]
struct Inner {
  /// By the hub's id of the upload, the key it began under.
  open: BTreeMap<String, String>,
  /// The one the hub is just being told of.
  now: Option<String>,
  runs: bool,
  /// Asked for once more while it ran: the hub may be there by now.
  again: bool,
  /// By the key, which of its tries is the newest.
  tries: HashMap<String, u64>,
}

pub struct TakenBack {
  file: PathBuf,
  inner: Mutex<Inner>,
  turn: watch::Sender<()>,
}

impl TakenBack {
  pub fn new(dir: &Path) -> TakenBack {
    let file = dir.join("taken-back.json");
    let open = std::fs::read(&file).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
    TakenBack { file, inner: Mutex::new(Inner { open, ..Inner::default() }), turn: Default::default() }
  }

  fn inner(&self) -> MutexGuard<'_, Inner> {
    self.inner.lock().unwrap_or_else(|e| e.into_inner())
  }

  fn write(&self, inner: &Inner) {
    let written = if inner.open.is_empty() {
      std::fs::remove_file(&self.file).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }).map_err(|e| e.to_string())
    } else {
      serde_json::to_vec(&inner.open).map_err(|e| e.to_string()).and_then(|text| crate::secrets::write_private(&self.file, &text))
    };
    if let Err(error) = written {
      eprintln!("[vocorum] what he took back is not written down: {error}");
    }
  }

  pub fn add(&self, upload: &str, key: &str) {
    let mut inner = self.inner();
    inner.open.insert(upload.into(), key.into());
    self.write(&inner);
  }

  /// He took back this try of it (`mine`, from `wanted`). It may hear of that late, on a slow line: once a newer one goes up
  /// under the same key, the upload is that one's.
  pub fn ended(&self, upload: &str, key: &str, mine: u64) {
    if self.inner().tries.get(key) == Some(&mine) {
      self.add(upload, key);
    }
  }

  /// This device leaves the hub.
  pub fn empty(&self) {
    let mut inner = self.inner();
    inner.open.clear();
    self.write(&inner);
  }

  /// The upload with this key is to begin, perhaps again. The number of this try of it.
  pub async fn wanted(&self, key: &str) -> u64 {
    let mut turn = self.turn.subscribe();
    loop {
      {
        let mut inner = self.inner();
        let on_its_way = inner.now.as_ref().is_some_and(|now| inner.open.get(now).is_some_and(|of| of == key));
        if !on_its_way {
          let before = inner.open.len();
          inner.open.retain(|_, of| of != key);
          if inner.open.len() < before {
            self.write(&inner);
          }
          let mine = inner.tries.entry(key.into()).or_default();
          *mine += 1;
          return *mine;
        }
      }
      let _ = turn.changed().await;
    }
  }

  /// `tell`: one request to the hub, by the upload's id.
  async fn say<F: Future<Output = Result<serde_json::Value, UploadFailure>>>(&self, tell: impl Fn(String) -> F) {
    {
      let mut inner = self.inner();
      if std::mem::replace(&mut inner.runs, true) {
        inner.again = true;
        return;
      }
    }
    let mut said = HashSet::new();
    loop {
      let next = {
        let mut inner = self.inner();
        if std::mem::take(&mut inner.again) {
          said.clear();
        }
        inner.now = inner.open.keys().find(|id| !said.contains(*id)).cloned();
        inner.runs = inner.now.is_some();
        inner.now.clone()
      };
      let Some(id) = next else { return };
      let answer = tell(id.clone()).await;
      let mut inner = self.inner();
      inner.now = None;
      match answer.map_err(|e| e.status) {
        // One it does not know any more is gone too.
        Ok(_) | Err(Some(404)) => {
          inner.open.remove(&id);
          self.write(&inner);
        }
        // Not reached: the others would not get there either.
        Err(Some(0)) => said.extend(inner.open.keys().cloned()),
        Err(_) => drop(said.insert(id)),
      }
      drop(inner);
      self.turn.send_replace(());
    }
  }
}

/// The hub greeted the app, or he has just taken something back.
#[cfg(any(target_os = "ios", test))]
pub fn say_soon(home: &crate::homes::Home) {
  let home = home.clone();
  tauri::async_runtime::spawn(async move {
    home.taken_back.say(|id| crate::parts::let_go(&home, id)).await;
  });
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::Arc;
  use std::time::Duration;

  fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("vocorum-taken-back-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
  }

  fn failed(status: u16) -> Result<serde_json::Value, UploadFailure> {
    Err(UploadFailure { status: Some(status), message: String::new() })
  }

  /// Which were asked for, where the hub answers each with what `says` gives.
  async fn asked(back: &TakenBack, says: impl Fn(&str) -> Result<serde_json::Value, UploadFailure>) -> Vec<String> {
    let asked = Mutex::new(Vec::new());
    back.say(|id| {
      let said = says(&id);
      asked.lock().unwrap().push(id);
      std::future::ready(said)
    }).await;
    asked.into_inner().unwrap()
  }

  #[tokio::test]
  async fn what_he_took_back_with_the_hub_out_of_reach_the_hub_hears_later_also_after_a_new_start() {
    let dir = folder("later");
    let back = TakenBack::new(&dir);
    for n in 1..=3 {
      back.add(&format!("upload{n}"), &format!("key{n}"));
    }
    // The first is lost, and the others wait with it.
    assert_eq!(asked(&back, |_| failed(0)).await, ["upload1"]);
    let back = TakenBack::new(&dir);
    // One is unknown there by now, one the hub could not do.
    let says = |id: &str| match id {
      "upload1" => failed(404),
      "upload2" => failed(500),
      _ => Ok(serde_json::Value::Null),
    };
    assert_eq!(asked(&back, says).await, ["upload1", "upload2", "upload3"]);
    let back = TakenBack::new(&dir);
    assert_eq!(asked(&back, |_| Ok(serde_json::Value::Null)).await, ["upload2"]);
    assert_eq!(asked(&back, |_| panic!("the hub has heard of all")).await, [""; 0]);
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[tokio::test]
  async fn what_he_sends_again_after_all_is_not_ended() {
    let dir = folder("again");
    let back = TakenBack::new(&dir);
    back.add("upload1", "key1");
    back.add("upload2", "key2");
    back.wanted("key1").await;
    assert_eq!(asked(&TakenBack::new(&dir), |_| failed(0)).await, ["upload2"]);
    // Its word is on the way: the upload begins once the hub has answered that, whatever the answer.
    let (back, free) = (Arc::new(back), Arc::new(tokio::sync::Notify::new()));
    let says = {
      let (back, free) = (back.clone(), free.clone());
      tokio::spawn(async move {
        back.say(|_| async {
          free.notified().await;
          failed(0)
        }).await
      })
    };
    tokio::time::sleep(Duration::from_millis(50)).await;
    let wanted = back.wanted("key2");
    tokio::pin!(wanted);
    assert!(tokio::time::timeout(Duration::from_millis(50), &mut wanted).await.is_err());
    free.notify_one();
    wanted.await;
    says.await.unwrap();
    assert_eq!(asked(&TakenBack::new(&dir), |_| panic!("he wants them all")).await, [""; 0]);
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[tokio::test]
  async fn a_try_that_hears_late_that_he_took_it_back_does_not_end_the_one_after_it() {
    let dir = folder("late");
    let back = TakenBack::new(&dir);
    let (first, second) = (back.wanted("key1").await, back.wanted("key1").await);
    back.ended("upload1", "key1", first);
    assert_eq!(asked(&back, |_| panic!("the second one is on its way")).await, [""; 0]);
    back.ended("upload1", "key1", second);
    assert_eq!(asked(&back, |_| Ok(serde_json::Value::Null)).await, ["upload1"]);
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[tokio::test]
  async fn the_hub_is_back_while_the_last_word_is_still_getting_lost() {
    let dir = folder("back");
    let back = TakenBack::new(&dir);
    back.add("upload1", "key1");
    let tries = std::sync::atomic::AtomicUsize::new(0);
    back.say(|_| async {
      if tries.fetch_add(1, std::sync::atomic::Ordering::SeqCst) > 0 {
        return Ok(serde_json::Value::Null);
      }
      back.say(|_| std::future::ready(failed(0))).await;
      failed(0)
    }).await;
    assert_eq!(tries.load(std::sync::atomic::Ordering::SeqCst), 2);
    // He leaves the hub: nothing of it stays.
    back.add("upload2", "key2");
    back.empty();
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    std::fs::remove_dir_all(dir).unwrap();
  }
}
