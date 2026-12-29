// Voice notes on the iPhone and iPad: the app opens the microphone (photos/ios/Sources/Mic.swift), since iOS opens
// it on the page's own thread when the page asks. The page calls these where it finds the feature word
// "mic"; everywhere else it records by itself (web/src/recorder.ts).
//
// `news` hears of one take: {"t":"asking"} (iOS asks the person for the microphone now), {"t":"live"}, {"t":"level","v":0..1}, {"t":"data","seq","at" (the byte
// it begins at),"bytes" (base64)} and, after the
// last piece when the microphone went away by itself,
// {"t":"ended","why":"call"|"route"|"background"|"none"|"denied"|"busy"|"failed"}.
//
// A microphone that is only taken for a while, after the first `live` (a call, an alarm, Siri, a page that holds it itself):
// {"t":"rests"}, and {"t":"live"} again once there is sound, in the same note (MicPause.swift). No `level` comes in between.
// Only to a page that said `rests` as it began: another would take the second `live` for a new beginning.

use serde_json::{json, Value};
use tauri::ipc::Channel;

use crate::homes::Home;

#[cfg(target_os = "ios")]
async fn ask(home: &Home, command: &str, mut payload: Value) -> Result<Value, String> {
  use tauri::Manager;
  // Whose take it is: the app keeps those of each hub apart, and gives a page its own hub's only.
  payload["of"] = if home.is_own() { "" } else { home.id() }.into();
  home.app.state::<vocorum_photos::Photos<tauri::Wry>>().call(command, payload).await
}

#[cfg(not(target_os = "ios"))]
async fn ask(_: &Home, _: &str, _: Value) -> Result<Value, String> {
  Err("Only the iPhone and iPad app records by itself.".into())
}

/// `box`: a text the app keeps with the take and gives back in mic_left (which hub, account and chat).
/// `rests`: the page knows that word. Without it a microphone that is taken ends the take (`call`).
/// `filtered`: with iOS's voice processing, as until 0.2.96. It opens slower; a page can go back to it without a new app.
#[tauri::command]
pub async fn mic_start(home: Home, nonce: String, r#box: Option<String>, filtered: Option<bool>, rests: Option<bool>, news: Channel<Value>) -> Result<(), String> {
  // Nobody holds a button of a page he does not see.
  if !home.is_front() {
    return Err("This page is behind another.".into());
  }
  // The Swift side can only speak to a channel made here.
  let heard = Channel::<Value>::new(move |body| match body {
    tauri::ipc::InvokeResponseBody::Json(text) => news.send(serde_json::from_str(&text)?),
    _ => Ok(()),
  });
  ask(&home, "micStart", json!({ "nonce": nonce, "box": r#box, "filtered": filtered, "rests": rests, "news": heard })).await.map(drop)
}

/// Ends the take. Answers after its last piece: {"bytes","pieces","seconds"}.
#[tauri::command]
pub async fn mic_stop(home: Home, nonce: String) -> Result<Value, String> {
  ask(&home, "micStop", json!({ "nonce": nonce })).await
}

/// Ends it and throws it away.
#[tauri::command]
pub async fn mic_cancel(home: Home, nonce: String) -> Result<(), String> {
  ask(&home, "micCancel", json!({ "nonce": nonce })).await.map(drop)
}

/// The page has the whole note: the app deletes its copy.
#[tauri::command]
pub async fn mic_have(home: Home, nonce: String) -> Result<(), String> {
  ask(&home, "micHave", json!({ "nonce": nonce })).await.map(drop)
}

/// Asked by a page that is new: a take still running ends and is kept. Takes no page confirmed (it or the app was closed): {"takes":[{"nonce","bytes","at","box"}]}, newest first.
#[tauri::command]
pub async fn mic_left(home: Home) -> Result<Value, String> {
  ask(&home, "micLeft", json!({})).await
}

/// Every take goes: signed out of the hub.
#[tauri::command]
pub async fn mic_forget(home: Home) -> Result<(), String> {
  ask(&home, "micForget", json!({})).await.map(drop)
}

/// The same when the app lets go of its hub, whatever the page did. Leaving never waits long for a microphone that hangs.
pub async fn left_hub(home: &Home) {
  if cfg!(target_os = "ios") {
    let gone = tokio::time::timeout(std::time::Duration::from_secs(3), ask(home, "micForget", json!({}))).await;
    if !matches!(gone, Ok(Ok(_))) {
      eprintln!("[vocorum] the voice notes kept on this device were not cleared: {gone:?}");
    }
  }
}

/// The page's process is gone, and with it the one who would end a take: it ends and is kept.
pub async fn page_gone(home: &Home) {
  if cfg!(target_os = "ios") {
    let _ = ask(home, "micPageGone", json!({})).await;
  }
}

/// What the app has of a take from byte `from` on: {"bytes" (base64)}.
#[tauri::command]
pub async fn mic_read(home: Home, nonce: String, from: Option<u64>) -> Result<Value, String> {
  ask(&home, "micRead", json!({ "nonce": nonce, "from": from })).await
}
