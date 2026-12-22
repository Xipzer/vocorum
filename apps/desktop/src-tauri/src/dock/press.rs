// His own press for a Dock act (dock-protocol.md 6e): with this device's approval key, or, where it has none (Linux,
// a PC without Windows Hello), on another device of his that may confirm for others. By what the device has, never
// by its system.

use std::future::Future;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

/// The hub as the docked chats use it.
pub trait Line: Send + Sync {
  /// The status and the answer. An error only when no answer came.
  fn call(&self, method: &'static str, path: String, body: Value) -> impl Future<Output = Result<(u16, Value), String>> + Send;
  /// Bytes as they are, both ways: a sealed part of a history copy.
  fn part(&self, method: &'static str, path: String, part: Vec<u8>) -> impl Future<Output = Result<(u16, Vec<u8>), String>> + Send;
  fn has_key(&self) -> bool;
  /// The fields of an approval over this challenge and purpose, after the system asked him; None when he said no.
  fn sign(&self, challenge: &str, purpose: &str, reason: &str) -> impl Future<Output = Option<Map<String, Value>>> + Send;
}

/// The two digits he types on his other device, how long they are good for, and for which act; None once that is over.
pub type Digits = Option<(String, u64, String)>;

pub fn digits_shown(digits: &Digits) -> Value {
  json!({ "kind": "digits", "digits": digits.as_ref().map(|d| &d.0), "seconds": digits.as_ref().map(|d| d.1), "for": digits.as_ref().map(|d| &d.2) })
}

#[derive(Debug, PartialEq)]
pub enum No {
  /// He said no, or did not answer.
  Refused,
  Failed(String),
}

/// Why the hub said no: `hub-409: its words`. The page has words of its own for the code (codes.rs).
pub fn said(status: u16, body: &Value) -> String {
  format!("hub-{status}: {}", body["error"].as_str().unwrap_or_default())
}

pub fn answered((status, body): (u16, Value)) -> Result<Value, No> {
  if (200..300).contains(&status) {
    return Ok(body);
  }
  // Only the asking for a confirm on another device answers so.
  Err(No::Failed(if status == 424 { "no-confirmer".into() } else { said(status, &body) }))
}

const LOOK_AGAIN: Duration = Duration::from_millis(if cfg!(test) { 20 } else { 1500 });

/// `what` is what the hub is asked to have confirmed ({"for": ...}). Gives the fields that go with the act itself.
pub async fn press<L: Line>(line: &L, what: Value, reason: &str, show: &(dyn Fn(Digits) + Send + Sync)) -> Result<Map<String, Value>, No> {
  let text = |v: &Value, k: &str| v[k].as_str().map(str::to_owned).ok_or_else(|| No::Failed("hub-answer".into()));
  if line.has_key() {
    let asked = answered(line.call("POST", "/client/docks/passkey".into(), what).await.map_err(No::Failed)?)?;
    let (id, challenge, purpose) = (text(&asked, "challengeId")?, text(&asked, "challenge")?, text(&asked, "purpose")?);
    // This way signs for docked chats and nothing else.
    if !purpose.starts_with("dock-") {
      return Err(No::Failed("hub-answer".into()));
    }
    let mut fields = line.sign(&challenge, &purpose, reason).await.ok_or(No::Refused)?;
    fields.insert("challengeId".into(), id.into());
    return Ok(fields);
  }
  let act = what["action"].as_str().or(what["for"].as_str()).unwrap_or_default().to_owned();
  let asked = answered(line.call("POST", "/client/docks/ask".into(), what).await.map_err(No::Failed)?)?;
  let (id, digits, seconds) = (text(&asked, "id")?, text(&asked, "digits")?, asked["seconds"].as_u64().unwrap_or(120).min(600));
  show(Some((digits, seconds, act)));
  let given = waited(line, &id, Duration::from_secs(seconds)).await;
  show(None);
  given.then(|| json!({ "asked": id }).as_object().cloned().unwrap_or_default()).ok_or(No::Refused)
}

async fn waited<L: Line>(line: &L, id: &str, long: Duration) -> bool {
  let began = Instant::now();
  while began.elapsed() < long {
    tokio::time::sleep(LOOK_AGAIN).await;
    // A look that did not come through is no answer: the next one asks again.
    let Ok((200, body)) = line.call("GET", format!("/client/docks/ask/{id}"), Value::Null).await else { continue };
    match body["state"].as_str() {
      Some("waiting") => {}
      state => return state == Some("confirmed"),
    }
  }
  false
}
