// The attach sheet's photos on an iPhone or iPad: the page lists the library, shows thumbnails
// and, at Send, has the app stream each ticked photo or video from the library to the hub, so a
// long video never passes through the page. The library itself is asked in Swift (photos/ios).
//
//   photos_status / photos_request / photos_manage  -> "undetermined" | "granted" | "limited" | "denied"
//   photos_settings                                 -> opens the app's page in Settings
//   photos_recent({ limit, before? }), photos_get({ ids })  -> Item[]
//   photos_upload({ id, filename?, token, progress })       -> the hub's Attachment
//   photos_upload_cancel({ token })
//   GET /app/photos/thumb/<id>?w=N                  -> JPEG, or 404 when the photo is gone
//   GET /app/photos/thumb/<id>?edit=1&w=N           -> the picture for the editor (longer side N, up to 4096)
//
// On every other system the commands exist and say so; the page asks /app/info (features) first.

use std::borrow::Cow;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::ipc::Channel;
use tauri::AppHandle;

type Reply = Response<Cow<'static, [u8]>>;

#[cfg(not(target_os = "ios"))]
const ELSEWHERE: &str = "The photo library is only in the iPhone and iPad app.";

fn plain(status: StatusCode) -> Reply {
  Response::builder().status(status).header(header::CACHE_CONTROL, "no-store").body(Cow::Borrowed(&b""[..])).unwrap()
}

#[cfg(target_os = "ios")]
mod ios {
  use std::collections::HashMap;
  use std::io::Read;
  use std::sync::{Arc, Mutex, OnceLock};

  use bytes::Bytes;
  use serde::Deserialize;
  use serde_json::{json, Value};
  use tauri::ipc::Channel;
  use tauri::{AppHandle, Manager, Wry};
  use tokio::sync::{mpsc, Notify};
  use vocorum_photos::Photos;

  const CANCELLED: &str = "cancelled";
  // Uploads that run at once; the rest wait their turn (still cancellable). Each one prepares a
  // file on the phone first, so ten ticked videos never fill its storage at the same time.
  const AT_ONCE: usize = 2;
  const PIECE: usize = 256 * 1024;

  #[derive(Deserialize)]
  struct Status {
    status: String,
  }

  #[derive(Deserialize)]
  struct Items {
    items: Vec<Value>,
  }

  #[derive(Deserialize)]
  struct Thumb {
    jpeg: String,
  }

  #[derive(Deserialize)]
  #[serde(rename_all = "camelCase")]
  struct Export {
    path: String,
    size: u64,
    content_type: String,
    name: String,
  }

  // Deleted when the upload ends, however it ends.
  struct Temporary(String);
  impl Drop for Temporary {
    fn drop(&mut self) {
      let _ = std::fs::remove_file(&self.0);
    }
  }

  fn stops() -> &'static Mutex<HashMap<String, Arc<Notify>>> {
    static STOPS: OnceLock<Mutex<HashMap<String, Arc<Notify>>>> = OnceLock::new();
    STOPS.get_or_init(Default::default)
  }

  async fn call<T: serde::de::DeserializeOwned>(app: &AppHandle, command: &str, payload: Value) -> Result<T, String> {
    app.state::<Photos<Wry>>().call(command, payload).await
  }

  pub async fn status(app: &AppHandle, command: &str) -> Result<String, String> {
    Ok(call::<Status>(app, command, json!({})).await?.status)
  }

  pub async fn haptic(app: &AppHandle, command: &str, kind: String, intensity: Option<f64>) -> Result<(), String> {
    call::<Value>(app, command, json!({ "kind": kind, "intensity": intensity })).await.map(|_| ())
  }

  #[derive(Deserialize)]
  struct Text {
    text: Option<String>,
  }

  /// The pairing camera (scanQr) or the device's name (deviceName): text, or none.
  pub async fn text(app: &AppHandle, command: &str) -> Result<Option<String>, String> {
    Ok(call::<Text>(app, command, json!({})).await?.text)
  }

  pub async fn settings(app: &AppHandle) -> Result<(), String> {
    call::<Value>(app, "settings", json!({})).await.map(|_| ())
  }

  pub async fn items(app: &AppHandle, command: &str, payload: Value) -> Result<Vec<Value>, String> {
    Ok(call::<Items>(app, command, payload).await?.items)
  }

  pub async fn thumb(app: &AppHandle, id: &str, size: u32, edit: bool) -> Option<Vec<u8>> {
    use base64::Engine;
    let thumb = call::<Thumb>(app, "thumb", json!({ "id": id, "size": size, "edit": edit })).await.ok()?;
    base64::engine::general_purpose::STANDARD.decode(thumb.jpeg).ok()
  }

  pub async fn cancel(app: &AppHandle, token: &str) {
    let stop = stops().lock().unwrap().get(token).cloned();
    if let Some(stop) = stop {
      // notify_one keeps the notice for an upload that is between two waits.
      stop.notify_one();
      let _ = call::<Value>(app, "cancel", json!({ "token": token })).await;
    }
  }

  fn turns() -> &'static tokio::sync::Semaphore {
    static TURNS: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    TURNS.get_or_init(|| tokio::sync::Semaphore::new(AT_ONCE))
  }

  #[derive(Deserialize)]
  struct Hold {
    hold: i64,
  }

  pub async fn upload(app: &AppHandle, id: String, filename: Option<String>, token: String, progress: Channel<Value>) -> Result<Value, String> {
    let stop = Arc::new(Notify::new());
    stops().lock().unwrap().insert(token.clone(), stop.clone());
    let result = async {
      let _turn = tokio::select! {
        turn = turns().acquire() => turn.map_err(|_| CANCELLED.to_string())?,
        _ = stop.notified() => return Err(CANCELLED.to_string()),
      };
      let hold = call::<Hold>(app, "holdBegin", json!({})).await.ok();
      let result = send(app, &id, filename, &token, &progress, &stop).await;
      if let Some(hold) = hold {
        let _ = call::<Value>(app, "holdEnd", json!({ "hold": hold.hold })).await;
      }
      result
    }
    .await;
    stops().lock().unwrap().remove(&token);
    result
  }

  async fn send(app: &AppHandle, id: &str, filename: Option<String>, token: &str, progress: &Channel<Value>, stop: &Notify) -> Result<Value, String> {
    let state = app.state::<crate::State>();
    let Some(hub) = state.hub().filter(|h| !h.config.signed_out) else { return Err("Not signed in".into()) };
    let export: Export = tokio::select! {
      export = call(app, "export", json!({ "id": id, "token": token })) => export?,
      _ = stop.notified() => return Err(CANCELLED.into()),
    };
    let file = Temporary(export.path.clone());
    let total = export.size;
    let _ = progress.send(json!({ "sent": 0, "total": total }));
    // A body that is streamed cannot be sent a second time, so the sign-in is checked first.
    hub.send(reqwest::Method::GET, "/client/auth/status", Default::default(), Vec::new()).await.map_err(|e| e.message())?;
    let bearer = hub.token().await.map_err(|e| e.message())?;

    // The file is read on its own thread, a piece ahead of the network at most.
    let (pieces, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(2);
    let path = export.path.clone();
    std::thread::spawn(move || {
      let mut file = match std::fs::File::open(&path) {
        Ok(file) => file,
        Err(e) => {
          let _ = pieces.blocking_send(Err(e));
          return;
        }
      };
      loop {
        let mut piece = vec![0u8; PIECE];
        match file.read(&mut piece) {
          Ok(0) => return,
          Ok(n) => {
            piece.truncate(n);
            if pieces.blocking_send(Ok(Bytes::from(piece))).is_err() {
              return;
            }
          }
          Err(e) => {
            let _ = pieces.blocking_send(Err(e));
            return;
          }
        }
      }
    });
    let report = progress.clone();
    let body = futures_util::stream::unfold((rx, 0u64), move |(mut rx, sent)| {
      let report = report.clone();
      async move {
        let piece = rx.recv().await?;
        let sent = sent + piece.as_ref().map(|p| p.len() as u64).unwrap_or(0);
        let _ = report.send(json!({ "sent": sent, "total": total }));
        Some((piece, (rx, sent)))
      }
    });
    let name = filename.filter(|n| !n.trim().is_empty()).unwrap_or(export.name);
    let request = hub
      .transfers
      .post(hub.url("/client/uploads"))
      .bearer_auth(bearer)
      .header("content-type", export.content_type)
      .header("content-length", total)
      .header("x-filename", urlencoding(&name))
      .body(reqwest::Body::wrap_stream(body))
      .send();
    let response = tokio::select! {
      response = request => response.map_err(|_| "Can't reach the hub. Check the connection and try again.".to_string())?,
      _ = stop.notified() => return Err(CANCELLED.into()),
    };
    drop(file);
    let status = response.status();
    let body = response.bytes().await.map_err(|_| "The hub closed the connection.".to_string())?;
    let value: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    if status.is_success() {
      return Ok(value);
    }
    // The hub's own reason, as it gives it to the page.
    Err(value.get("error").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("The hub answered {}.", status.as_u16())))
  }

  /// iOS warns the app when memory is short (MemoryWarning.swift), often shortly before it takes the
  /// page's process: each warning is a line here and at the hub (reports.rs), with the app's own
  /// footprint and what iOS says is still available. The Swift side says it straight to Rust, so a
  /// warning is recorded whatever state the page is in.
  pub fn memory_warnings(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      let told = app.clone();
      let heard = move |memory: Value| {
        let mb = |key: &str| memory.get(key).and_then(Value::as_u64).unwrap_or(0);
        let reason = crate::reports::memory(mb("footprintMb"), mb("availableMb"));
        eprintln!("[vocorum] memory warning: {reason}");
        let app = told.clone();
        tauri::async_runtime::spawn(async move { crate::reports::event(&app, "memory-warning", reason).await });
      };
      if let Err(error) = app.state::<Photos<Wry>>().listen("memory-warning", heard).await {
        eprintln!("[vocorum] memory warnings are not heard: {error}");
      }
    });
  }

  // encodeURIComponent, as the page does for x-filename.
  fn urlencoding(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
      match byte {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => out.push(byte as char),
        _ => out.push_str(&format!("%{byte:02X}")),
      }
    }
    out
  }
}

#[cfg(target_os = "ios")]
pub use ios::memory_warnings;

/// Text from the iOS side for pairing (see pairing.rs).
#[cfg(target_os = "ios")]
pub async fn scan_text(app: &AppHandle, command: &str) -> Result<Option<String>, String> {
  ios::text(app, command).await
}

/// The camera reads a pairing QR code: its text, or null when he cancels. "NO_CAMERA: ..." where
/// there is no camera to use (desktops for now).
#[tauri::command]
pub async fn scan_qr(app: AppHandle) -> Result<Option<String>, String> {
  #[cfg(target_os = "ios")]
  return ios::text(&app, "scanQr").await;
  #[cfg(not(target_os = "ios"))]
  Err((app, "NO_CAMERA: scanning needs a phone or tablet; use Enter code.").1.into())
}

#[tauri::command]
pub async fn photos_status(app: AppHandle) -> Result<String, String> {
  #[cfg(target_os = "ios")]
  return ios::status(&app, "status").await;
  #[cfg(not(target_os = "ios"))]
  Err((app, ELSEWHERE).1.into())
}

#[tauri::command]
pub async fn photos_request(app: AppHandle) -> Result<String, String> {
  #[cfg(target_os = "ios")]
  return ios::status(&app, "request").await;
  #[cfg(not(target_os = "ios"))]
  Err((app, ELSEWHERE).1.into())
}

#[tauri::command]
pub async fn photos_manage(app: AppHandle) -> Result<String, String> {
  #[cfg(target_os = "ios")]
  return ios::status(&app, "manage").await;
  #[cfg(not(target_os = "ios"))]
  Err((app, ELSEWHERE).1.into())
}

#[tauri::command]
pub async fn photos_settings(app: AppHandle) -> Result<(), String> {
  #[cfg(target_os = "ios")]
  return ios::settings(&app).await;
  #[cfg(not(target_os = "ios"))]
  Err((app, ELSEWHERE).1.into())
}

#[tauri::command]
pub async fn photos_recent(app: AppHandle, limit: Option<u32>, before: Option<f64>) -> Result<Vec<serde_json::Value>, String> {
  #[cfg(target_os = "ios")]
  return ios::items(&app, "recent", serde_json::json!({ "limit": limit, "before": before })).await;
  #[cfg(not(target_os = "ios"))]
  Err((app, limit, before, ELSEWHERE).3.into())
}

/// iOS's full photo picker, any number at once; resolves when it closes with the chosen Items
/// (empty if cancelled). Nothing is read until photos_upload. See photos/ios/Sources/Picker.swift.
#[tauri::command]
pub async fn photos_pick(app: AppHandle) -> Result<Vec<serde_json::Value>, String> {
  #[cfg(target_os = "ios")]
  return ios::items(&app, "pick", serde_json::json!({})).await;
  #[cfg(not(target_os = "ios"))]
  Err((app, ELSEWHERE).1.into())
}

#[tauri::command]
pub async fn photos_get(app: AppHandle, ids: Vec<String>) -> Result<Vec<serde_json::Value>, String> {
  #[cfg(target_os = "ios")]
  return ios::items(&app, "get", serde_json::json!({ "ids": ids })).await;
  #[cfg(not(target_os = "ios"))]
  Err((app, ids, ELSEWHERE).2.into())
}

#[tauri::command]
pub async fn photos_upload(app: AppHandle, id: String, filename: Option<String>, token: String, progress: Channel<serde_json::Value>) -> Result<serde_json::Value, String> {
  #[cfg(target_os = "ios")]
  return ios::upload(&app, id, filename, token, progress).await;
  #[cfg(not(target_os = "ios"))]
  Err((app, id, filename, token, progress, ELSEWHERE).5.into())
}

/// A tap the person feels (iPhone only; Haptics.swift): "selection", "light", "medium", "heavy",
/// "soft", "rigid", "success", "warning" or "error"; `intensity` 0 to 1 for the impacts.
/// It never fails: an unknown kind, or any system without haptics, plays nothing.
#[tauri::command]
pub async fn haptic(app: AppHandle, kind: String, intensity: Option<f64>) -> Result<(), String> {
  #[cfg(target_os = "ios")]
  return Ok(drop(ios::haptic(&app, "haptic", kind, intensity).await));
  #[cfg(not(target_os = "ios"))]
  Ok(drop((app, kind, intensity)))
}

/// Readies a generator just before it is likely needed (on touchstart, say); iOS keeps it ready
/// for a few seconds.
#[tauri::command]
pub async fn haptic_prepare(app: AppHandle, kind: String) -> Result<(), String> {
  #[cfg(target_os = "ios")]
  return Ok(drop(ios::haptic(&app, "hapticPrepare", kind, None).await));
  #[cfg(not(target_os = "ios"))]
  Ok(drop((app, kind)))
}

#[tauri::command]
pub async fn photos_upload_cancel(app: AppHandle, token: String) -> Result<(), String> {
  #[cfg(target_os = "ios")]
  ios::cancel(&app, &token).await;
  let _ = (app, token);
  Ok(())
}

/// GET /app/photos/thumb/<id>?w=N (or size=N): a JPEG whose shorter side is N pixels, up to 512.
/// With `edit=1` ("photos-edit"): the picture for the page's editor, its longer side N pixels (up to
/// 4096, 2048 when not given), upright, JPEG quality 0.92; 404 for a video.
pub async fn thumbnail(app: &AppHandle, request: Request<Vec<u8>>) -> Reply {
  let id = request.uri().path().strip_prefix("/app/photos/thumb/").unwrap_or("").to_string();
  let params: Vec<(String, String)> = request
    .uri()
    .query()
    .unwrap_or("")
    .split('&')
    .filter_map(|pair| pair.split_once('='))
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();
  let edit = params.iter().any(|(k, v)| k == "edit" && (v == "1" || v == "true"));
  let size = params
    .iter()
    .find(|(key, _)| key == "w" || key == "size")
    .and_then(|(_, value)| value.parse::<u32>().ok())
    .unwrap_or(if edit { 2048 } else { 256 });
  if id.is_empty() || request.method().as_str() != "GET" {
    return plain(StatusCode::NOT_FOUND);
  }
  #[cfg(target_os = "ios")]
  if let Some(jpeg) = ios::thumb(app, &id, size, edit).await {
    // The same address always gives the same picture, so the page may keep it.
    return Response::builder()
      .status(StatusCode::OK)
      .header(header::CONTENT_TYPE, "image/jpeg")
      .header(header::CACHE_CONTROL, "private, max-age=86400")
      .body(Cow::Owned(jpeg))
      .unwrap();
  }
  let _ = (app, size, edit);
  plain(StatusCode::NOT_FOUND)
}
