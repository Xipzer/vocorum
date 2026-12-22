use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use super::keys::{unlock, AtHub, Keys, Unlocked};
use super::press::{press, Digits, Line, No};
use super::shelf::{Key, OpenError, Shelves, SHUT};

struct Dir(std::path::PathBuf);
impl Dir {
  fn new() -> Self {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!("vocorum-docks-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    std::fs::create_dir_all(&dir).unwrap();
    Self(dir)
  }
  fn shelves(&self) -> Arc<Shelves> {
    Arc::new(Shelves::new(&self.0))
  }
}
impl Drop for Dir {
  fn drop(&mut self) {
    let _ = std::fs::remove_dir_all(&self.0);
  }
}

fn key(n: u8) -> Key {
  Key::new([n; 32])
}

// A hub as dock-routes.ts answers: one key, made once, each step with a press of its own.
#[derive(Default)]
struct Hub {
  approves: bool,
  // What the other device answers, one look after another.
  looks: Mutex<Vec<&'static str>>,
  refuses: bool,
  key: Mutex<Option<String>>,
  pressed: Mutex<Option<String>>,
  calls: Mutex<Vec<String>>,
  while_asked: Mutex<Option<Box<dyn Fn() + Send>>>,
  purpose: Option<&'static str>,
}

impl Line for Hub {
  async fn part(&self, _: &'static str, _: String, _: Vec<u8>) -> Result<(u16, Vec<u8>), String> {
    unreachable!()
  }
  async fn call(&self, method: &'static str, path: String, body: Value) -> Result<(u16, Value), String> {
    self.calls.lock().unwrap().push(format!("{method} {path}"));
    let what = || body["for"].as_str().unwrap_or_default().to_string();
    let used = |want: &str| self.pressed.lock().unwrap().take().is_some_and(|p| p == want) && (body["challengeId"] == "c" || body["asked"] == "a");
    Ok(match (method, path.as_str()) {
      ("GET", "/client/docks/key") => (200, json!({ "made": self.key.lock().unwrap().is_some() })),
      ("POST", "/client/docks/passkey") => {
        *self.pressed.lock().unwrap() = Some(what());
        (200, json!({ "challengeId": "c", "challenge": "x", "purpose": self.purpose.map_or(format!("dock-{}", what()), str::to_owned) }))
      }
      ("POST", "/client/docks/ask") => {
        *self.pressed.lock().unwrap() = Some(what());
        (200, json!({ "id": "a", "digits": "42", "seconds": 60 }))
      }
      ("GET", "/client/docks/ask/a") => (200, json!({ "state": self.looks.lock().unwrap().remove(0) })),
      ("POST", "/client/docks/key") if used("key") => {
        let made = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=".to_string();
        *self.key.lock().unwrap() = Some(made.clone());
        (200, json!({ "key": made }))
      }
      ("POST", "/client/docks/unlock") if used("unlock") => (200, json!({ "key": *self.key.lock().unwrap() })),
      _ => (403, json!({ "error": "Not confirmed for this" })),
    })
  }
  fn has_key(&self) -> bool {
    self.approves
  }
  async fn sign(&self, _: &str, _: &str, _: &str) -> Option<Map<String, Value>> {
    if let Some(then) = self.while_asked.lock().unwrap().as_ref() {
      then();
    }
    (!self.refuses).then(Map::new)
  }
}

const QUIET: &(dyn Fn(Digits) + Send + Sync) = &|_| {};

#[tokio::test]
async fn the_store_stays_shut_until_unlocked_and_shuts_at_once() {
  let dir = Dir::new();
  let shelves = dir.shelves();
  assert_eq!(shelves.run(|s| Ok(s.me.id().to_owned())).await, Err(SHUT.into()));
  shelves.open(key(1), shelves.ticket()).unwrap();
  let id = shelves.run(|s| Ok(s.me.id().to_owned())).await.unwrap();
  // Shut while a job runs and others wait: that one ends, the rest never begin, and the thread lets go of all.
  let (began, begun) = std::sync::mpsc::channel();
  let (go, gone) = std::sync::mpsc::channel::<()>();
  let (one, two) = (shelves.clone(), shelves.clone());
  let running = tokio::spawn(async move { one.run(move |_| Ok((began.send(()).unwrap(), gone.recv().unwrap()))).await });
  tokio::task::spawn_blocking(move || begun.recv().unwrap()).await.unwrap();
  let waiting = tokio::spawn(async move { two.run(|_| Ok(())).await });
  tokio::time::sleep(std::time::Duration::from_millis(50)).await;
  let thread = shelves.shut().unwrap();
  assert!(!shelves.is_open() && !thread.is_finished());
  assert_eq!(shelves.run(|_| Ok(())).await, Err(SHUT.into()));
  go.send(()).unwrap();
  assert!(running.await.unwrap().is_ok());
  assert_eq!(waiting.await.unwrap(), Err(SHUT.into()));
  tokio::task::spawn_blocking(move || thread.join().unwrap()).await.unwrap();
  // The same device again, only with the same key.
  assert_eq!(shelves.open(key(2), shelves.ticket()), Err(OpenError::WrongKey));
  shelves.open(key(1), shelves.ticket()).unwrap();
  assert_eq!(shelves.run(|s| Ok(s.me.id().to_owned())).await.unwrap(), id);
  assert!(shelves.remove().is_err());
}

#[tokio::test]
async fn the_hub_makes_the_key_once_and_opens_with_a_press_each_time() {
  let dir = Dir::new();
  let (shelves, hub) = (dir.shelves(), Hub { approves: true, ..Default::default() });
  let keys = AtHub { line: &hub, show: QUIET };
  assert_eq!(unlock(&shelves, &keys).await, Ok(Unlocked::Open));
  let id = shelves.run(|s| Ok(s.me.id().to_owned())).await.unwrap();
  for _ in 0..2 {
    shelves.shut().unwrap().join().unwrap();
    hub.calls.lock().unwrap().clear();
    assert_eq!(unlock(&shelves, &keys).await, Ok(Unlocked::Open));
    assert_eq!(*hub.calls.lock().unwrap(), ["GET /client/docks/key", "POST /client/docks/passkey", "POST /client/docks/unlock"]);
  }
  assert_eq!(shelves.run(|s| Ok(s.me.id().to_owned())).await.unwrap(), id);
}

#[tokio::test]
async fn a_hub_that_lost_the_key_leaves_the_store_as_it_is() {
  let dir = Dir::new();
  let (shelves, hub) = (dir.shelves(), Hub { approves: true, ..Default::default() });
  let keys = AtHub { line: &hub, show: QUIET };
  unlock(&shelves, &keys).await.unwrap();
  shelves.shut().unwrap().join().unwrap();
  let before = std::fs::read(shelves.file()).unwrap();
  *hub.key.lock().unwrap() = None;
  hub.calls.lock().unwrap().clear();
  assert_eq!(unlock(&shelves, &keys).await, Ok(Unlocked::Gone));
  // He is not asked for nothing, and no key is made.
  assert_eq!(*hub.calls.lock().unwrap(), ["GET /client/docks/key"]);
  // Nor does another key get to replace it.
  *hub.key.lock().unwrap() = Some("CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=".into());
  assert_eq!(unlock(&shelves, &keys).await, Ok(Unlocked::Gone));
  assert_eq!(std::fs::read(shelves.file()).unwrap(), before);
  shelves.remove().unwrap();
  assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 0);
  assert_eq!(unlock(&shelves, &keys).await, Ok(Unlocked::Open));
}

#[tokio::test]
async fn a_screen_that_locks_while_he_is_asked_leaves_the_chats_shut() {
  let dir = Dir::new();
  let (shelves, hub) = (dir.shelves(), Hub { approves: true, ..Default::default() });
  let locks = shelves.clone();
  *hub.while_asked.lock().unwrap() = Some(Box::new(move || drop(locks.shut())));
  let keys = AtHub { line: &hub, show: QUIET };
  assert_eq!(unlock(&shelves, &keys).await, Ok(Unlocked::Refused));
  assert!(!shelves.is_open());
  *hub.while_asked.lock().unwrap() = None;
  assert_eq!(unlock(&shelves, &keys).await, Ok(Unlocked::Open));
}

#[tokio::test]
async fn a_device_without_a_key_asks_another_one_and_shows_two_digits_meanwhile() {
  let hub = Hub { looks: Mutex::new(vec!["waiting", "confirmed"]), ..Default::default() };
  let shown = Mutex::new(Vec::new());
  let show = |d: Digits| shown.lock().unwrap().push(d);
  let fields = press(&hub, json!({ "for": "own" }), "", &show).await.unwrap();
  assert_eq!(Value::Object(fields), json!({ "asked": "a" }));
  assert_eq!(*shown.lock().unwrap(), [Some(("42".to_string(), 60, "own".to_string())), None]);
  // Refused there, or no longer known: no.
  for state in ["refused", "over"] {
    let hub = Hub { looks: Mutex::new(vec![state]), ..Default::default() };
    assert_eq!(press(&hub, json!({ "for": "own" }), "", QUIET).await, Err(No::Refused));
  }
}

#[tokio::test]
async fn a_no_makes_no_key_and_nothing_but_docks_is_signed() {
  let dir = Dir::new();
  let hub = Hub { approves: true, refuses: true, ..Default::default() };
  let keys = AtHub { line: &hub, show: QUIET };
  assert_eq!(unlock(&dir.shelves(), &keys).await, Ok(Unlocked::Refused));
  assert!(!keys.has().await.unwrap() && !dir.shelves().file().exists());
  let hub = Hub { approves: true, purpose: Some("secret:reveal:x"), ..Default::default() };
  assert!(matches!(press(&hub, json!({ "for": "own" }), "", QUIET).await, Err(No::Failed(_))));
}

// A Workspace page or a site in a window of its own must get nothing: each command asks first who calls.
#[test]
fn every_command_answers_the_apps_own_page_only() {
  let source = include_str!("../dock.rs");
  let commands: Vec<&str> = source.split("#[tauri::command]").skip(1).collect();
  assert!(commands.len() >= 6);
  for command in commands {
    let body = command.split_once(" {\n").expect("a body").1;
    assert!(body.starts_with("  own_page(&window)?;\n"), "{}", &command[..80]);
  }
}
