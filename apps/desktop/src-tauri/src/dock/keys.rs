// Where the key of the docked chats' store comes from: the device itself on a Mac, iPhone and iPad (vault.rs), his
// hub on Windows and Linux (dock-protocol.md 6e).

use std::future::Future;

use serde_json::{json, Value};
use zeroize::Zeroize;

use super::press::{answered, press, Digits, Line, No};
use super::shelf::{Key, OpenError, Shelves};

pub enum Given {
  Key(Key),
  Refused,
  /// There is no such key any more.
  Gone,
}

pub trait Keys: Send + Sync {
  fn has(&self) -> impl Future<Output = Result<bool, String>> + Send;
  /// Only where there is none.
  fn make(&self) -> impl Future<Output = Result<Given, String>> + Send;
  fn open(&self) -> impl Future<Output = Result<Given, String>> + Send;
  fn forget(&self) -> impl Future<Output = ()> + Send;
}

#[derive(Debug, PartialEq, Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Unlocked {
  Open,
  Refused,
  /// The store is there and nothing opens it any more. It stays until he says to start anew.
  Gone,
}

/// Opens the docked chats, or makes their store the first time. A store without its key is never replaced here.
pub async fn unlock(shelves: &std::sync::Arc<Shelves>, keys: &impl Keys) -> Result<Unlocked, String> {
  if shelves.is_open() {
    return Ok(Unlocked::Open);
  }
  let (ticket, there) = (shelves.ticket(), shelves.file().exists());
  let given = match (keys.has().await?, there) {
    (false, true) => Given::Gone,
    (false, false) => keys.make().await?,
    (true, _) => match keys.open().await? {
      // A key that opens nothing and no store: nothing is lost by a new one.
      Given::Gone if !there => {
        keys.forget().await;
        keys.make().await?
      }
      given => given,
    },
  };
  let key = match given {
    Given::Key(key) => key,
    Given::Refused => return Ok(Unlocked::Refused),
    Given::Gone => return Ok(Unlocked::Gone),
  };
  let shelves = shelves.clone();
  match tokio::task::spawn_blocking(move || shelves.open(key, ticket)).await.map_err(|e| e.to_string())? {
    Ok(()) => Ok(Unlocked::Open),
    Err(OpenError::WrongKey) => Ok(Unlocked::Gone),
    // The screen locked while he was asked: he is asked again when he is back.
    Err(OpenError::Shut) => Ok(Unlocked::Refused),
    Err(OpenError::Failed(why)) => Err(why),
  }
}

/// Kept by his hub, given for a press of its own each time.
// An Apple device keeps its own key; its tests use this one too.
#[cfg_attr(target_vendor = "apple", allow(dead_code))]
pub struct AtHub<'a, L: Line> {
  pub line: &'a L,
  pub show: &'a (dyn Fn(Digits) + Send + Sync),
}

#[cfg_attr(target_vendor = "apple", allow(dead_code))]
impl<L: Line> AtHub<'_, L> {
  async fn ask(&self, what: &str, path: &str, reason: &str) -> Result<Given, String> {
    let fields = match press(self.line, json!({ "for": what }), reason, self.show).await {
      Ok(fields) => fields,
      Err(No::Refused) => return Ok(Given::Refused),
      Err(No::Failed(why)) => return Err(why),
    };
    let mut body = match answered(self.line.call("POST", path.into(), Value::Object(fields)).await?) {
      Ok(body) => body,
      Err(No::Failed(why)) => return Err(why),
      Err(No::Refused) => return Ok(Given::Refused),
    };
    let bad = || "Unexpected answer from the hub.".to_string();
    let mut text = match body.get_mut("key").map(Value::take) {
      Some(Value::Null) => return Ok(Given::Gone),
      Some(Value::String(text)) => text,
      _ => return Err(bad()),
    };
    let mut key = Key::default();
    let read = base64::Engine::decode_slice(&base64::engine::general_purpose::STANDARD, &text, key.as_mut_slice());
    text.zeroize();
    if read.is_ok_and(|n| n == 32) { Ok(Given::Key(key)) } else { Err(bad()) }
  }
}

impl<L: Line> Keys for AtHub<'_, L> {
  async fn has(&self) -> Result<bool, String> {
    match answered(self.line.call("GET", "/client/docks/key".into(), Value::Null).await?) {
      Ok(body) => body["made"].as_bool().ok_or_else(|| "Unexpected answer from the hub.".into()),
      Err(No::Failed(why)) => Err(why),
      Err(No::Refused) => Ok(false),
    }
  }
  async fn make(&self) -> Result<Given, String> {
    self.ask("key", "/client/docks/key", "keep your docked chats on this device").await
  }
  async fn open(&self) -> Result<Given, String> {
    self.ask("unlock", "/client/docks/unlock", "open your docked chats").await
  }
  // The hub never replaces a key: the one it has serves the next store as well.
  async fn forget(&self) {}
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub struct OnDevice {
  pub dir: std::path::PathBuf,
  /// What the system says it asks for.
  pub reason: String,
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
impl OnDevice {
  async fn with<T: Send + 'static>(&self, ask: impl FnOnce(&std::path::Path) -> T + Send + 'static) -> Result<T, String> {
    let dir = self.dir.clone();
    tokio::task::spawn_blocking(move || ask(&dir)).await.map_err(|e| e.to_string())
  }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
impl Keys for OnDevice {
  async fn has(&self) -> Result<bool, String> {
    self.with(crate::vault::has).await
  }
  async fn make(&self) -> Result<Given, String> {
    self.with(crate::vault::make).await?.map(Given::Key)
  }
  async fn open(&self) -> Result<Given, String> {
    use crate::vault::Unlock;
    let reason = self.reason.clone();
    Ok(match self.with(move |dir| crate::vault::unlock(dir, &reason)).await? {
      Unlock::Open(key) => Given::Key(key),
      Unlock::Refused => Given::Refused,
      Unlock::Gone => Given::Gone,
    })
  }
  async fn forget(&self) {
    let _ = self.with(crate::vault::forget).await;
  }
}
