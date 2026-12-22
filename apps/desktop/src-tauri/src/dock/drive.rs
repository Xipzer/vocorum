// This device driven from outside, for the test between two hubs (tests/dock-app.test.ts): the code of the app
// as it is, with its requests and his presses answered by the test. JSON lines, ours begin with '@'. Only run by name.

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Map, Value};
use tokio::sync::oneshot;

use super::codes::told;
use super::desk::Desk;
use super::keys::{unlock, AtHub};
use super::press::{digits_shown, Digits, Line};
use super::shelf::Shelves;

fn out(v: Value) {
  let mut out = std::io::stdout().lock();
  writeln!(out, "@{v}").and_then(|_| out.flush()).unwrap();
}

#[derive(Default)]
struct Wire {
  n: AtomicU64,
  waits: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
}

impl Wire {
  async fn ask(&self, mut what: Value) -> Value {
    let n = self.n.fetch_add(1, Ordering::SeqCst);
    let (tell, told) = oneshot::channel();
    self.waits.lock().unwrap().insert(n, tell);
    what["call"] = n.into();
    out(what);
    told.await.unwrap()
  }
}

impl Line for Wire {
  async fn call(&self, method: &'static str, path: String, body: Value) -> Result<(u16, Value), String> {
    let answer = self.ask(json!({ "method": method, "path": path, "body": body })).await;
    let status = answer["status"].as_u64().ok_or("hub-away")?;
    Ok((status as u16, answer["body"].clone()))
  }
  async fn part(&self, method: &'static str, path: String, part: Vec<u8>) -> Result<(u16, Vec<u8>), String> {
    let answer = self.ask(json!({ "method": method, "path": path, "part": STANDARD.encode(part) })).await;
    let status = answer["status"].as_u64().ok_or("hub-away")?;
    Ok((status as u16, STANDARD.decode(answer["part"].as_str().unwrap_or_default()).unwrap()))
  }
  fn has_key(&self) -> bool {
    std::env::var("DOCK_DRIVE_KEYLESS").is_err()
  }
  async fn sign(&self, challenge: &str, purpose: &str, reason: &str) -> Option<Map<String, Value>> {
    self.ask(json!({ "sign": challenge, "purpose": purpose, "reason": reason })).await["fields"].as_object().cloned()
  }
}

#[test]
#[ignore = "driven by tests/dock-app.test.ts"]
fn drive() {
  let Ok(dir) = std::env::var("DOCK_DRIVE") else { return };
  let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
  let (wire, shelves) = (Arc::new(Wire::default()), Arc::new(Shelves::new(&PathBuf::from(dir))));
  let news = Arc::new(|news: Value| out(json!({ "news": news })));
  let desk = Arc::new(Desk::new(shelves, wire.clone(), std::env::var("DOCK_DRIVE_NAME").unwrap_or_default(), news));
  for line in std::io::stdin().lock().lines() {
    let said: Value = serde_json::from_str(&line.unwrap()).unwrap();
    if let Some(n) = said["answer"].as_u64() {
      let _ = wire.waits.lock().unwrap().remove(&n).unwrap().send(said);
      continue;
    }
    let desk = desk.clone();
    runtime.spawn(async move {
      let result = match said["do"].as_str().unwrap_or_default() {
        "unlock" => {
          let show = |d: Digits| out(json!({ "news": digits_shown(&d) }));
          unlock(&desk.shelves, &AtHub { line: desk.line.as_ref(), show: &show }).await.map(|u| json!(u))
        }
        "shut" => {
          if let Some(thread) = desk.shelves.shut() {
            tokio::task::spawn_blocking(move || thread.join().unwrap()).await.unwrap();
          }
          Ok(Value::Null)
        }
        "aDayLater" => desk.a_day_later(said["dock"].as_str().unwrap().into()).await.map(|_| Value::Null),
        what => desk.act(what, &said).await,
      };
      out(match result {
        Ok(ok) => json!({ "id": said["id"], "ok": ok }),
        // `told` is what the page gets.
        Err(error) => json!({ "id": said["id"], "told": told(&error), "error": error }),
      });
    });
  }
}
