// Docked chats between two people, on this device (docs: dock-protocol). The page asks through the commands here and
// gets plain text to show, never a key; the cryptography is the crate vocorum-dock's.

mod keys;
mod press;
mod shelf;
#[cfg(test)]
mod tests;

use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use tauri::{ipc::Channel, AppHandle, Manager, WebviewWindow};

use crate::hub::Hub;
use crate::{State, MAIN};
use keys::{unlock, Unlocked};
use shelf::Shelves;

pub struct Docks {
  shelves: Arc<Shelves>,
  /// One question to him at a time.
  asking: tokio::sync::Mutex<()>,
  /// The last unlock found a store that nothing opens: only then may he start anew.
  gone: std::sync::atomic::AtomicBool,
  page: Mutex<Option<Channel<Value>>>,
}

impl Docks {
  pub fn new(dir: &Path) -> Self {
    let shelves = Arc::new(Shelves::new(dir));
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    crate::vault::tidy(dir, shelves.file());
    Self { shelves, asking: Default::default(), gone: Default::default(), page: Default::default() }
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
    let response = self.send(method, &path, headers, bytes).await.map_err(|e| e.message())?;
    let status = response.status().as_u16();
    let bytes = response.bytes().await.map_err(|_| "The hub's answer did not arrive.".to_string())?;
    Ok((status, serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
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

/// Shuts the docked chats at once: the screen locked, the computer goes to sleep, the app ends or leaves its hub.
pub fn shut(app: &AppHandle) {
  let Some(docks) = app.try_state::<Docks>() else { return };
  if docks.shelves.shut().is_some() {
    docks.tell(json!({ "kind": "shut" }));
  }
}

/// Only the app's own page: never a Workspace page or a site in a window of its own.
fn own_page(window: &WebviewWindow) -> Result<(), String> {
  if window.label() == MAIN { Ok(()) } else { Err("Not from here.".into()) }
}

/// The news of the docked chats, for as long as the page is there: `shut`, `digits`.
#[tauri::command]
pub async fn dock_watch(window: WebviewWindow, docks: tauri::State<'_, Docks>, channel: Channel<Value>) -> Result<(), String> {
  own_page(&window)?;
  *docks.page.lock().unwrap_or_else(|e| e.into_inner()) = Some(channel);
  Ok(())
}

/// `open`; `store`: whether there is one on this device yet.
#[tauri::command]
pub async fn dock_state(window: WebviewWindow, docks: tauri::State<'_, Docks>) -> Result<Value, String> {
  own_page(&window)?;
  Ok(json!({ "open": docks.shelves.is_open(), "store": docks.shelves.file().exists() }))
}

/// One question to him, then `open`, `refused` or `gone`.
#[tauri::command]
pub async fn dock_unlock(window: WebviewWindow, state: tauri::State<'_, State>, docks: tauri::State<'_, Docks>) -> Result<Unlocked, String> {
  own_page(&window)?;
  let _one = docks.asking.try_lock().map_err(|_| "This is being asked already.")?;
  ask(&state, &docks).await
}

/// After `gone` and his word: the store that nothing opens goes, and a new one is made. This device is then new to
/// every dock.
#[tauri::command]
pub async fn dock_start_anew(window: WebviewWindow, state: tauri::State<'_, State>, docks: tauri::State<'_, Docks>) -> Result<Unlocked, String> {
  own_page(&window)?;
  let _one = docks.asking.try_lock().map_err(|_| "This is being asked already.")?;
  if !docks.gone.swap(false, std::sync::atomic::Ordering::SeqCst) {
    return Err("Your docked chats can still be opened.".into());
  }
  docks.shelves.remove()?;
  ask(&state, &docks).await
}

#[tauri::command]
pub async fn dock_shut(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
  own_page(&window)?;
  shut(&app);
  Ok(())
}

async fn ask(state: &State, docks: &Docks) -> Result<Unlocked, String> {
  #[cfg(any(target_os = "macos", target_os = "ios"))]
  let answer = {
    let _ = state;
    unlock(&docks.shelves, &keys::OnDevice(docks.shelves.file().parent().unwrap_or(Path::new("")).to_owned())).await?
  };
  #[cfg(not(any(target_os = "macos", target_os = "ios")))]
  let answer = {
    let hub = state.hub().ok_or("Not signed in")?;
    let show = |digits: press::Digits| docks.tell(json!({ "kind": "digits", "digits": digits.as_ref().map(|d| &d.0), "seconds": digits.as_ref().map(|d| d.1) }));
    unlock(&docks.shelves, &keys::AtHub { line: hub.as_ref(), show: &show }).await?
  };
  docks.gone.store(answer == Unlocked::Gone, std::sync::atomic::Ordering::SeqCst);
  Ok(answer)
}
