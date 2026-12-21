// UI over the air: the page's files can come from a UI bundle the hub hands out, instead of the
// ones built into the app, so an interface change reaches the app without a reinstall.
//
// The hub only stores and serves bundles; it cannot make one. A bundle is accepted only when its
// manifest carries an ed25519 signature from the key compiled into this build (VOCORUM_UI_PUBKEY;
// a build without it has no loader), names a sequence number above every one this app has run, a
// shell version range that includes this app, and the server API the hub reports; and every file
// matches the hash the manifest gives. Files are checked again when the app starts, and a file the
// manifest does not name is never served. The page keeps its own origin, so its policy
// (`script-src 'self' 'wasm-unsafe-eval'`) is unchanged.
//
// A new bundle waits until the page chooses to move (when that costs the person nothing, as a
// browser tab moves to a new build), or until the app next starts: a start has nothing on screen
// to move under him, so it takes a waiting bundle at once. Either way the bundle is then on trial:
// it becomes the "good" one only when its own page has booted and mounted. Only the page's own
// code can say so (web/src/fresh.ts): what the app could read from outside is also there in a page
// whose script never ran (index.html carries a splash). If that does not happen within 20 s with a window on screen, or
// the app is closed first after a window opened, the app goes back to the last good bundle, or to
// its built-in files. Time in the background does not count: a page that is not shown may not run
// at all, and an app started in the background has no page until a window opens.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::State;

pub const PUBKEY: Option<&str> = option_env!("VOCORUM_UI_PUBKEY");
const TRIAL: Duration = Duration::from_secs(20);
const MAX_BUNDLE: u64 = 64 * 1024 * 1024;

/// The sequence number of the UI built into this app: no bundle at or below it is taken.
pub fn builtin_seq() -> u64 {
  option_env!("VOCORUM_UI_SEQ").and_then(|s| s.parse().ok()).unwrap_or(0)
}

#[derive(Deserialize, Clone, Debug)]
pub struct Range {
  pub min: String,
  pub max: String,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Manifest {
  pub seq: u64,
  pub commit: String,
  pub shell: Range,
  pub hub_api: serde_json::Value,
  pub bundle_sha256: String,
  pub files: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
struct Saved {
  current: Option<u64>,
  good: Option<u64>,
  trial: Option<u64>,
  ready: Option<u64>,
  highest: u64,
  // Whether the bundle on trial has had a window to draw in. One that never had (the app started
  // in the background and was closed there) has not failed anything yet.
  #[serde(default)]
  trial_shown: bool,
}

impl Saved {
  // What a start makes of the state the last run left.
  fn at_start(&mut self) {
    // A bundle still on trial when the app last closed, though it had a window, never drew: it is
    // not taken again. One that never had a window stays on trial.
    if let Some(trial) = self.trial {
      if self.trial_shown {
        eprintln!("[vocorum] UI bundle {trial} did not load before the app closed; back to the last good one");
        self.trial = None;
        self.current = self.good;
      }
    }
    // A bundle that was downloaded and waiting is taken now, on trial (see `start`).
    if let Some(ready) = self.ready.take() {
      self.current = Some(ready);
      self.trial = Some(ready);
    }
    self.trial_shown = false;
  }
}

struct Active {
  seq: u64,
  commit: String,
  root: PathBuf,
  files: BTreeMap<String, String>,
}

pub struct Bundles {
  dir: PathBuf,
  saved: Mutex<Saved>,
  active: Mutex<Option<Active>>,
}

fn version(v: &str) -> Option<(u64, u64, u64)> {
  let mut parts = v.trim().split('.').map(|p| p.parse::<u64>().ok());
  Some((parts.next()??, parts.next()??, parts.next()??))
}

fn in_range(range: &Range, app: &str) -> bool {
  match (version(&range.min), version(&range.max), version(app)) {
    (Some(min), Some(max), Some(app)) => min <= app && app <= max,
    _ => false,
  }
}

fn hex(bytes: &[u8]) -> String {
  bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Checks the signature over the exact manifest bytes with the compiled-in key.
pub fn verify(key: &str, manifest: &[u8], signature: &str) -> Result<Manifest, String> {
  let key: [u8; 32] = B64.decode(key.trim()).ok().and_then(|k| k.try_into().ok()).ok_or("bad UI key in this build")?;
  let key = VerifyingKey::from_bytes(&key).map_err(|_| "bad UI key in this build")?;
  let signature: [u8; 64] = B64.decode(signature.trim()).ok().and_then(|s| s.try_into().ok()).ok_or("malformed signature")?;
  key.verify_strict(manifest, &Signature::from_bytes(&signature)).map_err(|_| "the signature does not match")?;
  let manifest: Manifest = serde_json::from_slice(manifest).map_err(|e| format!("unreadable manifest: {e}"))?;
  if manifest.files.is_empty() || !manifest.files.contains_key("index.html") {
    return Err("the manifest names no index.html".into());
  }
  for (path, hash) in &manifest.files {
    if !safe(path) || hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) {
      return Err(format!("bad entry in the manifest: {path}"));
    }
  }
  Ok(manifest)
}

// A relative path with plain parts only: no "..", no root, no drive, no backslashes.
fn safe(path: &str) -> bool {
  !path.is_empty() && !path.contains('\\') && Path::new(path).components().all(|c| matches!(c, Component::Normal(_)))
}

/// Unpacks a gzip'd tar into `into`, keeping exactly the manifest's files with their hashes.
pub fn unpack(archive: &[u8], manifest: &Manifest, into: &Path) -> Result<(), String> {
  if hex(&Sha256::digest(archive)) != manifest.bundle_sha256 {
    return Err("the bundle's hash does not match the manifest".into());
  }
  let _ = std::fs::remove_dir_all(into);
  std::fs::create_dir_all(into).map_err(|e| e.to_string())?;
  let mut seen = BTreeMap::new();
  let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(archive));
  for entry in tar.entries().map_err(|e| e.to_string())? {
    let mut entry = entry.map_err(|e| e.to_string())?;
    let kind = entry.header().entry_type();
    let raw = entry.path().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
    let path = raw.trim_start_matches("./").trim_end_matches('/').to_string();
    if kind.is_dir() || path.is_empty() {
      continue;
    }
    if !kind.is_file() || !safe(&path) {
      return Err(format!("the bundle holds something other than a plain file: {raw}"));
    }
    let Some(want) = manifest.files.get(&path) else { return Err(format!("the bundle holds a file the manifest does not name: {path}")) };
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if &hex(&Sha256::digest(&bytes)) != want {
      return Err(format!("{path} does not match its hash"));
    }
    let to = into.join(&path);
    std::fs::create_dir_all(to.parent().unwrap_or(into)).map_err(|e| e.to_string())?;
    std::fs::write(&to, &bytes).map_err(|e| e.to_string())?;
    seen.insert(path, ());
  }
  if seen.len() != manifest.files.len() {
    return Err("the bundle lacks files the manifest names".into());
  }
  Ok(())
}

impl Bundles {
  pub fn new(dir: &Path, app_version: &str) -> Bundles {
    let dir = dir.join("ui");
    // A bundle whose download the last close cut off. No store runs yet, and `prune` leaves these alone.
    for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
      if entry.file_name().to_string_lossy().ends_with(".tmp") && entry.path().is_dir() {
        let _ = std::fs::remove_dir_all(entry.path());
      }
    }
    let mut saved: Saved = std::fs::read(dir.join("state.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    saved.at_start();
    let bundles = Bundles { dir, saved: Mutex::new(saved), active: Mutex::new(None) };
    bundles.choose(app_version);
    bundles
  }

  fn save(&self, saved: &Saved) {
    let _ = std::fs::create_dir_all(&self.dir);
    let tmp = self.dir.join("state.json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec(saved).unwrap_or_default()).is_ok() {
      let _ = std::fs::rename(&tmp, self.dir.join("state.json"));
    }
  }

  // Loads a stored bundle after checking its signature again and every file's hash.
  fn load(&self, seq: u64, app_version: &str) -> Result<Active, String> {
    let key = PUBKEY.ok_or("no UI key")?;
    let root = self.dir.join(seq.to_string());
    let manifest = std::fs::read(root.join("manifest.json")).map_err(|e| e.to_string())?;
    let signature = std::fs::read_to_string(root.join("manifest.sig")).map_err(|e| e.to_string())?;
    let manifest = verify(key, &manifest, &signature)?;
    if manifest.seq != seq || seq <= builtin_seq() || !in_range(&manifest.shell, app_version) {
      return Err(format!("bundle {seq} is not for this app"));
    }
    for (path, hash) in &manifest.files {
      let bytes = std::fs::read(root.join("files").join(path)).map_err(|e| format!("{path}: {e}"))?;
      if &hex(&Sha256::digest(&bytes)) != hash {
        return Err(format!("{path} changed on disk"));
      }
    }
    Ok(Active { seq, commit: manifest.commit, root: root.join("files"), files: manifest.files })
  }

  // The bundle to serve: the current one if it still checks out, else the last good one, else none
  // (the built-in files).
  fn choose(&self, app_version: &str) {
    let mut saved = self.saved.lock().unwrap();
    let mut active = None;
    for seq in [saved.current, saved.good].into_iter().flatten() {
      match self.load(seq, app_version) {
        Ok(a) => {
          active = Some(a);
          break;
        }
        Err(error) => eprintln!("[vocorum] UI bundle {seq} is not used: {error}"),
      }
    }
    saved.current = active.as_ref().map(|a| a.seq);
    // A trial is of the bundle being served: one that did not check out is no trial.
    if saved.trial != saved.current {
      saved.trial = None;
      saved.trial_shown = false;
    }
    if saved.good.is_some_and(|g| Some(g) != saved.current && self.load(g, app_version).is_err()) {
      saved.good = saved.current;
    }
    self.save(&saved);
    *self.active.lock().unwrap() = active;
    self.prune(&saved);
  }

  fn prune(&self, saved: &Saved) {
    let keep: Vec<String> = [saved.current, saved.good, saved.trial, saved.ready].into_iter().flatten().map(|s| s.to_string()).collect();
    if let Ok(entries) = std::fs::read_dir(&self.dir) {
      for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // `<seq>.tmp` is a bundle being stored: a page that draws or a trial that ends meanwhile prunes too.
        if entry.path().is_dir() && !keep.contains(&name) && !name.ends_with(".tmp") {
          let _ = std::fs::remove_dir_all(entry.path());
        }
      }
    }
  }

  /// The bundled file for a page path, if a bundle is active. `None`: serve the built-in files.
  /// `Some(None)`: a bundle is active and has no such file.
  pub fn file(&self, path: &str) -> Option<Option<Vec<u8>>> {
    let active = self.active.lock().unwrap();
    let active = active.as_ref()?;
    let path = path.trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let Some(hash) = active.files.get(path) else { return Some(None) };
    let bytes = std::fs::read(active.root.join(path)).ok()?;
    Some((&hex(&Sha256::digest(&bytes)) == hash).then_some(bytes))
  }

  pub fn running_commit(&self) -> Option<String> {
    self.active.lock().unwrap().as_ref().map(|a| a.commit.clone())
  }

  pub fn running(&self) -> Option<u64> {
    self.active.lock().unwrap().as_ref().map(|a| a.seq)
  }

  pub fn ready(&self) -> Option<u64> {
    self.saved.lock().unwrap().ready
  }

  fn trial(&self) -> Option<u64> {
    self.saved.lock().unwrap().trial
  }

  /// A window is on screen: the bundle on trial, if any, has its chance to draw from now. Kept on
  /// disk at once, so a page that takes the app down as it draws is not tried again at the next start.
  pub fn shown(&self) {
    let mut saved = self.saved.lock().unwrap();
    if saved.trial.is_some() && !saved.trial_shown {
      saved.trial_shown = true;
      self.save(&saved);
    }
  }

  /// The ready bundle, when it is taken as soon as it is stored: with no window (the app lives in the
  /// tray, or its window was closed) no page moves under the person, as at a start. Without this an
  /// app kept in the tray waits for a click to take each new UI, and opens on an old one.
  #[cfg(desktop)]
  pub fn takes_at_once(&self, window_open: bool) -> Option<u64> {
    if window_open { None } else { self.saved.lock().unwrap().ready }
  }

  /// The page chose to move to the ready bundle: it is served from now on, on trial.
  pub fn apply(&self, app_version: &str) -> Result<u64, String> {
    let mut saved = self.saved.lock().unwrap();
    let seq = saved.ready.ok_or("no UI update is ready")?;
    let active = self.load(seq, app_version)?;
    saved.ready = None;
    saved.trial = Some(seq);
    saved.trial_shown = false;
    saved.current = Some(seq);
    self.save(&saved);
    *self.active.lock().unwrap() = Some(active);
    Ok(seq)
  }

  /// The page has booted and drawn: a bundle on trial becomes the good one.
  pub fn loaded(&self) -> Option<u64> {
    let mut saved = self.saved.lock().unwrap();
    let running = self.running();
    if saved.trial.is_some() && saved.trial == running {
      saved.trial = None;
      saved.trial_shown = false;
      saved.good = running;
      saved.highest = saved.highest.max(running.unwrap_or(0));
      self.save(&saved);
      self.prune(&saved);
      return running;
    }
    None
  }

  /// A trial that never reported loading: back to the last good bundle or the built-in files.
  fn fail_trial(&self, seq: u64, app_version: &str) -> bool {
    {
      let mut saved = self.saved.lock().unwrap();
      if saved.trial != Some(seq) {
        return false;
      }
      saved.trial = None;
      saved.trial_shown = false;
      saved.current = saved.good;
      saved.highest = saved.highest.max(seq);
      self.save(&saved);
    }
    self.choose(app_version);
    true
  }

  fn floor(&self) -> u64 {
    let saved = self.saved.lock().unwrap();
    [saved.highest, builtin_seq(), self.running().unwrap_or(0), saved.ready.unwrap_or(0)].into_iter().max().unwrap_or(0)
  }

  // Stores a verified bundle as ready for the page to move to.
  fn store(&self, manifest_bytes: &[u8], signature: &str, manifest: &Manifest, archive: &[u8]) -> Result<(), String> {
    let root = self.dir.join(manifest.seq.to_string());
    let tmp = self.dir.join(format!("{}.tmp", manifest.seq));
    let _ = std::fs::remove_dir_all(&tmp);
    let staged = unpack(archive, manifest, &tmp.join("files"))
      .and_then(|()| std::fs::write(tmp.join("manifest.json"), manifest_bytes).map_err(|e| e.to_string()))
      .and_then(|()| std::fs::write(tmp.join("manifest.sig"), signature).map_err(|e| e.to_string()));
    if let Err(error) = staged {
      let _ = std::fs::remove_dir_all(&tmp);
      return Err(error);
    }
    // Every prune holds `saved`: the bundle is never on disk under its number without being the ready one.
    let mut saved = self.saved.lock().unwrap();
    let _ = std::fs::remove_dir_all(&root);
    if let Err(error) = std::fs::rename(&tmp, &root) {
      let _ = std::fs::remove_dir_all(&tmp);
      return Err(error.to_string());
    }
    saved.ready = Some(manifest.seq);
    self.save(&saved);
    self.prune(&saved);
    Ok(())
  }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Offer {
  manifest: String,
  signature: String,
  hub_api: serde_json::Value,
}

// One check at a time: the timer, the hub's announcement and a new connection may ask together.
static CHECKING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

// One check: fetch the hub's newest manifest, and the bundle when it is new and checks out.
async fn check(app: &AppHandle) -> Result<(), String> {
  let Some(key) = PUBKEY else { return Ok(()) };
  let _one = CHECKING.lock().await;
  let state = app.state::<State>();
  let Some(hub) = state.hub().filter(|h| !h.config.signed_out) else { return Ok(()) };
  let response = hub.send(reqwest::Method::GET, "/client/ui/manifest", Default::default(), Vec::new()).await.map_err(|e| e.message())?;
  if response.status() == reqwest::StatusCode::NOT_FOUND || response.status() == reqwest::StatusCode::NO_CONTENT {
    return Ok(());
  }
  let offer: Offer = response.json().await.map_err(|e| e.to_string())?;
  let manifest = match verify(key, offer.manifest.as_bytes(), &offer.signature) {
    Ok(m) => m,
    Err(error) => {
      crate::reports::send(app, serde_json::json!({ "seq": null, "status": "refused", "reason": error })).await;
      return Err(error);
    }
  };
  let bundles = &state.bundles;
  if manifest.seq <= bundles.floor() {
    return Ok(());
  }
  let app_version = app.package_info().version.to_string();
  if !in_range(&manifest.shell, &app_version) {
    return Ok(());
  }
  if manifest.hub_api != offer.hub_api {
    return Ok(());
  }
  let response = hub.send(reqwest::Method::GET, &format!("/client/ui/bundle/{}", manifest.bundle_sha256), Default::default(), Vec::new()).await.map_err(|e| e.message())?;
  if !response.status().is_success() || response.content_length().is_some_and(|n| n > MAX_BUNDLE) {
    return Err(format!("bundle {} could not be fetched ({})", manifest.seq, response.status()));
  }
  let archive = response.bytes().await.map_err(|e| e.to_string())?;
  if let Err(error) = bundles.store(offer.manifest.as_bytes(), &offer.signature, &manifest, &archive) {
    crate::reports::send(app, serde_json::json!({ "seq": manifest.seq, "status": "refused", "reason": error })).await;
    return Err(error);
  }
  #[cfg(desktop)]
  if bundles.takes_at_once(app.get_webview_window(crate::MAIN).is_some()).is_some() {
    apply(app)?;
  }
  Ok(())
}

/// A check at once: when the hub announces a new bundle (the UI_BUNDLE event), and each time the
/// event stream connects, since an announcement made while this app was not connected (asleep, a
/// network change, the hub restarting after the signer wrote the bundle) is never sent again.
pub fn check_now(app: AppHandle) {
  if PUBKEY.is_none_or(str::is_empty) {
    return;
  }
  tauri::async_runtime::spawn(async move {
    if let Err(error) = check(&app).await {
      eprintln!("[vocorum] UI update check: {error}");
    }
  });
}

/// Checks shortly after start and every ten minutes. Nothing at all without a UI key.
pub fn start(app: AppHandle) {
  if PUBKEY.is_none_or(str::is_empty) {
    return;
  }
  // A bundle taken at this start is on trial from now.
  if let Some(seq) = app.state::<State>().bundles.trial() {
    watch_trial(&app, seq);
  }
  tauri::async_runtime::spawn(async move {
    tokio::time::sleep(Duration::from_secs(15)).await;
    loop {
      if let Err(error) = check(&app).await {
        eprintln!("[vocorum] UI update check: {error}");
      }
      tokio::time::sleep(Duration::from_secs(600)).await;
    }
  });
}

/// The page moves to the ready bundle, on trial.
pub fn apply(app: &AppHandle) -> Result<u64, String> {
  let seq = app.state::<State>().bundles.apply(&app.package_info().version.to_string())?;
  if on_screen(app) {
    app.state::<State>().bundles.shown();
  }
  watch_trial(app, seq);
  Ok(seq)
}

/// One second of a trial. Only a second with a window on screen counts: a page that is not shown draws
/// nothing (the app started in the background), and a trial that ran out there refused a good bundle
/// for good (11 Dec). True when the trial is over.
fn trial_tick(shown: &mut Duration, visible: bool) -> bool {
  if visible {
    *shown += Duration::from_secs(1);
  }
  *shown >= TRIAL
}

// Whether any window of the app is on screen (a phone's one window is, while the app runs).
fn on_screen(app: &AppHandle) -> bool {
  app.webview_windows().values().any(|w| {
    #[cfg(desktop)]
    let minimized = w.is_minimized().unwrap_or(false);
    #[cfg(not(desktop))]
    let minimized = false;
    w.is_visible().unwrap_or(true) && !minimized
  })
}

// If the page of a bundle on trial has not drawn within 20 s on screen, the app goes back.
fn watch_trial(app: &AppHandle, seq: u64) {
  let version = app.package_info().version.to_string();
  let app = app.clone();
  tauri::async_runtime::spawn(async move {
    let mut shown = Duration::ZERO;
    loop {
      tokio::time::sleep(Duration::from_secs(1)).await;
      // Confirmed, or another bundle took its place.
      if app.state::<State>().bundles.trial() != Some(seq) {
        return;
      }
      let visible = on_screen(&app);
      if visible {
        app.state::<State>().bundles.shown();
      }
      if trial_tick(&mut shown, visible) {
        break;
      }
    }
    if app.state::<State>().bundles.fail_trial(seq, &version) {
      eprintln!("[vocorum] UI bundle {seq} did not draw within {}s; back to the last good one", TRIAL.as_secs());
      crate::reports::send(&app, serde_json::json!({ "seq": seq, "status": "fell-back", "reason": "the page did not draw within 20 s" })).await;
      for window in app.webview_windows().values() {
        let _ = window.eval("location.reload()");
      }
    }
  });
}

/// The page has drawn on the running bundle: noted at once; the hub hears of it on its own task, so
/// `ui_loaded` never waits on the network.
pub fn loaded(app: &AppHandle) {
  let bundles = &app.state::<State>().bundles;
  bundles.loaded();
  if let Some(seq) = bundles.running() {
    let (app, body) = (app.clone(), serde_json::json!({ "seq": seq, "commit": bundles.running_commit(), "status": "loaded" }));
    tauri::async_runtime::spawn(async move { crate::reports::send(&app, body).await });
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use ed25519_dalek::{Signer, SigningKey};

  fn bundle(files: &[(&str, &[u8])]) -> (Vec<u8>, BTreeMap<String, String>) {
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
    let mut hashes = BTreeMap::new();
    for (path, bytes) in files {
      let mut header = tar::Header::new_gnu();
      header.set_size(bytes.len() as u64);
      header.set_mode(0o644);
      header.set_cksum();
      tar.append_data(&mut header, path, *bytes).unwrap();
      hashes.insert(path.to_string(), hex(&Sha256::digest(bytes)));
    }
    (tar.into_inner().unwrap().finish().unwrap(), hashes)
  }

  fn signed(key: &SigningKey, seq: u64, archive: &[u8], files: &BTreeMap<String, String>) -> (Vec<u8>, String) {
    let manifest = serde_json::json!({ "seq": seq, "commit": "abc", "shell": { "min": "0.2.0", "max": "0.9.0" }, "hub_api": 1, "bundle_sha256": hex(&Sha256::digest(archive)), "files": files });
    let bytes = serde_json::to_vec(&manifest).unwrap();
    let signature = B64.encode(key.sign(&bytes).to_bytes());
    (bytes, signature)
  }

  #[test]
  fn takes_a_signed_bundle_and_refuses_tampering() {
    let key = SigningKey::from_bytes(&[7; 32]);
    let public = B64.encode(key.verifying_key().to_bytes());
    let (archive, files) = bundle(&[("index.html", b"<html>"), ("assets/app.js", b"console.log(1)")]);
    let (manifest, signature) = signed(&key, 5, &archive, &files);
    let parsed = verify(&public, &manifest, &signature).unwrap();
    let dir = std::env::temp_dir().join(format!("vocorum-bundle-test-{}", std::process::id()));
    unpack(&archive, &parsed, &dir).unwrap();
    assert_eq!(std::fs::read(dir.join("assets/app.js")).unwrap(), b"console.log(1)");

    // Changed manifest bytes, another key, a changed file, an extra file, a path escape: all refused.
    let mut changed = manifest.clone();
    *changed.iter_mut().find(|b| **b == b'5').unwrap() = b'9';
    assert!(verify(&public, &changed, &signature).is_err());
    let other = SigningKey::from_bytes(&[8; 32]);
    assert!(verify(&B64.encode(other.verifying_key().to_bytes()), &manifest, &signature).is_err());
    let (bad, _) = bundle(&[("index.html", b"<html>"), ("assets/app.js", b"evil()")]);
    let mut wrong = parsed.clone();
    wrong.bundle_sha256 = hex(&Sha256::digest(&bad));
    assert!(unpack(&bad, &wrong, &dir).is_err());
    let (extra, _) = bundle(&[("index.html", b"<html>"), ("assets/app.js", b"console.log(1)"), ("x.js", b"1")]);
    wrong.bundle_sha256 = hex(&Sha256::digest(&extra));
    assert!(unpack(&extra, &wrong, &dir).is_err());
    assert!(!safe("../x") && !safe("/etc/x") && !safe("a\\b") && safe("assets/a.js"));
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn a_start_takes_a_waiting_bundle_on_trial() {
    // Downloaded while the app ran bundle 2, then the app was closed: the next start runs 3.
    let mut saved = Saved { current: Some(2), good: Some(2), trial: None, ready: Some(3), highest: 2, trial_shown: false };
    saved.at_start();
    assert_eq!((saved.current, saved.good, saved.trial, saved.ready), (Some(3), Some(2), Some(3), None));
    // Closed before its page drew, with a window open: the start after goes back to the good one.
    saved.trial_shown = true;
    saved.at_start();
    assert_eq!((saved.current, saved.good, saved.trial, saved.ready), (Some(2), Some(2), None, None));
    // A trial that never drew and a newer bundle waiting: the newer one is taken.
    let mut saved = Saved { current: Some(3), good: Some(2), trial: Some(3), ready: Some(4), highest: 2, trial_shown: true };
    saved.at_start();
    assert_eq!((saved.current, saved.good, saved.trial, saved.ready), (Some(4), Some(2), Some(4), None));
  }

  #[test]
  fn a_trial_that_never_had_a_window_survives_a_restart() {
    // Started in the background (login), took 3 on trial, closed before any window opened.
    let mut saved = Saved { current: Some(2), good: Some(2), trial: None, ready: Some(3), highest: 2, trial_shown: false };
    saved.at_start();
    saved.at_start();
    assert_eq!((saved.current, saved.good, saved.trial, saved.ready, saved.trial_shown), (Some(3), Some(2), Some(3), None, false));
    // A state file from before the flag reads as never shown.
    let old: Saved = serde_json::from_str(r#"{"current":3,"good":2,"trial":3,"ready":null,"highest":2}"#).unwrap();
    assert!(!old.trial_shown);
  }

  #[test]
  fn a_trial_counts_only_while_a_window_is_on_screen() {
    // Started in the background: however long it stays there, the bundle is not given up.
    let mut shown = Duration::ZERO;
    for _ in 0..3600 {
      assert!(!trial_tick(&mut shown, false));
    }
    // Shown: the page has its 20 s from then.
    for _ in 0..19 {
      assert!(!trial_tick(&mut shown, true));
    }
    assert!(!trial_tick(&mut shown, false));
    assert!(trial_tick(&mut shown, true));
  }

  #[test]
  fn a_bundle_being_stored_survives_a_prune_and_a_start_clears_a_cut_off_one() {
    let dir = std::env::temp_dir().join(format!("vocorum-bundle-prune-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    for name in ["1", "2", "3.tmp/files"] {
      std::fs::create_dir_all(dir.join("ui").join(name)).unwrap();
    }
    // The page reports it drew (or a trial ends) while bundle 3 is still being unpacked.
    let bundles = Bundles { dir: dir.join("ui"), saved: Mutex::new(Saved::default()), active: Mutex::new(None) };
    bundles.prune(&Saved { current: Some(2), good: Some(2), ..Saved::default() });
    let left = |name: &str| dir.join("ui").join(name).is_dir();
    assert!(!left("1") && left("2") && left("3.tmp/files"));
    // A start after the app closed mid-download: no store is running, the cut-off one goes.
    drop(bundles);
    let _ = Bundles::new(&dir, "0.2.70");
    assert!(!left("3.tmp") && !left("2"));
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn a_bundle_stored_with_no_window_is_taken_at_once() {
    let bundles = Bundles { dir: std::env::temp_dir(), saved: Mutex::new(Saved { ready: Some(9), current: Some(4), good: Some(4), ..Saved::default() }), active: Mutex::new(None) };
    // In the tray: nothing on screen to move, so the new UI is served now (on trial).
    assert_eq!(bundles.takes_at_once(false), Some(9));
    // A window is open: the page chooses when to move (fresh.ts), never under the person.
    assert_eq!(bundles.takes_at_once(true), None);
    // Nothing ready: nothing to take.
    bundles.saved.lock().unwrap().ready = None;
    assert_eq!(bundles.takes_at_once(false), None);
  }

  #[test]
  fn shell_range() {
    let r = Range { min: "0.2.30".into(), max: "0.3.0".into() };
    assert!(in_range(&r, "0.2.34") && in_range(&r, "0.3.0") && !in_range(&r, "0.2.9") && !in_range(&r, "0.3.1"));
  }
}
