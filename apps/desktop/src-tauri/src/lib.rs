// Vocorum's app: the web UI built into a small native shell. See README.md.

mod app_icons;
mod app_icons_list;
mod approval;
mod bundles;
#[cfg(feature = "dock")]
mod dock;
#[cfg(target_os = "macos")]
mod enclave;
mod elsewhere;
mod events;
mod felt;
mod films;
mod ground;
mod lock;
mod hub;
mod page;
#[cfg(any(target_os = "ios", test))]
mod parts;
mod pairing;
mod photos;
mod outside;
mod place;
mod protocol;
mod reports;
mod secrets;
mod sites;
#[cfg(desktop)]
mod updates;
mod uploads;
mod sockets;
#[cfg(any(target_os = "ios", test))]
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
mod stay;
mod voice;
mod workspace;
#[cfg(all(feature = "dock", any(target_os = "macos", target_os = "ios")))]
mod vault;
#[cfg(desktop)]
mod zoom;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};

use serde_json::Value;
use tauri::ipc::Channel;
use tauri::webview::{NewWindowResponse, PermissionKind, PermissionResponse};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use hub::{Hub, HubConfig};

pub const SCHEME: &str = "hub";
pub(crate) const MAIN: &str = "main";
// A preview build (VOCORUM_PREVIEW at build time) is installed beside the real app under
// its own name and identifier: its own pairing, storage and windows. It stays quiet (no
// system notifications, the real app shows those) and says when it was built.
pub(crate) const PREVIEW: bool = option_env!("VOCORUM_PREVIEW").is_some();
#[cfg(desktop)]
const BUILD_STAMP: Option<&str> = option_env!("VOCORUM_BUILD_STAMP");

// "Vocorum", or the name the build was given (a preview is "Vocorum Preview").
fn app_name(app: &AppHandle) -> String {
  app.config().product_name.clone().unwrap_or_else(|| "Vocorum".into())
}

pub struct State {
  dir: PathBuf,
  hub: RwLock<Option<Arc<Hub>>>,
  events: events::Events,
  pending_link: Mutex<Option<String>>,
  // The hub's short name while the app pairs from a handed-over link (/app/info "pairing").
  pairing: Mutex<Option<String>>,
  last_alert: Mutex<Option<(String, Option<String>, std::time::Instant)>>,
  // Where a link or a tapped alert takes the window, kept until its page has loaded (place.rs).
  place: place::Place,
  #[cfg(desktop)]
  update: Mutex<Option<tauri_plugin_updater::Update>>,
  #[cfg(desktop)]
  resume: Mutex<Option<updates::Resume>>,
  show_update_check: std::sync::atomic::AtomicBool,
  bundles: bundles::Bundles,
  // The page's process when the system ends it (page.rs), and what the app tells the hub of it (reports.rs).
  page: page::Page,
  reports: reports::Reports,
  uploads: uploads::Uploads,
  voice: voice::Voice,
  sockets: sockets::Sockets,
  // The hub's workspace port, when it is not the hub's own (workspace.rs); the page passes it on.
  workspace: Mutex<Option<u16>>,
  // When the hub's connections were last renewed (refresh), so a burst of signals renews once.
  refreshed: Mutex<Option<std::time::Instant>>,
}

impl State {
  /// After a network change (iOS path monitor, the page's online and return-to-front signals), a launch request
  /// that did not answer in time, or a press of Retry: a line to the hub that still answers stays as it is. Any other
  /// is dropped, with every kept connection, and the event stream starts again at once; a request already on its way
  /// finishes on the old ones. True: what is asked from now on goes over new connections.
  pub async fn refresh(&self, app: &AppHandle) -> Result<bool, String> {
    // Over Tailscale most connections outlive a change of Wi-Fi and mobile data. On a phone that moves, each change
    // used to end them all, and what was loading began again (his iPhone, 22 Dec: seven streams in 34 s).
    if self.events.answers(std::time::Duration::from_secs(3)).await {
      return Ok(false);
    }
    {
      let mut last = self.refreshed.lock().map_err(|e| e.to_string())?;
      if last.is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(2)) {
        return Ok(true);
      }
      *last = Some(std::time::Instant::now());
    }
    let Some(old) = self.hub() else { return Ok(false) };
    if old.config.signed_out {
      return Ok(false);
    }
    let hub = Arc::new(old.fresh().await?);
    // It went to another computer, or was signed out, meanwhile: that stands.
    if self.replace(&old, hub.clone(), || Ok(()))? {
      self.events.start(app.clone(), hub).await;
    }
    Ok(true)
  }

  /// `new` in place of `old`, with what `keep` writes; false, and nothing is done, if another one is there by now.
  fn replace(&self, old: &Arc<Hub>, new: Arc<Hub>, keep: impl FnOnce() -> Result<(), String>) -> Result<bool, String> {
    let mut hub = self.hub.write().map_err(|e| e.to_string())?;
    if !hub.as_ref().is_some_and(|now| Arc::ptr_eq(now, old)) {
      return Ok(false);
    }
    keep()?;
    *hub = Some(new);
    Ok(true)
  }

  pub fn hub(&self) -> Option<Arc<Hub>> {
    self.hub.read().ok().and_then(|h| h.clone())
  }

  pub fn workspace_port(&self) -> Option<u16> {
    self.workspace.lock().ok().and_then(|p| *p)
  }

  async fn install(&self, app: &AppHandle, config: HubConfig) -> Result<(), String> {
    let hub = Arc::new(Hub::new(config, &self.dir)?);
    *self.hub.write().map_err(|e| e.to_string())? = Some(hub.clone());
    if hub.config.signed_out {
      self.events.stop().await;
    } else {
      self.events.start(app.clone(), hub).await;
    }
    Ok(())
  }

  /// Goes to the hub on another computer (elsewhere.rs). `known` last: without it the app is there and learns it again.
  pub fn move_to<'a>(&'a self, app: &'a AppHandle, from: &'a Arc<Hub>, config: HubConfig, known: elsewhere::Known) -> futures_util::future::BoxFuture<'a, ()> {
    // Boxed: the event stream that asks for this is started again by it.
    Box::pin(async move {
      let Ok(hub) = Hub::new(config, &self.dir).map(Arc::new) else { return };
      // Signed out or removed since it was asked: then it goes nowhere.
      match self.replace(from, hub.clone(), || hub.config.save(&self.dir)) {
        Ok(true) => {
          known.save(&self.dir);
          self.events.start(app.clone(), hub).await;
        }
        Ok(false) => {}
        // It could not be written down: asked again as before.
        Err(_) => self.events.start(app.clone(), from.clone()).await,
      }
    })
  }

  pub async fn set_signed_out(&self, app: &AppHandle, signed_out: bool) {
    let Some(hub) = self.hub() else { return };
    let config = HubConfig { signed_out, ..hub.config.clone() };
    let _ = config.save(&self.dir);
    let _ = self.install(app, config).await;
  }
}

// The page's origin: hub://localhost, served as https://hub.localhost on Windows and Android.
fn app_url() -> Url {
  if cfg!(any(windows, target_os = "android")) {
    Url::parse(&format!("https://{SCHEME}.localhost/")).unwrap()
  } else {
    Url::parse(&format!("{SCHEME}://localhost/")).unwrap()
  }
}

fn workspace_origin_url(url: &Url) -> bool {
  if cfg!(any(windows, target_os = "android")) {
    url.scheme() == "https" && url.host_str() == Some("hubws.invalid") && url.port().is_none()
  } else {
    url.scheme() == workspace::SCHEME && url.host_str() == Some("localhost")
  }
}

fn own_origin(url: &Url) -> bool {
  let home = app_url();
  url.scheme() == home.scheme() && url.host_str() == home.host_str() && url.port_or_known_default() == home.port_or_known_default()
}

// Links leave the app: web pages open in the default browser; the hub's files are saved to Downloads.
fn open_elsewhere(app: &AppHandle, url: Url) {
  if own_origin(&url) {
    if url.path().starts_with("/attachments/") {
      let app = app.clone();
      tauri::async_runtime::spawn(async move { download(&app, url).await });
    }
    return;
  }
  if matches!(url.scheme(), "https" | "http" | "mailto") {
    outside::open(app, url.into());
  }
}

async fn download(app: &AppHandle, url: Url) {
  let state = app.state::<State>();
  let Some(hub) = state.hub() else { return };
  let path_and_query = match url.query() {
    Some(q) => format!("{}?{}", url.path(), q),
    None => url.path().to_string(),
  };
  let Ok(response) = hub.send(reqwest::Method::GET, &path_and_query, Default::default(), Vec::new()).await else { return };
  if !response.status().is_success() {
    return;
  }
  let name = download_name(url.path_segments().and_then(|mut s| s.next_back()).unwrap_or(""));
  let Ok(dir) = app.path().download_dir() else { return };
  let mut target = dir.join(&name);
  let mut n = 1;
  while target.exists() {
    let (stem, ext) = name.rsplit_once('.').map(|(s, e)| (s.to_string(), format!(".{e}"))).unwrap_or((name.clone(), String::new()));
    target = dir.join(format!("{stem} ({n}){ext}"));
    n += 1;
  }
  // Written to disk as it arrives, so a file of any size never sits whole in memory; it takes its
  // name only once complete.
  let part = target.with_file_name(format!("{}.part", target.file_name().and_then(|n| n.to_str()).unwrap_or("file")));
  if save(response, &part).await.is_err() || std::fs::rename(&part, &target).is_err() {
    let _ = std::fs::remove_file(&part);
    return;
  }
  use tauri_plugin_opener::OpenerExt;
  let _ = app.opener().reveal_item_in_dir(&target);
}

pub(crate) async fn save(mut response: reqwest::Response, to: &std::path::Path) -> std::io::Result<()> {
  use std::io::Write;
  let mut file = std::io::BufWriter::new(std::fs::File::create(to)?);
  while let Some(chunk) = response.chunk().await.map_err(std::io::Error::other)? {
    file.write_all(&chunk)?;
  }
  file.flush()
}

// A file name that stays inside Downloads, whatever the hub's URL says.
pub(crate) fn download_name(segment: &str) -> String {
  let name: String = percent_decode(segment).chars().map(|c| if c.is_alphanumeric() || " ._-()".contains(c) { c } else { '_' }).collect();
  let name = name.trim_start_matches('.').to_string();
  if name.is_empty() { "file".into() } else { name }
}

fn percent_decode(text: &str) -> String {
  let bytes = text.as_bytes();
  let mut out = Vec::with_capacity(bytes.len());
  let mut i = 0;
  while i < bytes.len() {
    if bytes[i] == b'%' && i + 2 < bytes.len() {
      if let Ok(b) = u8::from_str_radix(&text[i + 1..i + 3], 16) {
        out.push(b);
        i += 3;
        continue;
      }
    }
    out.push(bytes[i]);
    i += 1;
  }
  String::from_utf8_lossy(&out).into_owned()
}

pub fn show_main(app: &AppHandle) {
  #[cfg(any(target_os = "macos", windows))]
  if lock::holds(app) {
    return;
  }
  // From here a UI bundle on trial has a window to draw in (bundles.rs).
  app.state::<State>().bundles.shown();
  // He is opening the app: if the hub's stream is down and waiting out a retry, it is tried now.
  let front = app.clone();
  tauri::async_runtime::spawn(async move {
    let state = front.state::<State>();
    if state.hub().is_some_and(|hub| !hub.config.signed_out) && !state.events.connected().await {
      let _ = state.refresh(&front).await;
    }
  });
  if let Some(window) = app.get_webview_window(MAIN) {
    #[cfg(desktop)]
    let _ = window.unminimize();
    let _ = window.show();
    if data_dir().is_none() {
      let _ = window.set_focus();
    }
    #[cfg(any(target_os = "macos", windows))]
    lock::lift(app);
    return;
  }
  if let Err(error) = build_main(app) {
    eprintln!("[vocorum] could not open the window: {error}");
  }
  #[cfg(any(target_os = "macos", windows))]
  lock::lift(app);
}

/// Where the app's web views keep their data, and on Windows the arguments of the one browser they share: a
/// second window with others is refused by WebView2.
pub fn own_store<'a, M: Manager<tauri::Wry>>(builder: WebviewWindowBuilder<'a, tauri::Wry, M>) -> WebviewWindowBuilder<'a, tauri::Wry, M> {
  // Rasterise page tiles on the CPU, keeping GPU compositing. On a wide window the
  // GPU tile cache alone cost more than the rest of the view. This setter replaces
  // Wry's arguments, so retain its WebView2 defaults (wry 0.57.3, autoplay enabled).
  #[cfg(windows)]
  let builder = builder.additional_browser_args(concat!(
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection ",
    "--autoplay-policy=no-user-gesture-required --disable-gpu-rasterization"
  ));
  let Some(dir) = data_dir() else { return builder };
  // Apple's web view ignores that folder, so there a test profile gets its own web
  // store by identifier. Without it a test run shares the person's drafts and sign-in.
  #[cfg(any(target_os = "macos", target_os = "ios"))]
  let builder = {
    use sha2::{Digest, Sha256};
    let hash = Sha256::digest(dir.to_string_lossy().as_bytes());
    let mut id = [0u8; 16];
    id.copy_from_slice(&hash[..16]);
    builder.data_store_identifier(id)
  };
  builder.data_directory(dir.join("webview"))
}

fn build_main(app: &AppHandle) -> tauri::Result<()> {
  // The first window after an update comes back the way the last one was.
  #[cfg(desktop)]
  let resume = app.state::<State>().resume.lock().ok().and_then(|mut r| r.take());
  let mut url = app_url();
  // Opened by a link or a tapped alert (place.rs), or from an alert in the last half minute: go to its
  // message. Nothing is set from outside until this window's page says it is loaded.
  let state = app.state::<State>();
  let alert = state.last_alert.lock().ok().and_then(|mut l| l.take());
  let kept = state.place.take().map(|(c, m)| (c, m, std::time::Instant::now()));
  state.place.unloaded();
  if let Some((channel, message, at)) = kept.or(alert) {
    if at.elapsed().as_secs() < 30 && channel.chars().all(|c| c.is_ascii_digit()) {
      let message = message.filter(|m| m.chars().all(|c| c.is_ascii_digit()));
      url.set_query(Some(&match message {
        Some(m) => format!("channel={channel}&message={m}"),
        None => format!("channel={channel}"),
      }));
    }
  }
  let handle = app.clone();
  let opener = app.clone();
  let builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::CustomProtocol(url))
    // Known before any page script runs: this shell's ui_loaded answers with the kept place (place.rs).
    .initialization_script("if (window === window.top) window.vocorumShell = Object.freeze({ place: 1 })")
    .title(app_name(app))
    .use_https_scheme(true)
    .on_navigation(move |url| {
      // Apple's and Linux's web views ask here for frames too: a Workspace item's frame loads from
      // the app's second scheme (workspace.rs). Its pages are sandboxed and cannot navigate the window.
      // A Workspace site's frame loads from its proxy on this device's loopback (sites.rs).
      if own_origin(url) || workspace_origin_url(url) || sites::is_proxy(url) {
        return true;
      }
      open_elsewhere(&handle, url.clone());
      false
    })
    .on_new_window(move |url, _| {
      open_elsewhere(&opener, url);
      NewWindowResponse::Deny
    })
    .on_permission_request(|_, kind| match kind {
      PermissionKind::Microphone => PermissionResponse::Allow,
      _ => PermissionResponse::Deny,
    });
  let builder = own_store(builder);
  // iOS lays a bar with two arrows and a tick over the keyboard for a web page's fields. A chat
  // has one field: the bar took a row and covered the line being typed. No bar, as in Discord.
  #[cfg(target_os = "ios")]
  let builder = builder.with_input_accessory_view_builder(|_| None);
  // Only in a build for the iOS Simulator, which no phone can run: a test launches the app with
  // a script and the page runs it once loaded (tests/apps-e2e/ios-sim.ts), since the Simulator
  // has no WebDriver. It reports through POST /app/e2e/report (protocol.rs).
  #[cfg(all(target_os = "ios", target_abi = "sim"))]
  let builder = match std::env::var("VOCORUM_E2E_EVAL") {
    Ok(script) => builder.initialization_script(format!("if (window === window.top) addEventListener('load', () => setTimeout(async () => {{ {script} }}, 500), {{ once: true }})")),
    Err(_) => builder,
  };
  #[cfg(target_os = "linux")]
  let builder = builder.initialization_script(zoom::SCRIPT);
  // A test profile's window opens behind whatever the person is doing.
  #[cfg(desktop)]
  let builder = builder
    .focused(data_dir().is_none() && resume.as_ref().is_none_or(|r| r.focus))
    .inner_size(1180.0, 780.0)
    .min_inner_size(380.0, 520.0)
    .background_color(tauri::window::Color(ground::GROUND[0], ground::GROUND[1], ground::GROUND[2], 255))
    // Windows: its Ctrl and wheel; the keys are the app's own everywhere (zoom.rs).
    .zoom_hotkeys_enabled(cfg!(windows))
    .disable_drag_drop_handler();
  // The page draws Discord's 32px title bar (TitleBar.tsx): macOS keeps its traffic
  // lights over it, Windows gets the page's own controls. Linux keeps its frame.
  #[cfg(target_os = "macos")]
  let builder = builder
    .title_bar_style(tauri::TitleBarStyle::Overlay)
    .hidden_title(true)
    .traffic_light_position(tauri::LogicalPosition::new(12.0, 16.0));
  #[cfg(windows)]
  let builder = builder.decorations(false).shadow(true);
  #[cfg(target_os = "linux")]
  let builder = builder.theme(Some(tauri::Theme::Dark));
  let window = builder.build()?;
  // The person's choice of app icon, on each window made (app_icons.rs).
  #[cfg(desktop)]
  app_icons::restore(app);
  #[cfg(desktop)]
  if let Some(resume) = &resume {
    resume.apply(&window);
  }
  #[cfg(target_os = "linux")]
  linux_media(&window);
  #[cfg(desktop)]
  zoom::restore(&window);
  // "He came back to the app": the page applies a new UI only then (see resumed()).
  #[cfg(desktop)]
  {
    let target = window.clone();
    let away: Arc<Mutex<Option<std::time::Instant>>> = Default::default();
    window.on_window_event(move |event| {
      if let tauri::WindowEvent::Focused(focused) = event {
        let mut away = away.lock().unwrap();
        if !focused {
          away.get_or_insert_with(std::time::Instant::now);
        } else if let Some(since) = away.take() {
          resumed(&target, since.elapsed());
        }
      }
    });
  }
  #[cfg(any(windows, target_os = "linux"))]
  page::watch(&window);
  #[cfg(windows)]
  felt::watch(&window);
  #[cfg(windows)]
  {
    let target = window.clone();
    window.on_window_event(move |event| {
      // Minimising does not always blur the window first.
      match event {
        tauri::WindowEvent::Focused(focused) => background_memory(&target, !focused),
        tauri::WindowEvent::Resized(_) if target.is_minimized().unwrap_or(false) => background_memory(&target, true),
        _ => {}
      }
    });
  }
  let state = app.state::<State>();
  let events = state.events.clone();
  tauri::async_runtime::spawn(async move { events.set_hidden(false).await });
  let _ = window;
  Ok(())
}

// Tells the page the app is in front again after `away` (window event "vocorum:resumed",
// detail { hiddenMs }). On iOS the Swift side sends the same event (Resumed.swift).
#[cfg(desktop)]
fn resumed(window: &tauri::WebviewWindow, away: std::time::Duration) {
  let _ = window.eval(format!("window.dispatchEvent(new CustomEvent('vocorum:resumed', {{ detail: {{ hiddenMs: {} }} }}))", away.as_millis()));
}

// A window left in the background for half a minute asks WebView2 to give memory
// back (its "low" memory target); coming to the front restores the normal target.
#[cfg(windows)]
fn background_memory(window: &tauri::WebviewWindow, background: bool) {
  use std::sync::atomic::{AtomicU64, Ordering};
  static TURN: AtomicU64 = AtomicU64::new(0);
  let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
  let window = window.clone();
  tauri::async_runtime::spawn(async move {
    if background {
      tokio::time::sleep(std::time::Duration::from_secs(30)).await;
      if TURN.load(Ordering::SeqCst) != turn {
        return;
      }
    }
    let _ = window.with_webview(move |webview| unsafe {
      use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL};
      use windows::core::Interface;
      let level = if background { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
      if let Ok(core) = webview.controller().CoreWebView2().and_then(|c| c.cast::<ICoreWebView2_19>()) {
        let _ = core.SetMemoryUsageTargetLevel(level);
      }
    });
  });
}

// WebKitGTK keeps getUserMedia and MediaRecorder behind settings that wry leaves off.
// It also composites on the GPU by default, and where the GPU path falls back to
// software GL (VMs, WSL, some drivers) every animation frame costs whole cores; a
// chat window needs none of it. VOCORUM_GPU=1 turns it back on.
#[cfg(target_os = "linux")]
fn linux_media(window: &tauri::WebviewWindow) {
  let gpu = std::env::var("VOCORUM_GPU").is_ok_and(|v| v == "1");
  let _ = window.with_webview(move |webview| {
    use webkit2gtk::{SettingsExt, WebViewExt};
    if let Some(settings) = webview.inner().settings() {
      if !gpu {
        settings.set_hardware_acceleration_policy(webkit2gtk::HardwareAccelerationPolicy::Never);
      }
      settings.set_enable_media_stream(true);
      settings.set_enable_mediasource(true);
      settings.set_enable_media_capabilities(true);
      settings.set_enable_developer_extras(cfg!(debug_assertions));
    }
  });
}

// --- Commands the page calls

#[derive(serde::Serialize)]
struct Paired {
  hub: String,
}

// Pairs with the hub in `link` (any form parse_link takes) and signs in; the hub's short name back.
async fn pair_with(app: &AppHandle, state: &State, link: hub::PairLink, short: Option<String>) -> Result<Paired, String> {
  pair_named(app, state, link, short, None).await
}

// The same with the name he gave this device (Advanced setup); None: the device's own.
async fn pair_named(app: &AppHandle, state: &State, link: hub::PairLink, short: Option<String>, name: Option<String>) -> Result<Paired, String> {
  let device = match name.map(|n| n.trim().chars().take(64).collect::<String>()).filter(|n| !n.is_empty()) {
    Some(n) => Some(n),
    None => pairing::device_name(app).await,
  };
  let config = hub::pair(&state.dir, &link, device).await?;
  if let Some(old) = state.hub() {
    let_go(app, state, &old).await;
  }
  if let Ok(mut pending) = state.pending_link.lock() {
    *pending = None;
  }
  state.install(app, config).await?;
  let hub = state.hub().ok_or("not paired")?;
  hub.token().await.map_err(|e| e.message())?;
  Ok(Paired { hub: short.unwrap_or_else(|| link.name.split('.').next().unwrap_or(&link.name).to_string()) })
}

#[tauri::command]
async fn pair(app: AppHandle, state: tauri::State<'_, State>, link: String) -> Result<Paired, String> {
  let link = hub::parse_link(&link)?;
  pair_with(&app, &state, link, None).await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Advanced {
  link: Option<String>,
  address: Option<String>,
  port: Option<u16>,
  http_port: Option<u16>,
  fingerprint: Option<String>,
  code: Option<String>,
  name: Option<String>,
}

/// Advanced setup: { link, name } or { address, port, httpPort, fingerprint (null: trust on first
/// use), code, name (null: the device's own) }. Errors as pair_by_code's.
#[tauri::command]
async fn pair_advanced(app: AppHandle, state: tauri::State<'_, State>, pairing: Advanced) -> Result<Paired, String> {
  if let Some(link) = pairing.link.as_deref().filter(|l| !l.trim().is_empty()) {
    let link = hub::parse_link(link)?;
    return pair_named(&app, &state, link, None, pairing.name).await;
  }
  let address = pairing.address.filter(|a| !a.trim().is_empty()).ok_or("hub-not-found: enter the hub's address.")?;
  let manual = pairing::Manual { address, port: pairing.port, http_port: pairing.http_port, fingerprint: pairing.fingerprint, code: pairing.code.unwrap_or_default() };
  let (link, short) = pairing::manual(&manual).await?;
  pair_named(&app, &state, link, Some(short), pairing.name).await
}

/// A code typed on the first screen; `hub` is the "Hub name" field when shown (see pairing.rs).
#[tauri::command]
async fn pair_by_code(app: AppHandle, state: tauri::State<'_, State>, code: String, hub: Option<String>) -> Result<Paired, String> {
  let known = state.hub().map(|h| h.config.clone()).or_else(|| HubConfig::load(&state.dir));
  let (link, short) = pairing::discover(&code, hub.as_deref(), known.as_ref()).await?;
  pair_with(&app, &state, link, Some(short)).await
}

#[tauri::command]
async fn sign_in(app: AppHandle, state: tauri::State<'_, State>) -> Result<(), String> {
  let hub = state.hub().ok_or("This app is not paired with a hub yet.")?;
  state.set_signed_out(&app, false).await;
  let hub = state.hub().unwrap_or(hub);
  // A person's press: a key store that refused is asked now, not when its minute is over.
  hub.ask_key_again();
  hub.token().await.map(|_| ()).map_err(|e| e.message())
}

#[tauri::command]
async fn forget_hub(app: AppHandle, state: tauri::State<'_, State>) -> Result<(), String> {
  leave(&app, &state).await
}

/// This device leaves its hub (Log Out, Forget this hub): the hub revokes it, the keys and the saved
/// hub go, and the app is unpaired; the first screen pairs it again with a code. A device that has
/// logged out has nothing left that could sign it back in.
pub(crate) async fn leave(app: &AppHandle, state: &State) -> Result<(), String> {
  #[cfg(feature = "dock")]
  dock::shut(app);
  if let Some(hub) = state.hub() {
    let_go(app, state, &hub).await;
  }
  // First: an app on its way to its hub's other computer (move_to) then writes nothing down again.
  *state.hub.write().map_err(|e| e.to_string())? = None;
  HubConfig::remove(&state.dir);
  state.events.stop().await;
  // Also when the hub could not be told: Apple brings nothing more from it.
  #[cfg(target_os = "ios")]
  photos::alert_address(app, false).await;
  Ok(())
}

// The one way the app lets go of a pairing (paired again, Log Out, Forget this hub): the hub revokes
// the old device first, while its key still exists, then the keys go. Log Out once kept the key for
// a one-click sign-in, and pairing again then left the old device listed and active beside the new.
async fn let_go(app: &AppHandle, state: &State, hub: &Hub) {
  if let Err(error) = hub.retire().await {
    eprintln!("[vocorum] the hub kept the old device {}: {}", hub.config.device_id, error.message());
  }
  forget_keys(state, &hub.config);
  #[cfg(desktop)]
  films::forget(app);
  let _ = app;
}

fn forget_keys(state: &State, config: &HubConfig) {
  secrets::delete(&state.dir, &config.key_id);
  if let Some(tag) = &config.approval_tag {
    approval::delete(tag);
  }
}

// UI over the air (bundles.rs): the page asks whether a new interface is ready, moves to it
// when that costs the person nothing, and says when it has drawn.
#[tauri::command]
fn ui_pending(state: tauri::State<'_, State>) -> Option<u64> {
  state.bundles.ready()
}

#[tauri::command]
fn ui_apply(app: AppHandle) -> Result<u64, String> {
  let next = bundles::apply(&app)?;
  #[cfg(target_os = "ios")]
  stay::update(&app);
  Ok(next)
}

/// ui_loaded's answer: the place a link or a tapped alert kept while the page loaded (place.rs), as its
/// hash, for a page that applies it itself (it said `place: true`).
#[derive(serde::Serialize)]
struct Loaded {
  place: Option<String>,
}

/// The page has drawn. A link or a tapped alert that came while it was loading goes now (place.rs): a page
/// that says it applies the place (`place: true`, when window.vocorumShell.place) gets it in the answer and
/// writes it before it takes its own kept chat, so the link wins and Back is right; for an older page (a UI
/// bundle from before) the shell sets the hash itself, as before.
#[tauri::command]
async fn ui_loaded(app: AppHandle, place: Option<bool>) -> Result<Loaded, String> {
  let kept = app.state::<State>().place.loaded();
  let kept = match (kept, place == Some(true), app.get_webview_window(MAIN)) {
    (Some(hash), false, Some(window)) => {
      let _ = window.eval(format!("location.hash = {}", serde_json::to_string(&hash).unwrap_or_default()));
      None
    }
    (kept, true, _) => kept,
    _ => None,
  };
  // Noted here; their reports to the hub go on their own tasks: the page's place is answered at once,
  // never after a request that may wait on the network (reviewer 6b, S1).
  page::loaded(&app);
  bundles::loaded(&app);
  Ok(Loaded { place: kept })
}

#[tauri::command]
async fn approve_request(state: tauri::State<'_, State>, id: String) -> Result<Value, String> {
  let hub = state.hub().ok_or("Not signed in")?;
  hub.approve(&id).await.map_err(|e| e.message())
}

/// A secret in the hub's vault, seen (action "reveal") or changed ("change", body { value, machines }),
/// confirmed with this device's approval key (Face ID, Touch ID, Windows Hello). The hub's answer back.
/// The page saw the network change or the app come back to the front: fresh connections to the hub.
#[tauri::command]
async fn hub_fresh(app: AppHandle, state: tauri::State<'_, State>) -> Result<(), String> {
  state.refresh(&app).await.map(|_| ())
}

/// Any step-up the hub asks for, answered with this device's approval key: `route` is the hub's
/// confirm route (secrets, a machine's terminal), `action` what is confirmed, `body` the follow-up's
/// own fields. Feature "step-up"; confirm_secret stays for older pages.
#[tauri::command]
async fn confirm_step_up(state: tauri::State<'_, State>, route: String, action: String, body: Option<Value>) -> Result<Value, String> {
  let hub = state.hub().ok_or("Not signed in")?;
  hub.step_up(&route, &action, body.unwrap_or(Value::Null)).await.map_err(|e| e.message())
}

/// His answer here to a Dock act on another device of his: the number that one shows, then this device's approval key
/// (feature "dock-answer"). In every build with such a key, also one without docked chats of its own. Refuses with
/// { code, detail }: hub-403 is the wrong number, hub-404 and hub-410 that the request is over.
#[tauri::command]
async fn dock_answer(window: tauri::WebviewWindow, state: tauri::State<'_, State>, id: String, digits: String) -> Result<(), Value> {
  let no = |code: &str, detail: String| serde_json::json!({ "code": code, "detail": detail });
  if window.label() != MAIN {
    return Err(no("not-from-here", String::new()));
  }
  let hub = state.hub().ok_or_else(|| no("hub-away", String::new()))?;
  match hub.dock_answer(&id, &digits).await {
    Ok(_) => Ok(()),
    Err(hub::HubError::Answered(status, words)) => Err(no(&format!("hub-{status}"), words)),
    Err(hub::HubError::Unreachable(words)) => Err(no("hub-away", words)),
    Err(error) => Err(no("not-confirmed", error.message())),
  }
}

/// A hub socket for the page (feature "hub-socket", sockets.rs): its id; frames come on `channel`.
#[tauri::command]
async fn hub_socket_open(state: tauri::State<'_, State>, path: String, query: String, channel: Channel<tauri::ipc::InvokeResponseBody>) -> Result<u64, String> {
  let hub = state.hub().ok_or("Not signed in")?;
  state.sockets.open(hub, path, query, channel).await
}

/// One frame to a hub socket: raw bytes (the socket's id in the header "socket-id") or {id, text}.
#[tauri::command]
async fn hub_socket_send(state: tauri::State<'_, State>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
  use tokio_tungstenite::tungstenite::Message;
  let (id, message) = match request.body() {
    tauri::ipc::InvokeBody::Raw(bytes) => {
      let id = request.headers().get("socket-id").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).ok_or("no socket-id")?;
      (id, Message::Binary(bytes.clone().into()))
    }
    tauri::ipc::InvokeBody::Json(value) => (
      value.get("id").and_then(Value::as_u64).ok_or("no id")?,
      Message::Text(value.get("text").and_then(Value::as_str).ok_or("no text")?.to_string().into()),
    ),
  };
  state.sockets.send(id, message).await
}

#[tauri::command]
async fn hub_socket_close(state: tauri::State<'_, State>, id: u64) -> Result<(), String> {
  state.sockets.close(id).await;
  Ok(())
}

#[tauri::command]
async fn confirm_secret(state: tauri::State<'_, State>, name: String, action: String, body: Option<Value>) -> Result<Value, String> {
  let hub = state.hub().ok_or("Not signed in")?;
  hub.confirm_secret(&name, &action, body.unwrap_or(Value::Null)).await.map_err(|e| e.message())
}

#[tauri::command]
async fn events_subscribe(state: tauri::State<'_, State>, channel: Channel<Value>, pieces: Option<bool>) -> Result<(), String> {
  state.events.subscribe(channel, pieces.unwrap_or(false)).await;
  Ok(())
}

#[tauri::command]
async fn voice_open(state: tauri::State<'_, State>, query: String, channel: Channel<tauri::ipc::InvokeResponseBody>) -> Result<(), String> {
  let hub = state.hub().ok_or("Not signed in")?;
  state.voice.open(hub, query, channel).await;
  Ok(())
}

// One frame to the hub: raw bytes are audio, {"text": ...} is one of the page's JSON ops.
#[tauri::command]
async fn voice_send(state: tauri::State<'_, State>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
  use tokio_tungstenite::tungstenite::Message;
  let message = match request.body() {
    tauri::ipc::InvokeBody::Raw(bytes) => Message::Binary(bytes.clone().into()),
    tauri::ipc::InvokeBody::Json(value) => Message::Text(value.get("text").and_then(Value::as_str).ok_or("no text")?.to_string().into()),
  };
  state.voice.send(message).await
}

// Copy Image where the webview's own clipboard refuses images: the attachment comes from the hub,
// is decoded here and goes on the system clipboard as an image.
#[cfg(desktop)]
#[tauri::command]
async fn copy_image(app: AppHandle, state: tauri::State<'_, State>, path: String) -> Result<(), String> {
  use tauri_plugin_clipboard_manager::ClipboardExt;
  if !path.starts_with("/attachments/") {
    return Err("Only attachments can be copied".into());
  }
  let hub = state.hub().ok_or("Not signed in")?;
  let response = hub.send(reqwest::Method::GET, &path, Default::default(), bytes::Bytes::new()).await.map_err(|e| e.message())?;
  if !response.status().is_success() {
    return Err(hub::refused_words(response.status(), &[]));
  }
  let data = response.bytes().await.map_err(|e| e.to_string())?;
  let rgba = tauri::async_runtime::spawn_blocking(move || image::load_from_memory(&data).map(|i| i.to_rgba8()))
    .await
    .map_err(|e| e.to_string())?
    .map_err(|_| "That file is not an image the app can copy")?;
  let (width, height) = rgba.dimensions();
  app.clipboard().write_image(&tauri::image::Image::new_owned(rgba.into_raw(), width, height)).map_err(|e| e.to_string())
}

#[cfg(not(desktop))]
#[tauri::command]
async fn copy_image(_path: String) -> Result<(), String> {
  Err("Copy Image is not available here".into())
}

// A Workspace site's `url` on the hub, to the address the page frames: its proxy on this device (sites.rs).
#[tauri::command]
async fn site_frame(state: tauri::State<'_, State>, url: String) -> Result<String, String> {
  let hub = state.hub().ok_or("Not signed in")?;
  sites::frame(hub, &url).await
}

// The page tells the app where the hub serves Workspace items (workspace_origin in the hub's state).
#[tauri::command]
fn workspace_origin(state: tauri::State<'_, State>, origin: String) -> Result<(), String> {
  let hub = state.hub().ok_or("Not signed in")?;
  let port = workspace::port_of(&origin, &hub.config.name)?;
  *state.workspace.lock().map_err(|e| e.to_string())? = port;
  Ok(())
}

#[tauri::command]
async fn voice_close(state: tauri::State<'_, State>) -> Result<(), String> {
  state.voice.close().await;
  Ok(())
}

#[tauri::command]
async fn events_unsubscribe(state: tauri::State<'_, State>) -> Result<(), String> {
  state.events.unsubscribe().await;
  Ok(())
}

// The page's title bar buttons (Windows) and dragging (both).
#[cfg(desktop)]
#[tauri::command]
fn window_control(window: tauri::WebviewWindow, action: String) -> Result<(), String> {
  match action.as_str() {
    "minimize" => window.minimize(),
    "toggle_maximize" => {
      if window.is_maximized().unwrap_or(false) {
        window.unmaximize()
      } else {
        window.maximize()
      }
    }
    "close" => window.close(),
    "drag" => window.start_dragging(),
    _ => return Err("unknown window action".into()),
  }
  .map_err(|e| e.to_string())
}

// A phone has no window to move or resize.
#[cfg(mobile)]
#[tauri::command]
fn window_control(_window: tauri::WebviewWindow, _action: String) -> Result<(), String> {
  Ok(())
}

// The window's own title follows the page's ("#channel | Server") for the taskbar and Alt+Tab.
#[tauri::command]
fn window_title(window: tauri::WebviewWindow, title: String) -> Result<(), String> {
  window.set_title(&title.chars().take(200).collect::<String>()).map_err(|e| e.to_string())
}

#[tauri::command]
fn window_maximized(window: tauri::WebviewWindow) -> bool {
  window.is_maximized().unwrap_or(false)
}

#[tauri::command]
async fn set_focus(app: AppHandle, state: tauri::State<'_, State>, focus: Value) -> Result<(), String> {
  #[cfg(target_os = "ios")]
  let chat = state.events.comes_into_view(&focus).await;
  #[cfg(target_os = "ios")]
  if let Some(chat) = &chat {
    stay::chat(&app, chat);
  }
  state.events.set_focus(focus).await;
  #[cfg(target_os = "ios")]
  if let Some(chat) = chat {
    photos::alerts_read(&app, &chat).await;
  }
  let _ = app;
  Ok(())
}

#[tauri::command]
async fn set_alerts(app: AppHandle, state: tauri::State<'_, State>, on: bool) -> Result<String, String> {
  use tauri_plugin_notification::{NotificationExt, PermissionState};
  if on && app.notification().permission_state().map_err(|e| e.to_string())? != PermissionState::Granted {
    if app.notification().request_permission().map_err(|e| e.to_string())? != PermissionState::Granted {
      let settings = if cfg!(windows) { "Windows Settings" } else { "System Settings" };
      return Ok(format!("Notifications for Vocorum are off in {settings}. Turn them on there first."));
    }
  }
  events::set_alerts(&state.dir, on).map_err(|_| "The choice could not be saved on this device.")?;
  #[cfg(target_os = "ios")]
  {
    let (events, app) = (state.events.clone(), app.clone());
    tauri::async_runtime::spawn(async move { events.tell_address(&app).await });
  }
  Ok(if on { "Notifications are on for this device." } else { "Notifications are off for this device." }.into())
}

/// Whether this device shows the hub's alerts now: his choice, kept by the app (events.rs), and the
/// system's permission. Feature "alerts": the hub cannot know either, so the page asks here.
#[tauri::command]
async fn alerts_on(app: AppHandle, state: tauri::State<'_, State>) -> Result<bool, String> {
  use tauri_plugin_notification::{NotificationExt, PermissionState};
  Ok(events::alerts(&state.dir) && app.notification().permission_state().map_err(|e| e.to_string())? == PermissionState::Granted)
}

#[cfg(desktop)]
fn tray_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
  use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
  use tauri_plugin_autostart::ManagerExt;
  let name = app_name(app);
  let open = MenuItem::with_id(app, "open", format!("Open {name}"), true, None::<&str>)?;
  let login = CheckMenuItem::with_id(app, "autostart", "Open at login", true, app.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
  let quit = MenuItem::with_id(app, "quit", format!("Quit {name}"), true, None::<&str>)?;
  let separator = PredefinedMenuItem::separator(app)?;
  let built = BUILD_STAMP.map(|stamp| format!(" · {stamp}")).unwrap_or_default();
  let version = MenuItem::with_id(app, "version", format!("{name} {}{built}", app.package_info().version), false, None::<&str>)?;
  let check = MenuItem::with_id(app, "check", "Check for Updates…", true, None::<&str>)?;
  let menu = Menu::with_items(app, &[&version, &open, &check, &login, &separator, &quit])?;
  app.manage(UpdateMenu { check });
  Ok(menu)
}

#[cfg(desktop)]
struct UpdateMenu {
  // One row: it looks for an update, and once one waits it starts that.
  check: tauri::menu::MenuItem<tauri::Wry>,
}

#[cfg(desktop)]
pub fn set_update_item(app: &AppHandle, version: Option<&str>) {
  if let Some(menu) = app.try_state::<UpdateMenu>() {
    let _ = menu.check.set_text(version.map_or_else(|| "Check for Updates…".into(), |v| format!("Restart to update ({v})")));
  }
  // The page shows a waiting update in its title bar; it reads which from /app/info.
  if let Some(window) = app.get_webview_window(MAIN) {
    let _ = window.eval("window.dispatchEvent(new Event('vocorum-update'))");
  }
}

#[cfg(desktop)]
fn tray(app: &AppHandle) -> tauri::Result<()> {
  use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
  use tauri_plugin_autostart::ManagerExt;
  #[cfg(target_os = "macos")]
  let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png"))?;
  #[cfg(target_os = "windows")]
  let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-windows.png"))?;
  #[cfg(not(any(target_os = "macos", target_os = "windows")))]
  let icon = app.default_window_icon().cloned().ok_or(tauri::Error::InvalidIcon(std::io::Error::other("no icon")))?;
  TrayIconBuilder::with_id("tray")
    .icon(icon)
    .icon_as_template(cfg!(target_os = "macos"))
    .tooltip(app_name(app))
    .menu(&tray_menu(app)?)
    .show_menu_on_left_click(cfg!(target_os = "macos"))
    .on_menu_event(move |app, event| match event.id().as_ref() {
      "open" => show_main(app),
      "autostart" => {
        let launcher = app.autolaunch();
        let on = !launcher.is_enabled().unwrap_or(false);
        let _ = if on { launcher.enable() } else { launcher.disable() };
      }
      "check" if app.state::<State>().update.lock().is_ok_and(|u| u.is_some()) => updates::install_in_background(app, true),
      "check" => open_update_check(app),
      "quit" => app.exit(0),
      _ => {}
    })
    .on_tray_icon_event(|tray, event| {
      if !cfg!(target_os = "macos") && matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
        show_main(tray.app_handle());
      }
    })
    .build(app)?;
  Ok(())
}

#[cfg(desktop)]
fn open_update_check(app: &AppHandle) {
  app.state::<State>().show_update_check.store(true, std::sync::atomic::Ordering::Release);
  show_main(app);
  if let Some(w) = app.get_webview_window(MAIN) {
    let _ = w.eval("window.dispatchEvent(new Event('vocorum-update-check'))");
  }
}

#[tauri::command]
fn take_update_check(state: tauri::State<'_, State>) -> bool {
  state.show_update_check.swap(false, std::sync::atomic::Ordering::AcqRel)
}

#[tauri::command]
async fn check_app_update(app: AppHandle) -> Result<Value, String> {
  #[cfg(desktop)]
  return updates::report(&app).await;
  #[cfg(mobile)]
  { let _ = app; Err("Check for updates in the App Store.".into()) }
}

// "Restart to update" in the update dialog, or (`quiet`) the page installing by itself
// while the person is away. It answers only when the update failed.
#[tauri::command]
async fn install_app_update(app: AppHandle, quiet: Option<bool>) -> Result<(), String> {
  #[cfg(desktop)]
  return updates::install(&app, quiet != Some(true)).await;
  #[cfg(mobile)]
  { let _ = (app, quiet); Err("Update Vocorum in the App Store.".into()) }
}

// Reads the "Update automatically" switch, or sets it when given a value.
#[tauri::command]
fn auto_update(app: AppHandle, enabled: Option<bool>) -> Result<bool, String> {
  #[cfg(desktop)]
  {
    if let Some(on) = enabled {
      updates::set_automatic(&app, on)?;
    }
    Ok(updates::automatic(&app))
  }
  #[cfg(mobile)]
  { let _ = (app, enabled); Ok(false) }
}

// A window event with a string detail for the page.
fn event(app: &AppHandle, name: &str, detail: &str) {
  if let Some(window) = app.get_webview_window(MAIN) {
    let detail = serde_json::to_string(detail).unwrap_or_else(|_| "\"\"".into());
    let _ = window.eval(format!("window.dispatchEvent(new CustomEvent({}, {{ detail: {detail} }}))", serde_json::to_string(name).unwrap()));
  }
}

// A snowflake: the decimal id of a channel, thread or message.
fn snowflake(id: &str) -> bool {
  (1..=20).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit()) && !id.starts_with('0') && id.parse::<u64>().is_ok()
}

/// `vocorum://open/c/<channel>[/<message>]`: the conversation a link opens (and the message in it).
/// Anything else, an id that is not a snowflake included, opens nothing.
fn open_link(url: &Url) -> Option<(String, Option<String>)> {
  if url.scheme() != "vocorum" || url.host_str() != Some("open") || url.query().is_some() || url.fragment().is_some() {
    return None;
  }
  match url.path().split('/').collect::<Vec<_>>().as_slice() {
    ["", "c", channel] if snowflake(channel) => Some((channel.to_string(), None)),
    ["", "c", channel, message] if snowflake(channel) && snowflake(message) => Some((channel.to_string(), Some(message.to_string()))),
    _ => None,
  }
}

/// Takes the window to a conversation (#/c/<channel>[/<message>]): a link, or a tapped alert on iOS.
/// At once when its page has said it is loaded; else the window opens on it, or its page goes there once
/// loaded (place.rs: an eval before the first document has loaded was lost on a cold start).
pub(crate) fn go_to(app: &AppHandle, channel: String, message: Option<String>) {
  let window = app.get_webview_window(MAIN);
  if let (Some(hash), Some(window)) = (app.state::<State>().place.go(channel, message, window.is_some()), window) {
    let _ = window.eval(format!("location.hash = {}", serde_json::to_string(&hash).unwrap_or_default()));
  }
  show_main(app);
}

fn take_link(app: &AppHandle, urls: impl IntoIterator<Item = Url>) {
  for url in urls {
    if let Some((channel, message)) = open_link(&url) {
      go_to(app, channel, message);
      continue;
    }
    if url.scheme() == "vocorum" && url.host_str() == Some("pair") {
      show_main(app);
      // With no hub yet, the link pairs at once (the hand-off from a signed-in browser on this device)
      // and the page follows vocorum-pairing / vocorum-paired / vocorum-pair-failed (detail: the hub's
      // short name, or the error as "WORD: sentence"); with a hub, the page shows it and asks.
      if app.state::<State>().hub().is_none() {
        // The app pairs from it and never puts it in pendingLink, so the page cannot spend the same
        // single-use code a second time.
        if let Ok(link) = hub::parse_link(url.as_str()) {
          let app = app.clone();
          let short = link.name.split('.').next().unwrap_or(&link.name).to_string();
          event(&app, "vocorum-pairing", &short);
          if let Ok(mut pairing) = app.state::<State>().pairing.lock() {
            *pairing = Some(short.clone());
          }
          tauri::async_runtime::spawn(async move {
            let state = app.state::<State>();
            let result = pair_with(&app, &state, link, Some(short)).await;
            if let Ok(mut pairing) = state.pairing.lock() {
              *pairing = None;
            }
            match result {
              Ok(paired) => event(&app, "vocorum-paired", &paired.hub),
              Err(error) => event(&app, "vocorum-pair-failed", &error),
            }
          });
          continue;
        }
      }
      if let Ok(mut pending) = app.state::<State>().pending_link.lock() {
        *pending = Some(url.to_string());
      }
      if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.eval("window.dispatchEvent(new Event('vocorum-pair-link'))");
      }
    }
  }
}

// VOCORUM_DATA_DIR keeps everything of one app run (pairing, web storage) in that
// folder, so the end-to-end tests never touch the person's own app.
pub(crate) fn data_dir() -> Option<std::path::PathBuf> {
  std::env::var_os("VOCORUM_DATA_DIR").filter(|d| !d.is_empty()).map(std::path::PathBuf::from)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  // Started by the build it replaces, to take the device key over (secrets.rs): no app, no window.
  #[cfg(target_os = "macos")]
  if std::env::args_os().nth(1).is_some_and(|word| word == secrets::TAKE_KEY) {
    secrets::take_key_and_exit();
  }
  // The page's process compiles its script on the main thread, not on helper threads: on macOS 27 each
  // helper thread that ends leaves a 512 KB compiler arena mapped for good (about 1 GB a day on an
  // open chat). The page's process takes its settings from the environment the app was started
  // with (prefix __XPC_), so the app starts itself once more with the setting, in place.
  // VOCORUM_JIT_THREADS=1 in the app's environment leaves the helper threads on (for measuring).
  #[cfg(target_os = "macos")]
  if std::env::var_os("__XPC_JSC_useConcurrentJIT").is_none() && std::env::var_os("VOCORUM_JIT_THREADS").is_none() {
    use std::os::unix::process::CommandExt;
    if let Ok(exe) = std::env::current_exe() {
      let error = std::process::Command::new(exe).args(std::env::args_os().skip(1)).env("__XPC_JSC_useConcurrentJIT", "0").exec();
      eprintln!("[vocorum] could not restart with the page setting: {error}");
    }
  }
  let _ = rustls::crypto::ring::default_provider().install_default();
  #[cfg_attr(mobile, allow(unused_mut))]
  let mut builder = tauri::Builder::default();
  #[cfg(target_os = "macos")]
  {
    builder = builder.menu(|app| {
      use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
      let menu = Menu::default(app)?;
      if let Some(MenuItemKind::Submenu(application)) = menu.items()?.first() {
        application.insert(&MenuItem::with_id(app, "app-check-updates", "Check for Updates…", true, None::<&str>)?, 1)?;
        application.insert(&MenuItem::with_id(app, felt::MENU_ID, "Something Felt Wrong", true, Some(felt::ACCELERATOR))?, 2)?;
      }
      if let Some(MenuItemKind::Submenu(view)) = menu.items()?.iter().find(|m| matches!(m, MenuItemKind::Submenu(s) if s.text().is_ok_and(|t| t == "View"))) {
        view.insert(&PredefinedMenuItem::separator(app)?, 0)?;
        for (id, words, key, _) in zoom::ITEMS.iter().rev() {
          view.insert(&MenuItem::with_id(app, *id, *words, true, Some(*key))?, 0)?;
        }
      }
      Ok(menu)
    }).on_menu_event(|app, event| {
      if let Some((.., way)) = zoom::ITEMS.iter().find(|i| event.id().as_ref() == i.0) { zoom::turn(app, *way); }
      if event.id().as_ref() == "app-check-updates" { open_update_check(app); }
      if event.id().as_ref() == felt::MENU_ID { felt::mark(app); }
    });
  }
  #[cfg(desktop)]
  {
    // A test profile (see data_dir) runs beside the person's own app, not into it.
    if data_dir().is_none() {
      builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
        take_link(app, args.iter().filter_map(|a| Url::parse(a).ok()));
        show_main(app);
      }));
    }
    builder = builder
      .plugin(tauri_plugin_autostart::Builder::new().args(["--hidden"]).build())
      .plugin(tauri_plugin_updater::Builder::new().build())
      .plugin(tauri_plugin_clipboard_manager::init());
  }
  #[cfg(target_os = "ios")]
  {
    builder = builder.plugin(vocorum_photos::init(ground::GROUND));
  }
  // The system ended the page's process: the page is loaded again in place (page.rs). Windows hears of
  // it from WebView2 instead (page::watch).
  #[cfg(any(target_os = "macos", target_os = "ios"))]
  {
    builder = builder.on_web_content_process_terminate(|webview| page::lost(webview, "content process ended".into()));
  }
  builder
    .plugin(tauri_plugin_deep_link::init())
    .plugin(tauri_plugin_notification::init())
    // Without its click script: that script stops a link's click and calls a command this window
    // may not use, so nothing opened. Links leave through on_new_window instead.
    .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
    .register_asynchronous_uri_scheme_protocol(SCHEME, |ctx, request, responder| protocol::handle(ctx.app_handle(), request, responder))
    .register_asynchronous_uri_scheme_protocol(workspace::SCHEME, |ctx, request, responder| workspace::handle(ctx.app_handle(), request, responder))
    .invoke_handler(tauri::generate_handler![
      app_icons::app_icons,
      app_icons::set_app_icon,
      pair,
      pair_by_code,
      pair_advanced,
      photos::scan_qr,
      sign_in,
      approve_request,
      confirm_secret,
      confirm_step_up,
      dock_answer,
      hub_socket_open,
      hub_socket_send,
      hub_socket_close,
      hub_fresh,
      #[cfg(feature = "dock")]
      dock::dock_watch,
      #[cfg(feature = "dock")]
      dock::dock_state,
      #[cfg(feature = "dock")]
      dock::dock_unlock,
      #[cfg(feature = "dock")]
      dock::dock_start_anew,
      #[cfg(feature = "dock")]
      dock::dock_shut,
      #[cfg(feature = "dock")]
      dock::dock_do,
      lock::lock_state,
      lock::lock_set,
      lock::lock_look,
      forget_hub,
      events_subscribe,
      events_unsubscribe,
      voice_open,
      voice_send,
      voice_close,
      copy_image,
      films::open_video,
      #[cfg(desktop)] zoom::zoom,
      workspace_origin,
      site_frame,
      set_focus,
      set_alerts,
      alerts_on,
      window_control,
      window_maximized,
      window_title,
      take_update_check,
      check_app_update,
      install_app_update,
      auto_update,
      ui_pending,
      ui_apply,
      ui_loaded,
      photos::photos_status,
      photos::photos_request,
      photos::photos_manage,
      photos::photos_settings,
      photos::photos_recent,
      photos::photos_get,
      photos::photos_pick,
      photos::photos_upload,
      photos::photos_upload_cancel,
      photos::haptic,
      photos::haptic_prepare,
    ])
    .setup(|app| {
      let dir = match data_dir() {
        Some(dir) => dir.join("config"),
        None => app.path().app_config_dir()?,
      };
      std::fs::create_dir_all(&dir)?;
      let state = State { dir: dir.clone(), hub: RwLock::new(None), events: Default::default(), pending_link: Mutex::new(None), pairing: Mutex::new(None),
        last_alert: Mutex::new(None),
        place: Default::default(),
        show_update_check: Default::default(),
        bundles: bundles::Bundles::new(&dir, &app.package_info().version.to_string()),
        page: Default::default(),
        reports: Default::default(),
        uploads: Default::default(),
        voice: Default::default(),
        sockets: Default::default(),
        workspace: Default::default(),
        refreshed: Mutex::new(None),
        #[cfg(desktop)]
        update: Mutex::new(None),
        #[cfg(desktop)]
        resume: Mutex::new(updates::Resume::take(&dir)),
      };
      #[cfg(any(target_os = "macos", windows))]
      app.manage(lock::Lock::new(&dir, state.resume.lock().is_ok_and(|r| r.as_ref().is_some_and(|r| !r.shut))));
      #[cfg(feature = "dock")]
      app.manage(dock::Docks::new(&dir));
      #[cfg(feature = "dock")]
      dock::watch(app.handle());
      app.manage(state);
      let handle = app.handle().clone();
      #[cfg(any(target_os = "macos", windows))]
      lock::watch(&handle);
      #[cfg(desktop)]
      films::tidy(&handle);
      // A saved hub that cannot be used (damaged record) must not stop the app from
      // opening: it starts unpaired and shows the pairing screen. The record stays on disk.
      if let Some(config) = HubConfig::load(&dir) {
        let signed_out = config.signed_out;
        if let Err(error) = tauri::async_runtime::block_on(async { app.state::<State>().install(&handle, config).await }) {
          eprintln!("[vocorum] the saved hub could not be loaded: {error}");
        }
        // Logged out by an app from before Log Out revoked the device: it leaves now, in the background.
        if signed_out {
          let leaving = handle.clone();
          tauri::async_runtime::spawn(async move {
            let _ = leave(&leaving, &leaving.state::<State>()).await;
          });
        }
      }
      {
        use tauri_plugin_deep_link::DeepLinkExt;
        let link_handle = handle.clone();
        app.deep_link().on_open_url(move |event| take_link(&link_handle, event.urls()));
        if let Ok(Some(urls)) = app.deep_link().get_current() {
          take_link(&handle, urls);
        }
      }
      // `--pair <link>` from a terminal pairs without the card (scripted setups). Links
      // from browsers arrive as deep links instead and always wait for a click.
      let argv: Vec<String> = std::env::args().collect();
      // A preview can be started on one conversation (`--open <channel id>`), to compare it
      // with the real app on the same page. It travels the way an alert's conversation does.
      if PREVIEW {
        if let Some(channel) = argv.iter().position(|a| a == "--open").and_then(|i| argv.get(i + 1)).cloned() {
          if let Ok(mut last) = app.state::<State>().last_alert.lock() {
            *last = Some((channel, None, std::time::Instant::now()));
          }
        }
      }
      // Ignored once paired: an update restarts the app with the same arguments.
      let paired = app.state::<State>().hub().is_some();
      if let Some(link) = argv.iter().position(|a| a == "--pair").and_then(|i| argv.get(i + 1)).cloned().filter(|_| !paired) {
        let pair_handle = handle.clone();
        tauri::async_runtime::spawn(async move {
          let state = pair_handle.state::<State>();
          let result = match hub::parse_link(&link) {
            Ok(link) => match hub::pair(&state.dir, &link, pairing::device_name(&pair_handle).await).await {
              Ok(config) => state.install(&pair_handle, config).await,
              Err(error) => Err(error),
            },
            Err(error) => Err(error),
          };
          match result {
            Ok(()) => {
              eprintln!("[vocorum] paired");
              if let Some(window) = pair_handle.get_webview_window(MAIN) {
                let _ = window.eval("location.reload()");
              }
            }
            Err(error) => eprintln!("[vocorum] pairing failed: {error}"),
          }
        });
      }
      #[cfg(desktop)]
      {
        tray(&handle)?;
        updates::start(handle.clone());
      }
      // On every platform: on a phone it is the only way a new interface arrives without a reinstall.
      bundles::start(handle.clone());
      #[cfg(target_os = "ios")]
      stay::start(&handle);
      #[cfg(target_os = "ios")]
      photos::memory_warnings(&handle);
      #[cfg(target_os = "ios")]
      photos::alert_taps(&handle);
      // After an update the app comes back as it was (see updates::Resume): the update
      // restarts it with the arguments of its first start, which may no longer hold.
      let hidden = std::env::args().any(|a| a == "--hidden");
      #[cfg(desktop)]
      let hidden = match app.state::<State>().resume.lock() {
        // Back in the tray: the window the person opens later is an ordinary one.
        Ok(mut resume) if resume.as_ref().is_some_and(|r| !r.open) => resume.take().is_some(),
        Ok(resume) if resume.is_some() => false,
        _ => hidden,
      };
      if !hidden {
        show_main(&handle);
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building Vocorum")
    .run(|app, event| match event {
      // iOS took the window of an app it keeps in the background. Opened again, that app would have none to show,
      // so it ends here and the next opening is a start of its own.
      #[cfg(target_os = "ios")]
      RunEvent::WindowEvent { label, event: WindowEvent::Destroyed, .. } if label == MAIN => std::process::exit(0),
      #[cfg(not(target_os = "ios"))]
      // Closing the window frees it entirely; the tray and the alert socket stay.
      RunEvent::WindowEvent { label, event: WindowEvent::Destroyed, .. } if label == MAIN => {
        app.state::<State>().place.unloaded();
        let events = app.state::<State>().events.clone();
        tauri::async_runtime::spawn(async move { events.set_hidden(true).await });
        // Before the update below, which keeps for its restart whether he is away.
        #[cfg(any(target_os = "macos", windows))]
        lock::leave(app);
        // With "Update automatically" on, a waiting update installs now that nothing is open.
        #[cfg(desktop)]
        updates::install_if_automatic(app);
      }
      #[cfg(any(target_os = "macos", windows))]
      RunEvent::WindowEvent { label, event: WindowEvent::Focused(true), .. } if label == lock::COVER => lock::in_front(app),
      // He is back at the app: a page that was left after it kept losing its process gets another try.
      // The key store, if it refused the device key (a locked Mac), is asked again at once.
      RunEvent::WindowEvent { label, event: WindowEvent::Focused(true), .. } if label == MAIN => {
        if let Some(hub) = app.state::<State>().hub() {
          hub.ask_key_again();
        }
        page::front(app)
      }
      #[cfg(windows)]
      RunEvent::WindowEvent { event: WindowEvent::ScaleFactorChanged { .. }, .. } => app_icons::restore(app),
      #[cfg(mobile)]
      RunEvent::WindowEvent { label, event: WindowEvent::Resumed, .. } if label == MAIN => page::front(app),
      RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
      #[cfg(target_os = "macos")]
      RunEvent::Reopen { .. } => show_main(app),
      _ => {}
    });
}

#[cfg(test)]
mod tests {
  use super::*;

  // Reviewer 6b, S1 (20 Dec): the page's place is answered without waiting on the hub. Nothing in
  // ui_loaded, nor in the page and bundle steps it calls, awaits: their reports go on their own tasks.
  #[test]
  fn ui_loaded_answers_before_any_report() {
    let body = |src: &str, head: &str| {
      let src = src.replace("\r\n", "\n");
      let at = src.find(head).unwrap_or_else(|| panic!("no {head}"));
      let rest = &src[at..];
      rest[..rest.find("\n}\n").unwrap()].to_string()
    };
    for (file, src, head) in [
      ("lib.rs", include_str!("lib.rs"), "async fn ui_loaded("),
      ("page.rs", include_str!("page.rs"), "pub fn loaded(app: &AppHandle)"),
      ("bundles.rs", include_str!("bundles.rs"), "pub fn loaded(app: &AppHandle)"),
    ] {
      let b = body(src, head);
      let outside = b.split("spawn(async move").next().unwrap();
      assert!(!outside.contains(".await"), "{file}: {head} waits before it answers");
    }
  }

  #[test]
  fn open_links_take_snowflakes_only() {
    let open = |s: &str| open_link(&Url::parse(s).unwrap());
    assert_eq!(open("vocorum://open/c/123"), Some(("123".into(), None)));
    assert_eq!(open("vocorum://open/c/123/456"), Some(("123".into(), Some("456".into()))));
    for bad in [
      "vocorum://open/c/",
      "vocorum://open/c/abc",
      "vocorum://open/c/0123",
      "vocorum://open/c/123x",
      "vocorum://open/c/99999999999999999999",
      "vocorum://open/c/123456789012345678901",
      "vocorum://open/c/123/",
      "vocorum://open/c/123/456/789",
      "vocorum://open/c/123?x=1",
      "vocorum://open/c/123#/c/9",
      "vocorum://open/c/%31%32",
      "vocorum://open/x/123",
      "vocorum://pair/c/123",
      "https://open/c/123",
      "vocorum://open/c/123/');alert(1)//",
    ] {
      assert_eq!(open(bad), None, "{bad}");
    }
  }

  #[test]
  fn only_the_app_origin_is_its_own() {
    assert!(own_origin(&app_url().join("/channels/1").unwrap()));
    for other in ["https://hub.localhost.example/", "hub://elsewhere/", "http://localhost/", "https://example.com/", "file:///etc/passwd"] {
      assert!(!own_origin(&Url::parse(other).unwrap()), "{other}");
    }
  }

  #[test]
  fn download_names_stay_in_downloads() {
    assert_eq!(download_name("report%20(1).pdf"), "report (1).pdf");
    assert_eq!(download_name("..%2F..%2F.bashrc"), "_.._.bashrc");
    assert_eq!(download_name("%2e%2e"), "file");
    assert_eq!(download_name("a%5Cb%00c"), "a_b_c");
    assert_eq!(download_name(""), "file");
    assert!(!download_name("....%2Fetc%2Fpasswd").contains(['/', '\\']));
  }
}
