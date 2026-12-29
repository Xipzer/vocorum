//! Photos of the phone's library he took back after their upload had begun: the hub is told to let go of them, or each stays
//! open there for a day, and it takes no more than 50 unfinished ones of a device. With the hub out of reach that word gets
//! lost, so it is written down here first and said again whenever the hub greets the app, until the hub has heard it.
//!
//! The same photo sent again after all is the same upload at the hub (parts.rs): from then on nothing here ends it, and a word
//! that is just on its way is waited for before the upload begins.
//!
//! One photo may go up in many tries, each ended so that the next goes on from what the hub has. Taken back after such an end
//! no try is there any more that knows its upload: that is kept here too (`Try`), by the page's name for the upload.

#![cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]

use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{watch, Notify};

use crate::forms::Forms;
use crate::in_order::{locked, At, Locked};
use crate::photos::UploadFailure;

/// So long an upload that is wanted again waits for the word that ends it. Over a dead line that word would take minutes.
const WORD: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 5000 });

/// The last try of an upload that is not whole.
#[derive(Default)]
struct Try {
  /// The page's, for this try alone.
  token: String,
  /// The hub's id of the upload and the key it began under, as soon as one try has heard it.
  upload: Option<(String, String)>,
  unwanted: bool,
  /// Held from before a try begins at the hub until the hub has said how it calls it. Two at once would cost one its place here,
  /// and a late one would end at the hub what the next one sends.
  begins: Arc<tokio::sync::Mutex<()>>,
}

pub type Begins = tokio::sync::OwnedMutexGuard<()>;

#[derive(Default)]
struct Inner {
  /// By the page's name for the upload.
  tries: HashMap<String, Try>,
  /// By the hub's id of the upload, the key it began under.
  open: BTreeMap<String, String>,
  /// The one the hub is just being told of.
  now: Option<String>,
  runs: bool,
  /// Asked for once more while it ran: the hub may be there by now.
  again: bool,
}

pub struct TakenBack {
  file: PathBuf,
  inner: Mutex<Inner>,
  turn: watch::Sender<()>,
  /// The word on its way is not to be waited for any longer.
  cut: Notify,
  pub forms: Forms,
}

impl TakenBack {
  pub fn new(dir: &Path) -> TakenBack {
    let file = dir.join("taken-back.json");
    let open = std::fs::read(&file).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
    TakenBack { file, inner: Mutex::new(Inner { open, ..Inner::default() }), turn: Default::default(), cut: Notify::new(), forms: Forms::new(dir) }
  }

  fn inner(&self) -> Locked<'_, Inner> {
    locked(At::TakenBack, &self.inner)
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

  /// A new try, of what is wanted then.
  pub fn tries(&self, name: &str, token: &str) {
    let mut inner = self.inner();
    let one = inner.tries.entry(name.into()).or_default();
    (one.token, one.unwanted) = (token.into(), false);
  }

  /// The hub's id of what this try was of, where no newer one has its place.
  pub fn upload_of(&self, token: &str) -> Option<String> {
    self.inner().tries.values().find(|one| one.token == token)?.upload.as_ref().map(|(upload, _)| upload.clone())
  }

  pub async fn begins(&self, name: &str) -> Begins {
    let begins = self.inner().tries.entry(name.into()).or_default().begins.clone();
    begins.lock_owned().await
  }

  /// The hub has said how it calls the upload, or nothing (None). True: he took it back meanwhile, and the hub is to be told.
  pub fn begun(&self, name: &str, named: Option<(String, String)>) -> bool {
    let mut inner = self.inner();
    let Some(one) = inner.tries.get_mut(name) else { return false };
    if named.is_some() {
      one.upload = named;
    }
    one.unwanted && self.open(&mut inner, name)
  }

  pub fn whole(&self, name: &str) {
    self.forms.over(name);
    self.inner().tries.remove(name);
  }

  /// He takes back what this try was of, whether it still runs or has ended. Nothing where a newer try has its place. True: the
  /// hub is to be told.
  pub fn end(&self, token: &str) -> bool {
    let mut inner = self.inner();
    let Some((name, one)) = inner.tries.iter_mut().find(|(_, one)| one.token == token) else { return false };
    one.unwanted = true;
    let (name, begins) = (name.clone(), one.begins.try_lock().is_err());
    if begins {
      // Told now, the hub could begin it anew right after. `begun` follows; written down already, for the app may end before that.
      if let Some((upload, key)) = one.upload.clone() {
        inner.open.insert(upload, key);
        self.write(&inner);
      }
      return false;
    }
    self.open(&mut inner, &name)
  }

  fn open(&self, inner: &mut Inner, name: &str) -> bool {
    self.forms.over(name);
    let Some((upload, key)) = inner.tries.remove(name).and_then(|one| one.upload) else { return false };
    inner.open.insert(upload, key);
    self.write(inner);
    true
  }

  /// This device leaves the hub.
  pub fn empty(&self) {
    let mut inner = self.inner();
    inner.tries.clear();
    inner.open.clear();
    self.write(&inner);
    self.forms.empty();
  }

  /// The upload with this key is to begin again. True: the word that ends it was given up on its way, and may get there still.
  pub async fn wanted(&self, key: &str) -> bool {
    let (mut turn, mut late) = (self.turn.subscribe(), false);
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
          return late;
        }
      }
      if tokio::time::timeout(WORD, turn.changed()).await.is_err() {
        late = true;
        self.cut.notify_waiters();
      }
    }
  }

  /// `tell`: one request to the hub, by the upload's id.
  pub async fn say<F: Future<Output = Result<serde_json::Value, UploadFailure>>>(&self, tell: impl Fn(String) -> F) {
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
      let answer = tokio::select! {
        answer = tell(id.clone()) => answer.map_err(|e| e.status),
        _ = self.cut.notified() => Err(None),
      };
      let mut inner = self.inner();
      inner.now = None;
      match answer {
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
    assert!(!wanted.await);
    says.await.unwrap();
    assert_eq!(asked(&TakenBack::new(&dir), |_| panic!("he wants them all")).await, [""; 0]);
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[tokio::test]
  async fn a_word_that_gets_nowhere_does_not_keep_the_photo_waiting() {
    let dir = folder("nowhere");
    let back = Arc::new(TakenBack::new(&dir));
    back.add("upload1", "key1");
    back.add("upload2", "key2");
    let says = tokio::spawn({
      let back = back.clone();
      async move {
        back.say(|id| async move {
          if id == "upload1" {
            std::future::pending::<()>().await;
          }
          Ok(serde_json::Value::Null)
        }).await
      }
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(tokio::time::timeout(4 * WORD, back.wanted("key1")).await.expect("it waits for the word"));
    // The others are said all the same.
    says.await.unwrap();
    assert_eq!(asked(&TakenBack::new(&dir), |_| panic!("nothing is left to say")).await, [""; 0]);
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[tokio::test]
  async fn a_try_that_hears_late_that_he_took_it_back_does_not_end_the_one_after_it() {
    let dir = folder("late");
    let back = TakenBack::new(&dir);
    back.tries("photo", "first");
    back.tries("photo", "second");
    // The hub has named it for the first one only now.
    assert!(!back.begun("photo", Some(("upload1".into(), "key1".into()))) && !back.end("first"));
    assert_eq!(asked(&back, |_| panic!("the second one is on its way")).await, [""; 0]);
    assert!(back.end("second"));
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
