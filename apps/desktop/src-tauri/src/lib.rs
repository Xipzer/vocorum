// Vocorum's app: the web UI built into a small native shell. See README.md.

#[cfg(desktop)]
mod alert_picture;
mod app_icons;
mod app_icons_list;
#[cfg(desktop)]
mod app_list;
mod approval;
mod away;
mod begun;
mod bundles;
#[cfg(desktop)]
mod badge;
#[cfg(feature = "dock")]
mod dock;
#[cfg(target_os = "macos")]
mod enclave;
#[cfg(any(all(target_os = "ios", target_abi = "sim"), debug_assertions))]
mod e2e;
#[cfg(target_os = "linux")]
mod desk_alerts;
mod device_key;
mod difference;
mod elsewhere;
mod events;
mod exports;
mod felt;
mod films;
mod forms;
#[cfg(desktop)]
mod closing;
mod connect;
mod calls;
#[cfg(all(test, target_os = "linux"))]
mod first_draw;
#[cfg(desktop)]
mod frame;
mod full_rate;
mod gives_way;
mod ground;
mod handed;
mod hangs;
mod line;
#[cfg(target_os = "linux")]
mod link_opener;
mod lock;
mod homes;
mod in_order;
mod hubs;
mod hub;
mod mic;
mod page;
#[cfg(any(target_os = "ios", test))]
mod parts;
mod pairing;
mod photos;
mod pieces;
mod outside;
mod night;
mod place;
mod protocol;
mod pulse;
mod ready;
mod reports;
#[cfg(desktop)]
mod screen;
#[cfg(windows)]
mod runtime;
mod secrets;
mod sign_in;
mod kept;
mod sites;
#[cfg(desktop)]
mod tray_call;
#[cfg(desktop)]
mod not_installed;
#[cfg(desktop)]
mod updates;
mod unpacked;
mod uploads;
mod sockets;
mod spelling;
mod stage;
#[cfg(desktop)]
#[cfg_attr(target_os = "macos", allow(dead_code))]
mod stands;
mod tries;
#[cfg(any(target_os = "ios", test))]
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
mod stay;
mod taken_back;
mod voice;
mod waits;
mod why;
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

use homes::{shell, Home, Shell};
use hub::{Hub, HubConfig};

pub const SCHEME: &str = "hub";
pub(crate) const MAIN: &str = "main";
/// How the computer starts the app when he logs in: no window, only the tray.
const HIDDEN: &str = "--hidden";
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

/// Everything the app holds for one hub (homes.rs).
pub struct State {
  app: AppHandle,
  // Its page's web view.
  label: String,
  dir: PathBuf,
  hub: RwLock<Option<Arc<Hub>>>,
  events: events::Events,
  pending_link: Mutex<Option<String>>,
  connect: connect::Waiting,
  // The link the app pairs from by itself (/app/info "pairing", link_failed).
  handed: handed::Handed,
  // Where a link or a tapped alert takes the page, kept until it has loaded (place.rs).
  place: place::Place,
  bundles: bundles::Bundles,
  // The page's process when the system ends it (page.rs), and what the app tells the hub of it (reports.rs).
  page: page::Page,
  hangs: hangs::Hangs,
  #[cfg(target_os = "ios")]
  stay: stay::Stay,
  reports: reports::Reports,
  uploads: uploads::Uploads,
  taken_back: taken_back::TakenBack,
  pieces: pieces::Pieces,
  kept: Arc<kept::Kept>,
  #[cfg(desktop)]
  pictures: Arc<alert_picture::Pictures>,
  #[cfg(desktop)]
  stands: stands::Stands,
  voice: voice::Voice,
  sockets: sockets::Sockets,
  // The hub's workspace port, when it is not the hub's own (workspace.rs); the page passes it on.
  workspace: Mutex<Option<u16>>,
  // When the hub's connections were last renewed (refresh), so a burst of signals renews once.
  refreshed: Mutex<Option<std::time::Instant>>,
  // Of more than one hub (hubs.rs): the name he confirmed, its page's last title and number, what keeps the page while
  // another shows, and since when it does not.
  name: Mutex<Option<String>>,
  title: Mutex<Option<String>>,
  unread: std::sync::atomic::AtomicU32,
  // The number this hub said last, on the connection there is now (waits.rs).
  told: Mutex<Option<u32>>,
  // Whether the page or the hub has said a number since the start, and the place of the hub's last one in its row, until the
  // icon has it (photos.rs icon_number).
  #[cfg(target_os = "ios")]
  counted: std::sync::atomic::AtomicBool,
  #[cfg(target_os = "ios")]
  order: Mutex<Option<i64>>,
  says_stays: Mutex<Option<hubs::Stays>>,
  left_at: Mutex<Option<std::time::Instant>>,
  // Its page has a file on the way to the hub (closing.rs).
  #[cfg(desktop)]
  sends: std::sync::atomic::AtomicBool,
  // Asked to, its page has all it keeps on the device (closing.rs).
  #[cfg(desktop)]
  kept_all: std::sync::atomic::AtomicBool,
  // Asked then, its page has not answered at all yet.
  #[cfg(desktop)]
  silent: std::sync::atomic::AtomicBool,
  // The app itself met another certificate where this hub should be.
  other_cert: std::sync::atomic::AtomicBool,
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
fn open_elsewhere(home: &Home, url: Url) {
  if own_origin(&url) {
    if url.path().starts_with("/attachments/") {
      let home = home.clone();
      tauri::async_runtime::spawn(async move { download(&home, url).await });
    }
    return;
  }
  if matches!(url.scheme(), "https" | "http" | "mailto") {
    outside::open(&home.app, url.into());
  }
}

/// A file of the hub goes to Downloads and is shown there; the page hears how it goes ("saves", protocol.rs).
async fn download(home: &Home, url: Url) {
  let id = next_save();
  let name = download_name(url.path_segments().and_then(|mut s| s.next_back()).unwrap_or(""));
  home.event("vocorum:save", serde_json::json!({ "id": id, "state": "saving", "name": name }));
  match to_downloads(home, &url, &name, id).await {
    Ok(target) => {
      home.event("vocorum:save", saved(id, &target));
      use tauri_plugin_opener::OpenerExt;
      let _ = home.app.opener().reveal_item_in_dir(&target);
    }
    Err(why) => home.event("vocorum:save", serde_json::json!({ "id": id, "state": "failed", "name": name, "why": why })),
  }
}

/// His Downloads folder, made where it is not there. A Linux desktop that names none has it in his home folder, as browsers do.
fn downloads(home: &Home) -> Option<std::path::PathBuf> {
  let paths = home.app.path();
  let dir = paths.download_dir().or_else(|_| paths.home_dir().map(|h| h.join("Downloads"))).ok()?;
  let _ = std::fs::create_dir_all(&dir);
  Some(dir)
}

fn next_save() -> u64 {
  static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
  NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

fn saved(id: u64, target: &std::path::Path) -> serde_json::Value {
  let text = |part: Option<&std::ffi::OsStr>| part.map(|p| p.to_string_lossy().into_owned());
  serde_json::json!({ "id": id, "state": "saved", "name": text(target.file_name()), "folder": text(target.parent().and_then(|p| p.file_name())) })
}

/// What the web view saves by itself, a file the page made ("Save audio" of a voice note not sent): the page hears of it
/// as of a hub's file. A Mac's web view does not say at the end where the file went, so that is kept from its start.
#[cfg(desktop)]
fn own_download(home: &Home, going: &Mutex<Vec<(Url, u64, std::path::PathBuf)>>, event: tauri::webview::DownloadEvent) {
  use tauri::webview::DownloadEvent;
  let mut going = going.lock().unwrap();
  match event {
    DownloadEvent::Requested { url, destination } => {
      // The web view's own choice there is the folder the app was started in.
      #[cfg(target_os = "linux")]
      if let (Err(_), Some(dir), Some(name)) = (home.app.path().download_dir(), downloads(home), destination.file_name()) {
        *destination = free_name(&dir, &name.to_string_lossy());
      }
      let id = next_save();
      home.event("vocorum:save", serde_json::json!({ "id": id, "state": "saving", "name": destination.file_name().map(|n| n.to_string_lossy()) }));
      going.push((url, id, destination.clone()));
    }
    DownloadEvent::Finished { url, path, success } => {
      let Some(at) = going.iter().position(|(of, ..)| *of == url) else { return };
      let (_, id, target) = going.remove(at);
      let target = path.unwrap_or(target);
      home.event("vocorum:save", if success { saved(id, &target) } else {
        serde_json::json!({ "id": id, "state": "failed", "name": target.file_name().map(|n| n.to_string_lossy()) })
      });
    }
    _ => {}
  }
}

/// Why a file was not saved, in one word for the page.
fn not_saved(error: &std::io::Error) -> &'static str {
  use std::io::ErrorKind::*;
  match error.kind() {
    // `save` hands on a line that broke as "other".
    Other => "hub",
    StorageFull | QuotaExceeded => "full",
    _ => "folder",
  }
}

/// `name` in `dir`, or with a number where that is taken.
fn free_name(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
  let mut target = dir.join(name);
  let mut n = 1;
  while target.exists() {
    let (stem, ext) = name.rsplit_once('.').map(|(s, e)| (s.to_string(), format!(".{e}"))).unwrap_or((name.to_string(), String::new()));
    target = dir.join(format!("{stem} ({n}){ext}"));
    n += 1;
  }
  target
}

async fn to_downloads(home: &Home, url: &Url, name: &str, id: u64) -> Result<std::path::PathBuf, &'static str> {
  let hub = home.hub().ok_or("hub")?;
  let path_and_query = match url.query() {
    Some(q) => format!("{}?{}", url.path(), q),
    None => url.path().to_string(),
  };
  let response = hub.send(reqwest::Method::GET, &path_and_query, Default::default(), Vec::new()).await.map_err(|_| "hub")?;
  if !response.status().is_success() {
    return Err(if matches!(response.status().as_u16(), 403 | 404 | 410) { "gone" } else { "hub" });
  }
  let dir = downloads(home).ok_or("folder")?;
  // Written to disk as it arrives, so a file of any size never sits whole in memory; it takes its
  // name only once complete.
  let part = dir.join(format!("{name}.{id}.part"));
  let saved = save(response, &part).await.and_then(|()| take_name(&part, &dir, name));
  saved.map_err(|error| {
    let _ = std::fs::remove_file(&part);
    not_saved(&error)
  })
}

/// One at a time, so of two files with one name that arrive together each gets its own.
fn take_name(part: &std::path::Path, dir: &std::path::Path, name: &str) -> std::io::Result<std::path::PathBuf> {
  static ONE: Mutex<()> = Mutex::new(());
  let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
  let target = free_name(dir, name);
  std::fs::rename(part, &target).map(|()| target)
}

pub(crate) async fn save(mut response: line::Carried, to: &std::path::Path) -> std::io::Result<()> {
  use std::io::Write;
  let mut file = std::io::BufWriter::new(std::fs::File::create(to)?);
  while let Some(chunk) = response.chunk().await.map_err(std::io::Error::other)? {
    file.write_all(&chunk)?;
  }
  file.flush()
}

/// The id and the file name of an attachment, from its path on the hub.
pub(crate) fn attachment(path: &str) -> Option<(String, String)> {
  let mut parts = path.split(['?', '#']).next()?.strip_prefix("/attachments/")?.split('/');
  let (id, name) = (parts.next()?, download_name(parts.next()?));
  (parts.next().is_none() && !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())).then(|| (id.to_string(), name))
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
  #[cfg(desktop)]
  closing::stays();
  #[cfg(any(target_os = "macos", windows))]
  if lock::holds(app) {
    return;
  }
  #[cfg(desktop)]
  if closing::comes_anew() || closing::waits(app) {
    return;
  }
  // From here a UI bundle on trial has a window to draw in (bundles.rs).
  shell(app).front().bundles.shown();
  // He is opening the app: if a hub's stream is down and waiting out a retry, it is tried now.
  for home in shell(app).all() {
    tauri::async_runtime::spawn(async move {
      if home.signed_in().is_some() && !home.events.connected().await {
        let _ = home.refresh(true).await;
      }
    });
  }
  if let Some(window) = app.get_webview_window(MAIN) {
    #[cfg(desktop)]
    closing::back(app);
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
  let front = shell(app).front();
  // An alert of the last half minute takes the app to its hub, and there to its message (build_main).
  let alert = shell(app).last_alert.lock().ok().and_then(|mut l| l.take()).filter(|(.., at)| at.elapsed().as_secs() < 30);
  let front = alert.as_ref().and_then(|(page, ..)| shell(app).of(page)).unwrap_or(front);
  if let Some((_, channel, message, _)) = alert {
    front.place.offer(channel, message);
  }
  if let Err(error) = build_main(&homes::own(app)) {
    eprintln!("[vocorum] could not open the window: {error}");
  } else if !front.is_own() {
    if let Err(error) = hubs::show(&front) {
      eprintln!("[vocorum] the other hub's page could not be opened: {error}");
    }
  }
  #[cfg(any(target_os = "macos", windows))]
  lock::lift(app);
}

/// On Windows the arguments of the one browser the app's web views share: a second window with others is refused by
/// WebView2.
fn browser<'a, M: Manager<tauri::Wry>>(builder: WebviewWindowBuilder<'a, tauri::Wry, M>) -> WebviewWindowBuilder<'a, tauri::Wry, M> {
  // Rasterise page tiles on the CPU, keeping GPU compositing. On a wide window the
  // GPU tile cache alone cost more than the rest of the view. This setter replaces
  // Wry's arguments, so retain its WebView2 defaults (wry 0.57.3, autoplay enabled).
  #[cfg(windows)]
  let builder = builder.additional_browser_args(concat!(
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection ",
    "--autoplay-policy=no-user-gesture-required --disable-gpu-rasterization"
  ));
  builder
}

/// Where the app's own web views keep their data.
pub fn own_store<'a, M: Manager<tauri::Wry>>(builder: WebviewWindowBuilder<'a, tauri::Wry, M>) -> WebviewWindowBuilder<'a, tauri::Wry, M> {
  let builder = browser(builder);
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

/// A further hub's page keeps what it keeps under an id of the hub's own, never beside another's (hubs.rs).
fn further_store<'a>(home: &Home, builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>) -> tauri::Result<WebviewWindowBuilder<'a, tauri::Wry, AppHandle>> {
  let builder = browser(builder);
  #[cfg(any(target_os = "macos", target_os = "ios"))]
  let builder = builder.data_store_identifier(hubs::store(home.id()).ok_or(tauri::Error::WindowNotFound)?);
  Ok(builder.data_directory(home.dir.join("webview")))
}

/// What every hub's page is made with.
fn page_of(home: &Home) -> tauri::Result<WebviewWindowBuilder<'_, tauri::Wry, AppHandle>> {
  let mut url = app_url();
  // Opened by a link or a tapped alert (place.rs), or from an alert in the last half minute: go to its
  // message. Nothing is set from outside until this window's page says it is loaded.
  home.place.unloaded();
  if let Some((channel, message)) = home.place.take() {
    url.set_query(Some(&match message {
      Some(m) => format!("channel={channel}&message={m}"),
      None => format!("channel={channel}"),
    }));
  }
  let (handle, opener) = (home.clone(), home.clone());
  let builder = WebviewWindowBuilder::new(&home.app, &home.label, WebviewUrl::CustomProtocol(url))
    // Known before any page script runs: this shell's ui_loaded answers with the kept place (place.rs).
    .initialization_script("if (window === window.top) window.vocorumShell = Object.freeze({ place: 1 })")
    .initialization_script(calls::SCRIPT)
    .title(app_name(&home.app))
    .use_https_scheme(true)
    // On an iPhone too: without it the web view starts on the system's ground, white on a light one, until our Swift part paints it.
    .background_color(tauri::window::Color(ground::GROUND[0], ground::GROUND[1], ground::GROUND[2], 255))
    .on_navigation(move |url| {
      // Apple's and Linux's web views ask here for frames too: a Workspace item's frame loads from
      // the app's second scheme (workspace.rs). Its pages are sandboxed and cannot navigate the window.
      // A Workspace site's frame loads from its proxy on this device's loopback (sites.rs).
      if own_origin(url) || workspace_origin_url(url) || sites::is_proxy(&handle.label, url) {
        return true;
      }
      // Linux's asks here for a download of a file the page made too, and saves nothing on a no.
      if cfg!(target_os = "linux") && url.scheme() == "blob" && Url::parse(url.path()).is_ok_and(|made| own_origin(&made)) {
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
  let builder = if home.is_own() { own_store(builder) } else { further_store(home, builder)? };
  // iOS lays a bar with two arrows and a tick over the keyboard for a web page's fields. A chat
  // has one field: the bar took a row and covered the line being typed. No bar, as in Discord.
  #[cfg(target_os = "ios")]
  let builder = builder.with_input_accessory_view_builder(|_| None);
  // Only in a build for the iOS Simulator, which no phone can run: a test launches the app with
  // a script and the page runs it once loaded (tests/apps-e2e/ios-sim.ts), since the Simulator
  // has no WebDriver. It reports through POST /app/e2e/report (protocol.rs).
  #[cfg(all(target_os = "ios", target_abi = "sim"))]
  let builder = match std::env::var("VOCORUM_E2E_EVAL").ok().filter(|_| home.is_own()) {
    Some(script) => builder.initialization_script(format!("if (window === window.top) addEventListener('load', () => setTimeout(async () => {{ {script} }}, 500), {{ once: true }})")),
    None => builder,
  };
  #[cfg(target_os = "linux")]
  let builder = builder.initialization_script(zoom::SCRIPT).initialization_script(closing::SCRIPT);
  #[cfg(desktop)]
  let builder = builder
    // Windows: its Ctrl and wheel; the keys are the app's own everywhere (zoom.rs).
    .zoom_hotkeys_enabled(cfg!(windows))
    .disable_drag_drop_handler()
    .on_download({
      let (home, going) = (home.clone(), Mutex::default());
      move |_, event| {
        own_download(&home, &going, event);
        true
      }
    });
  Ok(builder)
}

/// What every page needs once it is made.
fn page_made(window: &tauri::WebviewWindow) {
  #[cfg(target_os = "linux")]
  linux_inspector(window);
  #[cfg(desktop)]
  zoom::restore(window);
  #[cfg(any(windows, target_os = "linux"))]
  page::watch(window);
  #[cfg(target_os = "linux")]
  hangs::watch(window);
  #[cfg(windows)]
  felt::watch(window);
  #[cfg(all(target_os = "macos", debug_assertions))]
  e2e::seen(window);
  let _ = window;
}

/// A further hub's page (hubs.rs). Its own window is never seen on a computer: the page goes into the app's (stage.rs).
pub(crate) fn build_page(home: &Home) -> tauri::Result<tauri::WebviewWindow> {
  let builder = page_of(home)?;
  #[cfg(desktop)]
  let builder = {
    let room = home.frame().and_then(|w| Some(w.inner_size().ok()?.to_logical::<f64>(w.scale_factor().ok()?)));
    let room = room.unwrap_or(tauri::LogicalSize::new(1180.0, 780.0));
    builder.visible(false).focused(false).skip_taskbar(true).inner_size(room.width, room.height)
  };
  #[cfg(target_os = "linux")]
  let builder = {
    let home = home.clone();
    builder.on_page_load(move |_, load| {
      if load.event() == tauri::webview::PageLoadEvent::Finished {
        hubs::loaded(&home);
      }
    })
  };
  let window = builder.build()?;
  page_made(&window);
  #[cfg(windows)]
  watch_front(&window);
  let events = home.events.clone();
  tauri::async_runtime::spawn(async move { events.set_hidden(false).await });
  Ok(window)
}

fn build_main(home: &Home) -> tauri::Result<()> {
  // The first window after an update comes back the way the last one was, any other where he left it.
  #[cfg(desktop)]
  let resume = shell(&home.app).resume.lock().ok().and_then(|mut r| r.take());
  #[cfg(target_os = "linux")]
  let resume = resume.map(|resume| resume.on_screen(&home.app));
  #[cfg(desktop)]
  let resume = updates::Resume::with(resume, frame::kept(&home.app));
  let builder = page_of(home)?;
  // A test profile's window opens behind whatever the person is doing.
  #[cfg(desktop)]
  let builder = builder
    .focused(data_dir().is_none() && resume.as_ref().is_none_or(|r| r.takes_keys()))
    .inner_size(1180.0, 780.0)
    .min_inner_size(380.0, 520.0);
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
  // Made in its place, not put there once its page is made: that is a third of a second later, and was seen.
  #[cfg(desktop)]
  let builder = match &resume {
    Some(resume) => resume.place(&home.app, builder),
    None => builder,
  };
  #[cfg(target_os = "linux")]
  updates::Resume::aimed(resume.as_ref());
  let window = builder.build()?;
  #[cfg(target_os = "linux")]
  frame::hear(&window);
  // The person's choice of app icon, on each window made (app_icons.rs).
  #[cfg(desktop)]
  app_icons::restore(&home.app);
  #[cfg(desktop)]
  if let Some(resume) = &resume {
    resume.apply(&window);
    if resume.kept_back() {
      let _ = window.show();
    }
    resume.fill(&window);
  }
  page_made(&window);
  #[cfg(desktop)]
  watch_front(&window);
  let events = home.events.clone();
  tauri::async_runtime::spawn(async move { events.set_hidden(false).await });
  let _ = window;
  Ok(())
}

/// He comes to the app's window and leaves it. On Windows that is told of the page that has the keyboard, so each page's
/// window is asked; elsewhere the further ones are never in front.
#[cfg(desktop)]
fn watch_front(window: &tauri::WebviewWindow) {
  // Of all pages together: from one to the other he does not leave.
  static AWAY: Mutex<Option<std::time::Instant>> = Mutex::new(None);
  let target = window.clone();
  // A window made anew was never left: only a further page comes into one that may have been.
  if target.label() == MAIN {
    *AWAY.lock().unwrap() = None;
  }
  window.on_window_event(move |event| {
    if target.label() == MAIN && matches!(event, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) {
      frame::moved(&target);
    }
    if let tauri::WindowEvent::Focused(focused) = event {
      let back = {
        let mut away = AWAY.lock().unwrap();
        if *focused {
          away.take()
        } else {
          away.get_or_insert_with(std::time::Instant::now);
          None
        }
      };
      // "He came back to the app": the page applies a new UI only then (see resumed()).
      if let Some(since) = back {
        resumed(&shell(target.app_handle()).front(), since.elapsed());
      }
    }
    #[cfg(windows)]
    match event {
      tauri::WindowEvent::Focused(focused) => background_memory(&target, !focused),
      // Minimising does not always blur the window first.
      tauri::WindowEvent::Resized(_) if target.is_minimized().unwrap_or(false) => background_memory(&target, true),
      _ => {}
    }
  });
}

// Tells the page the app is in front again after `away` (window event "vocorum:resumed",
// detail { hiddenMs }). On iOS the Swift side sends the same event (Resumed.swift).
#[cfg(desktop)]
fn resumed(home: &Home, away: std::time::Duration) {
  home.eval(format!("window.dispatchEvent(new CustomEvent('vocorum:resumed', {{ detail: {{ hiddenMs: {} }} }}))", away.as_millis()));
}

// A window left in the background for half a minute asks WebView2 to give memory
// back (its "low" memory target); coming to the front restores the normal target.
#[cfg(windows)]
fn background_memory(window: &tauri::WebviewWindow, background: bool) {
  // By page: the last word about each.
  static TURNS: Mutex<std::collections::BTreeMap<String, u64>> = Mutex::new(std::collections::BTreeMap::new());
  let turn_of = |step: u64, label: &str| {
    let mut turns = TURNS.lock().unwrap();
    let turn = turns.entry(label.to_string()).or_default();
    *turn += step;
    *turn
  };
  let turn = turn_of(1, window.label());
  let window = window.clone();
  tauri::async_runtime::spawn(async move {
    if background {
      tokio::time::sleep(std::time::Duration::from_secs(30)).await;
      if turn_of(0, window.label()) != turn {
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
// Called as a page's settings are made (full_rate.rs), not once the page is there: with the
// GPU turned off under a live page, its process crashed at the next change of its size.
#[cfg(target_os = "linux")]
fn linux_media(settings: &webkit2gtk::Settings) {
  use webkit2gtk::SettingsExt;
  if !std::env::var("VOCORUM_GPU").is_ok_and(|v| v == "1") {
    settings.set_hardware_acceleration_policy(webkit2gtk::HardwareAccelerationPolicy::Never);
  }
  settings.set_enable_media_stream(true);
  settings.set_enable_mediasource(true);
  settings.set_enable_media_capabilities(true);
}

// wry turns WebKitGTK's inspector on as it makes the web view, in a release too.
#[cfg(target_os = "linux")]
fn linux_inspector(window: &tauri::WebviewWindow) {
  let _ = window.with_webview(|webview| {
    use webkit2gtk::{SettingsExt, WebViewExt};
    if let Some(settings) = webview.inner().settings() {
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
async fn pair_with(home: &Home, link: hub::PairLink, short: Option<String>) -> Result<Paired, String> {
  pair_named(home, link, short, None).await
}

// The same with the name he gave this device (Advanced setup); None: the device's own.
async fn pair_named(home: &Home, link: hub::PairLink, short: Option<String>, name: Option<String>) -> Result<Paired, String> {
  hubs::may_pair(home, &link.fingerprint)?;
  let device = match name.map(|n| n.trim().chars().take(64).collect::<String>()).filter(|n| !n.is_empty()) {
    Some(n) => Some(n),
    None => pairing::device_name(&home.app).await,
  };
  let config = hub::pair(&home.dir, &link, device, (!home.is_own()).then(|| home.id())).await?;
  if let Some(old) = home.hub() {
    home.let_go(&old).await;
  }
  if let Ok(mut pending) = home.pending_link.lock() {
    *pending = None;
  }
  home.install(config).await?;
  hubs::changed(&home.app);
  let hub = home.hub().ok_or("not paired")?;
  #[cfg(desktop)]
  app_list::Seen::paired(&homes::shell(&home.app).dir, &hub.config.ca_sha256);
  hub.token().await.map_err(|e| e.message())?;
  Ok(Paired { hub: short.unwrap_or_else(|| link.name.split('.').next().unwrap_or(&link.name).to_string()) })
}

/// Why the link the app paired from by itself came to nothing, for the page that says it now (handed.rs).
#[tauri::command]
fn link_failed(home: Home) -> Option<String> {
  home.handed.failure()
}

/// The page asked him about this link and he said yes, no, or shut it: it waits no longer. A newer one still does.
#[tauri::command]
fn link_answered(home: Home, link: String) {
  if let Ok(mut pending) = home.pending_link.lock() {
    pending.take_if(|waits| *waits == link);
  }
}

#[tauri::command]
async fn pair(home: Home, link: String) -> Result<Paired, String> {
  let link = hub::parse_link(&link)?;
  pair_with(&home, link, None).await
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
async fn pair_advanced(home: Home, pairing: Advanced) -> Result<Paired, String> {
  if let Some(link) = pairing.link.as_deref().filter(|l| !l.trim().is_empty()) {
    let link = hub::parse_link(link)?;
    return pair_named(&home, link, None, pairing.name).await;
  }
  let address = pairing.address.filter(|a| !a.trim().is_empty()).ok_or("hub-not-found: enter the hub's address.")?;
  let manual = pairing::Manual { address, port: pairing.port, http_port: pairing.http_port, fingerprint: pairing.fingerprint, code: pairing.code.unwrap_or_default() };
  let (link, short) = pairing::manual(&manual).await?;
  pair_named(&home, link, Some(short), pairing.name).await
}

/// A code typed on the first screen; `hub` is the "Hub name" field when shown (see pairing.rs).
#[tauri::command]
async fn pair_by_code(home: Home, code: String, hub: Option<String>) -> Result<Paired, String> {
  let known = home.hub().map(|h| h.config.clone()).or_else(|| HubConfig::load(&home.dir));
  let (link, short) = pairing::discover(&code, hub.as_deref(), known.as_ref()).await?;
  pair_with(&home, link, Some(short)).await
}

#[tauri::command]
async fn sign_in(home: Home) -> Result<(), String> {
  let hub = home.hub().ok_or("This app is not paired with a hub yet.")?;
  home.set_signed_out(false).await;
  let hub = home.hub().unwrap_or(hub);
  // A person's press: a key store that refused is asked now, and may ask him.
  hub.signing_key(device_key::Why::Press).await.map_err(|e| e.message())?;
  hub.token().await.map(|_| ()).map_err(|e| e.message())
}

#[tauri::command]
async fn forget_hub(home: Home) -> Result<(), String> {
  home.leave().await
}

// UI over the air (bundles.rs): the page asks whether a new interface is ready, moves to it
// when that costs the person nothing, and says when it has drawn. `now`: he pressed Update and waits for it.
#[tauri::command]
fn ui_pending(home: Home, now: Option<bool>) -> Option<u64> {
  if now == Some(true) {
    home.bundles.hurry();
  }
  home.bundles.ready()
}

/// Nothing has stood on the page since it began: whether that is its own fault (bundles.rs).
#[tauri::command]
async fn ui_caught(home: Home) -> bool {
  bundles::caught(&home).await
}

#[tauri::command]
fn ui_apply(home: Home) -> Result<u64, String> {
  let next = bundles::apply(&home)?;
  #[cfg(target_os = "ios")]
  stay::update(&home);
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
async fn ui_loaded(home: Home, place: Option<bool>) -> Result<Loaded, String> {
  let kept = match (home.place.loaded(), place == Some(true)) {
    (Some(hash), false) => {
      go_hash(&home, &hash);
      None
    }
    (kept, _) => kept,
  };
  // Noted here; their reports to the hub go on their own tasks: the page's place is answered at once,
  // never after a request that may wait on the network (reviewer 6b, S1).
  page::loaded(&home);
  bundles::loaded(&home);
  #[cfg(desktop)]
  closing::answers(&home);
  Ok(Loaded { place: kept })
}

#[tauri::command]
async fn approve_request(home: Home, id: String) -> Result<Value, String> {
  let hub = home.hub().ok_or("Not signed in")?;
  hub.approve(&home, &id).await.map_err(|e| e.message())
}

/// A secret in the hub's vault, seen (action "reveal") or changed ("change", body { value, machines }),
/// confirmed with this device's approval key (Face ID, Touch ID, Windows Hello). The hub's answer back.
/// The page saw the network change or the app come back to the front: fresh connections to the hub.
#[tauri::command]
async fn hub_fresh(home: Home) -> Result<(), String> {
  home.refresh(true).await.map(|_| ())
}

/// Any step-up the hub asks for, answered with this device's approval key: `route` is the hub's
/// confirm route (secrets, a machine's terminal), `action` what is confirmed, `body` the follow-up's
/// own fields. Feature "step-up"; confirm_secret stays for older pages.
#[tauri::command]
async fn confirm_step_up(home: Home, route: String, action: String, body: Option<Value>) -> Result<Value, String> {
  let hub = home.hub().ok_or("Not signed in")?;
  hub.step_up(&home, &route, &action, body.unwrap_or(Value::Null)).await.map_err(|e| e.message())
}

/// His answer here to a Dock act on another device of his: the number that one shows, then this device's approval key
/// (feature "dock-answer"). In every build with such a key, also one without docked chats of its own. Refuses with
/// { code, detail }: hub-403 is the wrong number, hub-404 and hub-410 that the request is over.
#[tauri::command]
async fn dock_answer(home: Home, id: String, digits: String) -> Result<(), Value> {
  let no = |code: &str, detail: String| serde_json::json!({ "code": code, "detail": detail });
  let hub = home.hub().ok_or_else(|| no("hub-away", String::new()))?;
  match hub.dock_answer(&home, &id, &digits).await {
    Ok(_) => Ok(()),
    Err(hub::HubError::Answered(status, words)) => Err(no(&format!("hub-{status}"), words)),
    Err(hub::HubError::Unreachable(words)) => Err(no("hub-away", words)),
    Err(error) => Err(no("not-confirmed", error.message())),
  }
}

/// A hub socket for the page (feature "hub-socket", sockets.rs): its id; frames come on `channel`.
#[tauri::command]
async fn hub_socket_open(home: Home, path: String, query: String, channel: Channel<tauri::ipc::InvokeResponseBody>) -> Result<u64, String> {
  let hub = home.hub().ok_or("Not signed in")?;
  home.sockets.open(hub, path, query, channel).await
}

/// One frame to a hub socket: raw bytes (the socket's id in the header "socket-id") or {id, text}.
#[tauri::command]
async fn hub_socket_send(home: Home, request: tauri::ipc::Request<'_>) -> Result<(), String> {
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
  home.sockets.send(id, message).await
}

/// A piece (raw bytes, up to 1 MB) of a file the page sends to the hub itself, put aside in case he leaves the app before it
/// is there (feature "away-files"). Headers: "x-upload", the hub's id of it; "x-at", the piece's place; "x-from", the place
/// of the first piece; "x-size", the whole file's size.
#[tauri::command]
async fn away_keep(home: Home, request: tauri::ipc::Request<'_>) -> Result<(), String> {
  let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("no bytes".into()) };
  let said = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).ok_or(format!("no {name}"));
  let number = |name: &str| said(name)?.parse::<u64>().map_err(|_| format!("no {name}"));
  away::keep(&home, said("x-upload")?, number("x-from")?, number("x-at")?, number("x-size")?, bytes)
}

/// Answers once iOS sends nothing of it any more; an error: it may still.
#[tauri::command]
async fn away_let_go(home: Home, upload: String) -> Result<(), String> {
  // The page says this of a message's files as he takes it back. A photo of the library whose try has failed meanwhile has
  // nobody else to tell the hub; one still on its way here the page ends by its token.
  #[cfg(target_os = "ios")]
  if let Some(key) = away::at_rest(&home, &upload) {
    home.taken_back.add(&upload, &key);
    taken_back::say_soon(&home);
  }
  away::let_go(&home, &upload).await
}

/// A piece (raw bytes, up to 1 MB) of all he sent that the hub has not heard of, as the one body the hub takes at
/// /client/left-behind (feature "away-left"): the app sends it once he has left, or iOS does. Headers: "x-version", larger
/// for each new one (an older one is refused); "x-at", the piece's place; "x-size", all of it, or 0 when nothing is left.
/// "x-keep" in place of the bytes (feature "left-keep"): `<version> <place> <size>`, where they lie in the one that is here.
#[tauri::command]
async fn away_left(home: Home, request: tauri::ipc::Request<'_>) -> Result<(), String> {
  let number = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()?.parse::<u64>().ok()).ok_or(format!("no {name}"));
  let (version, size) = (number("x-version")?, number("x-size")?);
  let had = match request.headers().get("x-keep") {
    Some(keep) => match keep.to_str().unwrap_or_default().split(' ').map(str::parse).collect::<Result<Vec<u64>, _>>().as_deref() {
      Ok(&[of, from, long]) => Some(away::had(&home, of, from, long)?),
      _ => return Err("no x-keep".into()),
    },
    None => None,
  };
  let bytes = match (&had, request.body()) {
    (Some(had), _) => had.as_slice(),
    (_, tauri::ipc::InvokeBody::Raw(bytes)) => bytes.as_slice(),
    _ if size == 0 => &[],
    _ => return Err("no bytes".into()),
  };
  away::left(&home, version, if size == 0 { 0 } else { number("x-at")? }, size, bytes).await
}

#[tauri::command]
async fn hub_socket_close(home: Home, id: u64) -> Result<(), String> {
  home.sockets.close(id).await;
  Ok(())
}

#[tauri::command]
async fn confirm_secret(home: Home, name: String, action: String, body: Option<Value>) -> Result<Value, String> {
  let hub = home.hub().ok_or("Not signed in")?;
  hub.confirm_secret(&home, &name, &action, body.unwrap_or(Value::Null)).await.map_err(|e| e.message())
}

#[tauri::command]
async fn events_subscribe(home: Home, channel: Channel<Value>, pieces: Option<bool>) -> Result<(), String> {
  home.events.subscribe(channel, pieces.unwrap_or(false)).await;
  Ok(())
}

#[tauri::command]
async fn voice_open(home: Home, query: String, channel: Channel<tauri::ipc::InvokeResponseBody>, leave_other: Option<bool>) -> Result<(), String> {
  // Two pages that join at once are one after the other.
  static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
  let _one = ONE.lock().await;
  let hub = home.hub().ok_or("Not signed in")?;
  hubs::one_call(&home, leave_other == Some(true)).await?;
  let over = home.clone();
  home.voice.open(hub, query, channel, move || hubs::call_changed(&over)).await;
  hubs::call_changed(&home);
  Ok(())
}

// One frame to the hub: raw bytes are audio, {"text": ...} is one of the page's JSON ops.
#[tauri::command]
async fn voice_send(home: Home, request: tauri::ipc::Request<'_>) -> Result<(), String> {
  use tokio_tungstenite::tungstenite::Message;
  let message = match request.body() {
    tauri::ipc::InvokeBody::Raw(bytes) => Message::Binary(bytes.clone().into()),
    tauri::ipc::InvokeBody::Json(value) => Message::Text(value.get("text").and_then(Value::as_str).ok_or("no text")?.to_string().into()),
  };
  home.voice.send(message).await
}

// Copy Image where the webview's own clipboard refuses images: the attachment comes from the hub,
// is decoded here and goes on the system clipboard as an image.
#[cfg(desktop)]
#[tauri::command]
async fn copy_image(home: Home, path: String) -> Result<(), String> {
  use tauri_plugin_clipboard_manager::ClipboardExt;
  if !path.starts_with("/attachments/") {
    return Err("Only attachments can be copied".into());
  }
  let hub = home.hub().ok_or("Not signed in")?;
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
  home.app.clipboard().write_image(&tauri::image::Image::new_owned(rgba.into_raw(), width, height)).map_err(|e| e.to_string())
}

#[cfg(not(desktop))]
#[tauri::command]
async fn copy_image(_path: String) -> Result<(), String> {
  Err("Copy Image is not available here".into())
}

// A Workspace site's `url` on the hub, to the address the page frames: its proxy on this device (sites.rs).
#[tauri::command]
async fn site_frame(home: Home, url: String) -> Result<String, String> {
  let hub = home.hub().ok_or("Not signed in")?;
  sites::frame(&home.label, hub, &url).await
}

// The page tells the app where the hub serves Workspace items (workspace_origin in the hub's state).
#[tauri::command]
fn workspace_origin(home: Home, origin: String) -> Result<(), String> {
  let hub = home.hub().ok_or("Not signed in")?;
  let port = workspace::port_of(&origin, &hub.config.name)?;
  *home.workspace.lock().map_err(|e| e.to_string())? = port;
  Ok(())
}

#[tauri::command]
async fn voice_close(home: Home) -> Result<(), String> {
  home.voice.close().await;
  hubs::call_changed(&home);
  Ok(())
}

#[tauri::command]
async fn events_unsubscribe(home: Home) -> Result<(), String> {
  home.events.unsubscribe().await;
  Ok(())
}

// The page's title bar buttons and the window's own menu (Windows), and dragging (both).
#[cfg(desktop)]
#[tauri::command]
fn window_control(home: Home, action: String) -> Result<(), String> {
  // A page that goes on behind another has no say in the window.
  let window = home.frame().filter(|_| home.is_front()).ok_or("no window")?;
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
    #[cfg(windows)]
    "menu" => {
      frame::system_menu(window);
      Ok(())
    }
    #[cfg(target_os = "linux")]
    "quit" => {
      home.app.exit(0);
      Ok(())
    }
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
fn window_title(home: Home, title: String) -> Result<(), String> {
  home.set_title(title.chars().take(200).collect());
  match home.frame().filter(|_| home.is_front()) {
    Some(window) => window.set_title(&home.title()).map_err(|e| e.to_string()),
    None => Ok(()),
  }
}

#[tauri::command]
fn window_maximized(home: Home) -> bool {
  home.frame().is_some_and(|w| w.is_maximized().unwrap_or(false))
}

#[tauri::command]
async fn set_focus(home: Home, mut focus: Value) -> Result<(), String> {
  // A page that goes on behind another believes it is seen.
  if !home.is_front() {
    focus["visible"] = Value::Bool(false);
  }
  #[cfg(target_os = "ios")]
  let chat = home.events.comes_into_view(&focus).await;
  #[cfg(target_os = "ios")]
  if let Some(chat) = &chat {
    stay::chat(&home, chat);
  }
  home.events.set_focus(&home, focus).await;
  #[cfg(target_os = "ios")]
  if let Some(chat) = chat {
    photos::alerts_read(&home, &chat).await;
  }
  Ok(())
}

#[tauri::command]
async fn set_alerts(home: Home, on: bool) -> Result<String, String> {
  let app = &home.app;
  use tauri_plugin_notification::{NotificationExt, PermissionState};
  if on && app.notification().permission_state().map_err(|e| e.to_string())? != PermissionState::Granted {
    if app.notification().request_permission().map_err(|e| e.to_string())? != PermissionState::Granted {
      let settings = if cfg!(windows) { "Windows Settings" } else if cfg!(target_os = "ios") { "Settings" } else { "System Settings" };
      return Ok(format!("Notifications for Vocorum are off in {settings}. Turn them on there first."));
    }
  }
  events::set_alerts(&home.dir, on).map_err(|_| "The choice could not be saved on this device.")?;
  #[cfg(target_os = "ios")]
  {
    let home = home.clone();
    tauri::async_runtime::spawn(async move { home.events.tell_address(&home).await });
  }
  Ok(if on { "Notifications are on for this device." } else { "Notifications are off for this device." }.into())
}

/// Whether this device shows the hub's alerts now: his choice, kept by the app (events.rs), and the
/// system's permission. Feature "alerts": the hub cannot know either, so the page asks here.
#[tauri::command]
async fn alerts_on(home: Home) -> Result<bool, String> {
  let app = &home.app;
  use tauri_plugin_notification::{NotificationExt, PermissionState};
  Ok(events::alerts(&home.dir) && app.notification().permission_state().map_err(|e| e.to_string())? == PermissionState::Granted)
}

/// Feature "alerts-over": this hub's alerts that stand on this device. None: the hub does not answer now, so what the page
/// knows may be older than one of them.
#[tauri::command]
async fn alerts_there(home: Home) -> Result<Option<Vec<Value>>, String> {
  Ok(home.events.there(&home).await)
}

/// The page says that these are over, by their ids: they go.
#[tauri::command]
async fn alerts_over(home: Home, ids: Vec<String>) -> Result<(), String> {
  home.events.over(&home, ids).await;
  Ok(())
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
  app.manage(UpdateMenu { check, #[cfg(debug_assertions)] menu: menu.clone() });
  tray_call::watch(app, &menu)?;
  Ok(menu)
}

#[cfg(desktop)]
struct UpdateMenu {
  // One row: it looks for an update, and once one waits it starts that.
  check: tauri::menu::MenuItem<tauri::Wry>,
  // For a test (e2e.rs).
  #[cfg(debug_assertions)]
  menu: tauri::menu::Menu<tauri::Wry>,
}

/// A row of the tray's menu was chosen (Open at login: `tray`).
#[cfg(desktop)]
fn tray_row(app: &AppHandle, row: &str) {
  match row {
    "open" => show_main(app),
    "check" if shell(app).update.lock().is_ok_and(|u| u.is_some()) => updates::install_in_background(app, true),
    "check" => open_update_check(app),
    "leave-call" => tray_call::leave(app),
    "quit" => app.exit(0),
    _ => {}
  }
}

#[cfg(desktop)]
pub fn set_update_item(app: &AppHandle, version: Option<&str>) {
  if let Some(menu) = app.try_state::<UpdateMenu>() {
    let _ = menu.check.set_text(version.map_or_else(|| "Check for Updates…".into(), |v| format!("Update now ({v})")));
  }
  // The page shows a waiting update in its title bar; it reads which from /app/info.
  for home in shell(app).all() {
    home.eval("window.dispatchEvent(new Event('vocorum-update'))");
  }
}

/// What the tray's icon asks for on Linux, by the names it is looked for. Without any of them that ends the whole app.
#[cfg(target_os = "linux")]
const TRAY_LIBRARIES: [&std::ffi::CStr; 4] = [c"libayatana-appindicator3.so.1", c"libappindicator3.so.1", c"libayatana-appindicator3.so", c"libappindicator3.so"];

#[cfg(target_os = "linux")]
fn loads(any: &[&std::ffi::CStr]) -> bool {
  // It stays loaded, as the icon needs it.
  any.iter().any(|name| !unsafe { libc::dlopen(name.as_ptr(), libc::RTLD_LAZY) }.is_null())
}

#[cfg(desktop)]
fn tray(app: &AppHandle) -> tauri::Result<()> {
  #[cfg(target_os = "linux")]
  if !loads(&TRAY_LIBRARIES) {
    return Err(std::io::Error::other("this computer has no library for it").into());
  }
  use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
  use tauri_plugin_autostart::ManagerExt;
  // The bare mark, never the chosen app icon; with a red dot while something waits (badge.rs).
  let (icon, template) = badge::tray_image(badge::Dot::None, true);
  TrayIconBuilder::with_id("tray")
    .icon(tauri::image::Image::from_bytes(icon)?)
    .icon_as_template(template)
    .tooltip(app_name(app))
    .menu(&tray_menu(app)?)
    .show_menu_on_left_click(cfg!(target_os = "macos"))
    .on_menu_event(move |app, event| match event.id().as_ref() {
      "autostart" => {
        let launcher = app.autolaunch();
        let on = !launcher.is_enabled().unwrap_or(false);
        let _ = if on { launcher.enable() } else { launcher.disable() };
      }
      row => tray_row(app, row),
    })
    .on_tray_icon_event(|tray, event| {
      if !cfg!(target_os = "macos") && matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
        show_main(tray.app_handle());
      }
    })
    .build(app)?;
  #[cfg(windows)]
  {
    badge::redraw(app);
    badge::watch(app);
  }
  Ok(())
}

#[cfg(desktop)]
fn open_update_check(app: &AppHandle) {
  shell(app).show_update_check.store(true, std::sync::atomic::Ordering::Release);
  show_main(app);
  shell(app).front().eval("window.dispatchEvent(new Event('vocorum-update-check'))");
}

#[tauri::command]
fn take_update_check(shell: tauri::State<'_, Shell>) -> bool {
  shell.show_update_check.swap(false, std::sync::atomic::Ordering::AcqRel)
}

#[tauri::command]
async fn check_app_update(app: AppHandle) -> Result<Value, String> {
  #[cfg(desktop)]
  return updates::report(&app).await;
  #[cfg(mobile)]
  { let _ = app; Err("Check for updates in the App Store.".into()) }
}

// "Update now" in the update dialog, or (`quiet`) the page installing by itself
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

// A snowflake: the decimal id of a channel, thread or message.
fn snowflake(id: &str) -> bool {
  (1..=20).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit()) && !id.starts_with('0') && id.parse::<u64>().is_ok()
}

/// A conversation a link opens, and the message in it.
#[derive(Debug, PartialEq)]
struct OpenLink {
  /// The first 16 characters of its hub's fingerprint; none in the links there were before.
  hub: Option<String>,
  channel: String,
  message: Option<String>,
}

/// `vocorum://open/c/<channel>[/<message>]` or a page, `vocorum://open/x/<name>`; with its hub `vocorum://open/h/<hub>/c/...`.
fn open_link(url: &Url) -> Option<OpenLink> {
  if url.scheme() != "vocorum" || url.host_str() != Some("open") || url.query().is_some() || url.fragment().is_some() {
    return None;
  }
  let parts = url.path().split('/').collect::<Vec<_>>();
  let (hub, chat) = match parts.as_slice() {
    ["", "h", hub, chat @ ..] if hub.len() == 16 && hub.bytes().all(|b| b.is_ascii_hexdigit()) => (Some(hub.to_ascii_lowercase()), chat),
    ["", chat @ ..] => (None, chat),
    _ => return None,
  };
  match chat {
    ["c", channel] if snowflake(channel) => Some(OpenLink { hub, channel: channel.to_string(), message: None }),
    ["x", page] if place::page(page) => Some(OpenLink { hub, channel: format!("x:{page}"), message: None }),
    ["c", channel, message] if snowflake(channel) && snowflake(message) => Some(OpenLink { hub, channel: channel.to_string(), message: Some(message.to_string()) }),
    _ => None,
  }
}

/// Takes the window to a conversation (#/c/<channel>[/<message>]) of `home`: a link, or a tapped alert on iOS.
/// At once when its page has said it is loaded; else the window opens on it, or its page goes there once
/// loaded (place.rs: an eval before the first document has loaded was lost on a cold start).
pub(crate) fn go_to(home: &Home, channel: String, message: Option<String>) {
  // The page there hears nothing any more: the window that comes after it opens on this.
  #[cfg(desktop)]
  if closing::comes_anew() {
    if let Ok(mut last) = shell(&home.app).last_alert.lock() {
      *last = Some((home.label.clone(), channel, message, std::time::Instant::now()));
    }
    return show_main(&home.app);
  }
  // One that has not answered may never do, and a new window comes then: it finds this here.
  #[cfg(desktop)]
  if closing::silent(&home.app) {
    if let Ok(mut last) = shell(&home.app).last_alert.lock() {
      *last = Some((home.label.clone(), channel.clone(), message.clone(), std::time::Instant::now()));
    }
  }
  if let Some(hash) = home.place.go(channel, message, home.window().is_some()) {
    go_hash(home, &hash);
  }
  // Another hub's alert of just now does not lead him away from what he pressed.
  if let Ok(mut last) = shell(&home.app).last_alert.lock() {
    if last.as_ref().is_some_and(|(page, ..)| *page != home.label) {
      *last = None;
    }
  }
  to_front(home);
}

/// The app, with `home`'s page in front.
fn to_front(home: &Home) {
  if !home.is_front() || (!home.is_own() && home.window().is_none()) {
    let _ = hubs::show(home);
  }
  show_main(&home.app);
}

/// His own hub's page asks him, whichever page he sees now.
fn ask_to_connect(home: &Home, link: connect::Link) {
  home.connect.put(link);
  // The page there is on its way out: the one that comes after it finds the link.
  #[cfg(desktop)]
  if closing::comes_anew() {
    return show_main(&home.app);
  }
  to_front(home);
  home.eval("window.dispatchEvent(new Event('vocorum-connect-link'))");
}

fn go_hash(home: &Home, hash: &str) {
  // In a look at what a guest sees (public/view.js) the chat would open as they see it: his own page takes it.
  home.eval(format!("((to) => {{ if (window.vocorumView) location.replace('/' + to); else location.hash = to }})({})", serde_json::to_string(hash).unwrap_or_default()));
}

/// What a further start of the app asks of this one.
#[cfg(desktop)]
#[derive(Clone, Debug, PartialEq)]
struct Again {
  links: Vec<Url>,
  window: bool,
}

#[cfg(desktop)]
impl Again {
  /// `told`: the deep-link plugin is up, and has the words before this. It follows a link that stands alone, not on a Mac.
  /// Followed here as well, a pairing link's code, good for one time, was spent twice.
  fn of(args: &[String], told: bool) -> Again {
    let told = told && cfg!(not(target_os = "macos")) && args.len() == 2;
    let links = if told { Vec::new() } else { args.iter().filter_map(|a| Url::parse(a).ok()).collect() };
    // The start with the computer asks for no window, also when the app is there already.
    Again { links, window: !args.iter().any(|a| a == HIDDEN) }
  }

  fn follow(self, app: &AppHandle) {
    take_link(app, self.links);
    if self.window {
      show_main(app);
    }
  }
}

/// Further starts that came before this one had all it takes to follow them: each waits for that.
#[cfg(desktop)]
struct Early(std::sync::Mutex<Option<Vec<Again>>>);
#[cfg(desktop)]
static EARLY: Early = Early(std::sync::Mutex::new(Some(Vec::new())));

#[cfg(desktop)]
impl Early {
  /// One that can be followed now; else it is kept.
  fn now(&self, again: Again) -> Option<Again> {
    match self.0.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
      Some(kept) => {
        kept.push(again);
        None
      }
      None => Some(again),
    }
  }

  /// This one is ready: what was kept, and nothing is from now on.
  fn ready(&self) -> Vec<Again> {
    self.0.lock().unwrap_or_else(|e| e.into_inner()).take().unwrap_or_default()
  }
}

/// The link of `--pair`, for an app that is not paired. Its code is good for one time: not where an update repeats the words.
fn pairs_with(words: &[String], paired: bool, taken: bool) -> Option<String> {
  let link = words.iter().position(|word| word == "--pair").and_then(|i| words.get(i + 1));
  link.filter(|_| !paired && !taken).cloned()
}

fn take_link(app: &AppHandle, urls: impl IntoIterator<Item = Url>) {
  let home = homes::own(app);
  for url in urls {
    if let Some(OpenLink { hub, channel, message }) = open_link(&url) {
      // One without a hub is from his own; one of a hub that is not here opens nothing but the app.
      match hub.map_or(Some(home.clone()), |hub| hubs::by_short(app, &hub)) {
        Some(home) => go_to(&home, channel, message),
        None => show_main(app),
      }
      continue;
    }
    if let Some(link) = connect::Link::of(&url) {
      ask_to_connect(&home, link);
      continue;
    }
    if url.scheme() == "vocorum" && url.host_str() == Some("pair") {
      show_main(app);
      // With no hub yet, the link pairs at once (the hand-off from a signed-in browser on this device)
      // and the page follows vocorum-pairing / vocorum-paired / vocorum-pair-failed (detail: the hub's
      // short name, or the error as "WORD: sentence"; one it was not there to hear waits, handed.rs);
      // with a hub, the page shows it and asks.
      if shell(app).all().iter().all(|h| h.hub().is_none()) {
        // The app pairs from it and never puts it in pendingLink, so the page cannot spend the same
        // single-use code a second time.
        if let Ok(link) = hub::parse_link(url.as_str()) {
          let home = home.clone();
          let short = link.name.split('.').next().unwrap_or(&link.name).to_string();
          home.event("vocorum-pairing", short.as_str());
          home.handed.begins(&short);
          tauri::async_runtime::spawn(async move {
            match pair_with(&home, link, Some(short)).await {
              Ok(paired) => {
                home.handed.over();
                home.event("vocorum-paired", paired.hub.as_str());
              }
              Err(error) => {
                home.handed.fails(&error);
                home.event("vocorum-pair-failed", error.as_str());
              }
            }
          });
          continue;
        }
      }
      // The page he sees asks him.
      let front = shell(app).front();
      if let Ok(mut pending) = front.pending_link.lock() {
        *pending = Some(url.to_string());
      }
      front.eval("window.dispatchEvent(new Event('vocorum-pair-link'))");
    }
  }
}

// VOCORUM_DATA_DIR keeps everything of one app run (pairing, web storage) in that
// folder, so the end-to-end tests never touch the person's own app.
pub(crate) fn data_dir() -> Option<std::path::PathBuf> {
  if cfg!(target_os = "ios") {
    return None; // Each Simulator has a disk of its own, and there his own page's store has no id (PhotosPlugin.swift, Ear).
  }
  std::env::var_os("VOCORUM_DATA_DIR").filter(|d| !d.is_empty()).map(std::path::PathBuf::from)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  #[cfg(windows)]
  if !runtime::there() {
    return;
  }
  // WebKit pauses a muted film itself as it leaves the view, by the road that can stop the whole page (web/src/linux-media.ts), and
  // the page can do nothing there. The page lets go of one out of view anyway. Read by the page's process, which has it from here.
  #[cfg(target_os = "linux")]
  std::env::set_var("WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS", "1");
  #[cfg(target_os = "ios")]
  vocorum_photos::away::start();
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
  let mut builder = full_rate::start(spelling::start(tauri::Builder::default()));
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
        let told = app.try_state::<tauri_plugin_deep_link::DeepLink<tauri::Wry>>().is_some();
        if let Some(again) = EARLY.now(Again::of(&args, told)) {
          let on = app.clone();
          let _ = app.run_on_main_thread(move || again.follow(&on));
        }
      }));
    }
    builder = builder
      .plugin(tauri_plugin_autostart::Builder::new().args([HIDDEN]).build())
      .plugin(tauri_plugin_updater::Builder::new().build())
      .plugin(tauri_plugin_clipboard_manager::init())
      .plugin(badge::plugin());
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
    // Loaded again by itself or by him: nothing else tells that the page before is gone.
    .on_page_load(|webview, load| {
      let begins = load.event() == tauri::webview::PageLoadEvent::Started;
      #[cfg(target_os = "macos")]
      if !begins && webview.try_state::<Shell>().is_some_and(|shell| shell.of(webview.label()).is_some()) {
        zoom::loaded(webview);
      }
      if let Some(home) = webview.try_state::<Shell>().filter(|_| begins).and_then(|shell| shell.of(webview.label())) {
        home.bundles.begins();
        tauri::async_runtime::spawn(async move { home.hang_up().await });
      }
    })
    .plugin(tauri_plugin_deep_link::init())
    .plugin(tauri_plugin_notification::init())
    .plugin(waits::plugin())
    // Without its click script: that script stops a link's click and calls a command this window
    // may not use, so nothing opened. Links leave through on_new_window instead.
    .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
    .register_asynchronous_uri_scheme_protocol(SCHEME, |ctx, request, responder| protocol::handle(ctx.app_handle(), ctx.webview_label(), request, responder))
    .register_asynchronous_uri_scheme_protocol(workspace::SCHEME, |ctx, request, responder| workspace::handle(ctx.app_handle(), ctx.webview_label(), request, responder))
    .invoke_handler(tauri::generate_handler![
      app_icons::app_icons,
      app_icons::set_app_icon,
      waits::set_badge,
      pair,
      link_failed,
      link_answered,
      pair_by_code,
      pair_advanced,
      photos::scan_qr,
      mic::mic_start,
      mic::mic_stop,
      mic::mic_cancel,
      mic::mic_have,
      mic::mic_forget,
      mic::mic_left,
      mic::mic_read,
      sign_in,
      sign_in::sign_in_page,
      sign_in::sign_in_next,
      sign_in::sign_in_stop,
      approve_request,
      confirm_secret,
      confirm_step_up,
      dock_answer,
      hub_socket_open,
      hub_socket_send,
      away_keep,
      away_let_go,
      away_left,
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
      hubs::hubs,
      hubs::hub_show,
      hubs::hub_add,
      hubs::hub_add_cancel,
      hubs::hub_known,
      hubs::hub_name,
      hubs::hub_stays,
      lock::lock_state,
      lock::lock_set,
      lock::lock_look,
      forget_hub,
      connect::connect_taken,
      events_subscribe,
      events_unsubscribe,
      voice_open,
      voice_send,
      voice_close,
      copy_image,
      #[cfg(desktop)] closing::page_sends,
      #[cfg(desktop)] closing::page_kept,
      films::open_video,
      exports::export_file,
      exports::export_cancel,
      #[cfg(desktop)] zoom::zoom,
      #[cfg(desktop)] screen::screen_locked,
      workspace_origin,
      site_frame,
      set_focus,
      set_alerts,
      alerts_on,
      alerts_there,
      alerts_over,
      window_control,
      window_maximized,
      window_title,
      take_update_check,
      check_app_update,
      install_app_update,
      auto_update,
      ui_pending,
      ui_apply,
      ui_caught,
      ui_loaded,
      photos::photos_status,
      photos::photos_request,
      photos::photos_manage,
      photos::photos_settings,
      photos::photos_recent,
      photos::photos_get,
      photos::photos_pick,
      photos::photos_upload,
      photos::photos_ready,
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
      let handle = app.handle().clone();
      #[cfg(target_os = "linux")]
      frame::ask_display();
      let shell = Shell::new(&handle, dir.clone());
      #[cfg(any(target_os = "macos", windows))]
      app.manage(lock::Lock::new(&dir, shell.resume.lock().is_ok_and(|r| r.as_ref().is_some_and(|r| !r.shut))));
      #[cfg(feature = "dock")]
      app.manage(dock::Docks::new(&dir));
      #[cfg(feature = "dock")]
      dock::watch(&handle);
      let home = shell.own();
      app.manage(shell);
      #[cfg(any(target_os = "macos", target_os = "ios"))]
      hangs::watch(&handle);
      #[cfg(desktop)]
      app.manage(screen::Screen::default());
      #[cfg(any(target_os = "macos", target_os = "linux"))]
      screen::watch(&handle);
      #[cfg(any(target_os = "macos", windows))]
      lock::watch(&handle);
      #[cfg(desktop)]
      films::watch(&handle);
      // A saved hub that cannot be used (damaged record) must not stop the app from
      // opening: it starts unpaired and shows the pairing screen. The record stays on disk.
      if let Some(config) = HubConfig::load(&dir) {
        let signed_out = config.signed_out;
        if let Err(error) = tauri::async_runtime::block_on(home.install(config)) {
          eprintln!("[vocorum] the saved hub could not be loaded: {error}");
        }
        // Logged out by an app from before Log Out revoked the device: it leaves now, in the background.
        if signed_out {
          let leaving = home.clone();
          tauri::async_runtime::spawn(async move {
            let _ = leaving.leave().await;
          });
        }
      }
      hubs::start(&handle);
      #[cfg(desktop)]
      let taken = homes::shell(&handle).resume.lock().is_ok_and(|resume| resume.as_ref().is_some_and(|r| r.repeats_link(&updates::words())));
      #[cfg(mobile)]
      let taken = false;
      {
        use tauri_plugin_deep_link::DeepLinkExt;
        let link_handle = handle.clone();
        app.deep_link().on_open_url(move |event| take_link(&link_handle, event.urls()));
        if let Some(urls) = app.deep_link().get_current().ok().flatten().filter(|_| !taken) {
          take_link(&handle, urls);
        }
        // Neither a test's own profile nor a preview speaks for the person's app.
        #[cfg(target_os = "linux")]
        if data_dir().is_none() && !PREVIEW {
          link_opener::settle(&handle);
        }
      }
      // `--pair <link>` from a terminal pairs without the card (scripted setups). Links
      // from browsers arrive as deep links instead and always wait for a click.
      let argv: Vec<String> = std::env::args().collect();
      // A preview can be started on one conversation (`--open <channel id>`), to compare it
      // with the real app on the same page. It travels the way an alert's conversation does.
      if PREVIEW {
        if let Some(channel) = argv.iter().position(|a| a == "--open").and_then(|i| argv.get(i + 1)).cloned() {
          if let Ok(mut last) = homes::shell(&handle).last_alert.lock() {
            *last = Some((home.label.clone(), channel, None, std::time::Instant::now()));
          }
        }
      }
      if let Some(link) = pairs_with(&argv, home.hub().is_some(), taken) {
        let home = home.clone();
        tauri::async_runtime::spawn(async move {
          let result = match hub::parse_link(&link) {
            Ok(link) => match hub::pair(&home.dir, &link, pairing::device_name(&home.app).await, None).await {
              Ok(config) => home.install(config).await,
              Err(error) => Err(error),
            },
            Err(error) => Err(error),
          };
          match result {
            Ok(()) => {
              eprintln!("[vocorum] paired");
              home.eval("location.reload()");
            }
            Err(error) => eprintln!("[vocorum] pairing failed: {error}"),
          }
        });
      }
      #[cfg(desktop)]
      {
        // Without a tray the app is still all there: its window, and the alerts.
        if let Err(error) = tray(&handle) {
          eprintln!("[vocorum] no tray: {error}");
        }
        #[cfg(target_os = "linux")]
        events::on_press(&handle);
        updates::start(handle.clone());
        #[cfg(any(target_os = "linux", windows))]
        closing::watch(&handle);
      }
      // On every platform: on a phone it is the only way a new interface arrives without a reinstall.
      bundles::start(home);
      #[cfg(target_os = "ios")]
      photos::memory_warnings(&handle);
      #[cfg(target_os = "ios")]
      photos::lock_covers(&handle);
      #[cfg(target_os = "ios")]
      photos::call_known(&handle);
      #[cfg(target_os = "ios")]
      away::watch(&handle);
      #[cfg(target_os = "ios")]
      night::watch(&handle);
      #[cfg(target_os = "ios")]
      photos::alert_taps(&handle);
      // After an update the app comes back as it was (see updates::Resume): the update
      // restarts it with the arguments of its first start, which may no longer hold.
      let hidden = std::env::args().any(|a| a == HIDDEN);
      #[cfg(desktop)]
      let hidden = match homes::shell(&handle).resume.lock() {
        // Back in the tray: the window the person opens later is an ordinary one.
        Ok(mut resume) if resume.as_ref().is_some_and(|r| !r.open) => resume.take().is_some(),
        Ok(resume) if resume.is_some() => false,
        _ => hidden,
      };
      if !hidden {
        show_main(&handle);
      }
      #[cfg(desktop)]
      EARLY.ready().into_iter().for_each(|again| again.follow(&handle));
      #[cfg(any(all(target_os = "ios", target_abi = "sim"), debug_assertions))]
      e2e::start(&handle);
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building Vocorum")
    .run(|app, event| match event {
      // iOS took the window of an app it keeps in the background. Opened again, that app would have none to show,
      // so it ends here and the next opening is a start of its own.
      #[cfg(target_os = "ios")]
      RunEvent::WindowEvent { label, event: WindowEvent::Destroyed, .. } if label == MAIN => std::process::exit(0),
      #[cfg(desktop)]
      RunEvent::WindowEvent { label, event: WindowEvent::CloseRequested { api, .. }, .. } if label == MAIN => {
        if let Some(window) = app.get_webview_window(MAIN) {
          frame::note(&window);
        }
        closing::asked(app, &api);
      }
      #[cfg(not(target_os = "ios"))]
      // Closing the window frees it entirely; the tray and the alert socket stay.
      RunEvent::WindowEvent { label, event: WindowEvent::Destroyed, .. } if label == MAIN => {
        #[cfg(any(target_os = "macos", windows))]
        lock::ended(app);
        let homes = shell(app).all();
        for home in &homes {
          home.place.unloaded();
          waits::heard(home, waits::Said::PageGone);
          #[cfg(desktop)]
          closing::page_gone(home);
        }
        // Before the update below, which keeps for its restart whether he is away.
        #[cfg(any(target_os = "macos", windows))]
        lock::leave(app);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
          for home in homes {
            home.hang_up().await;
            home.events.set_hidden(true).await;
            // His own page is the one that shows when he opens it again.
            if home.is_own() {
              home.events.set_away(false).await;
            }
          }
          #[cfg(desktop)]
          let _ = app.clone().run_on_main_thread(move || {
            if closing::gone() {
              show_main(&app);
            } else {
              // With "Update automatically" on, a waiting update installs now that nothing is open.
              updates::install_if_automatic(&app);
            }
          });
        });
      }
      // Another hub's page went.
      RunEvent::WindowEvent { label, event: WindowEvent::Destroyed, .. } => {
        if let Some(home) = shell(app).of(&label) {
          waits::heard(&home, waits::Said::PageGone);
          #[cfg(desktop)]
          closing::page_gone(&home);
        }
      }
      #[cfg(any(target_os = "macos", windows))]
      RunEvent::WindowEvent { label, event: WindowEvent::Focused(true), .. } if label == lock::COVER => lock::in_front(app),
      // He is back at the app: a page that was left after it kept losing its process gets another try.
      // The key store, if it gave no device key (a locked Mac), is asked again at once.
      RunEvent::WindowEvent { label, event: WindowEvent::Focused(true), .. } if shell(app).of(&label).is_some() => {
        Home::key_may_be_there(app);
        page::front(&shell(app).front())
      }
      #[cfg(windows)]
      RunEvent::WindowEvent { event: WindowEvent::ScaleFactorChanged { .. }, .. } => {
        app_icons::restore(app);
        badge::redraw(app);
      }
      #[cfg(mobile)]
      RunEvent::WindowEvent { label, event: WindowEvent::Resumed, .. } if label == MAIN => {
        sign_in::back();
        page::front(&shell(app).front())
      }
      RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
      #[cfg(desktop)]
      RunEvent::ExitRequested { code: Some(code), api, .. } => closing::ends(app, code, &api),
      #[cfg(any(target_os = "macos", windows))]
      RunEvent::Exit => closing::at_once(app),
      #[cfg(target_os = "macos")]
      RunEvent::Reopen { .. } => show_main(app),
      _ => {}
    });
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  #[cfg(desktop)]
  fn a_further_start_is_followed_once_also_when_it_comes_too_early() {
    let args = |words: &[&str]| words.iter().map(|w| w.to_string()).collect::<Vec<_>>();
    let link = args(&["vocorum-app", "vocorum://open/c/1234567890"]);
    #[cfg(not(target_os = "macos"))]
    assert_eq!(Again::of(&link, true), Again { links: vec![], window: true });
    // The plugin leaves a link among other words alone.
    let typed = args(&["vocorum-app", "--pair", &link[1]]);
    assert_eq!(Again::of(&typed, true), Again { links: vec![Url::parse(&link[1]).unwrap()], window: true });
    assert_eq!(Again::of(&link, false), Again { links: vec![Url::parse(&link[1]).unwrap()], window: true });
    assert_eq!(Again::of(&args(&["vocorum-app", HIDDEN]), true), Again { links: vec![], window: false });
    let (early, plain) = (Early(std::sync::Mutex::new(Some(Vec::new()))), Again::of(&args(&["vocorum-app"]), true));
    assert_eq!(early.now(plain.clone()), None);
    assert_eq!(early.ready(), [plain.clone()]);
    assert_eq!(early.now(plain.clone()), Some(plain));
    assert!(early.ready().is_empty());
  }

  // Such a name ends the app where the icon asks for it (libappindicator-sys).
  #[cfg(target_os = "linux")]
  #[test]
  fn a_computer_without_the_trays_library_is_seen() {
    assert!(!loads(&[c"libvocorum-is-not-there.so.1"]));
    assert!(loads(&[c"libvocorum-is-not-there.so.1", c"libc.so.6"]));
  }

  // The page's place is answered without waiting on the hub. Nothing in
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
      ("page.rs", include_str!("page.rs"), "pub fn loaded(home: &Home)"),
      ("bundles.rs", include_str!("bundles.rs"), "pub fn loaded(home: &Home)"),
    ] {
      let b = body(src, head);
      let outside = b.split("spawn(async move").next().unwrap();
      assert!(!outside.contains(".await"), "{file}: {head} waits before it answers");
    }
  }

  #[test]
  fn open_links_take_snowflakes_and_pages_only() {
    let open = |s: &str| open_link(&Url::parse(s).unwrap()).map(|l| (l.hub, l.channel, l.message));
    let hub = "0123456789abcdef";
    assert_eq!(open("vocorum://open/c/123"), Some((None, "123".into(), None)));
    assert_eq!(open("vocorum://open/c/123/456"), Some((None, "123".into(), Some("456".into()))));
    assert_eq!(open("vocorum://open/h/0123456789ABCDEF/c/123/456"), Some((Some(hub.into()), "123".into(), Some("456".into()))));
    assert_eq!(open("vocorum://open/x/usage"), Some((None, "x:usage".into(), None)));
    for bad in [
      "vocorum://open/x/",
      "vocorum://open/x/usage/1",
      "vocorum://open/x/Usage",
      "vocorum://open/x/a%22b",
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
      "vocorum://open/h/0123456789abcdef",
      "vocorum://open/h/0123456789abcde/c/123",
      "vocorum://open/h/0123456789abcdeg/c/123",
      "vocorum://open/h/hub.home.arpa/c/123",
      "vocorum://open/h/0123456789abcdef/h/0123456789abcdef/c/123",
      "vocorum://pair/c/123",
      "https://open/c/123",
      "vocorum://open/c/123/');alert(1)//",
    ] {
      assert_eq!(open(bad), None, "{bad}");
    }
  }

  #[test]
  fn an_app_is_paired_from_its_words_once_and_not_after_an_update() {
    let words = |all: &[&str]| all.iter().map(|word| word.to_string()).collect::<Vec<_>>();
    let start = words(&["vocorum-app", "--hidden", "--pair", "vocorum://pair?c=ABC123"]);
    assert_eq!(pairs_with(&start, false, false).as_deref(), Some("vocorum://pair?c=ABC123"));
    // He logged out, or was removed, while the update was on its way.
    assert_eq!(pairs_with(&start, false, true), None);
    assert_eq!(pairs_with(&start, true, false), None);
    assert_eq!(pairs_with(&words(&["vocorum-app", "--pair"]), false, false), None);
  }

  #[test]
  fn only_the_app_origin_is_its_own() {
    assert!(own_origin(&app_url().join("/channels/1").unwrap()));
    for other in ["https://hub.localhost.example/", "hub://elsewhere/", "http://localhost/", "https://example.com/", "file:///etc/passwd"] {
      assert!(!own_origin(&Url::parse(other).unwrap()), "{other}");
    }
  }

  #[test]
  fn a_file_that_was_not_saved_says_what_stood_in_the_way() {
    use std::io::{Error, ErrorKind};
    assert_eq!(not_saved(&Error::other("the line broke")), "hub");
    assert_eq!(not_saved(&ErrorKind::StorageFull.into()), "full");
    assert_eq!(not_saved(&ErrorKind::PermissionDenied.into()), "folder");
    assert_eq!(not_saved(&ErrorKind::NotFound.into()), "folder");
  }

  #[test]
  fn a_taken_name_gets_a_number_before_its_ending() {
    let dir = std::env::temp_dir().join(format!("vocorum-names-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(free_name(&dir, "note.m4a"), dir.join("note.m4a"));
    for taken in ["note.m4a", "note (1).m4a", "note"] {
      std::fs::write(dir.join(taken), "").unwrap();
    }
    assert_eq!(free_name(&dir, "note.m4a"), dir.join("note (2).m4a"));
    assert_eq!(free_name(&dir, "note"), dir.join("note (1)"));
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn files_of_one_name_that_arrive_together_are_all_there() {
    let dir = std::env::temp_dir().join(format!("vocorum-together-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::thread::scope(|all| {
      for n in 0..8 {
        let dir = &dir;
        all.spawn(move || {
          let part = dir.join(format!("image.png.{n}.part"));
          std::fs::write(&part, n.to_string()).unwrap();
          take_name(&part, dir, "image.png").unwrap();
        });
      }
    });
    let mut there: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|f| std::fs::read_to_string(f.unwrap().path()).unwrap()).collect();
    there.sort();
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(there, ["0", "1", "2", "3", "4", "5", "6", "7"]);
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
