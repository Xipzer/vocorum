// Docked chats between two people, on this device (docs: dock-protocol). The page asks through the commands here and
// gets plain text to show, never a key; the cryptography is the crate vocorum-dock's.

#[cfg(target_os = "linux")]
mod away;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod away_apple;
mod codes;
mod desk;
mod keys;
mod own;
mod press;
mod shelf;
mod verify;
#[cfg(test)]
mod drive;
#[cfg(test)]
mod tests;

use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use tauri::{ipc::Channel, AppHandle, Manager, WebviewWindow};

use crate::hub::Hub;
use crate::{State, MAIN};
use desk::Desk;
use keys::{unlock, Unlocked};
use shelf::Shelves;

pub struct Docks {
  shelves: Arc<Shelves>,
  /// One question to him at a time.
  asking: tokio::sync::Mutex<()>,
  /// The last unlock found a store that nothing opens: only then may he start anew.
  gone: std::sync::atomic::AtomicBool,
  page: Mutex<Option<Channel<Value>>>,
  desk: Mutex<Option<Arc<Desk<Hub>>>>,
  /// The hub said that something came.
  mail: tokio::sync::Notify,
  /// When he last did something in them.
  last: Mutex<std::time::Instant>,
}

impl Docks {
  pub fn new(dir: &Path) -> Self {
    let shelves = Arc::new(Shelves::new(dir));
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    crate::vault::tidy(dir, shelves.file());
    Self { shelves, asking: Default::default(), gone: Default::default(), page: Default::default(), desk: Default::default(), mail: Default::default(), last: Mutex::new(std::time::Instant::now()) }
  }

  fn used(&self) {
    *self.last.lock().unwrap_or_else(|e| e.into_inner()) = std::time::Instant::now();
  }

  // He chose that they shut by themselves after some minutes without him. Off unless he did.
  async fn idle(&self) -> bool {
    let Ok(Some(minutes)) = self.shelves.run(|s| desk::note::<u64>(&s.me, "idle")).await else { return false };
    self.last.lock().unwrap_or_else(|e| e.into_inner()).elapsed().as_secs() >= minutes * 60
  }

  fn tell(&self, news: Value) {
    if let Some(page) = self.page.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
      let _ = page.send(news);
    }
  }
}

impl press::Line for Hub {
  async fn call(&self, method: &'static str, path: String, body: Value) -> Result<(u16, Value), String> {
    use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
    let mut headers = HeaderMap::new();
    let bytes = if body.is_null() { Vec::new() } else { body.to_string().into_bytes() };
    if !bytes.is_empty() {
      headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let response = self.send(method, &path, headers, bytes).await.map_err(|e| format!("hub-away: {}", e.message()))?;
    let status = response.status().as_u16();
    let bytes = response.bytes().await.map_err(|_| "hub-away".to_string())?;
    Ok((status, serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
  }

  async fn part(&self, method: &'static str, path: String, part: Vec<u8>) -> Result<(u16, Vec<u8>), String> {
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let response = self.send(method, &path, Default::default(), part).await.map_err(|e| format!("hub-away: {}", e.message()))?;
    let status = response.status().as_u16();
    Ok((status, response.bytes().await.map_err(|_| "hub-away".to_string())?.to_vec()))
  }

  fn has_key(&self) -> bool {
    self.config.approval_tag.is_some()
  }

  async fn sign(&self, challenge: &str, purpose: &str, reason: &str) -> Option<Map<String, Value>> {
    let tag = self.config.approval_tag.clone()?;
    let (message, reason) = (format!("vocorum-app-approve\n{challenge}\n{purpose}\n{}", self.config.key_id), reason.to_owned());
    let mut fields = tokio::task::spawn_blocking(move || crate::approval::sign(&tag, message.as_bytes(), &reason)).await.ok()?.ok()?;
    fields.insert("keyId".into(), self.config.key_id.clone().into());
    Some(fields)
  }
}

/// From the start of the app: hears when this device is left (a Mac's and Windows' screen lock, and Windows' sleep,
/// are heard in lock.rs).
pub fn watch(app: &AppHandle) {
  #[cfg(any(target_os = "linux", target_os = "macos", target_os = "ios"))]
  {
    let (gone, app) = (app.clone(), app.clone());
    let away = Arc::new(move || left(&gone));
    #[cfg(target_os = "linux")]
    {
      let _ = app;
      away::watch(away);
    }
    #[cfg(not(target_os = "linux"))]
    away_apple::watch(away, move || app.state::<Docks>().shelves.is_open());
  }
  #[cfg(windows)]
  let _ = app;
}

const QUIET: std::time::Duration = std::time::Duration::from_secs(60);

// The desk for the hub this app is signed in to.
fn desk(app: &AppHandle) -> Result<Arc<Desk<Hub>>, String> {
  let hub = app.state::<State>().hub().ok_or("hub-away")?;
  let docks = app.state::<Docks>();
  let mut desk = docks.desk.lock().unwrap_or_else(|e| e.into_inner());
  if let Some(desk) = desk.as_ref().filter(|d| Arc::ptr_eq(&d.line, &hub)) {
    return Ok(desk.clone());
  }
  let (name, app) = (hub.config.device_name.clone(), app.clone());
  let made = Arc::new(Desk::new(docks.shelves.clone(), hub, name, Arc::new(move |news| app.state::<Docks>().tell(news))));
  *desk = Some(made.clone());
  Ok(made)
}

/// The hub's word that something came (`DOCK_MAIL`), or its line is there again.
pub fn look(app: &AppHandle) {
  if let Some(docks) = app.try_state::<Docks>() {
    docks.mail.notify_one();
  }
}

// While the chats are open: takes what comes and sends what waits. One loop per opening.
fn attend(app: &AppHandle) {
  let app = app.clone();
  tauri::async_runtime::spawn(async move {
    let docks = app.state::<Docks>();
    let opened = docks.shelves.ticket();
    docks.used();
    // Looks in a row for something that did not move: a device of his that is away is not asked for every second.
    let mut still = 0;
    while docks.shelves.is_open() && docks.shelves.ticket() == opened {
      let mut wait = QUIET;
      if docks.idle().await {
        return shut(&app);
      }
      match desk(&app) {
        Ok(desk) => {
          desk.soon.store(false, std::sync::atomic::Ordering::SeqCst);
          let trouble = desk.sync().await.err();
          if desk.soon.load(std::sync::atomic::Ordering::SeqCst) {
            still = if desk.moved.swap(false, std::sync::atomic::Ordering::SeqCst) { 0 } else { still + 1 };
            wait = QUIET.min(std::time::Duration::from_secs(1 << still.min(6)));
          } else if trouble.is_some() {
            wait = std::time::Duration::from_secs(10);
          }
          docks.tell(json!({ "kind": "line", "trouble": trouble.as_deref().map(codes::told) }));
        }
        Err(_) => return,
      }
      if tokio::time::timeout(wait, docks.mail.notified()).await.is_ok() {
        still = 0;
      }
    }
  });
}

/// Shuts the docked chats at once: the screen locked, the computer goes to sleep, the app ends or leaves its hub.
pub fn shut(app: &AppHandle) {
  shutting(app);
}

fn shutting(app: &AppHandle) -> Option<std::thread::JoinHandle<()>> {
  let docks = app.try_state::<Docks>()?;
  let closing = docks.shelves.shut()?;
  docks.mail.notify_one();
  docks.tell(json!({ "kind": "shut" }));
  Some(closing)
}

/// The same when the device is about to stop: the system goes on only when the file is closed and its key is wiped,
/// or after two seconds, which is what Windows gives.
pub fn left(app: &AppHandle) {
  let Some(closing) = shutting(app) else { return };
  let began = std::time::Instant::now();
  while !closing.is_finished() && began.elapsed().as_secs() < 2 {
    std::thread::sleep(std::time::Duration::from_millis(5));
  }
}

/// Only the app's own page: never a Workspace page or a site in a window of its own.
fn own_page(window: &WebviewWindow) -> Result<(), Value> {
  if window.label() == MAIN { Ok(()) } else { Err(codes::told("not-from-here")) }
}

/// The news of the docked chats, for as long as the page is there: `shut`, `digits`.
#[tauri::command]
pub async fn dock_watch(window: WebviewWindow, docks: tauri::State<'_, Docks>, channel: Channel<Value>) -> Result<(), Value> {
  own_page(&window)?;
  *docks.page.lock().unwrap_or_else(|e| e.into_inner()) = Some(channel);
  Ok(())
}

/// `open`; `store`: whether there is one on this device yet.
#[tauri::command]
pub async fn dock_state(window: WebviewWindow, docks: tauri::State<'_, Docks>) -> Result<Value, Value> {
  own_page(&window)?;
  Ok(json!({ "open": docks.shelves.is_open(), "store": docks.shelves.file().exists() }))
}

/// One question to him, then `open`, `refused` or `gone`.
#[tauri::command]
pub async fn dock_unlock(window: WebviewWindow, app: AppHandle, state: tauri::State<'_, State>, docks: tauri::State<'_, Docks>) -> Result<Unlocked, Value> {
  own_page(&window)?;
  let _one = docks.asking.try_lock().map_err(|_| codes::told("busy"))?;
  let was = docks.shelves.is_open();
  let answer = ask(&app, &state, &docks).await.map_err(|why| codes::told(&why))?;
  if answer == Unlocked::Open && !was {
    attend(&app);
  }
  Ok(answer)
}

/// After `gone` and his word: the store that nothing opens goes, and a new one is made. This device is then new to
/// every dock.
#[tauri::command]
pub async fn dock_start_anew(window: WebviewWindow, app: AppHandle, state: tauri::State<'_, State>, docks: tauri::State<'_, Docks>) -> Result<Unlocked, Value> {
  own_page(&window)?;
  let _one = docks.asking.try_lock().map_err(|_| codes::told("busy"))?;
  if !docks.gone.swap(false, std::sync::atomic::Ordering::SeqCst) {
    return Err(codes::told("busy: they can be opened"));
  }
  docks.shelves.remove().map_err(|why| codes::told(&why))?;
  let answer = ask(&app, &state, &docks).await.map_err(|why| codes::told(&why))?;
  if answer == Unlocked::Open {
    attend(&app);
  }
  Ok(answer)
}

/// Everything else, by name (`Desk::act`).
#[tauri::command]
pub async fn dock_do(window: WebviewWindow, app: AppHandle, what: String, with: Option<Value>) -> Result<Value, Value> {
  own_page(&window)?;
  // Reading along by itself is not him.
  if !matches!(what.as_str(), "list" | "messages") {
    app.state::<Docks>().used();
  }
  desk(&app).map_err(|why| codes::told(&why))?.act(&what, &with.unwrap_or_default()).await.map_err(|why| codes::told(&why))
}

#[tauri::command]
pub async fn dock_shut(window: WebviewWindow, app: AppHandle) -> Result<(), Value> {
  own_page(&window)?;
  shut(&app);
  Ok(())
}

async fn ask(app: &AppHandle, state: &State, docks: &Docks) -> Result<Unlocked, String> {
  #[cfg(any(target_os = "macos", target_os = "ios"))]
  let answer = {
    let _ = (app, state);
    unlock(&docks.shelves, &keys::OnDevice(docks.shelves.file().parent().unwrap_or(Path::new("")).to_owned())).await?
  };
  #[cfg(not(any(target_os = "macos", target_os = "ios")))]
  let answer = {
    let hub = state.hub().ok_or("hub-away")?;
    let show = |digits: press::Digits| docks.tell(press::digits_shown(&digits));
    let desk = desk(app)?;
    let keys = keys::AtHub { line: hub.as_ref(), show: &show };
    tokio::select! {
      answer = unlock(&docks.shelves, &keys) => answer?,
      _ = desk.stop.notified() => {
        show(None);
        Unlocked::Refused
      }
    }
  };
  docks.gone.store(answer == Unlocked::Gone, std::sync::atomic::Ordering::SeqCst);
  Ok(answer)
}
