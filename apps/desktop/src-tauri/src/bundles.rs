// UI over the air: the page's files can come from a UI bundle the hub hands out, instead of the
// ones built into the app, so an interface change reaches the app without a reinstall.
//
// The hub only stores and serves bundles; it cannot make one. A bundle is accepted only when its
// manifest carries an ed25519 signature from the key compiled into this build (VOCORUM_UI_PUBKEY;
// a build without it has no loader), names a sequence number above every one this app has run, a
// shell version range that includes this app, and the server API the hub reports; and every file
// matches the hash the manifest gives. The signature is checked again when the app starts, and each file
// each time the page asks for it; a file the manifest does not name is never served. The page keeps its own
// origin, so its policy (`script-src 'self' 'wasm-unsafe-eval'`) is unchanged.
//
// A page is thousands of files. Reading or deleting them all takes a phone or a computer with a scanner a second or
// more, so nothing he waits for does: not the start of the app, a move to a new page, or the page's calls. They are read
// through when one of them was found missing or changed.
//
// Nearly all of them the app itself carries, as the page names them: those are not stored but read from there, so a new page
// is some ten files on the disk.
//
// From one bundle to the next a handful of its thousands of files change. The app takes those it has from
// what it runs and fetches the others one by one, a fifth of the archive; whatever is missing or does not
// match its hash that way, it fetches the archive. Of a file that changed, and of the manifest, it names the
// one it has at that place: the hub then sends what differs, a thirtieth of the file. What comes out of that
// is checked like a whole one, and if it is not the file, the whole one is fetched.
//
// A new bundle waits until the page chooses to move (when that costs the person nothing, as a
// browser tab moves to a new build), or until the app next starts: a start has nothing on screen
// to move under him, so it takes a waiting bundle at once. Either way the bundle is then on trial:
// it becomes the "good" one only when its own page has booted and mounted, and all its files were then found
// whole; the page before it is kept until then. That it has mounted only the page's own code can say
// (web/src/fresh.ts): what the app could read from outside is also there in a page
// whose script never ran (index.html carries a splash). If that does not happen within 20 s with a window on screen, or
// the app is closed first after he had it before him (`hidden`), the app goes back to the last good bundle, or to
// its built-in files. Time in the background does not count: a page that is not shown may not run
// at all, and an app started in the background has no page until a window opens.

use std::collections::BTreeMap;
use std::future::Future;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use reqwest::header::{CONTENT_RANGE, RANGE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::begun::{self, Begun};
use crate::difference::rebuild;
use crate::gives_way::GivesWay;
use crate::homes::Home;
use crate::night::Purse;

pub const PUBKEY: Option<&str> = option_env!("VOCORUM_UI_PUBKEY");
const TRIAL: Duration = Duration::from_secs(20);
/// He had it before him for so many seconds in all, and it did not draw: it has failed, also where the app is ended before TRIAL is over.
const NEEDS: u64 = 10;
/// A page that runs and was drawn before, or came with the app, has longer: it is not left for a busy computer.
const DRAWS: Duration = Duration::from_secs(60);
/// The tries of a page's start come a few seconds apart and end at once where the fault is its own.
const CAUGHT_QUIET: Duration = Duration::from_millis(1500);
/// What was written is on the disk by now, and no longer only in memory: each system writes it out within half a minute.
const WRITTEN: Duration = Duration::from_secs(60);
const MAX_BUNDLE: u64 = 64 * 1024 * 1024;
/// Back after so long, he gets what differs before his chats: 10 to 100 kB. More than this, or on a line that takes longer, it
/// stands aside for them after all.
const LONG: Duration = Duration::from_secs(3600);
const LITTLE: usize = 150_000;
const HASTE: Duration = Duration::from_secs(3);
/// The folder of what came of a page that is not whole yet (begun.rs).
const BEGUN: &str = "begun";
/// The most files fetched one by one.
const FEW: usize = 64;
/// Where the hub says how much of an answer goes over the line (its src/ui-bundles.ts).
const SIZE: &str = "x-vocorum-size";
/// The status of an answer that is not the file but what makes it from the one that was named.
const DIFFERENCE: u16 = 226;
/// Only the rest of it comes, from the place that was named; and there is nothing behind that place.
const REST: u16 = 206;
const PAST: u16 = 416;

/// The sequence number of the UI built into this app: no bundle at or below it is taken.
pub fn builtin_seq() -> u64 {
  // The tests make bundles of their own, and run in a release build too, where this is a number above theirs.
  if cfg!(test) {
    return 0;
  }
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
  // For how many seconds he had it before him, over all starts of the app since its trial began.
  #[serde(default)]
  trial_seen: u64,
  // The bundle whose trial the app did not outlive, the last time that happened.
  #[serde(default)]
  ended: Option<u64>,
  // A file of the page was not there, or not as signed, when it was asked for: the next choice reads them all.
  #[serde(default)]
  broken: bool,
  // The app under which the stored pages were last found to lack nothing: they read from it what they do not store.
  #[serde(default)]
  app: String,
}

impl Saved {
  // What a start makes of the state the last run left.
  fn at_start(&mut self) {
    // A bundle still on trial when the app last closed, though it had a window, never drew. It may come
    // once more (the power went, or he closed the app); the second time it is refused, as one that did not
    // draw in its time is. One that never had a window, or too short a look (`hidden`), stays on trial.
    if let Some(trial) = self.trial {
      if self.trial_shown {
        eprintln!("[vocorum] UI bundle {trial} did not load before the app closed; back to the last good one");
        if self.ended.replace(trial) == Some(trial) {
          self.highest = self.highest.max(trial);
        }
        self.trial = None;
        self.current = self.good;
      }
    }
    // A bundle that was downloaded and waiting is taken now, on trial (see `start`).
    if let Some(ready) = self.ready.take() {
      self.current = Some(ready);
      self.trial = Some(ready);
      self.trial_seen = 0;
    }
    self.trial_shown = false;
  }
}

#[derive(Clone)]
struct Active {
  seq: u64,
  commit: String,
  root: PathBuf,
  files: BTreeMap<String, String>,
}

pub struct Bundles {
  dir: PathBuf,
  own: Box<dyn BuiltIn>,
  key: Option<&'static str>,
  saved: Mutex<Saved>,
  active: Mutex<Option<Active>>,
  /// A file of the running bundle was not there, or not as signed, when the page asked for it.
  broken: AtomicBool,
  /// The page loaded last has drawn.
  drawn: AtomicBool,
  /// The web view has asked for the page since the last bundle was applied. It does so also while the old page holds it.
  asked: AtomicBool,
  /// It has gone over to that page: until then the bundle has no trial, which it could neither fail nor pass. At a start no
  /// page stands before it.
  begun: AtomicBool,
  /// A window was on screen for it before that.
  awaited: AtomicBool,
  /// The bundle whose page still stands until then, `None` for the built-in files.
  before: Mutex<Option<Active>>,
  /// It was loaded again by itself, and none has drawn since.
  again: AtomicBool,
  /// He pressed Update and waits for the next one.
  hurried: AtomicBool,
  /// Since when the hub has a newer one that is not here yet: a line that breaks does not begin its waiting anew.
  waits: Mutex<Option<Instant>>,
  /// He is back after hours, and the first check since goes before his chats.
  hastes: AtomicBool,
  /// One check at a time: the timer, the hub's announcement and a new connection may ask together. Another hub's, which may
  /// take minutes on a weak line, holds none of this one's up.
  checking: tokio::sync::Mutex<()>,
}

fn version(v: &str) -> Option<(u64, u64, u64)> {
  let mut parts = v.trim().split('.').map(|p| p.parse::<u64>().ok());
  Some((parts.next()??, parts.next()??, parts.next()??))
}

/// Whether version `one` is newer than `other`.
pub fn newer(one: &str, other: &str) -> bool {
  matches!((version(one), version(other)), (Some(one), Some(other)) if one > other)
}

fn in_range(range: &Range, app: &str) -> bool {
  match (version(&range.min), version(&range.max), version(app)) {
    (Some(min), Some(max), Some(app)) => min <= app && app <= max,
    _ => false,
  }
}

pub(crate) fn hex(bytes: &[u8]) -> String {
  bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Whether the publisher signed exactly these bytes, by the compiled-in key.
pub fn signed(key: &str, bytes: &[u8], signature: &str) -> Result<(), String> {
  let key: [u8; 32] = B64.decode(key.trim()).ok().and_then(|k| k.try_into().ok()).ok_or("bad UI key in this build")?;
  let key = VerifyingKey::from_bytes(&key).map_err(|_| "bad UI key in this build")?;
  let signature: [u8; 64] = B64.decode(signature.trim()).ok().and_then(|s| s.try_into().ok()).ok_or("malformed signature")?;
  key.verify_strict(bytes, &Signature::from_bytes(&signature)).map_err(|_| "the signature does not match".into())
}

/// Checks the signature over the exact manifest bytes with the compiled-in key.
pub fn verify(key: &str, manifest: &[u8], signature: &str) -> Result<Manifest, String> {
  signed(key, manifest, signature)?;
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

/// Unpacks a gzip'd tar into `into`, keeping exactly the manifest's files with their hashes, but for the app's `own`.
fn unpack(archive: &[u8], manifest: &Manifest, own: &dyn BuiltIn, into: &Path) -> Result<(), String> {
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
    if own.read(&path).is_none_or(|here| here != bytes) {
      put(into, &path, &bytes)?;
    }
    seen.insert(path, ());
  }
  if seen.len() != manifest.files.len() {
    return Err("the bundle lacks files the manifest names".into());
  }
  Ok(())
}

/// Deletes a page's folder with nobody waiting for it: at once under a name no page is stored under, and then from the
/// disk on a thread of its own. What a close cuts off goes at the next start.
fn discard(folder: &Path) {
  let away = folder.with_extension("old.tmp");
  if std::fs::rename(folder, &away).is_err() {
    let _ = std::fs::remove_dir_all(folder);
    return;
  }
  std::thread::spawn(move || std::fs::remove_dir_all(away));
}

fn put(into: &Path, path: &str, bytes: &[u8]) -> Result<(), String> {
  let to = into.join(path);
  std::fs::create_dir_all(to.parent().unwrap_or(into)).map_err(|e| e.to_string())?;
  std::fs::write(&to, bytes).map_err(|e| e.to_string())
}

// Where a file stands in a page, whatever the build's hash in its name is: `assets/index-BfNOiXwh.js` is `assets/index.js`.
fn place(path: &str) -> String {
  let (name, ending) = path.rsplit_once('.').unwrap_or((path, ""));
  let hash = name.len().checked_sub(8).and_then(|at| name.get(at..)).filter(|hash| hash.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'));
  format!("{}.{ending}", hash.and_then(|hash| name.strip_suffix(hash)?.strip_suffix('-')).unwrap_or(name))
}

/// The files built into the app: their paths, and what is in each.
pub trait BuiltIn: Send + Sync {
  fn paths(&self) -> Vec<String>;
  fn read(&self, path: &str) -> Option<Vec<u8>>;
}

impl BuiltIn for tauri::AppHandle {
  fn paths(&self) -> Vec<String> {
    self.asset_resolver().iter().map(|(path, _)| path.trim_start_matches('/').to_string()).collect()
  }

  fn read(&self, path: &str) -> Option<Vec<u8>> {
    self.asset_resolver().get(path.to_string()).map(|asset| asset.bytes)
  }
}

/// What the app runs now: where each file is, by its hash, and what is in it.
struct Held<'a> {
  files: BTreeMap<String, String>,
  read: Box<dyn Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'a>,
}

impl Held<'_> {
  /// The hashes the manifest names that no file here has, each with a path it names it at.
  fn lacks<'m>(&self, manifest: &'m Manifest) -> BTreeMap<&'m str, &'m str> {
    manifest.files.iter().map(|(path, hash)| (hash.as_str(), path.as_str())).filter(|(hash, _)| !self.files.contains_key(*hash)).collect()
  }

  /// The file here at the place of this one, whole: its hash and what is in it.
  fn before(&self, path: &str) -> Option<(&str, Vec<u8>)> {
    let same = |alike: &dyn Fn(&str) -> bool| self.files.iter().find(|(_, here)| alike(here));
    let (hash, here) = same(&|here| here == path).or_else(|| same(&|here| place(here) == place(path)))?;
    Some((hash.as_str(), (self.read)(here).filter(|bytes| &hex(&Sha256::digest(bytes)) == hash)?))
  }

  /// Puts the files of the manifest into `into`, but for the app's `own`: those `fetched`, by their hash, and the others from here.
  fn fill(&self, manifest: &Manifest, fetched: &BTreeMap<String, bytes::Bytes>, own: &dyn BuiltIn, into: &Path) -> Result<(), String> {
    std::fs::create_dir_all(into).map_err(|e| e.to_string())?;
    for (path, hash) in &manifest.files {
      if own.read(path).is_some_and(|bytes| &hex(&Sha256::digest(bytes)) == hash) {
        continue;
      }
      let bytes = match fetched.get(hash) {
        Some(bytes) => bytes.clone(),
        None => self.files.get(hash).and_then(|here| (self.read)(here)).ok_or_else(|| format!("{path} is not here any more"))?.into(),
      };
      if &hex(&Sha256::digest(&bytes)) != hash {
        return Err(format!("{path} does not match its hash"));
      }
      put(into, path, &bytes)?;
    }
    Ok(())
  }
}

impl Active {
  /// One of its files as it was signed, from the disk or from what is built into the app.
  fn read(&self, path: &str, own: &dyn BuiltIn) -> Option<Vec<u8>> {
    let hash = self.files.get(path)?;
    let signed = |bytes: &Vec<u8>| &hex(&Sha256::digest(bytes)) == hash;
    std::fs::read(self.root.join(path)).ok().filter(signed).or_else(|| own.read(path).filter(signed))
  }

  /// What is not stored is in the app, as it was signed.
  fn carried(self, own: &dyn BuiltIn) -> Result<Active, String> {
    match self.files.keys().find(|path| !self.root.join(path).exists() && self.read(path, own).is_none()) {
      Some(path) => Err(format!("this app does not carry {path}")),
      None => Ok(self),
    }
  }

  /// Every file is there, as it was signed.
  fn whole(self, own: &dyn BuiltIn) -> Result<Active, String> {
    match self.files.keys().find(|path| self.read(path, own).is_none()) {
      Some(path) => Err(format!("{path} is gone, or not as it was signed")),
      None => Ok(self),
    }
  }
}

impl Bundles {
  pub fn new(dir: &Path, own: Box<dyn BuiltIn>, app_version: &str) -> Bundles {
    Bundles::with_key(PUBKEY, dir, own, app_version)
  }

  fn with_key(key: Option<&'static str>, dir: &Path, own: Box<dyn BuiltIn>, app_version: &str) -> Bundles {
    let dir = dir.join("ui");
    // A bundle whose download the last close cut off. No store runs yet, and `prune` leaves these alone.
    for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
      if entry.file_name().to_string_lossy().ends_with(".tmp") && entry.path().is_dir() {
        discard(&entry.path());
      }
    }
    let mut saved: Saved = std::fs::read(dir.join("state.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    saved.at_start();
    let bundles = Bundles { dir, own, key, saved: Mutex::new(saved), active: Mutex::new(None), broken: Default::default(), drawn: Default::default(), asked: Default::default(), begun: AtomicBool::new(true), awaited: Default::default(), before: Default::default(), again: Default::default(), hurried: Default::default(), waits: Default::default(), hastes: Default::default(), checking: Default::default() };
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

  // Loads a stored bundle after checking its signature again. Its files: see `file` and `whole`.
  fn load(&self, seq: u64, app_version: &str) -> Result<Active, String> {
    let key = self.key.ok_or("no UI key")?;
    let root = self.dir.join(seq.to_string());
    let manifest = std::fs::read(root.join("manifest.json")).map_err(|e| e.to_string())?;
    let signature = std::fs::read_to_string(root.join("manifest.sig")).map_err(|e| e.to_string())?;
    let manifest = verify(key, &manifest, &signature)?;
    if manifest.seq != seq || seq <= builtin_seq() || !in_range(&manifest.shell, app_version) {
      return Err(format!("bundle {seq} is not for this app"));
    }
    Ok(Active { seq, commit: manifest.commit, root: root.join("files"), files: manifest.files })
  }

  // The bundle to serve: the current one if it still checks out, else the last good one, else none
  // (the built-in files).
  fn choose(&self, app_version: &str) {
    let mut saved = self.saved.lock().unwrap();
    let broken = std::mem::take(&mut saved.broken);
    // Another app than the one that stored them may carry other files: looked at once, before a page with holes is shown.
    let app = format!("{app_version} {}", builtin_seq());
    let other = std::mem::replace(&mut saved.app, app.clone()) != app;
    let load = |seq| {
      self.load(seq, app_version).and_then(|page| match (broken, other) {
        (true, _) => page.whole(&*self.own),
        (_, true) => page.carried(&*self.own),
        _ => Ok(page),
      })
    };
    let mut active = None;
    for seq in [saved.current, saved.good].into_iter().flatten() {
      match load(seq) {
        Ok(a) => {
          active = Some(a);
          break;
        }
        Err(error) => {
          eprintln!("[vocorum] UI bundle {seq} is not used: {error}");
          // It was the newest and it ran: the hub may give it once more, else the app has the older page until the next one.
          if saved.highest == seq {
            saved.highest = seq - 1;
          }
        }
      }
    }
    saved.current = active.as_ref().map(|a| a.seq);
    // A trial is of the bundle being served: one that did not check out is no trial.
    if saved.trial != saved.current {
      saved.trial = None;
      saved.trial_shown = false;
    }
    if saved.good.is_some_and(|g| Some(g) != saved.current && load(g).is_err()) {
      saved.good = saved.current;
    }
    self.save(&saved);
    *self.active.lock().unwrap() = active;
    self.prune(&saved);
  }

  fn prune(&self, saved: &Saved) {
    let keep: Vec<String> = [saved.current, saved.good, saved.trial, saved.ready].into_iter().flatten().map(|s| s.to_string()).chain([BEGUN.to_string()]).collect();
    if let Ok(entries) = std::fs::read_dir(&self.dir) {
      for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // `<seq>.tmp` is a bundle being stored: a page that draws or a trial that ends meanwhile prunes too.
        if entry.path().is_dir() && !keep.contains(&name) && !name.ends_with(".tmp") {
          discard(&entry.path());
        }
      }
    }
  }

  /// The bundled file for a page path, if a bundle is active. `None`: serve the built-in files.
  /// `Some(None)`: a bundle is active and has no such file, or not as it was signed.
  pub fn file(&self, path: &str) -> Option<Option<Vec<u8>>> {
    let now = self.active.lock().unwrap();
    let active = now.as_ref()?;
    let path = path.trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    if !active.files.contains_key(path) {
      return Some(if self.has_begun() { None } else { self.earlier(path) });
    }
    let bytes = active.read(path, &*self.own);
    drop(now);
    if bytes.is_none() && !self.broken.swap(true, Relaxed) {
      // Kept on disk: the app may be closed before its page loads again.
      let mut saved = self.saved.lock().unwrap();
      saved.broken = true;
      self.save(&saved);
    }
    Some(bytes)
  }

  // The page before still stands, for as long as it holds the web view, and asks for a part it had not needed yet.
  fn earlier(&self, path: &str) -> Option<Vec<u8>> {
    match &*self.before.lock().unwrap() {
      Some(before) => before.read(path, &*self.own),
      None => self.own.read(path),
    }
  }

  /// The page is about to load: a bundle that is not whole any more is left for one that is. True: so it was.
  pub fn opens(&self, app_version: &str) -> bool {
    self.drawn.store(false, Relaxed);
    self.asked.store(true, Relaxed);
    let _ = self.file("/");
    let broken = self.broken.swap(false, Relaxed);
    if broken {
      self.saved.lock().unwrap().broken = true;
      self.choose(app_version);
    }
    broken
  }

  /// The web view has gone over to a page, and nothing of it has run yet.
  pub fn begins(&self) {
    if self.asked.swap(false, Relaxed) && !self.begun.swap(true, Relaxed) && self.awaited.swap(false, Relaxed) {
      self.shown();
    }
  }

  /// Whether what the page says of itself is said by the bundle that runs, and not by the one before it.
  pub fn has_begun(&self) -> bool {
    self.begun.load(Relaxed)
  }

  /// The page lacks a file and has not drawn: it has nothing to lose by loading again. Said once until one draws: a file
  /// that only the page cannot have (another program holds it) would load it for ever.
  pub fn stuck(&self) -> bool {
    self.broken.load(Relaxed) && !self.drawn.load(Relaxed) && !self.again.swap(true, Relaxed)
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

  /// A newer bundle lies ready, and the page that would move to it has not drawn. One on trial has its own end (`watch_trial`).
  fn never_drew(&self) -> bool {
    let saved = self.saved.lock().unwrap();
    saved.ready.is_some() && saved.trial.is_none() && !self.drawn.load(Relaxed)
  }

  /// He is back at the iPhone or iPad after `away`. What is kept he is moved to at once (web/src/fresh.ts); this is for a morning on which
  /// nothing is.
  #[cfg_attr(not(target_os = "ios"), allow(dead_code))]
  pub fn back(&self, away: Duration) {
    self.hastes.store(away >= LONG, Relaxed);
  }

  /// The hub is left: nobody goes on with what it had begun to give.
  pub fn forget_begun(&self) {
    begun::only(&self.dir.join(BEGUN), |_| false);
  }

  /// The newest bundle here: one that waits, or the one that runs.
  pub fn newest(&self) -> u64 {
    self.ready().max(self.running()).unwrap_or(0)
  }

  pub fn hurry(&self) {
    self.hurried.store(true, Relaxed);
  }

  fn trial(&self) -> Option<u64> {
    self.saved.lock().unwrap().trial
  }

  /// A window is on screen: the bundle on trial, if any, has its chance to draw from now. Kept on
  /// disk at once, so a page that takes the app down as it draws is not tried again at the next start.
  pub fn shown(&self) {
    if !self.has_begun() {
      return self.awaited.store(true, Relaxed);
    }
    let mut saved = self.saved.lock().unwrap();
    if saved.trial.is_some() && !saved.trial_shown {
      saved.trial_shown = true;
      self.save(&saved);
    }
  }

  /// He has had it before him for one more second.
  fn seen(&self) {
    self.saved.lock().unwrap().trial_seen += 1;
  }

  /// He cannot see it any more: the app was put away, or its window. Whatever ends the app from now on (iOS does it most nights) says
  /// nothing of a page that he had before him for less than one needs. Of one that takes the app down with it nobody comes to say this.
  fn hidden(&self) {
    self.awaited.store(false, Relaxed);
    let mut saved = self.saved.lock().unwrap();
    if saved.trial_shown && saved.trial_seen < NEEDS {
      saved.trial_shown = false;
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
    self.asked.store(false, Relaxed);
    self.begun.store(false, Relaxed);
    self.awaited.store(false, Relaxed);
    saved.ready = None;
    saved.trial = Some(seq);
    saved.trial_shown = false;
    saved.trial_seen = 0;
    saved.current = Some(seq);
    self.save(&saved);
    *self.before.lock().unwrap() = self.active.lock().unwrap().replace(active);
    Ok(seq)
  }

  /// The page has booted and drawn: a trial is over. What it returns is still to be read through (`settle`).
  pub fn loaded(&self) -> Option<u64> {
    self.drawn.store(true, Relaxed);
    self.again.store(false, Relaxed);
    let mut saved = self.saved.lock().unwrap();
    let running = self.running();
    if saved.trial.is_some() && saved.trial == running && self.has_begun() {
      saved.trial = None;
      saved.trial_shown = false;
      saved.ended = None;
      saved.highest = saved.highest.max(running.unwrap_or(0));
      self.save(&saved);
    }
    saved.current.filter(|_| saved.trial.is_none() && saved.good != saved.current)
  }

  /// A page that has drawn becomes the good one, and the one before it goes, once all its files were found whole: a power
  /// cut can leave one empty that its first screen does not need.
  fn settle(&self, seq: u64, app_version: &str) {
    if self.saved.lock().unwrap().good == Some(seq) {
      return;
    }
    let whole = self.load(seq, app_version).and_then(|page| page.whole(&*self.own));
    let mut saved = self.saved.lock().unwrap();
    if saved.current != Some(seq) || saved.trial.is_some() {
      return;
    }
    match whole {
      Ok(_) => saved.good = Some(seq),
      Err(error) => {
        eprintln!("[vocorum] UI bundle {seq} is left at the next load: {error}");
        saved.broken = true;
        self.broken.store(true, Relaxed);
      }
    }
    self.save(&saved);
    self.prune(&saved);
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

  // The running bundle, or the files built into the app.
  fn held(&self) -> Held<'_> {
    if let Some(active) = self.active.lock().unwrap().clone() {
      return Held { files: active.files.iter().map(|(path, hash)| (hash.clone(), path.clone())).collect(), read: Box::new(move |path| active.read(path, &*self.own)) };
    }
    let files = self.own.paths().into_iter().filter_map(|path| Some((hex(&Sha256::digest(self.own.read(&path)?)), path))).collect();
    Held { files, read: Box::new(|path| self.own.read(path)) }
  }

  // The manifest that this difference makes from the one of bundle `seq`, as the publisher signed it.
  fn manifest_from(&self, key: &str, seq: u64, offer: &Offer) -> Option<String> {
    let old = std::fs::read(self.dir.join(seq.to_string()).join("manifest.json")).ok()?;
    let new = rebuild(&old, &B64.decode(offer.difference.as_deref()?).ok()?, MAX_BUNDLE as usize)?;
    signed(key, &new, &offer.signature).ok()?;
    String::from_utf8(new).ok()
  }

  // Stores a verified bundle, its files put in place by `fill`, as ready for the page to move to.
  fn store(&self, manifest_bytes: &[u8], signature: &str, manifest: &Manifest, fill: impl FnOnce(&Path) -> Result<(), String>) -> Result<(), String> {
    let root = self.dir.join(manifest.seq.to_string());
    let tmp = self.dir.join(format!("{}.tmp", manifest.seq));
    let _ = std::fs::remove_dir_all(&tmp);
    let staged = fill(&tmp.join("files"))
      .and_then(|()| std::fs::write(tmp.join("manifest.json"), manifest_bytes).map_err(|e| e.to_string()))
      .and_then(|()| std::fs::write(tmp.join("manifest.sig"), signature).map_err(|e| e.to_string()));
    if let Err(error) = staged {
      let _ = std::fs::remove_dir_all(&tmp);
      return Err(error);
    }
    // Every prune holds `saved`: the bundle is never on disk under its number without being the ready one.
    let mut saved = self.saved.lock().unwrap();
    if root.exists() {
      discard(&root);
    }
    if let Err(error) = std::fs::rename(&tmp, &root) {
      let _ = std::fs::remove_dir_all(&tmp);
      return Err(error.to_string());
    }
    saved.ready = Some(manifest.seq);
    self.hurried.store(false, Relaxed);
    *self.waits.lock().unwrap() = None;
    self.save(&saved);
    self.prune(&saved);
    Ok(())
  }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Offer {
  // Or what makes it from the one of the bundle that was named, in base64.
  #[serde(default)]
  manifest: String,
  difference: Option<String>,
  signature: String,
  hub_api: serde_json::Value,
}

// The hub's answer to a path: its status, and the body to its last byte. Err: the line failed.
type Answer = Result<(u16, bytes::Bytes), String>;

/// Thousands of files read, hashed and written, for seconds on a slow disk. Done as it is, whatever this thread has just
/// woken stands until the end, and that is as a rule the line that brought the last answer: every question to the hub with
/// it. So the thread's other work goes to another one first.
fn aside<T>(work: impl FnOnce() -> T) -> T {
  match tokio::runtime::Handle::current().runtime_flavor() {
    tokio::runtime::RuntimeFlavor::MultiThread => tokio::task::block_in_place(work),
    _ => work(),
  }
}

/// Why a check brought no bundle: the line, or what came was not taken.
#[derive(Debug, PartialEq)]
enum Fault {
  Line(String),
  Refused(Option<u64>, String),
}

// The files the app lacks, by hash. None: too many of them, or the hub does not have each by itself. A line that
// fails is no reason for the archive: the next check asks again. `together`: all are asked for at once, where nothing stands aside.
async fn fetch_few<F: Future<Output = Answer>>(held: &Held<'_>, manifest: &Manifest, begun: &Path, together: bool, ask: &impl Fn(String, Option<PathBuf>) -> F) -> Result<Option<BTreeMap<String, bytes::Bytes>>, Fault> {
  let lacks = held.lacks(manifest);
  if lacks.len() > FEW {
    return Ok(None);
  }
  let one = async |hash: &str, path: &str| {
    if let Some(bytes) = aside(|| begun::whole(begun, hash)) {
      return Ok(Some((hash.to_string(), bytes.into())));
    }
    let whole = format!("/client/ui/file/{hash}");
    let before = aside(|| held.before(path));
    let from = before.as_ref().map(|(old, _)| format!("?from={old}")).unwrap_or_default();
    let (mut status, mut bytes) = ask(format!("{whole}{from}"), None).await.map_err(Fault::Line)?;
    if let Some((_, old)) = before.filter(|_| status == DIFFERENCE) {
      match aside(|| rebuild(&old, &bytes, MAX_BUNDLE as usize).filter(|new| hex(&Sha256::digest(new)) == hash)) {
        Some(new) => (status, bytes) = (200, new.into()),
        None => {
          eprintln!("[vocorum] what differs in {path} does not make it: it is fetched whole");
          (status, bytes) = ask(whole, None).await.map_err(Fault::Line)?;
        }
      }
    }
    Ok((status == 200).then(|| {
      aside(|| begun::keep(begun, hash, &bytes));
      (hash.to_string(), bytes)
    }))
  };
  if together {
    return Ok(futures_util::future::try_join_all(lacks.into_iter().map(|(hash, path)| one(hash, path))).await?.into_iter().collect());
  }
  let mut fetched = BTreeMap::new();
  for (hash, path) in lacks {
    let Some((hash, bytes)) = one(hash, path).await? else { return Ok(None) };
    fetched.insert(hash, bytes);
  }
  Ok(Some(fetched))
}

impl Bundles {
  // Fetches the hub's newest manifest, and the bundle when it is new and checks out. True: one is ready.
  async fn take<F: Future<Output = Answer>>(&self, key: &str, app_version: &str, together: bool, ask: impl Fn(String, Option<PathBuf>) -> F) -> Result<bool, Fault> {
    let begun = self.dir.join(BEGUN);
    // Answered with no content when there is nothing above it: the manifest is hundreds of KB.
    let whole = format!("/client/ui/manifest?above={}", self.floor());
    let offered = async |path: String| {
      let (status, offer) = ask(path, None).await.map_err(Fault::Line)?;
      if status == 204 {
        // What was begun is not wanted any more.
        begun::only(&begun, |_| false);
      }
      if status == 404 || status == 204 {
        return Ok(None);
      }
      serde_json::from_slice::<Offer>(&offer).map(Some).map_err(|e| Fault::Line(e.to_string()))
    };
    let running = self.running();
    let from = running.map(|seq| format!("&from={seq}")).unwrap_or_default();
    let Some(mut offer) = offered(format!("{whole}{from}")).await? else { return Ok(false) };
    if offer.difference.is_some() {
      match running.and_then(|seq| self.manifest_from(key, seq, &offer)) {
        Some(manifest) => offer.manifest = manifest,
        None => {
          eprintln!("[vocorum] what differs in the manifest does not make it: it is fetched whole");
          offer = match offered(whole).await? { Some(offer) => offer, None => return Ok(false) };
        }
      }
    }
    let manifest = verify(key, offer.manifest.as_bytes(), &offer.signature).map_err(|error| Fault::Refused(None, error))?;
    if manifest.seq <= self.floor() || !in_range(&manifest.shell, app_version) || manifest.hub_api != offer.hub_api {
      return Ok(false);
    }
    aside(|| begun::only(&begun, |sum| sum == manifest.bundle_sha256 || manifest.files.values().any(|hash| hash == sum)));
    let store = |fill: &dyn Fn(&Path) -> Result<(), String>| {
      aside(|| {
        self.store(offer.manifest.as_bytes(), &offer.signature, &manifest, fill)?;
        begun::only(&begun, |_| false);
        Ok::<_, String>(())
      })
    };
    let held = aside(|| self.held());
    if let Some(fetched) = fetch_few(&held, &manifest, &begun, together, &ask).await? {
      if store(&|into| held.fill(&manifest, &fetched, &*self.own, into)).is_ok() {
        return Ok(true);
      }
    }
    let (sum, file) = (&manifest.bundle_sha256, begun.join(&manifest.bundle_sha256));
    let archive = match aside(|| begun::whole(&begun, sum)) {
      Some(archive) => archive.into(),
      None => {
        let (path, goes_on) = (format!("/client/ui/bundle/{sum}"), file.exists());
        let (mut status, mut archive) = ask(path.clone(), Some(file.clone())).await.map_err(Fault::Line)?;
        if goes_on && (status == PAST || status == 200 && !aside(|| begun::is(&archive, sum))) {
          eprintln!("[vocorum] what was kept of bundle {} does not go on: it is fetched from its beginning", manifest.seq);
          let _ = std::fs::remove_file(&file);
          (status, archive) = ask(path, Some(file.clone())).await.map_err(Fault::Line)?;
        }
        if status != 200 {
          return Err(Fault::Line(format!("bundle {} could not be fetched ({status})", manifest.seq)));
        }
        archive
      }
    };
    store(&|into| unpack(&archive, &manifest, &*self.own, into)).map_err(|error| {
      // It came as the hub has it: not to be read again from here.
      let _ = std::fs::remove_file(&file);
      Fault::Refused(Some(manifest.seq), error)
    })?;
    Ok(true)
  }
}

/// A check of the app's own, which stands aside for what he waits for.
async fn check(home: &Home) -> Result<(), String> {
  check_for(home, None).await
}

/// At once and with nothing before it, no more than `purse` has: iOS woke the app for it (night.rs), or he is back after hours.
pub async fn fetch(home: &Home, purse: &Purse) -> Result<(), String> {
  check_for(home, Some(purse)).await
}

async fn check_for(home: &Home, purse: Option<&Purse>) -> Result<(), String> {
  let Some(key) = PUBKEY else { return Ok(()) };
  let _one = home.bundles.checking.lock().await;
  let Some(hub) = home.signed_in() else { return Ok(()) };
  let presses = || home.bundles.hurried.load(Relaxed);
  let since = home.bundles.waits.lock().unwrap().unwrap_or_else(Instant::now);
  let way = GivesWay::to(home, since, || purse.is_some() || presses());
  let ask = |path: String, keeps: Option<PathBuf>| {
    let (hub, way) = (hub.clone(), &way);
    async move {
      let mut begun = aside(|| keeps.map(Begun::at));
      let has = begun.as_ref().map_or(0, Begun::has);
      let mut headers = reqwest::header::HeaderMap::new();
      if has > 0 {
        headers.insert(RANGE, format!("bytes={has}-").parse().map_err(|_| "no range")?);
      }
      // The question whether there is one is small and goes at once; its answer, when there is one, is not.
      let question = path.starts_with("/client/ui/manifest");
      if !question {
        way.turn(Duration::ZERO).await;
      }
      // iOS lets the app run now and then while he is away, for something else: only what it is woken for costs him data then.
      if purse.is_none() && crate::away::long_gone() {
        return Err("he is away".into());
      }
      let pressed = purse.is_none() && presses();
      let response = if pressed { hub.send(reqwest::Method::GET, &path, headers, Vec::new()).await } else { hub.behind(&path, headers).await }.map_err(|e| e.message())?;
      if response.content_length().is_some_and(|n| n > MAX_BUNDLE) {
        return Err(format!("{path} is larger than a bundle can be"));
      }
      let mut status = response.status().as_u16();
      if question {
        *home.bundles.waits.lock().unwrap() = (status == 200).then_some(since);
        // He pressed Update and there is nothing new: the next one is not what he waited for.
        if pressed && status != 200 {
          home.bundles.hurried.store(false, Relaxed);
        }
      }
      if status == REST {
        // From another place than was asked for, it is of no use.
        let from = response.headers().get(CONTENT_RANGE).and_then(|range| range.to_str().ok()?.strip_prefix("bytes ")?.split_once('-')?.0.parse().ok());
        status = if from == Some(has) { 200 } else { PAST };
      } else if let Some(begun) = begun.as_mut().filter(|_| status == 200) {
        begun.anew();
      }
      if status != 200 && status != DIFFERENCE {
        return Ok((status, Default::default()));
      }
      // Of a packed answer only the hub knows what goes over the line.
      let size = response.headers().get(SIZE).and_then(|size| size.to_str().ok()?.parse().ok());
      let room = purse.map(|purse| purse.allows(size)).transpose()?.flatten();
      let mut coming = purse.map(|purse| purse.coming(size));
      let each = |part: &[u8]| {
        if let Some(coming) = &mut coming {
          coming.part(part.len());
        }
        if let Some(begun) = &mut begun {
          begun.came(part);
        }
      };
      let bytes = tokio::select! {
        bytes = way.whole(response, room.unwrap_or(MAX_BUNDLE as usize), each) => bytes.map_err(|e| format!("{path}: {e}"))?,
        _ = hub.gone() => return Err("the line is a new one".into()),
      };
      if let Some(coming) = coming {
        coming.whole();
      }
      Ok((status, begun.map_or(bytes, |begun| begun.whole().into())))
    }
  };
  match home.bundles.take(key, &home.app.package_info().version.to_string(), purse.is_some(), ask).await {
    Ok(false) => Ok(()),
    Ok(true) => {
      #[cfg(desktop)]
      if home.bundles.takes_at_once(home.window().is_some()).is_some() {
        apply(home)?;
      }
      frees(home);
      Ok(())
    }
    Err(Fault::Line(error)) => Err(error),
    Err(Fault::Refused(seq, error)) => {
      crate::reports::send(home, serde_json::json!({ "seq": seq, "status": "refused", "reason": error })).await;
      Err(error)
    }
  }
}

/// A check at once: when the hub announces a new bundle (the UI_BUNDLE event), and each time the
/// event stream connects, since an announcement made while this app was not connected (asleep, a
/// network change, the hub restarting after the signer wrote the bundle) is never sent again.
pub fn check_now(home: Home) {
  if PUBKEY.is_none_or(str::is_empty) {
    return;
  }
  tauri::async_runtime::spawn(async move {
    if home.bundles.hastes.swap(false, Relaxed) && matches!(tokio::time::timeout(HASTE, fetch(&home, &Purse::new(LITTLE))).await, Ok(Ok(()))) {
      return;
    }
    if let Err(error) = check(&home).await {
      eprintln!("[vocorum] UI update check: {error}");
    }
  });
}

/// Checks shortly after start and every ten minutes. Nothing at all without a UI key.
pub fn start(home: Home) {
  if PUBKEY.is_none_or(str::is_empty) {
    return;
  }
  // A bundle taken at this start is on trial from now.
  if let Some(seq) = home.bundles.trial() {
    watch_trial(&home, seq);
  }
  tauri::async_runtime::spawn(async move {
    tokio::time::sleep(Duration::from_secs(15)).await;
    loop {
      if let Err(error) = check(&home).await {
        eprintln!("[vocorum] UI update check: {error}");
      }
      tokio::time::sleep(Duration::from_secs(600)).await;
    }
  });
}

/// The page moves to the ready bundle, on trial.
pub fn apply(home: &Home) -> Result<u64, String> {
  let seq = home.bundles.apply(&home.app.package_info().version.to_string())?;
  if home.on_screen() {
    home.bundles.shown();
  }
  watch_trial(home, seq);
  Ok(seq)
}

/// One second of a trial. Only a second with a window on screen counts: a page that is not shown draws
/// nothing (the app started in the background), and a trial that ran out there refused a good bundle
/// for good. True when the trial is over.
fn trial_tick(shown: &mut Duration, visible: bool) -> bool {
  if visible {
    *shown += Duration::from_secs(1);
  }
  *shown >= TRIAL
}

// If the page of a bundle on trial has not drawn within 20 s on screen, the app goes back.
fn watch_trial(home: &Home, seq: u64) {
  let version = home.app.package_info().version.to_string();
  let home = home.clone();
  tauri::async_runtime::spawn(async move {
    let mut shown = Duration::ZERO;
    loop {
      tokio::time::sleep(Duration::from_secs(1)).await;
      // Confirmed, or another bundle took its place.
      if home.bundles.trial() != Some(seq) {
        return;
      }
      let visible = home.on_screen();
      // A page that hangs can hold the web view: the new one has its time from where it begins.
      let seen = visible && home.bundles.has_begun();
      if visible {
        home.bundles.shown();
      } else {
        home.bundles.hidden();
      }
      if seen {
        home.bundles.seen();
      }
      if trial_tick(&mut shown, seen) {
        break;
      }
    }
    if home.bundles.fail_trial(seq, &version) {
      eprintln!("[vocorum] UI bundle {seq} did not draw within {}s; back to the last good one", TRIAL.as_secs());
      crate::reports::send(&home, serde_json::json!({ "seq": seq, "status": "fell-back", "reason": "the page did not draw within 20 s" })).await;
      crate::page::anew(&home);
    }
  });
}

/// Nothing has stood on the page for a while. That is its own fault where the hub is there and nothing is on its way from it;
/// a hub that is off or slow leaves the same picture, and another page would only begin anew.
pub async fn caught(home: &Home) -> bool {
  home.bundles.ready().is_some() && home.events.connected().await && crate::gives_way::of_his(home) >= CAUGHT_QUIET
}

/// A page moves to a newer one by itself (web/src/fresh.ts), and one that never drew cannot: it would stand there until the app
/// is started again, with its cure lying ready. After a minute on screen, which the slowest computer does not need, the app moves it.
fn frees(home: &Home) {
  let home = home.clone();
  tauri::async_runtime::spawn(async move {
    let mut shown = Duration::ZERO;
    while home.bundles.never_drew() {
      tokio::time::sleep(Duration::from_secs(1)).await;
      if home.on_screen() {
        shown += Duration::from_secs(1);
      }
      if shown < DRAWS || !home.bundles.never_drew() {
        continue;
      }
      match apply(&home) {
        Ok(seq) => {
          eprintln!("[vocorum] the page never drew; on to UI bundle {seq}");
          crate::page::anew(&home);
        }
        Err(error) => eprintln!("[vocorum] the page never drew, and stays: {error}"),
      }
      return;
    }
  });
}

/// The page has drawn on the running bundle: noted at once; the hub hears of it on its own task, so
/// `ui_loaded` never waits on the network.
pub fn loaded(home: &Home) {
  let bundles = &home.bundles;
  if let Some(seq) = bundles.loaded() {
    let home = home.clone();
    std::thread::spawn(move || {
      std::thread::sleep(WRITTEN);
      home.bundles.settle(seq, &home.app.package_info().version.to_string());
    });
  }
  if let Some(seq) = bundles.running().filter(|_| bundles.has_begun()) {
    let (home, body) = (home.clone(), serde_json::json!({ "seq": seq, "commit": bundles.running_commit(), "status": "loaded" }));
    tauri::async_runtime::spawn(async move { crate::reports::send(&home, body).await });
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use ed25519_dalek::{Signer, SigningKey};
  use std::collections::BTreeSet;

  type Files = [(&'static str, &'static [u8])];
  impl BuiltIn for Vec<(&'static str, &'static [u8])> {
    fn paths(&self) -> Vec<String> {
      self.iter().map(|(path, _)| path.to_string()).collect()
    }
    fn read(&self, path: &str) -> Option<Vec<u8>> {
      self.iter().find(|(name, _)| *name == path).map(|(_, bytes)| bytes.to_vec())
    }
  }
  fn own(files: &Files) -> Box<dyn BuiltIn> {
    Box::new(files.to_vec())
  }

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
    unpack(&archive, &parsed, &*own(&[]), &dir).unwrap();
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
    assert!(unpack(&bad, &wrong, &*own(&[]), &dir).is_err());
    let (extra, _) = bundle(&[("index.html", b"<html>"), ("assets/app.js", b"console.log(1)"), ("x.js", b"1")]);
    wrong.bundle_sha256 = hex(&Sha256::digest(&extra));
    assert!(unpack(&extra, &wrong, &*own(&[]), &dir).is_err());
    assert!(!safe("../x") && !safe("/etc/x") && !safe("a\\b") && safe("assets/a.js"));
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// A hub with one signed bundle, and an app that runs the one before. Two files are new, and one has only another name.
  struct Pair {
    dir: PathBuf,
    public: String,
    bundles: Bundles,
    hub: BTreeMap<String, (u16, Vec<u8>)>,
    asked: Mutex<Vec<String>>,
  }

  const FIVE: &Files = &[("index.html", b"<html>5"), ("assets/app-55555555.js", b"five"), ("fonts/a.woff2", b"font"), ("old.svg", b"old")];
  const SIX: &Files = &[("index.html", b"<html>6"), ("assets/app-66666666.js", b"six"), ("fonts/a.woff2", b"font"), ("new/name.svg", b"old")];

  impl Pair {
    fn new(name: &str) -> Pair {
      let key = SigningKey::from_bytes(&[7; 32]);
      let public = B64.encode(key.verifying_key().to_bytes());
      let dir = std::env::temp_dir().join(format!("vocorum-bundle-{name}-{}", std::process::id()));
      let _ = std::fs::remove_dir_all(&dir);
      let (archive, files) = bundle(FIVE);
      let (manifest, signature) = signed(&key, 5, &archive, &files);
      let five = verify(&public, &manifest, &signature).unwrap();
      let root = dir.join("ui/5/files");
      unpack(&archive, &five, &*own(&[]), &root).unwrap();
      std::fs::write(dir.join("ui/5/manifest.json"), &manifest).unwrap();
      std::fs::write(dir.join("ui/5/manifest.sig"), &signature).unwrap();
      let bundles = Bundles { dir: dir.join("ui"), own: own(&[]), key: None, saved: Mutex::new(Saved { current: Some(5), good: Some(5), highest: 5, ..Saved::default() }), active: Mutex::new(Some(Active { seq: 5, commit: "abc".into(), root, files })), broken: Default::default(), drawn: Default::default(), asked: Default::default(), begun: AtomicBool::new(true), awaited: Default::default(), before: Default::default(), again: Default::default(), hurried: Default::default(), waits: Default::default(), hastes: Default::default(), checking: Default::default() };

      let (archive, files) = bundle(SIX);
      let (manifest, signature) = signed(&key, 6, &archive, &files);
      let offer = serde_json::json!({ "seq": 6, "manifest": String::from_utf8(manifest).unwrap(), "signature": signature, "hubApi": 1 });
      let mut hub = BTreeMap::from([("/client/ui/manifest?above=5".to_string(), (200, offer.to_string().into_bytes())), (format!("/client/ui/bundle/{}", hex(&Sha256::digest(&archive))), (200, archive))]);
      for (_, bytes) in &SIX[..2] {
        hub.insert(one(bytes), (200, bytes.to_vec()));
      }
      Pair { dir, public, bundles, hub, asked: Mutex::new(Vec::new()) }
    }

    /// One check. What the hub does not have is a 404; a status of 0 is a line that fails.
    /// A hub that has no answer to what is named beside a question is one of before: it does not hear that.
    async fn check(&self) -> Result<bool, Fault> {
      let ask = |path: String, _: Option<PathBuf>| {
        let heard = path.split_once("from=").map_or("", |(question, _)| &question[..question.len() - 1]);
        let (status, body) = self.hub.get(&path).or_else(|| self.hub.get(heard)).cloned().unwrap_or((404, Vec::new()));
        self.asked.lock().unwrap().push(path);
        async move { if status == 0 { Err("cut off".to_string()) } else { Ok((status, body.into())) } }
      };
      self.bundles.take(&self.public, "0.3.0", false, ask).await
    }

    /// Whether the archive was asked for, and how many files by themselves, since the last look.
    fn asked(&self) -> (bool, usize) {
      let asked = std::mem::take(&mut *self.asked.lock().unwrap());
      (asked.iter().any(|p| p.starts_with("/client/ui/bundle/")), asked.iter().filter(|p| p.starts_with("/client/ui/file/")).count())
    }

    /// The hub sends what differs, of both files that changed and of the manifest.
    fn differing(name: &str) -> Pair {
      let mut pair = Pair::new(name);
      for ((_, old), (_, new)) in FIVE[..2].iter().zip(SIX) {
        pair.hub.insert(from(new, old), (226, difference(old, new)));
      }
      let offer = pair.offer(|old, new| difference(old, new));
      pair.hub.insert(MANIFEST.into(), (200, offer));
      pair
    }

    fn offer(&self, made: impl Fn(&[u8], &[u8]) -> Vec<u8>) -> Vec<u8> {
      let mut offer: serde_json::Value = serde_json::from_slice(&self.hub["/client/ui/manifest?above=5"].1).unwrap();
      let old = std::fs::read(self.dir.join("ui/5/manifest.json")).unwrap();
      let new = offer.as_object_mut().unwrap().remove("manifest").unwrap();
      offer["difference"] = B64.encode(made(&old, new.as_str().unwrap().as_bytes())).into();
      offer.to_string().into_bytes()
    }

    /// The new bundle is ready, whole, and the app can move to it. What the app has itself is not on the disk.
    fn stands(&self) {
      assert_eq!(self.bundles.ready(), Some(6));
      let root = self.dir.join("ui/6/files");
      let files = SIX.iter().map(|(path, bytes)| (path.to_string(), hex(&Sha256::digest(bytes)))).collect();
      let (page, own) = (Active { seq: 6, commit: "abc".into(), root: root.clone(), files }, &*self.bundles.own);
      for (path, bytes) in SIX {
        assert_eq!(page.read(path, own).as_deref(), Some(*bytes), "{path}");
        assert_eq!(root.join(path).exists(), own.read(path).as_deref() != Some(*bytes), "{path}");
      }
      assert!(!self.dir.join("ui/6/files/old.svg").exists());
    }

    fn nothing_came(&self) {
      assert_eq!(self.bundles.ready(), None);
      assert!(!self.dir.join("ui/6").exists() && !self.dir.join("ui/6.tmp").exists());
    }
  }
  impl Drop for Pair {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.dir);
    }
  }
  fn one(bytes: &[u8]) -> String {
    format!("/client/ui/file/{}", hex(&Sha256::digest(bytes)))
  }
  fn from(new: &[u8], old: &[u8]) -> String {
    format!("{}?from={}", one(new), hex(&Sha256::digest(old)))
  }

  const MANIFEST: &str = "/client/ui/manifest?above=5&from=5";

  /// The plainest there is: how they both begin, and then the rest of the new one.
  fn difference(old: &[u8], new: &[u8]) -> Vec<u8> {
    let same = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    assert!(same < 1 << 14);
    [&[4, 0, 0, 0, 0, same as u8 & 127 | 128, (same >> 7) as u8][..], &new[same..]].concat()
  }

  #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
  async fn what_its_thread_had_to_do_goes_on_while_a_page_is_read_and_stored() {
    let mut pair = Pair::new("aside");
    pair.bundles.active = Mutex::new(None);
    // Each file is given only once another task, woken from here, has run.
    struct Waits(Vec<(&'static str, &'static [u8])>);
    impl BuiltIn for Waits {
      fn paths(&self) -> Vec<String> {
        self.0.paths()
      }
      fn read(&self, path: &str) -> Option<Vec<u8>> {
        let (ran, seen) = std::sync::mpsc::channel();
        tokio::spawn(async move { ran.send(()) });
        seen.recv_timeout(Duration::from_secs(5)).ok()?;
        self.0.read(path)
      }
    }
    pair.bundles.own = Box::new(Waits(SIX[2..].to_vec()));
    // On the one thread there is, as a task.
    let done = tokio::spawn(async move {
      let checked = pair.check().await;
      pair.stands();
      (checked, pair.asked())
    });
    assert_eq!(done.await.unwrap(), (Ok(true), (false, 2)));
  }

  #[tokio::test]
  async fn only_the_files_that_changed_are_fetched() {
    let mut pair = Pair::new("few");
    assert_eq!(pair.check().await, Ok(true));
    assert_eq!(pair.asked(), (false, 2));
    pair.stands();
    // It names the one that is ready too, and is told that there is no other.
    pair.hub.insert("/client/ui/manifest?above=6".into(), (204, Vec::new()));
    assert_eq!(pair.check().await, Ok(false));
    assert_eq!(pair.asked(), (false, 0));
  }

  #[tokio::test]
  async fn an_app_with_no_bundle_yet_takes_what_is_built_into_it() {
    let mut pair = Pair::new("built-in");
    pair.bundles.own = own(&SIX[2..]);
    *pair.bundles.active.lock().unwrap() = None;
    assert_eq!(pair.check().await, Ok(true));
    assert_eq!(pair.asked(), (false, 2));
    pair.stands();
  }

  #[tokio::test]
  async fn what_the_app_carries_itself_is_not_stored_again() {
    // Out of the files that changed, and out of the archive.
    for hub in ["own-files", "own-archive"] {
      let mut pair = Pair::new(hub);
      pair.bundles.own = own(&SIX[2..]);
      if hub == "own-archive" {
        pair.hub.retain(|path, _| !path.starts_with("/client/ui/file/"));
      }
      assert_eq!(pair.check().await, Ok(true));
      assert_eq!(pair.asked().0, hub == "own-archive");
      pair.stands();

      // It starts, is read through and stays, from here on without the page before.
      let key: &'static str = pair.public.clone().leak();
      let start = |files: &Files| Bundles::with_key(Some(key), &pair.dir, own(files), "0.3.0");
      let bundles = start(&SIX[2..]);
      for (path, bytes) in SIX {
        assert_eq!(bundles.file(path), Some(Some(bytes.to_vec())), "{path}");
      }
      assert_eq!(bundles.loaded(), Some(6));
      bundles.settle(6, "0.3.0");
      assert!(!pair.dir.join("ui/5").exists());
      // One on the disk that was damaged since, and that the app has as well.
      std::fs::create_dir_all(pair.dir.join("ui/6/files/fonts")).unwrap();
      std::fs::write(pair.dir.join("ui/6/files/fonts/a.woff2"), b"").unwrap();
      assert_eq!(start(&SIX[2..]).file("/fonts/a.woff2"), Some(Some(b"font".to_vec())));
    }
  }

  #[tokio::test]
  async fn an_updated_app_opens_on_a_whole_page_whatever_it_carries() {
    // 6 was stored by the app before, while 5 was the page. Nobody asks the hub for anything here.
    let stored = async |name: &str| {
      let mut pair = Pair::new(name);
      pair.bundles.own = own(&SIX[2..]);
      assert_eq!(pair.check().await, Ok(true));
      let key: &'static str = pair.public.clone().leak();
      (pair, key)
    };
    let whole = |bundles: &Bundles, files: &Files| {
      assert!(!bundles.opens("0.3.1"));
      for (path, bytes) in files {
        assert_eq!(bundles.file(path), Some(Some(bytes.to_vec())), "{path}");
      }
    };

    // The new app carries them still, among others: the page stays.
    let (pair, key) = stored("updated-same").await;
    let bundles = Bundles::with_key(Some(key), &pair.dir, own(&[SIX[2], SIX[3], ("more.svg", b"more")]), "0.3.1");
    assert_eq!(bundles.running(), Some(6));
    whole(&bundles, SIX);

    for (n, now) in [vec![("fonts/a.woff2", &b"other"[..]), SIX[3]], vec![SIX[3]]].into_iter().enumerate() {
      // It carries another one, or none: the page before, which is whole, from the very first start.
      let (pair, key) = stored(&format!("updated-{n}")).await;
      let bundles = Bundles::with_key(Some(key), &pair.dir, own(&now), "0.3.1");
      assert_eq!(bundles.running(), Some(5));
      whole(&bundles, FIVE);
      // The hub may give 6 again, and what is missing with it.
      assert_eq!(bundles.floor(), 5);

      // No page before it that is whole either: the app's own.
      let (pair, key) = stored(&format!("updated-only-{n}")).await;
      std::fs::write(pair.dir.join("ui/state.json"), r#"{"current":6,"good":6,"trial":null,"ready":null,"highest":6}"#).unwrap();
      let bundles = Bundles::with_key(Some(key), &pair.dir, own(&now), "0.3.1");
      assert_eq!((bundles.running(), bundles.floor()), (None, 5));
      assert_eq!(bundles.file("/"), None);
    }

    // It is looked at once: the starts after that read none of it.
    let (pair, key) = stored("updated-once").await;
    let start = |files: &Files| Bundles::with_key(Some(key), &pair.dir, own(files), "0.3.1").running();
    assert_eq!((start(&SIX[2..]), start(&[])), (Some(6), Some(6)));
  }

  #[test]
  fn a_file_has_its_place_whatever_the_build_calls_it() {
    for (path, there) in [("assets/index-BfNOiXwh.js", "assets/index.js"), ("assets/index-_A6PM1-a.css", "assets/index.css"), ("index.html", "index.html"), ("assets/terminal-widget.js", "assets/terminal-widget.js"), ("Adobe-GB1-0.bcmap", "Adobe-GB1-0.bcmap"), ("fünfé-1234567é.js", "fünfé-1234567é.js"), ("a", "a.")] {
      assert_eq!(place(path), there);
    }
  }

  #[tokio::test]
  async fn of_what_changed_only_the_difference_is_fetched() {
    let pair = Pair::differing("differs");
    assert_eq!(pair.check().await, Ok(true));
    let asked: BTreeSet<String> = pair.asked.lock().unwrap().iter().cloned().collect();
    assert_eq!(asked, BTreeSet::from([MANIFEST.into(), from(SIX[0].1, FIVE[0].1), from(SIX[1].1, FIVE[1].1)]));
    pair.stands();
    // The app keeps it as it was signed, and starts with it.
    let key: &'static str = pair.public.clone().leak();
    assert_eq!(Bundles::with_key(Some(key), &pair.dir, own(&[]), "0.3.0").running(), Some(6));

    // Also of the files built into the app, which it runs until it has a bundle. It has no manifest then.
    let mut pair = Pair::differing("differs-built-in");
    pair.bundles.own = own(&[FIVE[1], FIVE[2], SIX[3]]);
    *pair.bundles.active.lock().unwrap() = None;
    assert_eq!(pair.check().await, Ok(true));
    assert_eq!(*pair.asked.lock().unwrap().first().unwrap(), "/client/ui/manifest?above=5");
    assert!(pair.asked.lock().unwrap().contains(&from(SIX[1].1, FIVE[1].1)));
    pair.stands();
  }

  #[tokio::test]
  async fn a_difference_that_does_not_make_the_file_brings_the_whole_one_once() {
    let whole = difference(FIVE[1].1, SIX[1].1);
    let wrong = [Vec::new(), whole[..3].to_vec(), whole[..whole.len() - 1].to_vec(), [&whole[..], b"!"].concat(), difference(b"", b"evil"), SIX[1].1.to_vec(), vec![255; 40]];
    for (n, wrong) in wrong.into_iter().enumerate() {
      let mut pair = Pair::differing(&format!("wrong-{n}"));
      pair.hub.insert(from(SIX[1].1, FIVE[1].1), (226, wrong));
      assert_eq!(pair.check().await, Ok(true), "{n}");
      assert_eq!(pair.asked.lock().unwrap().iter().filter(|path| **path == one(SIX[1].1)).count(), 1);
      assert_eq!(pair.asked(), (false, 3));
      pair.stands();
    }
    // The old file is damaged, or gone: none is named.
    let bad: [fn(PathBuf); 2] = [|file| std::fs::remove_file(file).unwrap(), |file| std::fs::write(file, b"other").unwrap()];
    for spoil in bad {
      let pair = Pair::differing("spoilt");
      spoil(pair.dir.join("ui/5/files").join(FIVE[1].0));
      assert_eq!(pair.check().await, Ok(true));
      assert!(pair.asked.lock().unwrap().contains(&one(SIX[1].1)));
      assert_eq!(pair.asked(), (false, 2));
      pair.stands();
    }
    // One nobody asked for, or in answer to the whole file, is no file.
    let mut pair = Pair::differing("unasked");
    pair.hub.insert(from(SIX[1].1, FIVE[1].1), (226, Vec::new()));
    pair.hub.insert(one(SIX[1].1), (226, whole));
    assert_eq!(pair.check().await, Ok(true));
    assert!(pair.asked().0);
    pair.stands();
  }

  #[tokio::test]
  async fn a_manifest_that_does_not_come_out_as_signed_is_asked_for_whole() {
    let other = |_: &[u8], new: &[u8]| difference(b"", &String::from_utf8_lossy(new).replace("0.9.0", "0.9.9").into_bytes());
    let wrong: [&dyn Fn(&[u8], &[u8]) -> Vec<u8>; 3] = [&other, &|_, _| Vec::new(), &|_, _| difference(b"", b"\xff")];
    let asked = |pair: &Pair| pair.asked.lock().unwrap().iter().filter(|path| path.starts_with("/client/ui/manifest")).cloned().collect::<Vec<_>>();
    for (n, wrong) in wrong.into_iter().enumerate() {
      let mut pair = Pair::differing(&format!("manifest-{n}"));
      let offer = pair.offer(wrong);
      pair.hub.insert(MANIFEST.into(), (200, offer));
      assert_eq!(pair.check().await, Ok(true), "{n}");
      assert_eq!(asked(&pair), [MANIFEST, "/client/ui/manifest?above=5"]);
      pair.stands();
    }
    // The one it has is damaged.
    let pair = Pair::differing("manifest-spoilt");
    std::fs::write(pair.dir.join("ui/5/manifest.json"), b"{}").unwrap();
    assert_eq!(pair.check().await, Ok(true));
    assert_eq!(asked(&pair).len(), 2);
    pair.stands();
    // The whole one is signed by somebody else: refused, as ever.
    let mut pair = Pair::differing("manifest-refused");
    let offer = pair.offer(other);
    pair.hub.insert(MANIFEST.into(), (200, offer));
    let mut whole: serde_json::Value = serde_json::from_slice(&pair.hub["/client/ui/manifest?above=5"].1).unwrap();
    whole["signature"] = B64.encode([1; 64]).into();
    pair.hub.insert("/client/ui/manifest?above=5".into(), (200, whole.to_string().into_bytes()));
    assert!(matches!(pair.check().await, Err(Fault::Refused(None, _))));
    pair.nothing_came();
  }

  #[tokio::test]
  async fn a_wake_brings_no_more_than_it_may_and_leaves_nothing_half() {
    // On mobile data: what differs is fetched, and neither a whole file nor the archive when that is not to be had.
    for (differs, most, comes) in [(true, 400, true), (false, 400, false), (true, 10, false)] {
      let pair = if differs { Pair::differing("purse") } else { Pair::new("purse") };
      let purse = Purse::new(most);
      // The two files are asked for together: neither is answered before both are.
      let both = tokio::sync::Barrier::new(2);
      let ask = |path: String, _: Option<PathBuf>| {
        let heard = path.split_once("from=").map_or("", |(question, _)| &question[..question.len() - 1]);
        let (status, body) = pair.hub.get(&path).or_else(|| pair.hub.get(heard)).cloned().unwrap_or((404, Vec::new()));
        // The question itself is small.
        let size = if path.starts_with("/client/ui/manifest") { 10 } else if status == 226 { 100 } else { 1_000 };
        let (allowed, file, both) = (purse.allows(Some(size)), path.starts_with("/client/ui/file/"), &both);
        pair.asked.lock().unwrap().push(path);
        async move {
          if file {
            both.wait().await;
          }
          allowed.map(|_| (status, body.into()))
        }
      };
      let took = tokio::time::timeout(Duration::from_secs(10), pair.bundles.take(&pair.public, "0.3.0", true, ask)).await.unwrap();
      if comes {
        assert_eq!(took, Ok(true));
        pair.stands();
        assert_eq!(pair.bundles.newest(), 6);
      } else {
        assert!(matches!(took, Err(Fault::Line(_))), "{took:?}");
        pair.nothing_came();
        assert_eq!(pair.bundles.newest(), 5);
      }
      assert!(!pair.asked().0);
    }
  }

  impl Pair {
    /// One check, and how much of the archive the app had as it asked for it. The line carries `carries` bytes of the archive and then no more, as at a wake that is over. `ranges`: the hub goes on from
    /// a place that is named; one of before begins anew.
    async fn check_slow(&self, carries: usize, ranges: bool) -> (Option<Result<bool, Fault>>, usize) {
      let had = std::sync::atomic::AtomicUsize::new(usize::MAX);
      let ask = |path: String, keeps: Option<PathBuf>| {
        let heard = path.split_once("&from=").map_or("", |(question, _)| question);
        let (status, body) = self.hub.get(&path).or_else(|| self.hub.get(heard)).cloned().unwrap_or((404, Vec::new()));
        let had = &had;
        self.asked.lock().unwrap().push(path);
        async move {
          let Some(mut begun) = keeps.map(Begun::at) else { return Ok((status, body.into())) };
          had.fetch_min(begun.has(), Relaxed);
          if begun.has() >= body.len() {
            return Ok((PAST, Default::default()));
          }
          if !ranges {
            begun.anew();
          }
          let rest = &body[begun.has()..];
          for part in rest[..carries.min(rest.len())].chunks(7) {
            begun.came(part);
          }
          if carries < rest.len() {
            std::future::pending::<()>().await;
          }
          Ok((200, begun.whole().into()))
        }
      };
      let took = tokio::time::timeout(Duration::from_millis(300), self.bundles.take(&self.public, "0.3.0", true, ask)).await;
      (took.ok(), had.into_inner())
    }

    fn archive(&self) -> (PathBuf, Vec<u8>) {
      let (path, (_, bytes)) = self.hub.iter().find(|(path, _)| path.starts_with("/client/ui/bundle/")).unwrap();
      (self.dir.join("ui").join(BEGUN).join(path.rsplit('/').next().unwrap()), bytes.clone())
    }
  }

  #[tokio::test]
  async fn a_slow_line_brings_the_archive_in_several_wakes() {
    let mut pair = Pair::new("slow");
    pair.hub.retain(|path, _| !path.starts_with("/client/ui/file/"));
    let (file, archive) = pair.archive();
    let part = archive.len() / 3 + 1;
    assert_eq!(pair.check_slow(part, true).await, (None, 0));
    pair.nothing_came();
    // A page that draws meanwhile clears away what is not needed, and iOS may end the app: what came stays.
    pair.bundles.prune(&Saved { current: Some(5), good: Some(5), ..Saved::default() });
    assert_eq!(std::fs::read(&file).unwrap(), archive[..part]);
    assert_eq!(pair.check_slow(part, true).await, (None, part));
    assert_eq!(pair.check_slow(part, true).await, (Some(Ok(true)), part * 2));
    pair.stands();
    assert!(!file.exists(), "nothing of it is kept beside the page");
  }

  #[tokio::test]
  async fn what_was_kept_of_the_archive_and_does_not_go_on_is_left() {
    let slow = |name| {
      let mut pair = Pair::new(name);
      pair.hub.retain(|path, _| !path.starts_with("/client/ui/file/"));
      let (file, archive) = pair.archive();
      std::fs::create_dir_all(file.parent().unwrap()).unwrap();
      (pair, file, archive)
    };
    // It is not how the archive begins (a full disk, a power cut), or it is longer.
    for kept in [&b"something else"[..], &[1; 100_000]] {
      let (pair, file, _) = slow("kept-wrong");
      std::fs::write(&file, kept).unwrap();
      assert_eq!(pair.check_slow(usize::MAX, true).await, (Some(Ok(true)), 0));
      pair.stands();
    }
    // A hub of before gives all of it, whatever is asked.
    let (pair, file, archive) = slow("kept-old-hub");
    std::fs::write(&file, &archive[..50]).unwrap();
    assert_eq!(pair.check_slow(usize::MAX, false).await, (Some(Ok(true)), 50));
    pair.stands();
    // All of it had come, and the app was ended before it was put in its place: nothing is asked for.
    let (pair, file, archive) = slow("kept-whole");
    std::fs::write(&file, &archive).unwrap();
    assert_eq!(pair.check_slow(0, true).await, (Some(Ok(true)), usize::MAX));
    pair.stands();
    // It came for a page that is not the newest any more.
    let (pair, file, _) = slow("kept-old");
    let old = file.with_file_name("ab".repeat(32));
    std::fs::write(&old, "of another page").unwrap();
    assert_eq!(pair.check_slow(10, true).await, (None, 0));
    assert!(!old.exists() && file.exists());
  }

  #[tokio::test]
  async fn a_hub_that_has_no_single_files_gives_the_archive() {
    // As a hub of before: it sends its manifest whatever number is named, and has not one file by itself.
    let mut pair = Pair::new("old-hub");
    pair.hub.retain(|path, _| !path.starts_with("/client/ui/file/"));
    assert_eq!(pair.check().await, Ok(true));
    assert_eq!(pair.asked(), (true, 1));
    pair.stands();
    let offer = pair.hub["/client/ui/manifest?above=5"].clone();
    pair.hub.insert("/client/ui/manifest?above=6".into(), offer);
    assert_eq!(pair.check().await, Ok(false));
    assert_eq!(pair.asked(), (false, 0));
  }

  #[tokio::test]
  async fn a_line_cut_off_half_way_leaves_no_page_and_the_next_check_asks_for_what_did_not_come() {
    let mut before = Vec::new();
    for (_, bytes) in &SIX[..2] {
      let (mut pair, path) = (Pair::new("cut"), one(bytes));
      let whole = pair.hub.insert(path.clone(), (0, Vec::new())).unwrap();
      assert_eq!(pair.check().await, Err(Fault::Line("cut off".into())));
      let (archive, asked) = pair.asked();
      assert!(!archive, "the archive over a line that fails");
      pair.nothing_came();
      pair.hub.insert(path, whole);
      assert_eq!(pair.check().await, Ok(true));
      assert_eq!(pair.asked(), (false, 3 - asked));
      pair.stands();
      assert_eq!(std::fs::read_dir(pair.dir.join("ui").join(BEGUN)).map_or(0, |left| left.count()), 0);
      before.push(asked);
    }
    before.sort();
    assert_eq!(before, [1, 2], "one broke at the first file, one at the second");
    // The same while what differs comes: the whole file would not come over that line either.
    for path in [MANIFEST.to_string(), from(SIX[1].1, FIVE[1].1)] {
      let mut pair = Pair::differing("cut-differs");
      let whole = pair.hub.insert(path.clone(), (0, Vec::new())).unwrap();
      pair.asked.lock().unwrap().clear();
      assert_eq!(pair.check().await, Err(Fault::Line("cut off".into())));
      assert_eq!(pair.asked.lock().unwrap().last(), Some(&path));
      pair.nothing_came();
      pair.hub.insert(path, whole);
      assert_eq!(pair.check().await, Ok(true));
      pair.stands();
    }
  }

  #[tokio::test]
  async fn a_file_that_does_not_match_brings_the_archive_and_never_a_bundle_that_is_not_whole() {
    // Damaged where the app runs it, gone from there, and other bytes from the hub.
    let damaged = Pair::new("damaged");
    std::fs::write(damaged.dir.join("ui/5/files/fonts/a.woff2"), b"other").unwrap();
    let gone = Pair::new("gone");
    std::fs::remove_dir_all(gone.dir.join("ui/5")).unwrap();
    let mut evil = Pair::new("evil");
    evil.hub.insert(one(b"six"), (200, b"evil".to_vec()));
    for pair in [&damaged, &gone, &evil] {
      assert_eq!(pair.check().await, Ok(true));
      assert!(pair.asked().0);
      pair.stands();
    }
    // The archive is no better: refused, and nothing is stored.
    let mut worse = Pair::new("worse");
    worse.hub.insert(one(b"six"), (200, b"evil".to_vec()));
    let archive = worse.hub.keys().find(|p| p.starts_with("/client/ui/bundle/")).unwrap().clone();
    worse.hub.insert(archive, (200, bundle(&[("index.html", b"evil")]).0));
    assert!(matches!(worse.check().await, Err(Fault::Refused(Some(6), _))));
    worse.nothing_came();
  }

  #[test]
  fn a_page_that_lost_a_file_under_the_app_is_left_at_its_next_load() {
    // The build these run in has no key, so nothing stored checks out: the way leads to the built-in page.
    let bad: [fn(&Path); 2] = [|file| std::fs::remove_file(file).unwrap(), |file| std::fs::write(file, b"other").unwrap()];
    for (n, spoil) in bad.into_iter().enumerate() {
      let pair = Pair::new(&format!("lost-{n}"));
      let (bundles, root) = (&pair.bundles, pair.dir.join("ui/5/files"));
      // Whole: it stays, and a file it never had is no fault of it.
      assert!(!bundles.opens("0.3.0"));
      assert_eq!(bundles.file("/none.js"), Some(None));
      assert!(!bundles.stuck());
      // A file it can do without while he looks at it: never one built into the app in its place. The next load leaves it.
      bundles.loaded();
      spoil(&root.join("fonts/a.woff2"));
      assert_eq!(bundles.file("/fonts/a.woff2"), Some(None));
      assert!(!bundles.stuck());
      assert_eq!(bundles.running(), Some(5));
      assert!(bundles.opens("0.3.0"));
      assert_eq!(bundles.running(), None);

      // One without which it never draws: it is to be loaded again at once.
      let pair = Pair::new(&format!("lost-program-{n}"));
      assert!(!pair.bundles.opens("0.3.0"));
      spoil(&pair.dir.join("ui/5/files/assets/app-55555555.js"));
      assert_eq!(pair.bundles.file("/assets/app-55555555.js"), Some(None));
      assert!(pair.bundles.stuck());
      // Once: a file that only the page cannot have (something else holds it) does not load it for ever.
      pair.bundles.opens("0.3.0");
      pair.bundles.broken.store(true, Relaxed);
      assert!(!pair.bundles.stuck());
      // One that drew has its own turn.
      pair.bundles.loaded();
      pair.bundles.opens("0.3.0");
      pair.bundles.broken.store(true, Relaxed);
      assert!(pair.bundles.stuck());

      // The page itself: this very load is the other page's.
      let pair = Pair::new(&format!("lost-index-{n}"));
      spoil(&pair.dir.join("ui/5/files/index.html"));
      assert!(pair.bundles.opens("0.3.0"));
      assert_eq!(pair.bundles.file("/"), None);
      assert!(!pair.bundles.stuck());
    }
  }

  #[tokio::test]
  async fn a_start_reads_a_page_through_only_when_one_of_its_files_was_found_broken() {
    let pair = Pair::new("start");
    let key: &'static str = pair.public.clone().leak();
    let start = || Bundles::with_key(Some(key), &pair.dir, own(&[]), "0.3.0");
    let at = |path: &str| pair.dir.join("ui/5/files").join(path);
    pair.bundles.save(&pair.bundles.saved.lock().unwrap());
    std::fs::write(at("old.svg"), b"other").unwrap();
    let bundles = start();
    assert_eq!(bundles.running(), Some(5));
    assert!(!bundles.opens("0.3.0"));
    assert_eq!(bundles.file("/"), Some(Some(b"<html>5".to_vec())));
    assert_eq!(bundles.loaded(), None);

    // One the page asked for, and the app closed before its page loads again. It was out of reach for a moment only.
    std::fs::write(at("old.svg"), b"old").unwrap();
    std::fs::rename(at("fonts/a.woff2"), at("held")).unwrap();
    assert_eq!(bundles.file("/fonts/a.woff2"), Some(None));
    std::fs::rename(at("held"), at("fonts/a.woff2")).unwrap();
    assert_eq!(start().running(), Some(5));
    // It was read through that once, and not at each start from then.
    std::fs::write(at("fonts/a.woff2"), b"other").unwrap();
    let bundles = start();
    assert_eq!(bundles.running(), Some(5));

    // Lost for good: the start after leaves the page, and the hub may give it again.
    assert_eq!(bundles.file("/fonts/a.woff2"), Some(None));
    let bundles = start();
    assert_eq!((bundles.running(), bundles.floor()), (None, 4));
  }

  #[tokio::test]
  async fn the_page_before_goes_once_the_new_one_has_drawn_and_was_read_through() {
    let mut pair = Pair::new("settle");
    let key: &'static str = pair.public.clone().leak();
    let start = || Bundles::with_key(Some(key), &pair.dir, own(&[]), "0.3.0");
    let five = pair.dir.join("ui/5");
    assert_eq!(pair.check().await, Ok(true));
    // A power cut left a file empty that the first screen does not need.
    std::fs::write(pair.dir.join("ui/6/files/fonts/a.woff2"), b"").unwrap();
    let bundles = start();
    assert_eq!(bundles.trial(), Some(6));
    assert_eq!(bundles.loaded(), Some(6));
    bundles.settle(6, "0.3.0");
    assert_eq!(bundles.running(), Some(6));
    // Its next load, also after a start, is of the page before.
    assert_eq!(start().running(), Some(5));

    // The hub gives it again, whole. The app closes before it was read through: that is made up for at the next start.
    pair.bundles = start();
    assert_eq!(pair.check().await, Ok(true));
    let start = || Bundles::with_key(Some(key), &pair.dir, own(&[]), "0.3.0");
    assert_eq!(start().loaded(), Some(6));
    let bundles = start();
    assert_eq!(bundles.running(), Some(6));
    assert!(five.exists());
    assert_eq!(bundles.loaded(), Some(6));
    bundles.settle(6, "0.3.0");
    assert!(!five.exists());
    assert_eq!(bundles.loaded(), None);
    assert_eq!(start().running(), Some(6));
  }

  #[tokio::test]
  async fn a_page_lost_on_disk_is_fetched_again_and_a_refused_one_is_not() {
    let pair = Pair::new("again");
    // It ran 6 and lost it: with nothing newer at the hub it takes 6 once more.
    *pair.bundles.saved.lock().unwrap() = Saved { current: Some(6), good: Some(6), highest: 6, ..Saved::default() };
    pair.bundles.choose("0.3.0");
    assert_eq!(pair.check().await, Ok(true));
    pair.stands();
    // 6 never drew, and then 5 was lost: 6 stays refused.
    let mut pair = Pair::new("refused");
    *pair.bundles.saved.lock().unwrap() = Saved { current: Some(5), good: Some(5), highest: 6, ..Saved::default() };
    pair.bundles.choose("0.3.0");
    pair.hub.insert("/client/ui/manifest?above=6".into(), (204, Vec::new()));
    assert_eq!(pair.check().await, Ok(false));
    pair.nothing_came();
  }

  #[tokio::test]
  async fn a_bundle_made_of_files_is_on_trial_like_any_other() {
    let pair = Pair::new("trial");
    // The app checks its own files again as it moves; the build these run in has no key, so the state alone is looked at.
    assert_eq!(pair.check().await, Ok(true));
    let mut saved = pair.bundles.saved.lock().unwrap().clone();
    saved.at_start();
    assert_eq!((saved.current, saved.good, saved.trial, saved.ready), (Some(6), Some(5), Some(6), None));
    // The page it was made from is untouched: the way back.
    for (path, bytes) in FIVE {
      assert_eq!(&std::fs::read(pair.dir.join("ui/5/files").join(path)).unwrap(), bytes);
    }
  }

  #[test]
  fn a_start_takes_a_waiting_bundle_on_trial() {
    // Downloaded while the app ran bundle 2, then the app was closed: the next start runs 3.
    let mut saved = Saved { current: Some(2), good: Some(2), trial: None, ready: Some(3), highest: 2, trial_shown: false, ..Saved::default() };
    saved.at_start();
    assert_eq!((saved.current, saved.good, saved.trial, saved.ready), (Some(3), Some(2), Some(3), None));
    // Closed before its page drew, with a window open: the start after goes back to the good one.
    saved.trial_shown = true;
    saved.at_start();
    assert_eq!((saved.current, saved.good, saved.trial, saved.ready), (Some(2), Some(2), None, None));
    // A trial that never drew and a newer bundle waiting: the newer one is taken.
    let mut saved = Saved { current: Some(3), good: Some(2), trial: Some(3), ready: Some(4), highest: 2, trial_shown: true, ..Saved::default() };
    saved.at_start();
    assert_eq!((saved.current, saved.good, saved.trial, saved.ready), (Some(4), Some(2), Some(4), None));
  }

  #[test]
  fn a_page_that_ends_the_app_in_its_trial_comes_once_more_and_then_no_more() {
    // A state file from before this was counted.
    let mut saved: Saved = serde_json::from_str(r#"{"current":3,"good":2,"trial":3,"ready":null,"highest":2,"trial_shown":true}"#).unwrap();
    saved.at_start();
    // The power may have gone in those seconds: it is not refused yet, also after the state went to the disk and back.
    assert_eq!((saved.current, saved.trial, saved.highest), (Some(2), None, 2));
    let again = |saved: &Saved, seq| {
      let mut saved: Saved = serde_json::from_slice(&serde_json::to_vec(saved).unwrap()).unwrap();
      saved.ready = Some(seq);
      saved.at_start();
      assert_eq!((saved.current, saved.trial), (Some(seq), Some(seq)));
      saved.trial_shown = true;
      saved.at_start();
      assert_eq!((saved.current, saved.trial), (Some(2), None));
      saved
    };
    assert_eq!(again(&saved, 3).highest, 3);
    // Another number has its own two times.
    assert_eq!(again(&saved, 4).highest, 2);
    // One that drew since begins anew.
    let pair = Pair::new("ended");
    *pair.bundles.saved.lock().unwrap() = serde_json::from_str(r#"{"current":5,"good":2,"trial":5,"ready":null,"highest":2,"trial_shown":true,"ended":5}"#).unwrap();
    assert_eq!(pair.bundles.loaded(), Some(5));
    let mut saved = pair.bundles.saved.lock().unwrap().clone();
    (saved.good, saved.highest) = (Some(2), 2);
    assert_eq!(again(&saved, 5).highest, 2);
  }

  #[test]
  fn a_trial_that_never_had_a_window_survives_a_restart() {
    // Started in the background (login), took 3 on trial, closed before any window opened.
    let mut saved = Saved { current: Some(2), good: Some(2), trial: None, ready: Some(3), highest: 2, trial_shown: false, ..Saved::default() };
    saved.at_start();
    saved.at_start();
    assert_eq!((saved.current, saved.good, saved.trial, saved.ready, saved.trial_shown), (Some(3), Some(2), Some(3), None, false));
    // A state file from before the flag reads as never shown.
    let old: Saved = serde_json::from_str(r#"{"current":3,"good":2,"trial":3,"ready":null,"highest":2}"#).unwrap();
    assert!(!old.trial_shown);
  }

  #[test]
  fn a_page_that_moved_as_he_left_is_kept_when_the_app_is_ended_behind() {
    let start = |pair: &Pair| {
      let mut saved: Saved = serde_json::from_slice(&std::fs::read(pair.dir.join("ui/state.json")).unwrap()).unwrap();
      saved.at_start();
      (saved.current, saved.trial, saved.highest, saved.trial_seen)
    };
    let moved = async |name| {
      let mut pair = Pair::new(name);
      pair.bundles.key = Some(pair.public.clone().leak());
      pair.check().await.unwrap();
      assert_eq!(pair.bundles.apply("0.3.0"), Ok(6));
      pair
    };
    let looks = |pair: &Pair, seconds| {
      pair.bundles.shown();
      (0..seconds).for_each(|_| pair.bundles.seen());
    };
    tauri::async_runtime::block_on(async {
      // The window still counted as visible as the page moved, before and after the web view went over to it.
      let pair = moved("left-before").await;
      pair.bundles.shown();
      pair.bundles.hidden();
      pair.bundles.opens("0.3.0");
      pair.bundles.begins();
      assert_eq!(start(&pair), (Some(6), Some(6), 5, 0));
      looks(&pair, 1);
      pair.bundles.hidden();
      assert_eq!(start(&pair), (Some(6), Some(6), 5, 1));
      // Back, and he goes again and again before it draws: short looks add up, also over a start.
      looks(&pair, NEEDS - 2);
      pair.bundles.hidden();
      assert_eq!(start(&pair), (Some(6), Some(6), 5, NEEDS - 1));
      looks(&pair, 1);
      pair.bundles.hidden();
      assert_eq!(start(&pair).0, Some(5), "he had it before him long enough");
      // One that takes the app down before his eyes has failed, however soon.
      let pair = moved("left-crash").await;
      pair.bundles.opens("0.3.0");
      pair.bundles.begins();
      looks(&pair, 1);
      assert_eq!(start(&pair).0, Some(5));
    });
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
    let bundles = Bundles { dir: dir.join("ui"), own: own(&[]), key: None, saved: Mutex::new(Saved::default()), active: Mutex::new(None), broken: Default::default(), drawn: Default::default(), asked: Default::default(), begun: AtomicBool::new(true), awaited: Default::default(), before: Default::default(), again: Default::default(), hurried: Default::default(), waits: Default::default(), hastes: Default::default(), checking: Default::default() };
    bundles.prune(&Saved { current: Some(2), good: Some(2), ..Saved::default() });
    let left = |name: &str| dir.join("ui").join(name).is_dir();
    assert!(!left("1") && left("2") && left("3.tmp/files"));
    // A start after the app closed mid-download: no store is running, the cut-off one goes.
    drop(bundles);
    let _ = Bundles::new(&dir, own(&[]), "0.2.70");
    assert!(!left("3.tmp") && !left("2"));
    // What is out of the way goes from the disk too, on its own thread.
    let until = std::time::Instant::now() + Duration::from_secs(10);
    while left("1.old.tmp") || left("2.old.tmp") || left("3.old.tmp") {
      assert!(std::time::Instant::now() < until);
      std::thread::sleep(Duration::from_millis(5));
    }
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[tokio::test]
  async fn a_page_that_never_drew_is_left_for_the_one_that_came() {
    let mut pair = Pair::new("never-drew");
    pair.bundles.key = Some(pair.public.clone().leak());
    assert!(!pair.bundles.opens("0.3.0"));
    assert!(!pair.bundles.never_drew(), "there is no other");
    assert_eq!(pair.check().await, Ok(true));
    assert!(pair.bundles.never_drew());
    // One that drew moves when it costs him nothing.
    pair.bundles.loaded();
    assert!(!pair.bundles.never_drew());
    assert!(!pair.bundles.opens("0.3.0"));
    assert!(pair.bundles.never_drew());
    // The new one has its trial, and is not left for itself.
    assert_eq!(pair.bundles.apply("0.3.0"), Ok(6));
    assert!(!pair.bundles.never_drew());
    // A page whose script hangs can hold the web view too: the new one never begins, and the next start still has it to try.
    pair.bundles.shown();
    let next = |bundles: &Bundles| {
      let mut saved: Saved = serde_json::from_slice(&std::fs::read(bundles.dir.join("state.json")).unwrap()).unwrap();
      saved.at_start();
      saved.trial
    };
    assert!(!pair.bundles.has_begun());
    assert_eq!(next(&pair.bundles), Some(6));
    // Nor has it passed as the one before it was only slow, and draws now.
    assert_eq!((pair.bundles.loaded(), pair.bundles.trial()), (None, Some(6)));
    // Windows' web view asks for the page though the old one holds it: that is no beginning either.
    pair.bundles.opens("0.3.0");
    assert_eq!((pair.bundles.loaded(), pair.bundles.trial(), next(&pair.bundles)), (None, Some(6), Some(6)));
    // The old one goes on, and still gets what only it has: a part of it that it had not needed yet.
    assert_eq!(pair.bundles.file("/assets/app-55555555.js"), Some(Some(b"five".to_vec())));
    assert_eq!(pair.bundles.file("/assets/none.js"), Some(None));
    pair.bundles.own = own(&[("assets/built-in.js", b"built in")]);
    assert_eq!(pair.bundles.file("/assets/built-in.js"), Some(None));
    *pair.bundles.before.lock().unwrap() = None;
    assert_eq!(pair.bundles.file("/assets/built-in.js"), Some(Some(b"built in".to_vec())), "and where that was the one built in");
    pair.bundles.shown();
    // Once it has begun it has to draw. That is on the disk at once: it may take the app down with it.
    pair.bundles.begins();
    assert!(pair.bundles.has_begun());
    assert_eq!(next(&pair.bundles), None);
    assert_eq!(pair.bundles.file("/assets/app-55555555.js"), Some(None));
    assert!(pair.bundles.fail_trial(6, "0.3.0"));
    assert_eq!((pair.bundles.trial(), pair.bundles.ready()), (None, None));
  }

  #[test]
  fn only_the_first_check_after_hours_away_goes_before_his_chats() {
    let pair = Pair::new("hastes");
    let hastes = || pair.bundles.hastes.swap(false, Relaxed);
    pair.bundles.back(LONG / 2);
    assert!(!hastes());
    pair.bundles.back(LONG);
    assert!(hastes() && !hastes());
  }

  #[test]
  fn a_bundle_stored_with_no_window_is_taken_at_once() {
    let bundles = Bundles { dir: std::env::temp_dir(), own: own(&[]), key: None, saved: Mutex::new(Saved { ready: Some(9), current: Some(4), good: Some(4), ..Saved::default() }), active: Mutex::new(None), broken: Default::default(), drawn: Default::default(), asked: Default::default(), begun: AtomicBool::new(true), awaited: Default::default(), before: Default::default(), again: Default::default(), hurried: Default::default(), waits: Default::default(), hastes: Default::default(), checking: Default::default() };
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
