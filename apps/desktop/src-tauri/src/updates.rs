// Updates come only from the hub the app is paired with, over the same pinned
// TLS and bearer token as everything else, and install only if they carry a
// valid signature from the publisher key built into this app
// (VOCORUM_UPDATER_PUBKEY at build time). Builds without that key never update.

use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::hub::Hub;
use crate::homes::{own, shell};
use crate::not_installed;

pub const PUBKEY: Option<&str> = option_env!("VOCORUM_UPDATER_PUBKEY");

// Why there is no answer to "is there a new version".
enum No {
  /// The hub could not be asked: what it offered before still stands.
  Asked(String),
  /// It offers one that the publisher's list does not allow (app_list.rs); in words for the person.
  Allowed(String),
  /// The list names this newer version, and the hub is still fetching it.
  Fetching(String),
}

impl No {
  /// For the person who asked.
  fn said(self, unreachable: &str) -> String {
    match self {
      No::Asked(_) => unreachable.into(),
      No::Allowed(why) => why,
      No::Fetching(version) => format!("Version {version} is out and your hub is fetching it. Check again in a few minutes."),
    }
  }
}

/// He asked while the hub was still fetching: the timer looks again soon, and tells him.
static SOON: tokio::sync::Notify = tokio::sync::Notify::const_new();

// `now`: right before an install, the hub reads the publisher's list anew.
async fn check(app: &AppHandle, hub: &Arc<Hub>, now: bool) -> Result<Option<Update>, No> {
  let found = ask(app, hub, now).await.map_err(No::Asked)?;
  let Some(key) = crate::bundles::PUBKEY else { return Ok(found) };
  let list = match &found {
    Some(update) => update.raw_json.get("list").cloned(),
    None => match hub.send(reqwest::Method::GET, "/client/app/list", Default::default(), Vec::new()).await {
      Ok(answer) if answer.status() == reqwest::StatusCode::OK => answer.json().await.ok(),
      _ => None,
    },
  };
  // One that is there and not readable is not the same as none.
  let list = list.filter(|l| !l.is_null()).map(|l| serde_json::from_value(l).unwrap_or_default());
  let offered = found.as_ref().map(|u| (&*u.version, &*u.signature));
  let running = app.package_info().version.to_string();
  match crate::app_list::allows(&shell(app).dir, key, &hub.config.ca_sha256, list.as_ref(), offered, &crate::app_list::system(), &running) {
    Ok(Some(version)) => Err(No::Fetching(version)),
    Ok(None) => Ok(found),
    Err(why) => Err(No::Allowed(why)),
  }
}

async fn ask(app: &AppHandle, hub: &Arc<Hub>, now: bool) -> Result<Option<Update>, String> {
  let Some(pubkey) = PUBKEY.filter(|k| !k.is_empty()) else { return Ok(None) };
  // The updater sends its own request and does not repeat one the hub answers 401 (a session the hub
  // ended): the check lost its turn until the next hour. So the token is proved first.
  let token = hub.proved_token().await.map_err(|e| e.message())?;
  let endpoint = format!("{}/client/app/update/{{{{target}}}}/{{{{arch}}}}/{{{{current_version}}}}?bundle={{{{bundle_type}}}}{}", hub.config.origin(), if now { "&now=1" } else { "" });
  let tls = (*hub.tls).clone();
  let name = hub.config.name.clone();
  let socket = hub.config.socket()?;
  app
    .updater_builder()
    .pubkey(pubkey)
    .endpoints(vec![endpoint.parse().map_err(|e: url::ParseError| e.to_string())?])
    .map_err(|e| e.to_string())?
    .header("authorization", format!("Bearer {token}"))
    .map_err(|e| e.to_string())?
    .timeout(Duration::from_secs(300))
    .configure_client(move |client| {
      client
        .tls_backend_preconfigured(tls.clone())
        .resolve(&name, socket)
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
    })
    .build()
    .map_err(|e| e.to_string())?
    .check()
    .await
    .map_err(|e| e.to_string())
}

// Checks shortly after start and then every hour: one small request to the paired
// hub over the connection the app already has. A found update shows in the title bar
// and the tray menu and waits for the person to choose "Update now", unless
// they turned automatic updates on.
pub fn start(app: AppHandle) {
  after_failure(&app);
  if PUBKEY.is_none_or(str::is_empty) {
    return;
  }
  tauri::async_runtime::spawn(async move {
    tokio::time::sleep(Duration::from_secs(10)).await;
    // How often in a row the hub was still fetching: each minute for half an hour, then hourly as ever.
    let mut fetching = 0;
    loop {
      let mut coming = false;
      if let Some(hub) = own(&app).signed_in() {
        match check(&app, &hub, false).await {
          Ok(Some(update)) => {
            let fresh = offer(&app, update);
            if !install_if_automatic(&app) && fresh && just_failed(&app).is_none() {
              announce(&app);
            }
          }
          Ok(None) => take_back(&app),
          Err(No::Allowed(error)) => {
            take_back(&app);
            eprintln!("[vocorum] update check: {error}");
          }
          Err(No::Fetching(_)) => {
            take_back(&app);
            coming = true;
          }
          Err(No::Asked(error)) => eprintln!("[vocorum] update check: {error}"),
        }
      }
      fetching = if coming { fetching + 1 } else { 0 };
      let soon = if (1..=30).contains(&fetching) { 60 } else { 3600 };
      tokio::select! {
        _ = tokio::time::sleep(Duration::from_secs(soon)) => {}
        _ = SOON.notified() => {
          fetching = 0;
          tokio::time::sleep(Duration::from_secs(60)).await;
        }
      }
    }
  });
}

// How the window was when an update restarted the app, so the app comes back the same:
// in the tray, or open at the same place and size. After an update nobody clicked for,
// the window does not take the keyboard from what the person is doing.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct Resume {
  pub open: bool,
  pub focus: bool,
  minimized: bool,
  maximized: bool,
  /// It had a screen to itself.
  #[serde(default)]
  full: bool,
  pub place: Option<crate::frame::Place>,
  /// As in `Frame`. An update always wrote down where the window stood.
  #[serde(default = "yes")]
  stood: bool,
  /// As in `Frame`, of the place that stands here.
  #[serde(default = "crate::frame::nothing")]
  beside: crate::frame::Beside,
  #[serde(skip)]
  above: Option<i32>,
  /// The app's own lock was shut (lock.rs): it is after the restart too.
  #[serde(default)]
  pub shut: bool,
  /// The version that was being installed. An older app that reads this is the one from before: it was not.
  #[serde(default)]
  to: Option<String>,
  /// What the app had been started with, as a hash: a link can be among it. An app from before this did not say.
  #[serde(default)]
  words: Option<String>,
}

fn yes() -> bool {
  true
}

/// What this app was started with.
pub fn words() -> Vec<String> {
  std::env::args_os().skip(1).map(|word| word.to_string_lossy().into_owned()).collect()
}

/// What is written down of the words the app was started with: nothing that will match them while a link among them still
/// waits for his answer, so that it is asked again after the restart. `waits`: the links the pages have not had answered.
fn taken(words: &[String], waits: &[String]) -> String {
  let unanswered = words.iter().filter_map(|word| tauri::Url::parse(word).ok()).any(|link| waits.iter().any(|w| w == link.as_str()));
  if unanswered { String::new() } else { hashed(words) }
}

fn hashed(words: &[String]) -> String {
  use sha2::Digest;
  crate::bundles::hex(&sha2::Sha256::digest(words.join("\0")))
}

impl Resume {
  fn file(dir: &std::path::Path) -> std::path::PathBuf {
    dir.join("resume.json")
  }

  /// How a window is now.
  pub fn of(window: Option<&tauri::WebviewWindow>, focus: bool) -> Resume {
    let is = |f: fn(&tauri::WebviewWindow) -> tauri::Result<bool>| window.is_some_and(|w| f(w).unwrap_or(false));
    let (minimized, maximized) = (is(|w| w.is_minimized()), is(|w| w.is_maximized()));
    let place = window.filter(|_| !minimized && !maximized).and_then(crate::frame::stands);
    let (place, beside) = place.map_or((None, crate::frame::nothing()), |(place, beside)| (Some(place), beside));
    Resume { open: window.is_some(), focus, minimized, maximized, full: false, place, stood: crate::frame::placeable(), beside, above: None, shut: false, to: None, words: None }
  }

  /// `frame`: how the last window was left. After an update it knows what a window that fills the screen does not say.
  pub fn with(resume: Option<Resume>, frame: Option<crate::frame::Frame>) -> Option<Resume> {
    let Some(frame) = frame else { return resume };
    let opened = Resume { open: true, focus: true, minimized: false, maximized: frame.maximized, full: false, place: None, stood: false, beside: frame.beside, above: None, shut: false, to: None, words: None };
    let resume = resume.unwrap_or(opened);
    let (place, stood, beside, above) =
      if resume.place.is_some() { (resume.place, resume.stood, resume.beside, resume.above) } else { (frame.place, frame.stood, frame.beside, frame.above) };
    Some(Resume { maximized: resume.maximized || (resume.full || resume.minimized) && frame.maximized, place, stood, beside, above, ..resume })
  }

  fn save(app: &AppHandle, focus: bool, to: &str) {
    let main = app.get_webview_window(crate::MAIN);
    let waits: Vec<String> = shell(app).all().iter().flat_map(|home| [home.pending_link.lock().ok().and_then(|link| link.clone()), home.connect.link()]).flatten().collect();
    let resume = Resume { shut: lock_is_shut(app), to: Some(to.into()), words: Some(taken(&words(), &waits)), ..Self::of(main.as_ref(), focus) };
    let resume = if main.is_some_and(|w| w.is_fullscreen().unwrap_or(false)) { resume.filled() } else { resume };
    if let Ok(bytes) = serde_json::to_vec(&resume) {
      let _ = std::fs::write(Self::file(&shell(app).dir), bytes);
    }
  }

  /// With a screen to itself. How it is under that, its last frame knows: what it says now is the screen's.
  fn filled(self) -> Resume {
    Resume { full: true, maximized: false, place: None, ..self }
  }

  /// The version that was to be installed when this app, still the old one, started again.
  fn failed(&self, running: &str) -> Option<&str> {
    self.to.as_deref().filter(|to| crate::bundles::newer(to, running))
  }

  /// The update started the app with the words of its first start. A link among them was taken then; one that is
  /// pressed while the app is away starts it with words of its own, and counts.
  pub fn repeats_link(&self, words: &[String]) -> bool {
    words.iter().any(|word| word.starts_with("vocorum:")) && self.words.as_ref().is_none_or(|had| *had == hashed(words))
  }

  // Read once, at the start after the update.
  pub fn take(dir: &std::path::Path) -> Option<Resume> {
    let bytes = std::fs::read(Self::file(dir)).ok()?;
    let _ = std::fs::remove_file(Self::file(dir));
    serde_json::from_slice(&bytes).ok()
  }

  /// It is asked to stand where it stood.
  fn returns(&self) -> bool {
    self.stood && crate::frame::placeable()
  }

  /// Its place where the desktop will take it: what was written down at the update is what the desktop said.
  #[cfg(target_os = "linux")]
  pub fn on_screen(self, app: &AppHandle) -> Resume {
    let Some((place, above)) = self.place.filter(|_| self.returns()).map(|place| crate::frame::takes(app, place)) else { return self };
    Resume { place: Some(place), above, ..self }
  }

  /// It is made: where it was asked to stand, if it does not fill the screen, and what is known of that place.
  #[cfg(target_os = "linux")]
  pub fn aimed(resume: Option<&Resume>) {
    let asked = resume.and_then(|r| r.place.filter(|_| r.returns() && !r.maximized)).map(|(x, y, ..)| (x, y));
    crate::frame::aimed(asked, resume.and_then(|r| r.beside), resume.and_then(|r| r.above));
  }

  /// Shown once `apply` has made it as it was. One that was minimized would stand open until its page is made. And Windows
  /// cannot make a window that has a least size and fills the screen: setting the one ends the other.
  pub fn kept_back(&self) -> bool {
    self.minimized || self.maximized && cfg!(windows)
  }

  /// Whether it is made as a window that takes the keyboard. On Linux one in the taskbar takes none until it is opened, and
  /// then has to: made without, it says that it wants none until it has first drawn.
  pub fn takes_keys(&self) -> bool {
    self.focus || self.minimized && cfg!(target_os = "linux")
  }

  /// The window to be made as this one was. Its size and place are kept in pixels, the builder takes them in the
  /// screen's own measure; `apply` puts right what two screens of different measure leave. One that fills the screen is
  /// given its own place first: X11 has no other way to say it, and a window manager that forgets it (WSLg's) cannot be told.
  pub fn place<'a, M: tauri::Manager<tauri::Wry>>(&self, app: &AppHandle, builder: tauri::WebviewWindowBuilder<'a, tauri::Wry, M>) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, M> {
    let builder = if self.kept_back() { builder.visible(false) } else { builder.maximized(self.maximized) };
    let Some((x, y, width, height)) = self.place else { return builder };
    let on = |m: &&tauri::Monitor| {
      let (at, size) = (m.position(), m.size());
      (at.x..at.x + size.width as i32).contains(&(x + width as i32 / 2)) && (at.y..at.y + size.height as i32).contains(&(y + height as i32 / 2))
    };
    let screens = app.available_monitors().unwrap_or_default();
    let scale = screens.iter().find(on).map_or(1.0, |m| m.scale_factor());
    let builder = builder.inner_size(f64::from(width) / scale, f64::from(height) / scale);
    if self.returns() { builder.position(f64::from(x) / scale, f64::from(y) / scale) } else { builder }
  }

  pub fn apply(&self, window: &tauri::WebviewWindow) {
    // One made to fill the screen has its own size from the builder; a new one now would end that. On Linux the builder's is
    // all it takes, and asked for again it comes later: he may have the window in his hand by then, and it went back.
    #[cfg(not(target_os = "linux"))]
    if let Some((x, y, width, height)) = self.place.filter(|_| !self.maximized || self.kept_back()) {
      let _ = window.set_size(tauri::PhysicalSize::new(width, height));
      if self.returns() {
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
      }
    }
    if self.maximized {
      let _ = window.maximize();
    }
    if self.minimized {
      let _ = window.minimize();
    }
  }

  /// A screen to itself again. A Mac shows such a window at once, so after an update nobody asked for it waits until
  /// the person comes to it.
  pub fn fill(&self, window: &tauri::WebviewWindow) {
    if !self.full {
      return;
    }
    if self.focus && !self.minimized {
      let _ = window.set_fullscreen(true);
      return;
    }
    let (waits, filled) = (std::sync::atomic::AtomicBool::new(true), window.clone());
    window.on_window_event(move |event| {
      if matches!(event, tauri::WindowEvent::Focused(true)) && waits.swap(false, std::sync::atomic::Ordering::SeqCst) {
        let _ = filled.set_fullscreen(true);
      }
    });
  }
}

#[cfg(any(target_os = "macos", windows))]
fn lock_is_shut(app: &AppHandle) -> bool {
  crate::lock::is_shut(app)
}
#[cfg(not(any(target_os = "macos", windows)))]
fn lock_is_shut(_: &AppHandle) -> bool {
  false
}

// "Update automatically" in Settings is a marker file next to the hub record.
fn automatic_file(app: &AppHandle) -> std::path::PathBuf {
  shell(app).dir.join("auto-update")
}

pub fn automatic(app: &AppHandle) -> bool {
  automatic_file(app).exists()
}

pub fn set_automatic(app: &AppHandle, on: bool) -> Result<(), String> {
  let file = automatic_file(app);
  if on {
    std::fs::write(&file, b"").map_err(|e| e.to_string())?;
    install_if_automatic(app);
  } else if file.exists() {
    std::fs::remove_file(&file).map_err(|e| e.to_string())?;
  }
  Ok(())
}

// Installs a waiting update without asking: always with VOCORUM_UPDATE_AUTO=1 (machines
// nobody sits at), and with the Settings switch while the window is closed. With the
// window open the page installs it once the person has been away from it for a while
// (UpdateCheck.tsx), so a restart never interrupts someone. True when an install started.
pub fn install_if_automatic(app: &AppHandle) -> bool {
  if waiting(app).is_none() || just_failed(app).is_some() {
    return false;
  }
  let unattended = std::env::var("VOCORUM_UPDATE_AUTO").is_ok_and(|v| v == "1");
  let closed = app.get_webview_window(crate::MAIN).is_none();
  if unattended || (automatic(app) && closed) {
    install_in_background(app, false);
    return true;
  }
  false
}

// "Check for Updates": what the hub offers, for the dialog. Installing is its own step.
pub async fn report(app: &AppHandle) -> Result<serde_json::Value, String> {
  if PUBKEY.is_none_or(str::is_empty) {
    return Err("This build has no update key. Use an official build from your hub.".into());
  }
  let hub = own(app).signed_in().ok_or("Pair and sign in to your hub, then check again.")?;
  let result = check(app, &hub, false).await.map_err(|no| {
    if !matches!(no, No::Asked(_)) {
      take_back(app);
    }
    if matches!(no, No::Fetching(_)) {
      SOON.notify_one();
    }
    no.said("Couldn't check for updates. Connect to your hub and try again.")
  })?;
  if !own(app).hub().is_some_and(|h| Arc::ptr_eq(&h, &hub)) {
    return Err("Your hub changed. Check again.".into());
  }
  if let Some(update) = result {
    let found = serde_json::json!({"version":update.version,"notes":update.body});
    offer(app, update);
    Ok(found)
  } else {
    take_back(app);
    Ok(serde_json::Value::Null)
  }
}

// Keeps the update for "Update now". True when this version was not offered before.
fn offer(app: &AppHandle, update: Update) -> bool {
  let shell = shell(app);
  let Ok(mut pending) = shell.update.lock() else { return false };
  let fresh = pending.as_ref().is_none_or(|p| p.version != update.version);
  let version = update.version.clone();
  *pending = Some(update);
  drop(pending);
  crate::set_update_item(app, Some(&version));
  fresh
}

// The hub offers it no more: it was withdrawn, or this device has it.
fn take_back(app: &AppHandle) {
  if let Ok(mut pending) = shell(app).update.lock() {
    *pending = None;
  }
  crate::set_update_item(app, None);
}

// The hourly check found a new version while nobody asked: say so once.
fn announce(app: &AppHandle) {
  let Some(version) = waiting(app) else { return };
  let place = if cfg!(target_os = "macos") { "menu bar" } else { "tray" };
  crate::events::say(app, "Update ready", format!("Vocorum {version} is ready. Choose Update now in the app or its {place} menu."));
}

// The version that waits for "Update now".
pub fn waiting(app: &AppHandle) -> Option<String> {
  shell(app).update.lock().ok().and_then(|p| p.as_ref().map(|u| u.version.clone()))
}

/// An install that failed, and since when: the old app started again (on Windows the installer runs once the app has
/// ended, windows/hooks.nsh), or the password for it was not given. A person may try again at once; the app does not end
/// itself for it, nor ask for the password, over and over. `said`: what came of it.
struct Failure {
  version: String,
  at: std::time::Instant,
  said: String,
}
static FAILED: std::sync::Mutex<Option<Failure>> = std::sync::Mutex::new(None);

impl Failure {
  fn keep(version: String, said: String) {
    *FAILED.lock().unwrap_or_else(|e| e.into_inner()) = Some(Failure { version, at: std::time::Instant::now(), said });
  }

  /// One that nobody asked for waits, this long after it (`since`).
  fn holds(&self, waiting: &str, since: Duration) -> bool {
    since < AGAIN && self.version == waiting
  }
}

fn after_failure(app: &AppHandle) {
  let running = app.package_info().version.to_string();
  let Some(to) = shell(app).resume.lock().ok().and_then(|r| r.as_ref()?.failed(&running).map(String::from)) else { return };
  crate::hub::note(&shell(app).dir, &format!("the update to {to} did not install: {running} started again"));
  crate::events::say(app, "Update didn't install", format!("Vocorum is still on version {running}. Choose Update now to try again."));
  Failure::keep(to, "The update didn't install. Choose Update now to try again.".into());
}

/// What came of the last install, while one that nobody asked for waits after it.
fn just_failed(app: &AppHandle) -> Option<String> {
  let waiting = waiting(app)?;
  let failed = FAILED.lock().unwrap_or_else(|e| e.into_inner());
  failed.as_ref().filter(|f| f.holds(&waiting, f.at.elapsed())).map(|f| f.said.clone())
}

/// After a failed install, one that nobody asked for waits this long.
const AGAIN: Duration = Duration::from_secs(24 * 3600);

// The hub could not be asked once more just before an install.
const NOT_ASKED: &str = "The update didn't install. Check the connection to your hub and try again.";

// What an install nobody asked for answers while the key store refuses.
const WAITS_FOR_KEY: &str = "The update waits until this device is unlocked.";

/// Whether an install may restart the app now. The restart ends this process and the session it holds
/// in memory, and the next process signs in again with the device key. Where the key store refuses
/// just then, the app comes back unable to reach its hub: on a laptop that is locked with its lid
/// closed, macOS gives nothing from the login keychain, and an app that updated itself there stayed
/// cut off until someone unlocked it. So an install nobody asked for waits while the store refuses
/// (not for a key that is absent or damaged: Hub::key_refused), and this process stays connected.
/// One the person asked for goes ahead: they are at the device, and the key store is not asked.
async fn restart_keeps_hub(asked: bool, key_refused: impl std::future::Future<Output = bool>) -> bool {
  asked || !key_refused.await
}

const DAY: i64 = 24 * 3_600_000;

// Since when an install nobody asked for has waited for the key store, and when that was last said:
// this device's clock, in milliseconds since 1970 (a clock that counts running time stands still
// while a laptop sleeps, which is when this waits).
static WAITED: std::sync::Mutex<Option<(i64, Option<i64>)>> = std::sync::Mutex::new(None);

/// The whole hours an install has waited for the key store, when it is time to say so: once it has
/// waited a day, and once a day from then on. A device nobody unlocks would otherwise stay on its
/// version without a word anywhere but one line of the first hour.
fn overdue(since: i64, told: Option<i64>, now: i64) -> Option<i64> {
  (now - since >= DAY && told.is_none_or(|at| now - at >= DAY)).then(|| (now - since) / 3_600_000)
}

// An install nobody asked for was held back just now: after a day of that, a line in the app's log
// and a report to the hub, which this process can still reach (that is what the wait protects).
fn held_back(app: &AppHandle) {
  let now = crate::hub::clock_ms();
  let hours = {
    let mut waited = WAITED.lock().unwrap_or_else(|e| e.into_inner());
    let (since, told) = waited.get_or_insert((now, None));
    let hours = overdue(*since, *told, now);
    if hours.is_some() {
      *told = Some(now);
    }
    hours
  };
  if let Some(hours) = hours {
    crate::hub::note(&shell(app).dir, &format!("an update has waited {hours} h for the device key: the key store still does not give it"));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      crate::reports::event(&own(&app), "update-waits", format!("the key store has refused the device key for {hours} h")).await;
    });
  }
}

/// How long an update waits, before the install and again before the restart, for the hand-over of each hub's key.
#[cfg(target_os = "macos")]
const KEYCHAIN_LIMIT: std::time::Duration = std::time::Duration::from_secs(15);

// Downloads the waiting update, installs it and restarts the app. `focus`: the person
// asked for it, so the window comes back to the front. It returns only when the install
// failed or waits for the device key, and then the update keeps waiting, to try again.
pub async fn install(app: &AppHandle, focus: bool) -> Result<(), String> {
  let hub = own(app).hub();
  let key_refused = async { match &hub { Some(hub) => hub.key_refused().await, None => false } };
  if !restart_keeps_hub(focus, key_refused).await {
    held_back(app);
    return Err(WAITS_FOR_KEY.into());
  }
  *WAITED.lock().unwrap_or_else(|e| e.into_inner()) = None;
  if let Some(said) = just_failed(app).filter(|_| !focus) {
    return Err(said);
  }
  let Some(update) = shell(app).update.lock().ok().and_then(|mut p| p.take()) else {
    return Err("No update is waiting. Check again.".into());
  };
  crate::set_update_item(app, None);
  // It may have waited for days: the hub is asked again, and it may have been withdrawn since.
  let asked = match own(app).signed_in() {
    Some(hub) => check(app, &hub, true).await,
    None => Err(No::Asked("not signed in".into())),
  };
  let update = match asked {
    Ok(Some(update)) => update,
    Ok(None) => return Err(format!("Version {} is no longer offered. Nothing was installed.", update.version)),
    Err(no) => {
      if let No::Asked(error) = &no {
        eprintln!("[vocorum] update not installed: {error}");
        offer(app, update);
      }
      if matches!(no, No::Fetching(_)) {
        SOON.notify_one();
      }
      return Err(no.said(NOT_ASKED));
    }
  };
  // The system asks for a password: say why first.
  #[cfg(target_os = "linux")]
  if not_installed::is_deb() {
    crate::events::say(app, "Vocorum", format!("Vocorum needs your password to install version {}.", update.version));
  }
  Resume::save(app, focus, &update.version);
  #[cfg(target_os = "macos")]
  let (keys, new_build) = {
    let mut keys = Vec::new();
    // His own hub's first. A keychain that does not answer must not keep this Mac from the version that may mend it,
    // nor one hub's key from another's.
    for home in shell(app).all() {
      let hub = home.hub();
      let ready = tauri::async_runtime::spawn_blocking(move || hub.and_then(|hub| hub.before_update()));
      if let Some(ready) = tokio::time::timeout(KEYCHAIN_LIMIT, ready).await.ok().and_then(|r| r.ok()).flatten() {
        keys.push((home.dir.clone(), ready));
      }
    }
    (keys, tauri::process::current_binary(&app.env()))
  };
  let fetched = update.download(|_, _| {}, || {}).await.map_err(not_installed::Why::from);
  // On Windows the installer ends the app itself, as soon as it runs.
  #[cfg(windows)]
  let mut hidden = false;
  #[cfg(windows)]
  if fetched.is_ok() {
    hidden = app.get_webview_window(crate::MAIN).is_some();
    crate::closing::before_restart(app).await;
  }
  match fetched.and_then(|file| not_installed::install(app, &update, &file)) {
    Ok(()) => {
      #[cfg(target_os = "macos")]
      if let Ok(new_build) = new_build {
        for (dir, ready) in keys {
          let new_build = new_build.clone();
          let given = tauri::async_runtime::spawn_blocking(move || ready.give(&new_build));
          let said = match tokio::time::timeout(KEYCHAIN_LIMIT, given).await {
            Ok(Ok(Ok(()))) => None,
            Ok(Ok(Err(error))) => Some(error),
            Ok(Err(error)) => Some(error.to_string()),
            Err(_) => Some("no answer in 15 s".into()),
          };
          if let Some(error) = said {
            crate::hub::note(&dir, &format!("the update could not take the device key over, so macOS may ask for the password: {error}"));
          }
        }
      }
      crate::closing::before_restart(app).await;
      app.restart()
    }
    Err(why) => {
      #[cfg(windows)]
      if hidden {
        let on = app.clone();
        let _ = app.run_on_main_thread(move || crate::show_main(&on));
      }
      eprintln!("[vocorum] update failed: {why}");
      let _ = Resume::take(&shell(app).dir);
      if why.asked() {
        Failure::keep(update.version.clone(), why.said().into());
      }
      offer(app, update);
      Err(why.said().into())
    }
  }
}

// From the tray menu or an automatic update: nobody is looking at the dialog, so a
// failure is a notification.
pub fn install_in_background(app: &AppHandle, focus: bool) {
  let app = app.clone();
  tauri::async_runtime::spawn(async move {
    if let Err(message) = install(&app, focus).await {
      // Not a failure to tell anyone of: the next check tries again.
      if message == WAITS_FOR_KEY {
        eprintln!("[vocorum] update waits: the key store does not give the device key now");
        return;
      }
      // He called it off himself: there is nothing to say.
      if message != not_installed::CANCELLED {
        crate::events::say(&app, "Update didn't install", message);
      }
    }
  });
}

#[cfg(test)]
mod tests {
  use super::{Duration, Failure, AGAIN, hashed, overdue, taken, restart_keeps_hub, Resume, DAY};

  #[test]
  fn the_old_app_started_again_after_an_install_knows_that_it_failed() {
    let read = |to: &str| serde_json::from_str::<Resume>(&format!(r#"{{"open":true,"focus":true,"minimized":false,"maximized":false,"place":null{to}}}"#)).unwrap();
    assert_eq!(read(r#","to":"0.3.1""#).failed("0.3.0"), Some("0.3.1"));
    assert_eq!(read(r#","to":"0.3.1""#).failed("0.3.1"), None);
    // A newer one was installed by hand after it.
    assert_eq!(read(r#","to":"0.3.1""#).failed("0.3.2"), None);
    // Written by a version that did not say it.
    assert_eq!(read("").failed("0.3.0"), None);
  }

  #[test]
  fn after_a_failed_install_one_nobody_asked_for_waits_a_day_or_for_the_next_version() {
    let failed = Failure { version: "0.3.1".into(), at: std::time::Instant::now(), said: String::new() };
    assert!(failed.holds("0.3.1", Duration::from_secs(5 * 60)) && failed.holds("0.3.1", AGAIN - Duration::from_secs(1)));
    assert!(!failed.holds("0.3.1", AGAIN));
    assert!(!failed.holds("0.3.2", Duration::from_secs(5 * 60)));
  }

  #[test]
  fn a_link_that_started_the_app_counts_once_and_one_pressed_during_its_update_counts() {
    let words = |link: &str| vec!["--hidden".to_string(), link.to_string()];
    let had = |words: Option<&[String]>| Resume { words: words.map(hashed), ..Resume::with(None, Some(Default::default())).unwrap() };
    let (first, other) = (words("vocorum://pair?code=AAAA"), words("vocorum://pair?code=BBBB"));
    assert!(had(Some(&first)).repeats_link(&first));
    assert!(!had(Some(&first)).repeats_link(&other));
    assert!(!had(Some(&[])).repeats_link(&first));
    // Nothing among the words: what comes did not come with the start (a Mac hands links over otherwise).
    assert!(!had(Some(&[])).repeats_link(&[]));
    // An app from before this did not say what it was started with.
    assert!(had(None).repeats_link(&first));
  }

  #[test]
  fn a_link_he_has_not_answered_is_asked_again_after_the_update() {
    let words = vec!["--hidden".to_string(), "vocorum://pair?h=attic&c=AAAA".to_string()];
    let again = |waits: &[&str]| {
      let waits: Vec<String> = waits.iter().map(|w| w.to_string()).collect();
      !Resume { words: Some(taken(&words, &waits)), ..Resume::with(None, Some(Default::default())).unwrap() }.repeats_link(&words)
    };
    assert!(again(&["vocorum://pair?h=attic&c=AAAA"]));
    // Answered; also when one he pressed later still waits: that one is not among the words, and this one is done with.
    assert!(!again(&[]));
    assert!(!again(&["vocorum://pair?h=shed&c=BBBB"]));
    // One to connect with somebody is kept elsewhere (connect.rs), and is known again in the words as well.
    let words = vec![format!("vocorum://connect/{}", "Made-Up_".repeat(12))];
    let link = crate::connect::Link::of(&tauri::Url::parse(&words[0]).unwrap()).unwrap();
    let kept = crate::connect::Waiting::default();
    assert_eq!(taken(&words, &[]), hashed(&words));
    kept.put(link);
    assert_eq!(taken(&words, &[kept.link().unwrap()]), "");
  }

  #[test]
  fn a_window_with_a_screen_to_itself_has_it_again_and_its_own_place_under_it() {
    let saved: Resume = serde_json::from_str(r#"{"open":true,"focus":true,"minimized":false,"maximized":true,"place":[0,0,2560,1440]}"#).unwrap();
    assert!(!saved.full);
    let kept = |maximized| Some(crate::frame::Frame { maximized, place: Some((100, 80, 1400, 900)), scale: 1.0, stood: maximized, beside: None, above: None });
    let back = serde_json::from_slice(&serde_json::to_vec(&saved.filled()).unwrap()).unwrap();
    let back = Resume::with(Some(back), kept(false)).unwrap();
    assert!(back.full && !back.maximized && !back.stood);
    assert_eq!((back.place, back.beside), (Some((100, 80, 1400, 900)), None));
    assert!(Resume::with(Some(back), kept(true)).unwrap().maximized);
    // The place an update wrote down is the one that counts, and that it stood there.
    let saved: Resume = serde_json::from_str(r#"{"open":true,"focus":true,"minimized":false,"maximized":false,"place":[5,6,700,800]}"#).unwrap();
    let back = Resume::with(Some(saved), kept(false)).unwrap();
    assert_eq!((back.place, back.stood, back.beside), (Some((5, 6, 700, 800)), true, crate::frame::nothing()));
    assert!(Resume::with(None, kept(true)).unwrap().stood);
  }

  #[test]
  fn a_minimized_window_is_never_seen_open_and_opens_from_the_taskbar_as_it_was() {
    let saved = || serde_json::from_str::<Resume>(r#"{"open":true,"focus":false,"minimized":true,"maximized":false,"place":null}"#).unwrap();
    let kept = |maximized| Some(crate::frame::Frame { maximized, place: Some((100, 80, 1400, 900)), scale: 1.0, stood: true, beside: None, above: None });
    // In the taskbar a window does not say that it fills the screen, nor its place: its last frame does.
    let (large, own) = (Resume::with(Some(saved()), kept(true)).unwrap(), Resume::with(Some(saved()), kept(false)).unwrap());
    assert!(large.minimized && large.maximized && own.minimized && !own.maximized);
    assert_eq!((large.place, own.place), (Some((100, 80, 1400, 900)), Some((100, 80, 1400, 900))));
    assert!(large.kept_back() && own.kept_back());
    assert_eq!(own.takes_keys(), cfg!(target_os = "linux"));
  }

  #[test]
  fn an_update_that_has_waited_a_day_for_the_key_store_says_so_once_a_day() {
    let since = 1_700_000_000_000;
    let hour = 3_600_000;
    assert_eq!(overdue(since, None, since), None);
    assert_eq!(overdue(since, None, since + 23 * hour), None);
    assert_eq!(overdue(since, None, since + DAY), Some(24));
    // Said at 25 h: not again at each later try, and again a day on.
    let told = Some(since + 25 * hour);
    assert_eq!(overdue(since, told, since + 26 * hour), None);
    assert_eq!(overdue(since, told, since + 48 * hour), None);
    assert_eq!(overdue(since, told, since + 49 * hour), Some(49));
    // A clock set back: nothing is said for a wait that has not been.
    assert_eq!(overdue(since, None, since - DAY), None);
  }

  #[tokio::test]
  async fn an_install_nobody_asked_for_waits_while_the_key_store_refuses() {
    assert!(!restart_keeps_hub(false, async { true }).await);
    assert!(restart_keeps_hub(false, async { false }).await);
  }

  #[tokio::test]
  async fn an_install_the_person_asked_for_goes_ahead_and_does_not_ask_the_key_store() {
    assert!(restart_keeps_hub(true, async { panic!("the key store was asked") }).await);
  }
}
