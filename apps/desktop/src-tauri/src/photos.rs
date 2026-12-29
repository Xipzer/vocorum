// The attach sheet's photos on an iPhone or iPad: the page lists the library, shows thumbnails
// and, at Send, has the app stream each ticked photo or video from the library to the hub, so a
// long video never passes through the page. The library itself is asked in Swift (photos/ios).
//
//   photos_status / photos_request / photos_manage  -> "undetermined" | "granted" | "limited" | "denied"
//   photos_settings                                 -> opens the app's page in Settings
//   photos_recent({ limit, before? }), photos_get({ ids })  -> Item[]
//   photos_upload({ id, filename?, token, progress, parts?, longest?, quality? }) -> the hub's Attachment; fails with an UploadFailure
//       `parts`: the page's name for an upload that goes on where it stopped (parts.rs), for a hub that takes parts
//       `longest`, `quality`: a photo whose longer side has more pixels goes up as a JPEG of that size (Smaller.swift), or in
//       the form it has begun in (forms.rs)
//   photos_upload_cancel({ token, keep? })          `keep`: it goes on later, so the hub keeps the parts it has
//   GET /app/photos/thumb/<id>?w=N                  -> JPEG, or 404 when the photo is gone
//   GET /app/photos/thumb/<id>?edit=1&w=N           -> the picture for the editor (longer side N, up to 4096)
//   GET|HEAD /app/photos/video/<id>                 -> a muted preview of a video, by byte ranges (see `video`)
//
// On every other system the commands exist and say so; the page asks /app/info (features) first.

use std::borrow::Cow;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::ipc::Channel;
use tauri::AppHandle;

use crate::homes::Home;

type Reply = Response<Cow<'static, [u8]>>;

/// The Swift side, for the parts of the app that are not photos.
#[cfg(target_os = "ios")]
pub fn plugin(app: &AppHandle) -> tauri::State<'_, vocorum_photos::Photos<tauri::Wry>> {
  use tauri::Manager;
  app.state()
}

#[cfg(not(target_os = "ios"))]
const ELSEWHERE: &str = "The photo library is only in the iPhone and iPad app.";

#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
pub const CANCELLED: &str = "cancelled";

/// Why an upload did not arrive, as the page gets it: the words to show and, beside them, the one
/// thing the page acts on. The page read that out of the words before ("The hub answered 503." was
/// told from a reason by its wording, and the status was lost whenever the hub gave a reason of its
/// own), so a refusal worded another way was a failure to retry by hand where it should have gone
/// again by itself.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct UploadFailure {
  /// The hub's HTTP status when it answered and refused. 0: the hub was not reached, or the
  /// connection went before its answer. Absent: a reason on this device, or the person stopped it.
  /// The contract with the page (web/src/photos.ts): when there, a whole JSON number, 0 or 100 to 599,
  /// never text. A status the hub gave outside 100 to 599 is left out (the words keep it): the page
  /// would not take it as one, and both sides must agree on what a status is.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub status: Option<u16>,
  pub message: String,
}

impl From<String> for UploadFailure {
  fn from(message: String) -> Self {
    UploadFailure { status: None, message }
  }
}

impl From<&str> for UploadFailure {
  fn from(message: &str) -> Self {
    message.to_string().into()
  }
}

#[cfg(any(target_os = "ios", test))]
impl From<crate::hub::HubError> for UploadFailure {
  fn from(error: crate::hub::HubError) -> Self {
    use crate::hub::HubError;
    let status = match &error {
      HubError::Unreachable(_) => Some(0),
      HubError::Answered(status, _) => UploadFailure::hub_status(*status),
      // A device the hub no longer accepts, and this device's own reasons: nothing to try again.
      HubError::Removed(_) | HubError::NotAMember(_) | HubError::KeyLocked(_) | HubError::KeyWithheld(_) | HubError::Certificate(_) | HubError::Other(_) => None,
    };
    UploadFailure { status, message: error.message() }
  }
}

#[cfg(any(target_os = "ios", test))]
impl UploadFailure {
  fn unreached(message: &str) -> Self {
    UploadFailure { status: Some(0), message: message.into() }
  }

  // The hub's answer to the upload itself.
  pub fn answered(status: reqwest::StatusCode, body: &[u8]) -> Self {
    UploadFailure { status: UploadFailure::hub_status(status.as_u16()), message: crate::hub::refused_words(status, body) }
  }

  // A status the hub gave, as the page takes one: an HTTP status 100 to 599, or none.
  fn hub_status(status: u16) -> Option<u16> {
    (100..=599).contains(&status).then_some(status)
  }
}

fn plain(status: StatusCode) -> Reply {
  Response::builder().status(status).header(header::CACHE_CONTROL, "no-store").body(Cow::Borrowed(&b""[..])).unwrap()
}

/// An alert's id in the one list the phone keeps of those shown (Kept.swift). As the hub gave it for his own, whose alerts
/// also come through Apple and are noted there without the app; a further hub's has that hub before it.
#[cfg(any(target_os = "ios", test))]
fn shown_as(hub: &str, id: &str) -> String {
  if hub == "own" { id.into() } else { format!("{hub} {id}") }
}

/// Those of one hub, by its own ids: no hub hears of another's.
#[cfg(any(target_os = "ios", test))]
fn shown_of(hub: &str, mut ids: Vec<String>) -> Vec<String> {
  ids.retain_mut(|id| match id.split_once(' ') {
    None => hub == "own",
    Some((of, its)) => {
      let mine = of == hub;
      *id = its.into();
      mine
    }
  });
  ids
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

  use crate::forms::{Form, Shown};
  use crate::homes::Home;
  use crate::parts::Stop;
  use crate::ready::Rooms;
  use tokio::sync::{mpsc, watch, Notify, Semaphore, SemaphorePermit};
  use vocorum_photos::Photos;

  use super::{UploadFailure, CANCELLED};

  // Uploads begun at the hub at once, which takes no more than 50 unfinished ones of a device. The rest wait (still
  // cancellable); how many of the begun ones use the line at once is away.rs's.
  const BEGUN_MOST: usize = 32;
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

  /// A photo or film as a file that can go: written out of the library, or cloned.
  struct Prepared {
    export: Export,
    _file: Temporary,
    /// Of one that was prepared when he picked it, and which state of the photo it is.
    hash: Option<sha2::Sha256>,
    stamp: Option<String>,
  }

  impl Prepared {
    fn new(export: Export) -> Prepared {
      Prepared { _file: Temporary(export.path.clone()), export, hash: None, stamp: None }
    }
  }

  fn picked() -> &'static crate::ready::Ready<Prepared> {
    static PICKED: OnceLock<crate::ready::Ready<Prepared>> = OnceLock::new();
    PICKED.get_or_init(Default::default)
  }

  #[derive(Deserialize)]
  struct Stamp {
    text: Option<String>,
  }

  /// When it was changed last: he may edit it in Photos after he picked it.
  async fn stamp(app: &AppHandle, id: &str) -> Option<String> {
    call::<Stamp>(app, "stamp", json!({ "id": id })).await.ok()?.text
  }

  fn shown() -> &'static Shown {
    static SHOWN: OnceLock<Shown> = OnceLock::new();
    SHOWN.get_or_init(Default::default)
  }

  /// All that lie in the message boxes of this page (ready.rs). Nothing is fetched from iCloud for that.
  pub fn ready(home: &Home, ids: Vec<String>, form: Form) {
    // In another form it is another one to prepare.
    picked().want(&home.label, &ids.iter().map(|id| shown().form(id, form).mark(id)).collect::<Vec<_>>());
    let app = home.app.clone();
    tauri::async_runtime::spawn(async move {
      picked()
        .work(|mark| {
          let app = app.clone();
          async move {
            let (id, form) = Form::read(&mark);
            static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let token = format!("ready-{}", NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
            let (stamp, began) = (stamp(&app, id).await?, std::time::Instant::now());
            let mut one = Prepared::new(call(&app, "export", json!({ "id": id, "token": token, "here": true, "longest": form.longest, "quality": form.quality() })).await.ok()?);
            let path = one.export.path.clone();
            one.hash = Some(tokio::task::spawn_blocking(move || crate::parts::hash(path.as_ref())).await.ok()?.ok()?);
            one.stamp = Some(stamp);
            eprintln!("[vocorum] ready before Send: {} bytes, {} ms", one.export.size, began.elapsed().as_millis());
            Some((one.export.size, one))
          }
        })
        .await;
    });
  }

  async fn prepared(home: &Home, id: &str, form: Form) -> Option<Arc<Prepared>> {
    let mark = form.mark(id);
    let one = picked().take(&home.label, &mark).await?;
    if stamp(&home.app, id).await == one.stamp {
      return Some(one);
    }
    picked().drop_one(&home.label, &mark);
    None
  }
  impl Drop for Temporary {
    fn drop(&mut self) {
      let _ = std::fs::remove_file(&self.0);
    }
  }

  pub async fn call<T: serde::de::DeserializeOwned>(app: &AppHandle, command: &str, payload: Value) -> Result<T, String> {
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

  /// The device's name (deviceName): text, or none.
  pub async fn text(app: &AppHandle, command: &str) -> Result<Option<String>, String> {
    Ok(call::<Text>(app, command, json!({})).await?.text)
  }

  pub async fn text_with(app: &AppHandle, command: &str, payload: Value) -> Result<Option<String>, String> {
    Ok(call::<Text>(app, command, payload).await?.text)
  }

  pub async fn settings(app: &AppHandle) -> Result<(), String> {
    call::<Value>(app, "settings", json!({})).await.map(|_| ())
  }

  pub async fn items(app: &AppHandle, command: &str, payload: Value) -> Result<Vec<Value>, String> {
    let items = call::<Items>(app, command, payload).await?.items;
    shown().add(&items);
    Ok(items)
  }

  pub async fn thumb(app: &AppHandle, id: &str, size: u32, edit: bool) -> Option<Vec<u8>> {
    use base64::Engine;
    let thumb = call::<Thumb>(app, "thumb", json!({ "id": id, "size": size, "edit": edit })).await.ok()?;
    base64::engine::general_purpose::STANDARD.decode(thumb.jpeg).ok()
  }

  fn own_token(home: &Home, token: &str) -> String {
    format!("{} {token}", home.label)
  }

  pub async fn cancel(home: &Home, token: &str, how: crate::parts::End) {
    let token = own_token(home, token);
    if crate::parts::end(home, &token, how) {
      let _ = call::<Value>(&home.app, "cancel", json!({ "token": token })).await;
    }
  }

  /// By the hub's label: one that takes nothing holds up no file for another.
  fn turns(label: &str) -> Arc<Semaphore> {
    static TURNS: OnceLock<Mutex<HashMap<String, Arc<Semaphore>>>> = OnceLock::new();
    let mut all = TURNS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    all.entry(label.into()).or_insert_with(|| Arc::new(Semaphore::new(BEGUN_MOST))).clone()
  }
  static ROOMS: Rooms = Rooms::new();

  /// The file of it, with the room it takes on the phone where it was not prepared. `parts`: without them it needs and keeps
  /// that in any case, for then nothing else says how many go at once.
  async fn file(home: &Home, id: &str, form: Form, filename: Option<&str>, token: &str, parts: bool) -> Result<(Arc<Prepared>, Option<SemaphorePermit<'static>>), UploadFailure> {
    let (rooms, mut room) = (ROOMS.of(filename), None);
    if !parts {
      let _still = crate::away::still();
      room = rooms.acquire().await.ok();
    }
    loop {
      if let Some(ready) = prepared(home, id, form).await {
        return Ok((ready, room.filter(|_| !parts)));
      }
      if room.is_some() {
        let began = std::time::Instant::now();
        let export: Export = call(&home.app, "export", json!({ "id": id, "token": token, "longest": form.longest, "quality": form.quality() })).await?;
        eprintln!("[vocorum] written for an upload: {} bytes, {} ms", export.size, began.elapsed().as_millis());
        let room = room.filter(|_| !parts || Rooms::keeps(&export.content_type));
        return Ok((Arc::new(Prepared::new(export)), room));
      }
      let _still = crate::away::still();
      room = picked().room(&home.label, &form.mark(id), rooms).await;
    }
  }

  #[allow(clippy::too_many_arguments)]
  pub async fn upload(home: &Home, id: String, form: Form, filename: Option<String>, token: String, progress: Channel<Value>, parts: Option<String>, early: bool) -> Result<Value, UploadFailure> {
    // Two pages may name an upload alike.
    let (token, place, name, turns) = (own_token(home, &token), crate::away::place(&home.label), parts.clone(), turns(&home.label));
    let run = |stop: Arc<Stop>| async {
      let stop = stop;
      let _turn = stop.waits(turns.acquire()).await?.map_err(|_| UploadFailure::from(CANCELLED))?;
      let _busy = crate::away::busy();
      send(home, &id, form, filename, &token, &progress, parts, early, &place, &stop).await
    };
    crate::parts::tries(home, &token, name.as_deref(), run).await
  }

  #[allow(clippy::too_many_arguments)]
  async fn send(home: &Home, id: &str, form: Form, filename: Option<String>, token: &str, progress: &Channel<Value>, parts: Option<String>, early: bool, place: &crate::away::Place, stop: &Stop) -> Result<Value, UploadFailure> {
    let Some(hub) = home.signed_in() else { return Err("Not signed in".into()) };
    let forms = &home.taken_back.forms;
    let form = shown().form(id, parts.as_ref().map_or(form, |name| forms.goes(name, form)));
    let (file, _room) = stop.waits(file(home, id, form, filename.as_deref(), token, parts.is_some())).await??;
    // Not before the file is there: a long film can take minutes, and he who leaves would wait for it each time.
    let begins = parts.is_some().then(crate::away::begins);
    let export = &file.export;
    let total = export.size;
    let name = urlencoding(&filename.filter(|n| !n.trim().is_empty()).unwrap_or(export.name.clone()));
    if let Some(key) = parts {
      let report = progress.clone();
      let part = crate::parts::File { path: export.path.as_ref(), size: total, content_type: &export.content_type, name: &name, key: &key, hash: file.hash.clone(), begins, place, early };
      // No size before its turn: from there on the page counts how long it stands still.
      let sent = |upload: &str, sent: Option<u64>| {
        if sent.is_none() {
          forms.begins(&key, form);
        }
        drop(report.send(json!({ "sent": sent.unwrap_or(0), "total": sent.map_or(0, |_| total), "upload": upload })));
      };
      return crate::parts::send(home, part, sent, stop).await;
    }
    let _ = progress.send(json!({ "sent": 0, "total": total }));
    // A body that is streamed cannot be sent a second time, so the sign-in is checked first.
    let bearer = hub.proved_token().await?;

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
    let _goes_up = hub.line.heard.goes_up(total as usize);
    let request = hub
      .transfers
      .post(hub.url("/client/uploads"))
      .bearer_auth(bearer)
      .header("content-type", &export.content_type)
      .header("content-length", total)
      .header("x-filename", name)
      .body(reqwest::Body::wrap_stream(body))
      .send();
    let response = tokio::select! {
      response = request => response.map_err(|_| UploadFailure::unreached("Can't reach the hub. Check the connection and try again."))?,
      _ = stop.ended() => return Err(CANCELLED.into()),
      _ = crate::away::sleeps() => return Err(UploadFailure::unreached("Vocorum was closed before the hub had the file.")),
    };
    drop(file);
    let status = response.status();
    let body = response.bytes().await.map_err(|_| UploadFailure::unreached("The hub closed the connection."))?;
    let value: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    if status.is_success() {
      return Ok(value);
    }
    Err(UploadFailure::answered(status, &body))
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
        tauri::async_runtime::spawn(async move { crate::reports::event(&crate::homes::own(&app), "memory-warning", reason).await });
      };
      if let Err(error) = app.state::<Photos<Wry>>().listen("memory-warning", heard).await {
        eprintln!("[vocorum] memory warnings are not heard: {error}");
      }
      // The same two numbers as the app leaves the front, for stay.rs.
      let left = app.clone();
      let heard = move |memory: Value| {
        let mb = |key: &str| memory.get(key).and_then(Value::as_u64).unwrap_or(0);
        for home in crate::homes::shell(&left).all() {
          crate::stay::leave(&home, mb("footprintMb"), mb("availableMb"));
        }
      };
      if let Err(error) = app.state::<Photos<Wry>>().listen("left-front", heard).await {
        eprintln!("[vocorum] leaving the front is not heard: {error}");
      }
      // What the picture over the page as he left took (Leaving.swift).
      let left = app.clone();
      let heard = move |told: Value| {
        let line = told.get("line").and_then(Value::as_str).unwrap_or("").to_string();
        eprintln!("[vocorum] still picture: {line}");
        let home = crate::homes::own(&left);
        tauri::async_runtime::spawn(async move { crate::reports::once(&home, "still-picture", line).await });
      };
      if let Err(error) = app.state::<Photos<Wry>>().listen("still-picture", heard).await {
        eprintln!("[vocorum] the still picture is not heard: {error}");
      }
      // An end of the app that was a fault, from iOS at the next start (Endings.swift).
      let ended = app.clone();
      let heard = move |end: Value| {
        let reason = end.get("reason").and_then(Value::as_str).unwrap_or("crash").to_string();
        eprintln!("[vocorum] the app ended by a fault: {reason}");
        let home = crate::homes::own(&ended);
        tauri::async_runtime::spawn(async move { crate::reports::event(&home, "crash", reason).await });
      };
      let photos = app.state::<Photos<Wry>>();
      if let Err(error) = photos.listen("ended", heard).await {
        eprintln!("[vocorum] ends by a fault are not heard: {error}");
      }
      let own = app.clone();
      let heard = move |numbers: Value| {
        let home = crate::homes::own(&own);
        tauri::async_runtime::spawn(async move { crate::reports::event(&home, "day", crate::reports::day(&numbers)).await });
      };
      if let Err(error) = photos.listen("day", heard).await {
        eprintln!("[vocorum] a day's numbers are not heard: {error}");
      }
      let strained = app.clone();
      let heard = move |found: Value| {
        let reason = found.get("reason").and_then(Value::as_str).unwrap_or("").to_string();
        eprintln!("[vocorum] iOS found: {reason}");
        let home = crate::homes::own(&strained);
        tauri::async_runtime::spawn(async move { crate::reports::event(&home, crate::reports::STRAIN, reason).await });
      };
      if let Err(error) = photos.listen("strain", heard).await {
        eprintln!("[vocorum] what iOS finds is not heard: {error}");
      }
      let front = app.clone();
      let heard = move |now: Value| {
        let now = now.get("front").and_then(Value::as_bool) == Some(true);
        crate::stay::front(&crate::homes::own(&front), now);
      };
      if let Err(error) = photos.listen("front", heard).await {
        eprintln!("[vocorum] the front is not heard: {error}");
      }
      let _ = photos.call::<Value>("hearEndings", ()).await;
    });
  }

  /// Below the lock's cover he sees no chat: his hub must not hold back an alert as if he were reading there.
  pub fn lock_covers(app: &AppHandle) {
    let app = app.clone();
    vocorum_photos::lock::watch(move || {
      let front = crate::homes::shell(&app).front();
      tauri::async_runtime::spawn(async move { crate::hubs::looks(&front).await });
    });
  }

  /// Any hub's: a call goes on while he looks at another.
  pub fn call_known(app: &AppHandle) {
    let app = app.clone();
    vocorum_photos::call::known(move || crate::homes::shell(&app).all().iter().any(|home| home.voice.busy()));
  }

  /// A tapped alert (AlertTaps.swift) takes the window to its conversation, also when the tap started
  /// the app: the Swift side keeps the tap until it is taken here, once on hearing of it and once at the
  /// start (a tap that came before this listener did).
  pub fn alert_taps(app: &AppHandle) {
    #[derive(Deserialize)]
    struct Tap {
      channel: Option<String>,
      message: Option<String>,
      hub: Option<String>,
    }
    async fn take(app: AppHandle) {
      match app.state::<Photos<Wry>>().call::<Tap>("takeAlertTap", json!({})).await {
        Ok(Tap { channel: Some(channel), message, hub }) => {
          // An alert of a hub he has left since leads nowhere.
          let id = hub.as_deref().unwrap_or("own");
          if let Some(home) = crate::homes::shell(&app).all().into_iter().find(|h| h.id() == id) {
            crate::go_to(&home, channel, message);
          }
        }
        Ok(_) => {}
        Err(error) => eprintln!("[vocorum] a tapped alert could not be read: {error}"),
      }
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      let told = app.clone();
      let heard = move |_: Value| {
        tauri::async_runtime::spawn(take(told.clone()));
      };
      if let Err(error) = app.state::<Photos<Wry>>().listen("alert-tap", heard).await {
        eprintln!("[vocorum] tapped alerts are not heard: {error}");
      }
      take(app).await;
    });
  }

  // MARK: alerts through Apple (photos/ios/Sources/Push.swift). An app built without them (alerts/ios) says
  // so each time, and nothing here changes anything.

  // The event connection waits for these: an alert is rather shown twice, or an id told later, than held up.
  async fn soon<T: serde::de::DeserializeOwned>(app: &AppHandle, command: &str, payload: Value) -> Option<T> {
    let answer = tokio::time::timeout(std::time::Duration::from_secs(2), call::<T>(app, command, payload)).await;
    answer.map_err(|e| e.to_string()).and_then(|a| a).map_err(|e| eprintln!("[vocorum] {command}: {e}")).ok()
  }

  /// What this hub is told as a connection begins.
  pub async fn alerts_kept(home: &Home) -> crate::events::Kept {
    #[derive(Deserialize)]
    struct There {
      built: bool,
      ids: Vec<String>,
      numbers: Vec<[i64; 2]>,
    }
    let there = soon::<There>(&home.app, "alertsShown", json!({ "on": home.is_own() })).await;
    // No answer in time: a hub that once heard "no number" would forget what this device's page has said.
    there.map_or(crate::events::Kept { badge: true, ..Default::default() }, |t| crate::events::Kept { badge: t.built, ids: super::shown_of(home.id(), t.ids), numbers: t.numbers })
  }

  /// The red number on the icon: what waits at all hubs, as it is when its turn comes.
  pub fn icon_number(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      let _turn = TURN.lock().await;
      // None: not known yet since the start, so what stood there stays.
      let (mut own, mut others, mut order) = (Some(0), Some(0u32), None);
      for home in crate::homes::shell(&app).all().into_iter().filter(|home| home.signed_in().is_some()) {
        let waits = home.counted.load(Ordering::Acquire).then(|| home.unread.load(Ordering::Acquire));
        if home.is_own() {
          (own, order) = (waits, home.order.lock().ok().and_then(|mut order| order.take()));
        } else {
          others = others.zip(waits).map(|(others, waits)| others.saturating_add(waits));
        }
      }
      if let Err(error) = call::<Value>(&app, "iconNumber", json!({ "own": own, "others": others, "order": order })).await {
        eprintln!("[vocorum] the number on the icon: {error}");
      }
    });
  }

  /// Takes the id as shown. False when Apple brought this alert already.
  pub async fn alert_is_new(home: &Home, id: &str) -> bool {
    #[derive(Deserialize)]
    struct New {
      new: bool,
    }
    soon::<New>(&home.app, "alertShown", json!({ "id": super::shown_as(home.id(), id) })).await.is_none_or(|n| n.new)
  }

  /// What the hub is to know: the address and the key its alerts are locked to, or null when alerts are off
  /// here. None: nothing to say (built without, or Apple has given no address yet).
  pub async fn alert_address(app: &AppHandle, on: bool) -> Option<Value> {
    #[derive(Deserialize)]
    struct Address {
      built: bool,
      address: Option<Value>,
    }
    match call::<Address>(app, "alertAddress", json!({ "on": on })).await {
      Ok(Address { built: true, address }) if !on || address.is_some() => Some(address.unwrap_or(Value::Null)),
      Ok(_) => None,
      Err(error) => {
        eprintln!("[vocorum] no address for alerts: {error}");
        None
      }
    }
  }

  /// The chat is in view: its alerts leave the lock screen and Notification Centre.
  pub async fn alerts_read(home: &crate::homes::Home, channel: &str) {
    let hub = if home.is_own() { "" } else { home.id() };
    let _ = call::<Value>(&home.app, "alertsRead", json!({ "channel": channel, "hub": hub })).await;
  }

  /// The alerts of this hub that stand on this device, also those that came through Apple.
  pub async fn alerts_there(home: &crate::homes::Home) -> Vec<Value> {
    #[derive(Deserialize)]
    struct There {
      alerts: Vec<Value>,
    }
    let hub = if home.is_own() { "" } else { home.id() };
    soon::<There>(&home.app, "alertsThere", json!({ "hub": hub })).await.map(|t| t.alerts).unwrap_or_default()
  }

  /// These are over, by the hub's ids.
  pub async fn alerts_over(home: &crate::homes::Home, ids: Vec<String>) {
    let hub = if home.is_own() { "" } else { home.id() };
    let _ = call::<Value>(&home.app, "alertsOver", json!({ "hub": hub, "ids": ids })).await;
  }

  // MARK: video previews (GET /app/photos/video/<id>; the Swift side is VideoPreview.swift)

  #[derive(Deserialize)]
  struct VideoFile {
    path: String,
    ready: bool,
  }

  // The one preparation there is, if any. A request for another id stops it (the newest wins).
  struct Job {
    id: String,
    number: u64,
    stop: Arc<Notify>,
    done: watch::Receiver<Option<Result<(), String>>>,
  }

  fn current() -> &'static Mutex<Option<Job>> {
    static JOB: OnceLock<Mutex<Option<Job>>> = OnceLock::new();
    JOB.get_or_init(Default::default)
  }

  // Held while Swift prepares, so a stopped preparation has ended before the next one begins.
  fn video_turn() -> &'static tokio::sync::Semaphore {
    static TURN: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    TURN.get_or_init(|| tokio::sync::Semaphore::new(1))
  }

  /// Where the preview of `id` is kept and whether it is made. Err: "bad", "denied" or "gone".
  pub async fn video_file(app: &AppHandle, id: &str) -> Result<(std::path::PathBuf, bool), String> {
    let file = call::<VideoFile>(app, "videoCheck", json!({ "id": id })).await?;
    Ok((file.path.into(), file.ready))
  }

  /// Joins the preparation of `id`, or starts it (stopping another one). The receiver gets
  /// Some(Ok) when the file is made, Some(Err(reason)) when it is not.
  pub fn prepare(app: &AppHandle, id: &str) -> watch::Receiver<Option<Result<(), String>>> {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let mut job = current().lock().unwrap();
    if let Some(same) = job.as_ref().filter(|j| j.id == id) {
      return same.done.clone();
    }
    if let Some(older) = job.take() {
      older.stop.notify_one();
    }
    let number = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let (tx, rx) = watch::channel(None);
    let stop = Arc::new(Notify::new());
    *job = Some(Job { id: id.to_string(), number, stop: stop.clone(), done: rx.clone() });
    drop(job);
    let (app, id) = (app.clone(), id.to_string());
    tauri::async_runtime::spawn(async move {
      let result = async {
        let _turn = tokio::select! {
          biased;
          _ = stop.notified() => return Err(CANCELLED.to_string()),
          turn = video_turn().acquire() => turn.map_err(|_| CANCELLED.to_string())?,
        };
        let made = call::<VideoFile>(&app, "videoPrepare", json!({ "id": id, "job": number }));
        tokio::pin!(made);
        tokio::select! {
          made = &mut made => made,
          _ = stop.notified() => {
            let _ = call::<Value>(&app, "videoCancel", json!({ "job": number })).await;
            made.await
          }
        }
      }
      .await;
      if let Ok(made) = &result {
        let path = std::path::PathBuf::from(&made.path);
        if let Some(folder) = path.parent() {
          super::evict(folder, &path, super::PREVIEWS_CAP);
        }
      }
      {
        let mut job = current().lock().unwrap();
        if job.as_ref().is_some_and(|j| j.number == number) {
          *job = None;
        }
      }
      let _ = tx.send(Some(result.map(|_| ())));
    });
    rx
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
pub use ios::{alert_address, alert_is_new, alert_taps, call, call_known, lock_covers, alerts_over, alerts_read, alerts_kept, alerts_there, icon_number, memory_warnings, ready};

/// Text from the iOS side for pairing (see pairing.rs).
#[cfg(target_os = "ios")]
pub async fn scan_text(app: &AppHandle, command: &str) -> Result<Option<String>, String> {
  ios::text(app, command).await
}

/// A plugin command that takes arguments and answers with one text (app_icons.rs).
#[cfg(target_os = "ios")]
pub async fn plugin_text(app: &AppHandle, command: &str, payload: serde_json::Value) -> Result<Option<String>, String> {
  ios::text_with(app, command, payload).await
}

/// The camera reads a QR code: its text, whatever it is, or null when he cancels. "NO_CAMERA: ..." where
/// there is no camera to use (desktops for now). `what` says what he scans, for the words over the picture
/// (Scanner.swift): "connect", else a pairing code.
#[tauri::command]
pub async fn scan_qr(app: AppHandle, what: Option<String>) -> Result<Option<String>, String> {
  #[cfg(target_os = "ios")]
  return ios::text_with(&app, "scanQr", serde_json::json!({ "what": what })).await;
  #[cfg(not(target_os = "ios"))]
  Err((app, what, "NO_CAMERA: scanning needs a phone or tablet; use Enter code.").2.into())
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

/// All library photos and films that lie in the page's message boxes, the newest pick last, as `photos_upload` gets them
/// (feature "photos-ready"): each is prepared, so that at Send it goes at once. An empty list lets go of all. `longest` and
/// `quality` as `photos_upload` will say them ("photos-size"): with other ones each is prepared anew.
#[tauri::command]
pub fn photos_ready(home: Home, ids: Vec<String>, longest: Option<u32>, quality: Option<f64>) {
  let form = crate::forms::Form::of(longest, quality);
  #[cfg(target_os = "ios")]
  ios::ready(&home, ids, form);
  #[cfg(not(target_os = "ios"))]
  drop((home, ids, form));
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn photos_upload(home: Home, id: String, filename: Option<String>, token: String, progress: Channel<serde_json::Value>, parts: Option<String>, longest: Option<u32>, quality: Option<f64>, early: Option<bool>) -> Result<serde_json::Value, UploadFailure> {
  let form = crate::forms::Form::of(longest, quality);
  #[cfg(target_os = "ios")]
  return ios::upload(&home, id, form, filename, token, progress, parts, early == Some(true)).await;
  #[cfg(not(target_os = "ios"))]
  Err((home.is_own(), id, form, filename, token, progress, parts, early, ELSEWHERE).8.into())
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
pub async fn photos_upload_cancel(home: Home, token: String, keep: Option<bool>, rest: Option<bool>) -> Result<(), String> {
  #[cfg(target_os = "ios")]
  {
    use crate::parts::End;
    let how = match (keep, rest) {
      (Some(true), Some(true)) => End::Rests,
      (Some(true), _) => End::GoesOn,
      _ => End::Unwanted,
    };
    ios::cancel(&home, &token, how).await;
  }
  let _ = (home, token, keep, rest);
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

// The previews kept on the device, all together; the oldest used is dropped first. One preview is
// also cut off at this length (VideoPreview.swift), so a very long video's covers its start.
#[cfg(target_os = "ios")]
const PREVIEWS_CAP: u64 = 300 * 1024 * 1024;
// The most one request reads: a player asks for the next piece itself, so the web view (which
// takes a response whole) never holds a long video, and a request it drops cost no more than this.
#[cfg(any(target_os = "ios", test))]
const VIDEO_PIECE: u64 = 4 * 1024 * 1024;

/// GET or HEAD /app/photos/video/<id> ("photos-video", iOS): a preview of a library video for the
/// page, made on the device from what is on it (never downloaded from iCloud): H.264 in MP4, the
/// longer side at most 960 px, no sound track at all. Made once into the app's caches, then served
/// by byte ranges (206 with Content-Range; without a Range, 200 with the whole file when it is at
/// most 4 MB, else 206 with its first 4 MB). A GET waits while it is made; a HEAD answers 202 at
/// once while it is made (and starts it), 200 with its length when it is ready. One is made at a
/// time and a request for another id stops it; whoever waited for that one gets 503 (ask again).
/// 400 a bad id, 403 no access (or, with limited access, not one he shared), 404 gone, not a video
/// or only in iCloud, 405 another method.
pub async fn video(app: &AppHandle, request: Request<Vec<u8>>) -> Reply {
  #[cfg(target_os = "ios")]
  return video_here(app, request).await;
  #[cfg(not(target_os = "ios"))]
  return (plain(StatusCode::NOT_FOUND), app, request).0;
}

#[cfg(target_os = "ios")]
async fn video_here(app: &AppHandle, request: Request<Vec<u8>>) -> Reply {
  let head = match request.method().as_str() {
    "GET" => false,
    "HEAD" => true,
    _ => return Response::builder().status(StatusCode::METHOD_NOT_ALLOWED).header(header::ALLOW, "GET, HEAD").header(header::CACHE_CONTROL, "no-store").body(Cow::Borrowed(&b""[..])).unwrap(),
  };
  let Some(id) = video_id(request.uri().path()) else { return plain(StatusCode::BAD_REQUEST) };
  let range = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).map(str::to_string);
  let path = match ios::video_file(app, &id).await {
    Ok((path, true)) => path,
    Ok((path, false)) => {
      let mut done = ios::prepare(app, &id);
      if head {
        return plain(StatusCode::ACCEPTED);
      }
      let result = done.wait_for(Option::is_some).await.map(|r| r.clone().unwrap_or_else(|| Err(String::new())));
      match result {
        Ok(Ok(())) => path,
        Ok(Err(reason)) => return refusal(&reason),
        Err(_) => return refusal("cancelled"),
      }
    }
    Err(reason) => return refusal(&reason),
  };
  let served = tauri::async_runtime::spawn_blocking(move || serve(&path, head, range.as_deref())).await;
  served.ok().and_then(Result::ok).unwrap_or_else(|| plain(StatusCode::NOT_FOUND))
}

#[cfg(target_os = "ios")]
fn refusal(reason: &str) -> Reply {
  let status = match reason {
    "bad" => StatusCode::BAD_REQUEST,
    "denied" => StatusCode::FORBIDDEN,
    "gone" => StatusCode::NOT_FOUND,
    "cancelled" => {
      return Response::builder().status(StatusCode::SERVICE_UNAVAILABLE).header(header::RETRY_AFTER, "1").header(header::CACHE_CONTROL, "no-store").body(Cow::Borrowed(&b""[..])).unwrap();
    }
    _ => StatusCode::INTERNAL_SERVER_ERROR,
  };
  plain(status)
}

/// The id in /app/photos/video/<id>: one that photos_recent gives (URL-safe base64), percent-decoded
/// as encodeURIComponent wrote it. A picker's "pick-" id is not one.
#[cfg(any(target_os = "ios", test))]
fn video_id(path: &str) -> Option<String> {
  let raw = path.strip_prefix("/app/photos/video/")?.as_bytes();
  let mut id = Vec::with_capacity(raw.len());
  let mut at = 0;
  while at < raw.len() {
    if raw[at] == b'%' {
      let hex = std::str::from_utf8(raw.get(at + 1..at + 3)?).ok()?;
      id.push(u8::from_str_radix(hex, 16).ok()?);
      at += 3;
    } else {
      id.push(raw[at]);
      at += 1;
    }
  }
  let id = String::from_utf8(id).ok()?;
  let fits = (1..=512).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
  (fits && !id.starts_with("pick-")).then_some(id)
}

/// The bytes a request gets of a file of `total` bytes: (first, last, partial), or None for 416.
#[cfg(any(target_os = "ios", test))]
fn span(range: Option<&str>, total: u64) -> Option<(u64, u64, bool)> {
  let whole = || Some((0, total.min(VIDEO_PIECE).saturating_sub(1), total > VIDEO_PIECE));
  // A Range this does not understand (another unit, several ranges) is ignored, as HTTP allows.
  let Some((first, last)) = range.and_then(|r| r.trim().strip_prefix("bytes=")).filter(|s| !s.contains(',')).and_then(|s| s.split_once('-')) else {
    return whole();
  };
  let (first, last) = (first.trim(), last.trim());
  let (start, end) = if first.is_empty() {
    let Ok(suffix) = last.parse::<u64>() else { return whole() };
    if suffix == 0 || total == 0 {
      return None;
    }
    (total - suffix.min(total), total - 1)
  } else {
    let Ok(start) = first.parse::<u64>() else { return whole() };
    let end = if last.is_empty() {
      u64::MAX
    } else {
      match last.parse::<u64>() {
        Ok(end) if end >= start => end,
        _ => return whole(),
      }
    };
    if start >= total {
      return None;
    }
    (start, end.min(total - 1))
  };
  Some((start, end.min(start + VIDEO_PIECE - 1), true))
}

/// Answers from the preview file, reading only the bytes asked for.
#[cfg(any(target_os = "ios", test))]
fn serve(path: &std::path::Path, head: bool, range: Option<&str>) -> std::io::Result<Reply> {
  use std::io::{Read, Seek, SeekFrom};
  let mut file = std::fs::File::open(path)?;
  let total = file.metadata()?.len();
  // Last used now: the cache drops the previews used longest ago first.
  let _ = file.set_modified(std::time::SystemTime::now());
  let reply = Response::builder()
    .header(header::CONTENT_TYPE, "video/mp4")
    .header(header::ACCEPT_RANGES, "bytes")
    .header(header::CACHE_CONTROL, "private, max-age=3600")
    .header("x-content-type-options", "nosniff");
  if head {
    return Ok(reply.status(StatusCode::OK).header(header::CONTENT_LENGTH, total).body(Cow::Borrowed(&b""[..])).unwrap());
  }
  let Some((first, last, partial)) = span(range, total) else {
    return Ok(reply.status(StatusCode::RANGE_NOT_SATISFIABLE).header(header::CONTENT_RANGE, format!("bytes */{total}")).body(Cow::Borrowed(&b""[..])).unwrap());
  };
  let mut body = vec![0u8; if total == 0 { 0 } else { (last - first + 1) as usize }];
  file.seek(SeekFrom::Start(first))?;
  file.read_exact(&mut body)?;
  let reply = if partial { reply.status(StatusCode::PARTIAL_CONTENT).header(header::CONTENT_RANGE, format!("bytes {first}-{last}/{total}")) } else { reply.status(StatusCode::OK) };
  Ok(reply.body(Cow::Owned(body)).unwrap())
}

/// Drops the previews used longest ago until those in `folder` fit in `cap` bytes; never `keep`.
#[cfg(any(target_os = "ios", test))]
fn evict(folder: &std::path::Path, keep: &std::path::Path, cap: u64) {
  let Ok(entries) = std::fs::read_dir(folder) else { return };
  let mut files: Vec<(std::time::SystemTime, u64, std::path::PathBuf)> = entries
    .flatten()
    .filter(|e| e.path().extension().is_some_and(|x| x == "mp4"))
    .filter_map(|e| {
      let meta = e.metadata().ok()?;
      Some((meta.modified().ok()?, meta.len(), e.path()))
    })
    .collect();
  let mut total: u64 = files.iter().map(|f| f.1).sum();
  files.sort();
  for (_, size, path) in files {
    if total <= cap {
      break;
    }
    if path != keep && std::fs::remove_file(&path).is_ok() {
      total -= size;
    }
  }
}

#[cfg(test)]
mod upload_failure_tests {
  use super::UploadFailure;
  use crate::hub::HubError;
  use reqwest::StatusCode;
  use serde_json::json;

  // As the page gets it.
  fn said(failure: UploadFailure) -> serde_json::Value {
    serde_json::to_value(failure).unwrap()
  }

  #[test]
  fn a_refused_upload_says_its_status_beside_the_words_however_they_are_worded() {
    // The hub's own reason: the words say no status, the number is beside them.
    assert_eq!(
      said(UploadFailure::answered(StatusCode::SERVICE_UNAVAILABLE, br#"{"error":"The hub is restarting. Try again in a moment."}"#)),
      json!({ "status": 503, "message": "The hub is restarting. Try again in a moment." })
    );
    // No reason: the app's words, the same ones wherever the refusal came.
    assert_eq!(said(UploadFailure::answered(StatusCode::SERVICE_UNAVAILABLE, b"")), json!({ "status": 503, "message": "The hub answered 503." }));
    // Refused at the sign-in before the upload.
    assert_eq!(said(HubError::Answered(503, "The hub answered 503.".into()).into()), json!({ "status": 503, "message": "The hub answered 503." }));
  }

  #[test]
  fn an_upload_the_hub_never_answered_says_0_and_a_reason_on_this_device_says_no_status() {
    let unreached = "Can't reach the hub. Check the connection and try again.";
    assert_eq!(said(HubError::Unreachable(unreached.into()).into()), json!({ "status": 0, "message": unreached }));
    assert_eq!(said(UploadFailure::unreached("The hub closed the connection.")), json!({ "status": 0, "message": "The hub closed the connection." }));
    // Nothing to send again: the hub no longer accepts this device, the key store, the photo
    // library, a stop the person asked for.
    assert_eq!(said(HubError::Removed("This device was removed.".into()).into()), json!({ "message": "This device was removed." }));
    assert_eq!(said(HubError::Other("The saved device key is damaged.".into()).into()), json!({ "message": "The saved device key is damaged." }));
    assert_eq!(said("cancelled".into()), json!({ "message": "cancelled" }));
  }

  // The contract with the page (web/src/photos.ts reads it so): `status`, when there, is a JSON
  // number, a whole one, and either 0 or an HTTP status 100 to 599; never text, never another number.
  // A status the page would not take as one is left out, so the shell and the page agree on what it is.
  #[test]
  fn status_is_always_a_number_0_or_100_to_599_and_never_text() {
    let stranger = StatusCode::from_u16(799).unwrap();
    let all = [
      UploadFailure::unreached("Can't reach the hub."),
      UploadFailure::answered(StatusCode::SERVICE_UNAVAILABLE, b""),
      UploadFailure::answered(StatusCode::CONTINUE, b""),
      UploadFailure::answered(StatusCode::from_u16(599).unwrap(), b""),
      UploadFailure::answered(stranger, b""),
      HubError::Unreachable("No way to the hub.".into()).into(),
      HubError::Answered(503, "The hub answered 503.".into()).into(),
      HubError::Answered(799, "The hub answered 799.".into()).into(),
      HubError::Answered(42, "The hub answered 42.".into()).into(),
      HubError::Removed("Removed.".into()).into(),
      HubError::Other("Here.".into()).into(),
      "cancelled".into(),
    ];
    for f in all {
      let v = said(f.clone());
      assert!(v["message"].is_string(), "{v}");
      match v.get("status") {
        None => {}
        Some(n) => {
          let n = n.as_u64().unwrap_or_else(|| panic!("status not a whole number: {v}"));
          assert!(n == 0 || (100..=599).contains(&n), "status the page does not take: {v}");
        }
      }
    }
    // A status out of that range keeps its words and has none beside them.
    assert_eq!(said(UploadFailure::answered(stranger, b"")), json!({ "message": "The hub answered 799." }));
    assert_eq!(said(HubError::Answered(799, "The hub answered 799.".into()).into()), json!({ "message": "The hub answered 799." }));
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_hub_hears_only_of_its_own_alerts_and_the_same_id_at_two_hubs_is_two_alerts() {
    let further = "00112233445566778899aabbccddeeff";
    let kept: Vec<String> = [("own", "a"), (further, "b"), ("own", "c"), (further, "a")].iter().map(|(hub, id)| shown_as(hub, id)).collect();
    assert_eq!(kept.iter().collect::<std::collections::HashSet<_>>().len(), 4);
    assert_eq!((shown_of("own", kept.clone()), shown_of(further, kept)), (vec!["a".to_string(), "c".into()], vec!["b".to_string(), "a".into()]));
    // What an app from before, or the alert extension, has noted.
    assert_eq!((shown_of("own", vec!["x".into()]), shown_of(further, vec!["x".into()])), (vec!["x".to_string()], vec![]));
  }

  #[test]
  fn a_video_id_is_a_library_id_and_nothing_else() {
    assert_eq!(video_id("/app/photos/video/QUJDLTEyMy9MMC8wMDE").as_deref(), Some("QUJDLTEyMy9MMC8wMDE"));
    assert_eq!(video_id("/app/photos/video/QUJD%2D_x").as_deref(), Some("QUJD-_x"));
    for bad in ["/app/photos/video/", "/app/photos/video/..%2Fx", "/app/photos/video/a%20b", "/app/photos/video/a/b", "/app/photos/video/%zz", "/app/photos/video/pick-1234", "/app/photos/thumb/abc"] {
      assert_eq!(video_id(bad), None, "{bad}");
    }
    assert_eq!(video_id(&format!("/app/photos/video/{}", "a".repeat(513))), None);
  }

  #[test]
  fn ranges_are_read_as_asked_and_capped() {
    const MB: u64 = 1024 * 1024;
    assert_eq!(span(None, 1000), Some((0, 999, false)));
    assert_eq!(span(None, 10 * MB), Some((0, 4 * MB - 1, true)));
    assert_eq!(span(Some("bytes=0-1"), 1000), Some((0, 1, true)));
    assert_eq!(span(Some("bytes=100-"), 1000), Some((100, 999, true)));
    assert_eq!(span(Some("bytes=100-5000"), 1000), Some((100, 999, true)));
    assert_eq!(span(Some("bytes=-100"), 1000), Some((900, 999, true)));
    assert_eq!(span(Some("bytes=-5000"), 1000), Some((0, 999, true)));
    assert_eq!(span(Some("bytes=0-"), 10 * MB), Some((0, 4 * MB - 1, true)));
    assert_eq!(span(Some("bytes=1000-"), 1000), None);
    assert_eq!(span(Some("bytes=-0"), 1000), None);
    assert_eq!(span(Some("bytes=5-2"), 1000), Some((0, 999, false)));
    assert_eq!(span(Some("bytes=0-1,5-6"), 1000), Some((0, 999, false)));
    assert_eq!(span(Some("items=0-1"), 1000), Some((0, 999, false)));
  }

  #[test]
  fn a_range_is_served_from_the_file() {
    let dir = std::env::temp_dir().join(format!("vocorum-video-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("a.mp4");
    let bytes: Vec<u8> = (0..5000u32).map(|i| (i % 251) as u8).collect();
    std::fs::write(&path, &bytes).unwrap();
    let r = serve(&path, false, Some("bytes=100-199")).unwrap();
    assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 100-199/5000");
    assert_eq!(r.headers()[header::CACHE_CONTROL], "private, max-age=3600");
    assert_eq!(&r.body()[..], &bytes[100..200]);
    let r = serve(&path, false, None).unwrap();
    assert_eq!((r.status(), r.body().len()), (StatusCode::OK, 5000));
    let r = serve(&path, true, None).unwrap();
    assert_eq!((r.status(), r.body().len(), r.headers()[header::CONTENT_LENGTH].to_str().unwrap()), (StatusCode::OK, 0, "5000"));
    let r = serve(&path, false, Some("bytes=5000-")).unwrap();
    assert_eq!((r.status(), r.headers()[header::CONTENT_RANGE].to_str().unwrap()), (StatusCode::RANGE_NOT_SATISFIABLE, "bytes */5000"));
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn the_cache_drops_the_oldest_used_first_and_never_the_new_one() {
    let dir = std::env::temp_dir().join(format!("vocorum-evict-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let at = |secs| std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(secs);
    for (name, secs) in [("old.mp4", 1), ("mid.mp4", 2), ("new.mp4", 3), ("big.mp4", 0)] {
      std::fs::write(dir.join(name), vec![0u8; if name == "big.mp4" { 500 } else { 100 }]).unwrap();
      std::fs::File::options().write(true).open(dir.join(name)).unwrap().set_modified(at(secs)).unwrap();
    }
    std::fs::write(dir.join("x.part"), vec![0u8; 1000]).unwrap();
    evict(&dir, &dir.join("big.mp4"), 700);
    let mut left: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    left.sort();
    assert_eq!(left, ["big.mp4", "mid.mp4", "new.mp4", "x.part"]);
    std::fs::remove_dir_all(&dir).unwrap();
  }
}
