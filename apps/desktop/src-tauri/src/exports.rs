// A file of the hub for the share sheet of an iPhone or iPad ("Save to Files", "Save Video", another app). The page can give
// the sheet only what it holds in memory, so there it took no large file. Here the file is written to disk as it arrives and
// the sheet gets the file itself (photos/ios/Sources/Exports.swift). It comes in parts and goes on where it stopped: iOS
// stops an app half a minute after he leaves it, and its line with it.
//
//   export_file({ path, token, news })  -> once the sheet stands open; `news` gets { got, total }
//       fails with one word: "gone", "hub", "full", "folder" as "saves" says them (protocol.rs), or "cancelled"
//   export_cancel({ token })

#![cfg_attr(not(target_os = "ios"), allow(dead_code))]

use std::collections::VecDeque;
use std::future::Future;
use std::io::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::StatusCode;
use tauri::ipc::Channel;
use tokio::sync::{watch, Notify};

use crate::homes::Home;
use crate::photos::CANCELLED;

/// Held in memory at a time, and lost with a line that breaks.
const PART: u64 = 1024 * 1024;
/// How often in a row a part is asked for of a hub that is not there, each time a second later: a quarter of a minute.
const TRIES: u32 = 6;

/// The hub's answer to an ask for one part: its status, the size of the whole file, and the bytes.
type Answer = (StatusCode, Option<u64>, Vec<u8>);

/// Writes the file to `to`. `ask` gives the part that begins at a byte, None when the hub was not reached. `free`: the room
/// there is, where that is known; a file that does not fit is not begun.
async fn fetch<A: Future<Output = Option<Answer>>>(to: &Path, free: Option<u64>, second: Duration, told: impl Fn(u64, u64), ask: impl Fn(u64) -> A) -> Result<(), &'static str> {
  let unwritten = |error| crate::not_saved(&error);
  let mut file = std::fs::File::create(to).map_err(unwritten)?;
  let (mut got, mut tries) = (0, 0);
  loop {
    let (status, total, part) = match ask(got).await {
      Some(answer) if !answer.0.is_server_error() => answer,
      _ => {
        tries += 1;
        if tries == TRIES {
          return Err("hub");
        }
        tokio::time::sleep(second * tries).await;
        continue;
      }
    };
    tries = 0;
    match (status, total) {
      (StatusCode::PARTIAL_CONTENT, Some(total)) if !part.is_empty() => {
        // Its size first: the page says it also of a file that does not fit.
        if got == 0 {
          told(0, total);
        }
        if free.is_some_and(|free| total > free) {
          return Err("full");
        }
        file.write_all(&part).map_err(unwritten)?;
        got += part.len() as u64;
        told(got, total);
        if got >= total {
          return Ok(());
        }
      }
      // An empty file has no first byte.
      (StatusCode::RANGE_NOT_SATISFIABLE, Some(0)) => return Ok(()),
      (StatusCode::FORBIDDEN | StatusCode::NOT_FOUND | StatusCode::GONE, _) => return Err("gone"),
      _ => return Err("hub"),
    }
  }
}

type Done = Result<(), String>;

#[derive(Clone)]
struct Export {
  name: String,
  stop: Arc<Notify>,
  answer: watch::Receiver<Option<Done>>,
}

/// Among the last exports, also those that are over. One of that name was there already: that one.
fn noted(one: Export) -> Option<Export> {
  static LAST: Mutex<VecDeque<Export>> = Mutex::new(VecDeque::new());
  let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
  if let Some(had) = last.iter().find(|had| had.name == one.name) {
    return Some(had.clone());
  }
  last.push_back(one);
  if last.len() > 100 {
    last.pop_front();
  }
  None
}

/// `work`, until it is cancelled by its name. A call that the web view breaks off is sent once more by the page (calls.rs), with
/// the same name: it begins nothing and gets the first one's answer, also when that was cancelled or is over.
async fn once(name: String, work: impl Future<Output = Done>) -> Done {
  let (stop, (tell, answer)) = (Arc::new(Notify::new()), watch::channel(None));
  if let Some(mut had) = noted(Export { name, stop: stop.clone(), answer }) {
    return had.answer.wait_for(Option::is_some).await.ok().and_then(|done| done.clone()).unwrap_or(Err(CANCELLED.into()));
  }
  let done = tokio::select! {
    done = work => done,
    _ = stop.notified() => Err(CANCELLED.into()),
  };
  tell.send_replace(Some(done.clone()));
  done
}

/// It may be here before the export: then that does not begin.
fn cancel(name: String) {
  let answer = watch::channel(Some(Err(CANCELLED.into()))).1;
  if let Some(had) = noted(Export { name, stop: Default::default(), answer }) {
    had.stop.notify_one();
  }
}

/// Two pages may name theirs alike.
fn named(home: &Home, token: &str) -> String {
  format!("{} {token}", home.label)
}

#[tauri::command]
pub async fn export_file(home: Home, path: String, token: String, news: Channel<serde_json::Value>) -> Result<(), String> {
  let name = crate::attachment(&path).ok_or("gone")?.1;
  #[cfg(target_os = "ios")]
  return once(named(&home, &token), ios::export(&home, &path, &name, &news)).await;
  #[cfg(not(target_os = "ios"))]
  Err((name, home, token, news, "The share sheet is only in the iPhone and iPad app.").4.into())
}

#[tauri::command]
pub fn export_cancel(home: Home, token: String) {
  cancel(named(&home, &token));
}

#[cfg(target_os = "ios")]
mod ios {
  use super::*;
  use crate::photos::call;
  use serde_json::{json, Value};

  #[derive(serde::Deserialize)]
  struct Place {
    path: String,
    free: Option<u64>,
  }

  /// Deleted with what came so far, unless the sheet has it: then it goes with the sheet.
  struct Folder(Option<std::path::PathBuf>);
  impl Drop for Folder {
    fn drop(&mut self) {
      if let Some(folder) = &self.0 {
        let _ = std::fs::remove_dir_all(folder);
      }
    }
  }

  pub async fn export(home: &Home, path: &str, name: &str, news: &Channel<Value>) -> Result<(), String> {
    let device = home.signed_in().ok_or("hub")?.config.device_id.clone();
    let hub = || home.signed_in().filter(|hub| hub.config.device_id == device);
    let _busy = crate::away::busy();
    let place: Place = call(&home.app, "exportPlace", json!({})).await?;
    let file = Path::new(&place.path).join(name);
    let mut folder = Folder(Some(place.path.into()));
    let told = |got, total| drop(news.send(json!({ "got": got, "total": total })));
    fetch(&file, place.free, Duration::from_secs(1), told, |from| {
      let hub = hub();
      async move { crate::protocol::part(home, hub?, path, from, PART).await }
    })
    .await?;
    // Signed out meanwhile: what came with that sign-in is not shown any more.
    hub().ok_or(CANCELLED)?;
    folder.0 = None;
    call::<Value>(&home.app, "exportShow", json!({ "path": file })).await.map(drop)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::cell::{Cell, RefCell};
  use std::sync::atomic::{AtomicUsize, Ordering};

  fn place(name: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("vocorum-export-{name}-{}", std::process::id()))
  }

  /// A hub's answer for the part of `file` that begins at `from`.
  fn part(file: &[u8], from: u64) -> Option<Answer> {
    let bytes = file.get(from as usize..).filter(|rest| !rest.is_empty()).map(|rest| rest[..rest.len().min(PART as usize)].to_vec());
    let status = if bytes.is_some() { StatusCode::PARTIAL_CONTENT } else { StatusCode::RANGE_NOT_SATISFIABLE };
    Some((status, Some(file.len() as u64), bytes.unwrap_or_default()))
  }

  #[tokio::test]
  async fn a_large_file_is_on_the_disk_as_it_arrives_and_goes_on_where_the_line_broke() {
    let (whole, to) = ((0..5_300_000u32).map(|i| (i * 31 % 251) as u8).collect::<Vec<_>>(), place("whole"));
    let (asked, told, asks) = (RefCell::new(Vec::new()), RefCell::new(Vec::new()), Cell::new(0));
    let done = fetch(&to, Some(whole.len() as u64), Duration::ZERO, |got, total| {
      // Nothing waits in memory: what is told is in the file.
      assert_eq!((std::fs::metadata(&to).unwrap().len(), total), (got, whole.len() as u64));
      told.borrow_mut().push(got);
    }, |from| {
      asks.set(asks.get() + 1);
      let answer = match asks.get() {
        2 => None,
        5 => Some((StatusCode::SERVICE_UNAVAILABLE, None, b"restarts".to_vec())),
        _ => part(&whole, from),
      };
      asked.borrow_mut().push(from / PART);
      async move { answer }
    })
    .await;
    let came = std::fs::read(&to).unwrap();
    std::fs::remove_file(&to).unwrap();
    assert_eq!(done, Ok(()));
    assert!(came == whole);
    assert_eq!(*asked.borrow(), [0, 1, 1, 2, 3, 3, 4, 5]);
    assert_eq!((told.borrow()[0], told.borrow().len(), told.borrow().last().copied()), (0, 7, Some(whole.len() as u64)));
  }

  #[tokio::test]
  async fn a_file_with_too_little_room_is_not_begun_and_each_other_end_has_its_word() {
    let to = place("ends");
    let end = async |free, answer: Option<Answer>| {
      let asks = Cell::new(0);
      let done = fetch(&to, free, Duration::ZERO, |_, _| (), |_| {
        asks.set(asks.get() + 1);
        let answer = answer.clone();
        async move { answer }
      })
      .await;
      (done, asks.get(), std::fs::metadata(&to).unwrap().len())
    };
    let five = part(&[7; 5], 0);
    let says = |status| Some((status, None, b"why".to_vec()));
    assert_eq!(end(Some(4), five.clone()).await, (Err("full"), 1, 0));
    assert_eq!(end(None, five).await, (Ok(()), 1, 5));
    assert_eq!(end(Some(4), part(&[], 0)).await, (Ok(()), 1, 0));
    for status in [StatusCode::FORBIDDEN, StatusCode::NOT_FOUND, StatusCode::GONE] {
      assert_eq!(end(None, says(status)).await, (Err("gone"), 1, 0));
    }
    // The whole file in one answer is not what was asked for.
    assert_eq!(end(None, says(StatusCode::OK)).await, (Err("hub"), 1, 0));
    assert_eq!(end(None, None).await, (Err("hub"), TRIES, 0));
    std::fs::remove_file(&to).unwrap();
  }

  /// The page sends a call that the web view broke off once more (calls.rs).
  #[tokio::test]
  async fn a_call_sent_once_more_begins_nothing_whether_the_first_still_runs_was_cancelled_or_is_over() {
    let begun = AtomicUsize::new(0);
    let work = |done: Result<(), String>, ms| {
      let begun = &begun;
      async move {
        begun.fetch_add(1, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(ms)).await;
        done
      }
    };
    let late = async |ms| tokio::time::sleep(Duration::from_millis(ms)).await;
    // Cancelled while the call was broken.
    let (first, _) = tokio::join!(once("again 1".into(), work(Ok(()), 5000)), async { late(20).await; cancel("again 1".into()) });
    assert_eq!(first, Err(CANCELLED.to_string()));
    assert_eq!(once("again 1".into(), work(Ok(()), 0)).await, Err(CANCELLED.to_string()));
    assert_eq!(begun.swap(0, Ordering::SeqCst), 1);
    // Cancelled with both on their way.
    let both = async { tokio::join!(once("again 2".into(), work(Ok(()), 5000)), async { late(20).await; once("again 2".into(), work(Ok(()), 5000)).await }, async { late(40).await; cancel("again 2".into()) }) };
    let (first, second, _) = tokio::time::timeout(Duration::from_secs(2), both).await.expect("one goes on");
    assert_eq!((first, second), (Err(CANCELLED.to_string()), Err(CANCELLED.to_string())));
    assert_eq!(begun.swap(0, Ordering::SeqCst), 1);
    // Not cancelled: one file, one sheet, and the answer of the first.
    let (first, second) = tokio::join!(once("again 3".into(), work(Err("full".into()), 60)), async { late(20).await; once("again 3".into(), work(Ok(()), 0)).await });
    assert_eq!((first, second), (Err("full".to_string()), Err("full".to_string())));
    assert_eq!(once("again 3".into(), work(Ok(()), 0)).await, Err("full".to_string()));
    assert_eq!(begun.swap(0, Ordering::SeqCst), 1);
    // The cancel overtook the call.
    cancel("again 4".into());
    assert_eq!(once("again 4".into(), work(Ok(()), 0)).await, Err(CANCELLED.to_string()));
    assert_eq!(begun.load(Ordering::SeqCst), 0);
  }

  #[tokio::test]
  async fn a_cancel_ends_the_one_it_names() {
    let stands = |name: &str| tokio::spawn(once(name.into(), std::future::pending()));
    let (one, two) = (stands("main one"), stands("main two"));
    tokio::time::sleep(Duration::from_millis(50)).await;
    cancel("main one".into());
    assert_eq!(one.await.unwrap(), Err(CANCELLED.to_string()));
    assert!(!two.is_finished());
    two.abort();
    assert_eq!(once("main three".into(), async { Ok(()) }).await, Ok(()));
  }
}
