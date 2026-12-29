// The page's only origin (hub://localhost, or https://hub.localhost on Windows).
// The UI comes from the files built into the app; /client/* and /attachments/*
// are passed to the hub from Rust, so the page keeps its relative URLs and
// never holds a credential. Nothing else is reachable.

use std::borrow::Cow;
use std::sync::Arc;
use std::time::Duration;

use tauri::http::{header, HeaderMap, HeaderValue, Request, Response, StatusCode};
use tauri::{AppHandle, UriSchemeResponder};

use crate::hub::{Hub, HubError, APP_SAYS, NO_CONNECTION};
use crate::homes::{shell, Home};
use crate::line::{Carried, Heard};
use crate::why::WHY;

/// The page's policy. One source: tauri.conf.json, which Tauri sends with the page built into the app;
/// this file sends the same with a page from a UI bundle. (They were two texts before, and the
/// second had fallen behind: a page from a bundle could not frame a Workspace site, the first could.)
pub fn csp() -> &'static str {
  static POLICY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
  POLICY.get_or_init(|| {
    let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json is JSON");
    config["app"]["security"]["csp"].as_str().expect("tauri.conf.json has app.security.csp").to_string()
  })
}

// Vocorum Live only (VOCORUM_LIVE_URL at build time): the page's files come from a dev server
// on this PC, so a UI edit shows within seconds. No other build has this path to outside code.
pub(crate) const LIVE_URL: Option<&str> = option_env!("VOCORUM_LIVE_URL");

// Request headers the hub may see; everything else (cookies included) is dropped.
const FORWARD: [&str; 9] = ["content-type", "range", "if-none-match", "if-modified-since", "accept", "accept-language", "x-filename", "x-upload-key", "x-size"];
// And every one with these beginnings: what the page and the hub say to each other. A new one passes an older app too.
// The page can write them, so none may ever say who he is or what he may do.
const FORWARD_FAMILIES: [&str; 2] = ["x-vocorum-", "x-queue-"];
// Never from the page: what the app says of itself (events.rs).
const OWN: &str = "x-vocorum-app";
// Response headers the page may see; Set-Cookie never reaches it.
const RETURN: [&str; 12] = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "cache-control",
  "etag",
  "last-modified",
  "content-disposition",
  "content-security-policy",
  "x-content-type-options",
  "retry-after",
  // What time it is there: a device with a wrong clock counts from it (hub-clock.ts).
  "date",
];

// Open-ended media ranges ("bytes=N-") are capped so a long video is never held
// in memory whole; players ask for the next piece themselves.
const RANGE_CAP: u64 = 4 * 1024 * 1024;

fn passes(name: &str) -> bool {
  name != OWN && (FORWARD.contains(&name) || FORWARD_FAMILIES.iter().any(|family| name.starts_with(family)))
}

fn reply(status: StatusCode, content_type: &str, body: impl Into<Cow<'static, [u8]>>) -> Response<Cow<'static, [u8]>> {
  Response::builder()
    .status(status)
    .header(header::CONTENT_TYPE, content_type)
    .header(header::CACHE_CONTROL, "no-store")
    .header("x-content-type-options", "nosniff")
    .body(body.into())
    .unwrap()
}

fn json_error(status: StatusCode, message: &str) -> Response<Cow<'static, [u8]>> {
  reply(status, "application/json", serde_json::json!({ "error": message }).to_string().into_bytes())
}

/// Marks an answer the app gives by itself because it did not reach the hub: a hub can answer 502 too, of a machine or a
/// site behind it, and that one was asked and has answered.
pub fn not_the_hubs(answer: &mut Response<Cow<'static, [u8]>>) {
  answer.headers_mut().insert(APP_SAYS, HeaderValue::from_static(NO_CONNECTION));
}

fn page_origin() -> String {
  crate::app_url().as_str().trim_end_matches('/').into()
}

/// The app looks at the origin a request names, except in Chromium's web views, which do it themselves.
pub const LOOKS: bool = cfg!(not(any(windows, target_os = "android")));

/// Whether the request names another origin than the app's page. One that names none is the page's own: its pictures, its
/// media, what it reads from here. The page has no beacon and no form that posts by itself: with its referrer policy
/// (`no-referrer`) those would name `null`, and get nothing.
pub fn from_elsewhere(request: &Request<Vec<u8>>, ours: &str) -> bool {
  request.headers().get(header::ORIGIN).is_some_and(|origin| origin != ours)
}

/// Whether a POST comes without what the app's page always gives with one: a header of its own (api.ts), which no page of
/// another origin can give without leave, and it never gets that. WebKit names no origin with such a request, not the page's
/// either. Three things of the page have no header of its own: signing in and out and a look at what a guest sees
/// (view.js) are JSON, the end of an upload is empty and knows the upload. Whole addresses, not how they begin: the hub's
/// address is read anew from them.
fn bare(request: &Request<Vec<u8>>, ours: &str) -> bool {
  let (headers, path) = (request.headers(), request.uri().path());
  if request.method() != "POST" || headers.get(header::ORIGIN).is_some_and(|origin| origin == ours) {
    return false;
  }
  if headers.keys().any(|name| name == "x-filename" || name.as_str().starts_with("x-vocorum-")) {
    return false;
  }
  let one = |start: &str, end: &str| {
    path.strip_prefix(start).and_then(|rest| rest.strip_suffix(end)).is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
  };
  let json = headers.get(header::CONTENT_TYPE).is_some_and(|kind| kind.as_bytes().starts_with(b"application/json"));
  let signs = matches!(path.strip_prefix("/client/auth/"), Some("local" | "register/options" | "register/verify" | "login/options" | "login/verify" | "logout"));
  // The last: a test's (e2e.rs).
  !(json && (signs || one("/client/people/", "/view")) || one("/app/upload/", "/done") || path.starts_with("/app/e2e/"))
}

/// A page of another origin (a Workspace site in its frame) gets nothing here.
/// `page`: the web view that asks. What it gets is its own hub's; a window of no hub gets the lock's page and nothing else.
pub fn handle(app: &AppHandle, page: &str, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
  let ours = page_origin();
  if LOOKS && from_elsewhere(&request, &ours) || bare(&request, &ours) {
    return responder.respond(reply(StatusCode::FORBIDDEN, "text/plain", &b"Not for this page"[..]));
  }
  let path = request.uri().path().to_string();
  if path == "/app/lock" {
    return responder.respond(reply(StatusCode::OK, "text/html; charset=utf-8", crate::lock::page(app).into_bytes()));
  }
  let Some(home) = shell(app).of(page) else { return responder.respond(reply(StatusCode::NOT_FOUND, "text/plain", &b"Not found"[..])) };
  // What he sends goes on when he puts the phone away in the middle of it, whatever it is.
  let busy = writes(request.method()).then(crate::away::busy);
  if path.starts_with("/client/") || path.starts_with("/attachments/") {
    tauri::async_runtime::spawn(async move {
      responder.respond(asked(&home, request).await);
      drop(busy);
    });
    return;
  }
  if path == "/app/info" {
    return responder.respond(info(&home));
  }
  // The Simulator test's result, where the test reads it (see lib.rs).
  #[cfg(all(target_os = "ios", target_abi = "sim"))]
  if path == "/app/e2e/report" {
    let written = std::fs::write(std::env::temp_dir().join("e2e-report.json"), request.body()).is_ok();
    return responder.respond(reply(if written { StatusCode::NO_CONTENT } else { StatusCode::INSUFFICIENT_STORAGE }, "text/plain", Vec::new()));
  }
  #[cfg(any(all(target_os = "ios", target_abi = "sim"), debug_assertions))]
  if let Some(n) = path.strip_prefix("/app/e2e/answer/") {
    crate::e2e::answer(n, request.body());
    return responder.respond(reply(StatusCode::NO_CONTENT, "text/plain", Vec::new()));
  }
  if path.starts_with("/app/photos/thumb/") {
    tauri::async_runtime::spawn(async move { responder.respond(crate::photos::thumbnail(&home.app, request).await) });
    return;
  }
  if path.starts_with("/app/photos/video/") {
    tauri::async_runtime::spawn(async move { responder.respond(crate::photos::video(&home.app, request).await) });
    return;
  }
  if path == "/app/upload" || path.starts_with("/app/upload/") {
    tauri::async_runtime::spawn(async move {
      responder.respond(crate::uploads::handle(&home, request).await);
      drop(busy);
    });
    return;
  }
  if let Some(base) = LIVE_URL.filter(|_| path != "/sw.js" && path != "/manifest.webmanifest") {
    tauri::async_runtime::spawn(async move { responder.respond(document(&home, live(base, request).await)) });
    return;
  }
  responder.respond(document(&home, asset(&home, &path)));
}

/// What the page is loaded from, wherever it came from: each document of it passes here.
fn document(home: &Home, answer: Response<Cow<'static, [u8]>>) -> Response<Cow<'static, [u8]>> {
  #[cfg(target_os = "macos")]
  let answer = crate::zoom::told(&home.app, answer);
  let _ = home;
  answer
}

// Live shows what it runs (tree, branch, commit, "+" for uncommitted edits) in the title bar, from
// the dev server's /__live.json, checked again every few seconds.
const LIVE_BADGE: &str = r#"<script>(() => {
  let text = 'Live'
  const paint = () => {
    const bar = document.querySelector('.titlebar'); if (!bar) return
    let badge = bar.querySelector('.live-badge')
    if (!badge) {
      badge = document.createElement('span'); badge.className = 'live-badge'
      badge.style.cssText = 'margin-left:auto;margin-right:8px;padding:1px 8px;border-radius:4px;font:600 11px/18px system-ui,sans-serif;color:#1a1200;background:#ffb020;white-space:nowrap;pointer-events:none'
      bar.insertBefore(badge, bar.querySelector('.titlebar-controls'))
    }
    if (badge.textContent !== text) badge.textContent = text
  }
  const load = () => fetch('/__live.json', { cache: 'no-store' }).then((r) => r.json()).then((i) => {
    text = `Live · ${i.tree.split('/').pop()} · ${i.branch} · ${i.commit.slice(0, 8)}${i.dirty ? '+' : ''}`; paint()
  }).catch(() => {})
  new MutationObserver(paint).observe(document.documentElement, { childList: true, subtree: true })
  load(); setInterval(load, 5000)
})()</script>"#;

// The dev server's page needs its inline hot-reload preamble and its socket on this PC.
fn live_csp() -> String {
  csp().replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
    .replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:* ws://localhost:*")
}

async fn live(base: &str, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
  static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
  let client = CLIENT.get_or_init(|| reqwest::Client::builder().no_proxy().build().expect("http client"));
  let path_and_query = request.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/");
  let response = match client.get(format!("{base}{path_and_query}")).send().await {
    Ok(response) => response,
    Err(error) => {
      // A page load gets a plain page that tries again every five seconds (no script, so no
      // loop of errors); a module or file request just fails.
      let path = request.uri().path();
      if path == "/" || path.ends_with(".html") {
        let page = format!("<!doctype html><meta charset=utf-8><meta http-equiv=refresh content=5><title>Vocorum Live</title><body style=\"font:15px system-ui,sans-serif;background:#1e1f22;color:#dbdee1;display:grid;place-items:center;height:100vh;margin:0\"><div style=\"text-align:center;max-width:32em\"><h2 style=\"color:#ffb020\">Live server not reachable</h2><p>Connect your IDE to the computer that runs the Live server, so it forwards port 5199 to this one. This window tries again every five seconds.</p><p style=\"color:#80848e;font-size:12px\">{base}: {error}</p></div>");
        return reply(StatusCode::SERVICE_UNAVAILABLE, "text/html", page.into_bytes());
      }
      return reply(StatusCode::BAD_GATEWAY, "text/plain", format!("Vocorum Live: the dev server at {base} is not answering ({error}).").into_bytes());
    }
  };
  let status = StatusCode::from_u16(response.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
  let content_type = response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream").to_string();
  let mut body = response.bytes().await.map(|b| b.to_vec()).unwrap_or_default();
  if content_type.starts_with("text/html") {
    if let Some(at) = String::from_utf8_lossy(&body).find("</head>") {
      body.splice(at..at, LIVE_BADGE.bytes());
    }
  }
  let mut builder = Response::builder()
    .status(status)
    .header(header::CONTENT_TYPE, content_type.as_str())
    .header(header::CACHE_CONTROL, "no-store")
    .header("x-content-type-options", "nosniff");
  if content_type.starts_with("text/html") {
    builder = builder.header("content-security-policy", live_csp());
  }
  builder.body(Cow::Owned(body)).unwrap()
}

fn asset(home: &Home, path: &str) -> Response<Cow<'static, [u8]>> {
  // The PWA's service worker and manifest mean nothing inside the app.
  if path == "/sw.js" || path == "/manifest.webmanifest" {
    return reply(StatusCode::NOT_FOUND, "text/plain", &b""[..]);
  }
  let html = path == "/" || path.ends_with(".html");
  if html && home.bundles.opens(&home.app.package_info().version.to_string()) {
    crate::bundles::check_now(home.clone());
  }
  match home.bundles.file(path) {
    Some(Some(bytes)) => {
      let mut response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime(if path == "/" { "index.html" } else { path }))
        .header("x-content-type-options", "nosniff")
        .header("referrer-policy", "no-referrer")
        .header(header::CACHE_CONTROL, if html { "no-cache" } else { "no-store" });
      if html {
        response = response.header("content-security-policy", csp());
      }
      return response.body(Cow::Owned(bytes)).unwrap();
    }
    Some(None) => {
      if home.bundles.stuck() {
        let home = home.clone();
        tauri::async_runtime::spawn(async move { home.eval("location.reload()") });
      }
      return reply(StatusCode::NOT_FOUND, "text/plain", &b"Not found"[..]);
    }
    None => {}
  }
  let Some(asset) = home.app.asset_resolver().get(path.to_string()) else {
    return reply(StatusCode::NOT_FOUND, "text/plain", &b"Not found"[..]);
  };
  let html = asset.mime_type.starts_with("text/html");
  let mut response = Response::builder()
    .status(StatusCode::OK)
    .header(header::CONTENT_TYPE, asset.mime_type.as_str())
    .header("x-content-type-options", "nosniff")
    .header("referrer-policy", "no-referrer")
    .header(header::CACHE_CONTROL, if html { "no-cache" } else { "max-age=31536000, immutable" });
  if html {
    response = response.header("content-security-policy", asset.csp_header.as_deref().unwrap_or(csp()));
  }
  response.body(Cow::Owned(asset.bytes)).unwrap()
}

// Content types for a bundle's files (the built-in ones come with theirs).
fn mime(path: &str) -> &'static str {
  match path.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).as_deref() {
    Some("html") => "text/html",
    Some("js" | "mjs") => "text/javascript",
    Some("css") => "text/css",
    Some("json" | "map") => "application/json",
    Some("webmanifest") => "application/manifest+json",
    Some("svg") => "image/svg+xml",
    Some("png") => "image/png",
    Some("jpg" | "jpeg") => "image/jpeg",
    Some("gif") => "image/gif",
    Some("webp") => "image/webp",
    Some("ico") => "image/x-icon",
    Some("woff2") => "font/woff2",
    Some("woff") => "font/woff",
    Some("wasm") => "application/wasm",
    Some("mp3") => "audio/mpeg",
    Some("ogg") => "audio/ogg",
    Some("txt") => "text/plain",
    _ => "application/octet-stream",
  }
}

// What this shell can do that an older one could not, for a page that may be newer or older than it
// (/app/info "features"; the page asks with appCan, web/src/native.ts). One list: what every system's
// app does, then what only some do. There were two whole lists, one for the iPhone and iPad and one for
// every other system, each repeating the shared words by hand, and a word added to one was not added to
// the other: the desktop app has had hub_fresh, confirm_step_up and the hub_socket commands since they
// were written, and never said so, so its page never used them.
//
// "upload-pieces": a file goes to the hub in pieces through /app/upload (uploads.rs).
// "resumed": window event "vocorum:resumed" { hiddenMs } when he comes back to the app (Resumed.swift, lib.rs).
// "workspace": Workspace items load in frames from the app's second scheme (workspace.rs, workspaceUrl in native.ts).
// "workspace-sites": the site_frame command turns a Workspace site's url into its proxy on this device to frame (sites.rs).
// "pair-code": pair_by_code finds the hub for a typed code; "pair-advanced": pair_advanced takes every part by hand (pairing.rs).
// "hub-fresh": hub_fresh renews the connections to the hub (after a network change or a return to the front); iOS also sends vocorum:network on a path change.
// "hub-socket": hub_socket_open/send/close bridge the hub's sockets on PATHS (sockets.rs).
// "alerts-over": alerts_there names the alerts that stand on this device and alerts_over takes away those the page says are over; window event "vocorum:alert" after each one shown (events.rs). Not on a Mac yet.
// "alerts": the alerts_on command says whether this device shows alerts (his choice, kept by the app, and the system's permission; lib.rs, events.rs).
// "connect-link": a link to connect with somebody waits in /app/info ("connectLink") until connect_taken; window event "vocorum-connect-link" when one came (connect.rs).
// "line-back": while the hub's events are not there, any answer of the hub to the page has the app try for them at once (events.rs).
// "ui-caught": ui_caught says whether a page on which nothing stands is itself at fault: the hub is there, and nothing is on its way (bundles.rs).
// "trial-in-front": a page that moves unseen (`ui_apply`) has its trial once he has it before him, and is not refused because the app was ended behind (bundles.rs).
// "sign-in-page": sign_in_page opens an AI maker's sign-in for one of his computers and hears the answer (sign_in.rs); only for his own hub's page.
const EVERYWHERE: &[&str] = &["upload-pieces", "resumed", "workspace", "workspace-sites", "pair-code", "pair-advanced", "hub-fresh", "hub-socket", "alerts", "line-back", "connect-link", "ui-caught", "trial-in-front", crate::sign_in::FEATURE];
// Where the app has an approval key to answer with (approval.rs: Touch ID, Face ID, Windows Hello; Linux has none).
// "step-up": confirm_step_up answers the hub's confirm routes (secrets, a machine's terminal) with the approval key.
// "app-lock": lock_state, lock_set and lock_look keep the app's own lock (lock.rs).
// "add-computer": confirm_step_up answers the one for a new computer too (/client/computers/confirm).
// "close-local-access": and the one that has every browser pair (/client/setup/local-access/confirm).
// "dock-answer": dock_answer gives the confirm another device of his asks for a docked chat (lib.rs).
const WITH_AN_APPROVAL_KEY: &[&str] = &["step-up", "app-lock", "dock-answer", "add-computer", "close-local-access"];
// The iPhone and iPad app.
// "photos": the attach sheet's library (src/photos.rs); "photos-pick": iOS's own picker; "photos-edit": GET /app/photos/thumb/<id>?edit=1&w=N gives a picture at up to 4096 px for the page's editor.
// "keyboard": the web view itself ends at the keyboard's top (photos/ios/Sources/Keyboard.swift).
// "keyboard-overlay": the page may opt in with <meta name="vocorum-keyboard" content="overlay"> (Keyboard.swift).
// "keyboard-moving": every keyboard move also writes data-kb-moving, when its top first moved on screen (Keyboard.swift).
// "status-tap": a tap on the status bar arrives as the window event "vocorum:status-tap" (StatusTap.swift).
// "haptics": the haptic and haptic_prepare commands play taps (Haptics.swift).
// "scan": scan_qr reads a QR code with the camera (photos.rs).
// "viewport": the app is the page's one source for its size and the keyboard (--app-width, --app-height, --kb-height, --kb-cover, data-kb, event vocorum:viewport; Keyboard.swift).
// "away-files": files go on while the app is away: `away_keep`, `away_let_go`, and "upload" in photos_upload's progress (away.rs).
// "away-left": what he sent and the hub has not heard of goes on too: `away_left` (lib.rs, away.rs).
// "left-keep": `away_left` takes a stretch of what is here in place of bytes (`x-keep`; lib.rs, away.rs).
// "photos-ready": photos_ready names the picked photos not sent yet, and each is prepared before Send (ready.rs).
// "photos-keep": photos_upload_cancel with `keep: true` may pause an upload anywhere and as often as the page likes; `keep: false`
// after it still has the hub let go of it (parts.rs). With `rest: true` beside `keep: true` nothing more of it goes up until the
// page begins it again; without, iOS goes on with what it has of it while he is away.
// "photos-size": photos_upload and photos_ready take `longest` and `quality`: a larger photo goes up as a smaller JPEG (forms.rs).
// "photos-video": GET/HEAD /app/photos/video/<id> gives a muted preview of a library video by byte ranges (photos.rs).
// "export-file": export_file gives an attachment of any size to the share sheet, from the disk (exports.rs).
// "native-moves": after each keyboard move and each touch on the web view, one window event vocorum:native-move with detail { kind: "keyboard" | "touch", ms, frames, late, longestMs, hz, held? }: the screen's frames as the app's main thread saw them, and what iOS says holds the rate down when it is far under the screen's best (Moves.swift).
const ON_IOS: &[&str] = &["photos", "keyboard", "status-tap", "haptics", "photos-pick", "keyboard-overlay", "keyboard-moving", "photos-edit", "scan", "viewport", "photos-video", "native-moves", "away-files", "away-left", "left-keep", "photos-ready", "photos-keep", "photos-size", "export-file"];
// The Mac, Windows and Linux apps.
// "copy-image": the copy_image command puts an attachment on the system clipboard as an image (lib.rs).
// "open-video": the open_video command opens an attached film in the computer's own player (films.rs).
// "saves": a file of the hub asked for in a new window goes to Downloads, and the window event vocorum:save says how it goes: detail { id, state: "saving" | "saved" | "failed", name }, with `folder` once saved, and `why` when it failed: "gone" (the hub does not give it), "hub" (not reached, or the line broke), "full" (no room), "folder" (Downloads cannot be written), or nothing where the web view does not say. A file the page made itself (a download of a `blob:`) is told the same way (lib.rs).
// "close-waits": page_sends says whether the page has a file on its way up; a window closed meanwhile goes on out of sight until it is there (closing.rs).
// "close-keeps": out of sight, the page says with page_kept that all it keeps is on the device; the app waits a moment for that before it lets go of it (closing.rs).
// "screen-lock": screen_locked says whether the computer's screen is locked or asleep, and the window event "vocorum-screen" that it changed (screen.rs).
const ON_DESKTOP: &[&str] = &["copy-image", "open-video", "saves", "close-waits", "close-keeps", "screen-lock"];

/// The feature words of the app built for `os` (std::env::consts::OS).
fn features_on(os: &str) -> Vec<&'static str> {
  let mut words = EVERYWHERE.to_vec();
  if os != "macos" {
    words.push("alerts-over");
  }
  if matches!(os, "macos" | "ios" | "windows") {
    words.extend(WITH_AN_APPROVAL_KEY);
  }
  words.extend(if os == "ios" { ON_IOS } else { ON_DESKTOP });
  // "workspace-films": a film or sound of a Workspace page plays from its own address, by parts (workspace.rs). WebKit on Linux
  // plays nothing from an address of the app's own.
  if os != "linux" {
    words.push("workspace-films");
  }
  // "dock": the docked chats are in this build (dock.rs: the dock_ commands).
  if cfg!(feature = "dock") {
    words.push("dock");
  }
  // "app-icon": app_icons and set_app_icon, where the app can change its icon (app_icons.rs): the Home
  // Screen on iOS, the Dock or taskbar while it runs on a computer; not under Wayland, where a window has
  // no icon of its own (only a running Linux app can tell, so only Linux asks).
  if os != "linux" || crate::app_icons::supported() {
    words.push(crate::app_icons::FEATURE);
  }
  // "mic": mic_start and its kin record a voice note in the app, off the page's thread (mic.rs, Mic.swift).
  if os == "ios" {
    words.push("mic");
  }
  words
}

/// The same for one page. The page of a further hub may not have a sign-in opened (sign_in.rs).
fn features_of(os: &str, own: bool) -> Vec<&'static str> {
  features_on(os).into_iter().filter(|word| own || *word != crate::sign_in::FEATURE).collect()
}

/// What the app is, for the hub's record of each device: "0.2.55; build 412; ios" (no build where
/// there is none; "0.2.57-preview; macos" from a preview), then which UI it would serve its page: "ui <12 hex>
/// built-in" or "ui <12 hex> bundle <seq>" (none from a build of working files). Sent when the event
/// socket opens (events.rs), page or no page: only the page's `loaded` report says one drew (bundles.rs).
pub fn app_label(home: &Home) -> String {
  let app = &home.app;
  // A preview (an A/B slot, Vocorum Live) says the version it was built beside, marked, so the hub
  // does not take it for a device that is behind.
  let version = format!("{}{}", app.package_info().version, if crate::PREVIEW { "-preview" } else { "" });
  let mut label = match build_number() {
    Some(build) => format!("{version}; build {build}; {}", std::env::consts::OS),
    None => format!("{version}; {}", std::env::consts::OS),
  };
  let short = |commit: &str| commit.chars().take(12).collect::<String>();
  let bundle = home.bundles.running().zip(home.bundles.running_commit());
  match (bundle, option_env!("VOCORUM_UI_COMMIT")) {
    (Some((seq, commit)), _) => label.push_str(&format!("; ui {} bundle {seq}", short(&commit))),
    (None, Some(commit)) => label.push_str(&format!("; ui {} built-in", short(commit))),
    (None, None) => {}
  }
  // The Update automatically switch, so the hub can tell an update held by the setting from a fault.
  #[cfg(desktop)]
  label.push_str(if crate::updates::automatic(app) { "; auto-update on" } else { "; auto-update off" });
  label
}

#[cfg(target_os = "ios")]
fn build_number() -> Option<String> {
  use objc2_foundation::{NSBundle, NSString};
  let value = NSBundle::mainBundle().objectForInfoDictionaryKey(&NSString::from_str("CFBundleVersion"))?;
  value.downcast::<NSString>().ok().map(|s| s.to_string())
}

#[cfg(not(target_os = "ios"))]
fn build_number() -> Option<String> {
  None
}

fn info(home: &Home) -> Response<Cow<'static, [u8]>> {
  let app = &home.app;
  let hub = home.hub();
  let pending = home.pending_link.lock().ok().and_then(|l| l.clone());
  #[cfg(desktop)]
  let update = crate::updates::waiting(app);
  #[cfg(desktop)]
  let publisher = hub.as_ref().and_then(|h| crate::app_list::Seen::at(&crate::homes::shell(app).dir, &h.config.ca_sha256));
  #[cfg(mobile)]
  let (update, publisher): (Option<String>, Option<String>) = (None, None);
  #[cfg_attr(not(target_os = "ios"), allow(unused_mut))]
  let mut body = serde_json::json!({
    "version": app.package_info().version.to_string(),
    "platform": std::env::consts::OS,
    // The iPhone app's build number (CFBundleVersion, e.g. "2612021546"): one version is built many
    // times a day, and Settings shows both so he can tell which he has.
    "build": build_number(),
    "paired": hub.is_some(),
    "signedOut": hub.as_ref().map(|h| h.config.signed_out).unwrap_or(false),
    "origin": hub.as_ref().map(|h| h.config.origin()),
    "device": hub.as_ref().map(|h| h.config.device_name.clone()),
    "pendingLink": pending,
    // A link to connect with somebody (connect.rs), until the page has taken it. Never in a log or a report.
    "connectLink": home.connect.link(),
    // The hub's short name while the app pairs from a handed-over link, else null (NativeLogin.tsx).
    "pairing": home.handed.hub(),
    "update": update,
    // When the publisher last signed his list of versions (app_list.rs); null where the hub has releases of its own.
    "publisher": publisher,
    "ui": { "running": home.bundles.running(), "ready": home.bundles.ready(), "builtin": crate::bundles::builtin_seq() },
    // What this shell can do that an older one could not, for a page that may be newer or older than it.
    "features": features_of(std::env::consts::OS, home.is_own()).into_iter().chain(crate::hubs::can().then_some("two-hubs")).collect::<Vec<_>>(),
    // Of more than one hub (hubs.rs); null in an app that holds one.
    "place": crate::hubs::info(home),
  });
  // What the phone is connected over just now, as vocorum:network says each change of it; absent where iOS has not said it yet.
  #[cfg(target_os = "ios")]
  match vocorum_photos::network::now() {
    Some(path) => body["network"] = path.into(),
    None => eprintln!("[vocorum] asked for the network before iOS has said it"),
  }
  reply(StatusCode::OK, "application/json", body.to_string().into_bytes())
}

/// An open end is given one: the web view takes an answer whole.
pub fn capped_range(value: &str) -> Option<String> {
  let spec = value.strip_prefix("bytes=")?;
  let (start, end) = spec.split_once('-')?;
  if !end.is_empty() || spec.contains(',') {
    return None;
  }
  let start: u64 = start.parse().ok()?;
  Some(format!("bytes={}-{}", start, start + RANGE_CAP - 1))
}

/// The part of an attachment a player asks for. A player says nothing of its own to the hub, so a request that does is none:
/// one that carries a pass (x-vocorum-view) must be answered by the hub, with the rights of that pass and not with the owner's.
fn playing<'a>(method: &reqwest::Method, path: &str, headers: &'a HeaderMap) -> Option<&'a str> {
  let plain = !headers.keys().any(|name| FORWARD_FAMILIES.iter().any(|family| name.as_str().starts_with(family)));
  (plain && method == reqwest::Method::GET && path.starts_with("/attachments/")).then(|| headers.get(header::RANGE)?.to_str().ok())?
}

/// The hub's answer, as far as the page may see it.
fn passed(status: StatusCode, headers: &HeaderMap) -> tauri::http::response::Builder {
  RETURN.iter().filter_map(|name| Some((*name, headers.get(*name)?))).fold(Response::builder().status(status), |out, (name, value)| out.header(name, value.as_bytes()))
}

/// A film that plays asks for its next part while the hub is not there (a tunnel, an update of the hub): one refusal, and
/// Apple's player never asks again, so the film stood for good. Its ask waits until the hub is back, for WAITS at most. Only
/// for what played until now: a first Play with no hub is refused at once, and the page says so. `bytes=0-0` is the page's
/// own look whether a file is there (media-export.tsx), and no player's.
async fn asked(home: &Home, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
  let path = request.uri().path_and_query().map(|p| p.as_str()).unwrap_or_default();
  let plays = playing(request.method(), request.uri().path(), request.headers()).is_some_and(|range| range != "bytes=0-0") && home.pieces.played(path);
  if !plays {
    return watched(home, request).await;
  }
  until_back(home, || watched(home, request.clone())).await
}

/// For what a player goes on with: the answer once the hub is there again, for as long as this device is on the same one.
pub async fn until_back<T, A: std::future::Future<Output = Response<T>>>(home: &Home, ask: impl Fn() -> A) -> Response<T> {
  let device = || home.hub().filter(|hub| !hub.config.signed_out).map(|hub| hub.config.device_id.clone());
  let was = device();
  until_there(WAITS, AGAIN, ask, || device() == was).await
}

const WAITS: Duration = Duration::from_secs(5 * 60);
const AGAIN: Duration = Duration::from_secs(1);

/// The first answer that is not "the hub is not there", or the last one after `waits`, or as soon as it is not `ours` to ask any more.
async fn until_there<T, A: std::future::Future<Output = Response<T>>>(waits: Duration, again: Duration, ask: impl Fn() -> A, ours: impl Fn() -> bool) -> Response<T> {
  let since = std::time::Instant::now();
  loop {
    let answer = ask().await;
    let away = matches!(answer.status(), StatusCode::BAD_GATEWAY | StatusCode::SERVICE_UNAVAILABLE | StatusCode::GATEWAY_TIMEOUT);
    if !away || since.elapsed() >= waits {
      return answer;
    }
    tokio::time::sleep(again).await;
    if !ours() {
      return answer;
    }
  }
}

/// How long an answer may stand still before it is asked for again over a line that is new since.
const STOOD: Duration = Duration::from_secs(5);

/// What may be asked twice (a read, a part of an upload), to its last byte. After a change of network the line is a new one, and
/// what still came over the old one may stand for minutes, or end as a picture that the page takes for lost: it is asked for
/// again over the new line. `newer`: the line that took this one's place, if one did. A line that is only slow stays, for as
/// long as it is the one in use.
pub async fn got<L, T, E, A: std::future::Future<Output = Result<T, E>>>(
  mut line: L, stood: Duration, newer: impl Fn(&L) -> Option<L>, cut: impl Fn(&E) -> bool, mut ask: impl FnMut(&L, Heard) -> A,
) -> Result<T, E> {
  loop {
    let heard = Heard::new();
    let answer = ask(&line, heard.clone());
    tokio::pin!(answer);
    line = loop {
      tokio::select! {
        done = &mut answer => match done {
          Err(error) if cut(&error) => match newer(&line) {
            Some(next) => break next,
            None => return Err(error),
          },
          done => return done,
        },
        _ = tokio::time::sleep(stood / 5) => if heard.silent() >= stood {
          if let Some(next) = newer(&line) {
            break next;
          }
        }
      }
    };
  }
}

pub fn writes(method: &reqwest::Method) -> bool {
  !matches!(*method, reqwest::Method::GET | reqwest::Method::HEAD)
}

/// Whether the hub may be asked this twice. Of an upload in parts it takes each byte once: a part only where the last one
/// ended, and else it says where that is. Begun or finished twice it is still one file.
pub fn twice(method: &reqwest::Method, path: &str) -> bool {
  method == reqwest::Method::GET || path.starts_with("/client/uploads/parts")
}

/// The hub's answer to what may be asked twice (`twice`), over `line` or one that took its place meanwhile. `begun`: the answer so far.
pub async fn over_lines(
  home: &Home, line: Arc<Hub>, mut begun: Option<Carried>, method: &reqwest::Method, path_and_query: &str, headers: &HeaderMap, body: &bytes::Bytes,
) -> Result<(StatusCode, HeaderMap, Vec<u8>), HubError> {
  // The same hub and the same sign-in over another line; what he asked on one account is never asked on the next.
  let newer = |old: &Arc<Hub>| home.hub().filter(|now| !Arc::ptr_eq(now, old) && !now.config.signed_out && now.config.origin() == old.config.origin() && now.config.device_id == old.config.device_id);
  got(line, STOOD, newer, |error| matches!(error, HubError::Unreachable(_)), |line, heard| {
    let (line, begun) = (line.clone(), begun.take());
    async move {
      let response = match begun {
        Some(response) => response,
        None => line.send(method.clone(), path_and_query, headers.clone(), body.clone()).await?,
      };
      heard.now();
      let (status, said) = (response.status(), response.headers().clone());
      Ok((status, said, response.whole(|| heard.now()).await.map_err(closed)?))
    }
  })
  .await
}

/// `length` bytes of a file of the hub, for the app itself (exports.rs): the hub's status, the size of the whole file and the
/// bytes. None: the hub was not reached.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
pub async fn part(home: &Home, line: Arc<Hub>, path: &str, from: u64, length: u64) -> Option<(StatusCode, Option<u64>, Vec<u8>)> {
  let range = HeaderValue::from_str(&format!("bytes={from}-{}", from + length - 1)).expect("digits");
  let (status, said, bytes) = over_lines(home, line, None, &reqwest::Method::GET, path, &HeaderMap::from_iter([(header::RANGE, range)]), &bytes::Bytes::new()).await.ok()?;
  Some((status, said.get(header::CONTENT_RANGE).and_then(crate::pieces::total), bytes))
}

fn closed(_: reqwest::Error) -> HubError {
  HubError::Unreachable("The hub closed the connection.".into())
}

/// While he waits for an answer, a line that died is noticed. Nobody waits for the page's own look.
async fn watched(home: &Home, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
  let Some(hub) = home.hub().filter(|_| !looks(&request)) else { return proxy(home, request).await };
  tokio::select! {
    answer = proxy(home, request) => answer,
    never = home.events.notice(&hub.line.heard) => match never {},
  }
}

/// The page's own look whether the hub is there.
fn looks<T>(request: &Request<T>) -> bool {
  request.method() == "HEAD" && request.uri().path() == "/client/auth/status"
}

async fn proxy(home: &Home, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
  let path = request.uri().path().to_string();
  let path_and_query = request.uri().path_and_query().map(|p| p.as_str().to_string()).unwrap_or(path.clone());
  let Some(hub) = home.hub() else {
    if path == "/client/auth/status" {
      return reply(StatusCode::OK, "application/json", &br#"{"signedIn":false,"device":null}"#[..]);
    }
    return json_error(StatusCode::UNAUTHORIZED, "Not signed in");
  };
  if hub.config.signed_out {
    if path == "/client/auth/status" {
      return reply(StatusCode::OK, "application/json", &br#"{"signedIn":false,"device":null}"#[..]);
    }
    return json_error(StatusCode::UNAUTHORIZED, "Not signed in");
  }
  if looks(&request) {
    return match hub.looked().await {
      Ok(status) => Response::builder().status(status).header(header::CACHE_CONTROL, "no-store").body(Cow::Borrowed(&b""[..])).unwrap(),
      Err(error) => unreached(home, error),
    };
  }
  // Log Out: this device leaves the hub (revoked there, its keys gone); it pairs again with a code.
  if path == "/client/auth/logout" {
    return match home.leave().await {
      Ok(()) => reply(StatusCode::OK, "application/json", &br#"{"ok":true}"#[..]),
      Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, &error),
    };
  }
  if path.starts_with("/client/auth/") && path != "/client/auth/status" {
    return json_error(StatusCode::NOT_FOUND, "Not found");
  }
  let Ok(method) = reqwest::Method::from_bytes(request.method().as_str().as_bytes()) else {
    return json_error(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed");
  };
  let mut headers = reqwest::header::HeaderMap::new();
  for name in request.headers().keys().map(|name| name.as_str()).filter(|name| passes(name)) {
    if let Some(value) = request.headers().get(name) {
      let value = if name == "range" && path.starts_with("/attachments/") {
        value.to_str().ok().and_then(capped_range).and_then(|v| HeaderValue::from_str(&v).ok()).unwrap_or_else(|| value.clone())
      } else {
        value.clone()
      };
      if let (Ok(n), Ok(v)) = (reqwest::header::HeaderName::from_bytes(name.as_bytes()), reqwest::header::HeaderValue::from_bytes(value.as_bytes())) {
        headers.insert(n, v);
      }
    }
  }
  // A film or sound as it plays (pieces.rs).
  if let Some(range) = playing(&method, &path, &headers) {
    let (of, address) = (home.clone(), path_and_query.clone());
    let ask = move |range| {
      let (of, address) = (of.clone(), address.clone());
      async move { of.hub().ok_or_else(|| HubError::Other("Not signed in".into()))?.send(reqwest::Method::GET, &address, range, bytes::Bytes::new()).await }
    };
    if let Some((said, bytes)) = home.pieces.part(&path_and_query, range, ask).await {
      return passed(StatusCode::PARTIAL_CONTENT, &said).body(Cow::Owned(bytes)).unwrap();
    }
  }
  // Who waited for a piece may have been let go because the line is a new one.
  let hub = home.hub().unwrap_or(hub);
  let launch = method == reqwest::Method::GET && (path == "/client/auth/status" || path == "/client/state");
  let body = bytes::Bytes::from(request.into_body());
  // The launch's answer so far, and the line it comes over.
  let begun = if launch {
    let ask = |line: Arc<Hub>| {
      let (method, path_and_query, headers, body) = (method.clone(), &path_and_query, headers.clone(), body.clone());
      async move { line.send(method, path_and_query, headers, body).await }
    };
    let stays = || {
      let home = home.clone();
      async move { matches!(home.refresh(false).await, Ok(false)) }
    };
    at_launch(hub.clone(), ask, stays, || home.hub().unwrap_or(hub.clone()), |line| line.line.heard.clone()).await.map(|(line, response)| (line, Some(response)))
  } else {
    Ok((hub.clone(), None))
  };
  let begins = (method == reqwest::Method::POST && path == "/client/uploads/parts").then(|| upload_key(&path_and_query, &headers)).flatten();
  if let Some(key) = &begins {
    crate::away::may_begin(&home.label, key).await;
  }
  let answered = match begun {
    Err(error) => Err(error),
    Ok((line, begun)) if twice(&method, &path) => {
      if writes(&method) {
        let send = || over_lines(home, line.clone(), None, &method, &path_and_query, &headers, &body);
        let (taken, lost) = (|said: &Result<(StatusCode, HeaderMap, Vec<u8>), HubError>| said.as_ref().is_ok_and(|(status, ..)| status.is_success()), |said: &Result<_, HubError>| matches!(said, Err(HubError::Unreachable(_))));
        crate::away::part(home, &path_and_query, body.len(), send, taken, lost).await
      } else {
        over_lines(home, line, begun, &method, &path_and_query, &headers, &body).await
      }
    }
    Ok(_) => {
      let send = async {
        let response = hub.send(method, &path_and_query, headers, body).await?;
        let (status, said) = (response.status(), response.headers().clone());
        response.whole(|| ()).await.map(|bytes| (status, said, bytes)).map_err(|_| crate::hub::unanswered())
      };
      crate::away::before_sleep(send).await.unwrap_or_else(|| Err(HubError::Unreachable("Vocorum was closed before the hub answered.".into())))
    }
  };
  if let (Some(key), Ok((status, _, bytes))) = (&begins, &answered) {
    if let Some(id) = serde_json::from_slice::<serde_json::Value>(bytes).ok().filter(|_| status.is_success()).and_then(|said| said["id"].as_str().map(String::from)) {
      crate::away::named(&home.label, key, &id);
    }
  }
  let (status, said, bytes) = match answered {
    Ok(answer) => answer,
    Err(HubError::Removed(message)) => {
      eprintln!("[vocorum] sign-in refused: {message}");
      return json_error(StatusCode::UNAUTHORIZED, "This device was signed out of the hub. Pair it again.");
    }
    Err(error) => return unreached(home, error),
  };
  // Also what a hub says that is not in charge any more, on a line that holds.
  if status == reqwest::StatusCode::SERVICE_UNAVAILABLE {
    home.events.in_doubt().await;
  }
  passed(status, &said).body(Cow::Owned(bytes)).unwrap()
}

/// The launch's own asks (status, then the state) have an overall limit: one that does not answer in
/// 5 s may be on a connection that died with a network change. If the line is dead the connections are
/// renewed and it is asked once more at once, instead of waiting ~25 s for TCP to give up; if the hub
/// still answers, the hub is only slow and the first ask goes on.
/// `stays`: finds that out, and renews them. `newest`: the line to ask over then. The answer comes with the line that brought it.
async fn at_launch<L: Clone, T, A, S>(line: L, ask: impl Fn(L) -> A, stays: impl FnOnce() -> S, newest: impl FnOnce() -> L, heard: impl Fn(&L) -> Heard) -> Result<(L, T), HubError>
where
  A: std::future::Future<Output = Result<T, HubError>>,
  S: std::future::Future<Output = bool> + Send + 'static,
{
  let late = || HubError::Unreachable("Can't reach the hub. Check the connection and try again.".into());
  // A task of its own: it renews what the whole app asks over, also when the answer comes first.
  let stays = async { tokio::spawn(stays()).await.unwrap_or(false) };
  let mut first = Box::pin(ask(line.clone()));
  tokio::pin!(stays);
  let said = match tokio::time::timeout(Duration::from_secs(5), &mut first).await {
    Ok(said) => Some(said),
    // Run meanwhile, and let go of before another is asked: it may stand in a line with others (the sign-in's), and once its
    // turn comes they wait for it.
    Err(_) => tokio::select! {
      biased;
      said = &mut first => Some(said),
      stays = &mut stays => match stays {
        true => return heard(&line).unless_silent(Duration::from_secs(20), first).await.unwrap_or_else(|| Err(late())).map(|answer| (line, answer)),
        false => None,
      },
    },
  };
  match said {
    Some(Ok(answer)) => return Ok((line, answer)),
    // New connections change nothing about these.
    Some(Err(error @ (HubError::Removed(_) | HubError::NotAMember(_) | HubError::KeyLocked(_) | HubError::KeyWithheld(_) | HubError::Certificate(_)))) => return Err(error),
    Some(Err(_)) => _ = stays.await,
    None => {}
  }
  drop(first);
  let line = newest();
  heard(&line).unless_silent(Duration::from_secs(10), ask(line.clone())).await.unwrap_or_else(|| Err(late())).map(|answer| (line, answer))
}

fn unreached(home: &Home, error: HubError) -> Response<Cow<'static, [u8]>> {
  if matches!(error, HubError::Certificate(_)) {
    home.other_cert.store(true, std::sync::atomic::Ordering::Relaxed);
  }
  not_reached(error, || home.hub().and_then(|hub| hub.why()))
}

fn not_reached(error: HubError, why: impl FnOnce() -> Option<&'static str>) -> Response<Cow<'static, [u8]>> {
  let body = serde_json::json!({ "error": error.message(), "reason": error.reason() });
  let status = if matches!(error, HubError::NotAMember(_)) { StatusCode::FORBIDDEN } else { StatusCode::BAD_GATEWAY };
  let mut answer = reply(status, "application/json", body.to_string().into_bytes());
  if matches!(error, HubError::Unreachable(_)) {
    not_the_hubs(&mut answer);
    if let Some(why) = why() {
      answer.headers_mut().insert(WHY, HeaderValue::from_static(why));
    }
  }
  answer
}

/// The page's name for an upload that begins, where the hub looks for it (its src/client-api.ts).
fn upload_key(path_and_query: &str, headers: &reqwest::header::HeaderMap) -> Option<String> {
  let asked = reqwest::Url::parse(&format!("http://hub{path_and_query}")).ok()?;
  let key = asked.query_pairs().find(|(name, _)| name == "key").map(|(_, key)| key.into_owned());
  key.or_else(|| headers.get("x-upload-key")?.to_str().ok().map(String::from))
}

#[cfg(test)]
mod tests {
  use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
  use super::{capped_range, csp, features_of, features_on, passes, playing, until_there, Duration, HeaderMap, HeaderValue, Response, StatusCode, EVERYWHERE};
  use super::{at_launch, got, looks, not_reached, passed, twice, Heard, HubError, Request, APP_SAYS, STOOD, WHY};
  use std::sync::{Arc, Mutex};
  use tauri::http::HeaderName;

  /// A hub that takes every connection and says nothing until it is `there`, and the app's one sign-in to it: who asks first
  /// signs in, and the others wait for him.
  #[derive(Default)]
  struct Silent {
    there: AtomicBool,
    signed_in: tokio::sync::Mutex<bool>,
  }

  impl Silent {
    /// What was begun before the hub is there stays without an answer: another try takes its place after two seconds.
    async fn answers(&self) {
      while !self.there.load(SeqCst) {
        tokio::time::sleep(Duration::from_secs(2)).await;
      }
    }

    async fn ask(self: Arc<Self>) -> Result<(), HubError> {
      let mut signed_in = self.signed_in.lock().await;
      if !*signed_in {
        self.answers().await;
        *signed_in = true;
      }
      drop(signed_in);
      self.answers().await;
      Ok(())
    }

    /// The page asks, and again each time it hears that the hub is not there; `stays` and how long that takes to find out.
    /// `looks`: beside this it asks twice a second whether the hub is there. That is answered without a sign-in, so there is
    /// never a silence that would end an ask.
    async fn page(self: Arc<Self>, looks: bool, stays: bool, takes: Duration) {
      let finds = || async move {
        tokio::time::sleep(takes).await;
        stays
      };
      let (first, late) = (AtomicBool::new(true), || HubError::Unreachable(String::new()));
      // `unless_silent` counts by a clock that no test can turn: its ten seconds are counted here.
      let ask = |hub: Arc<Self>| {
        let limit = Duration::from_secs(if first.swap(false, SeqCst) || looks { 3600 } else { 10 });
        async move { tokio::time::timeout(limit, hub.ask()).await.unwrap_or_else(|_| Err(late())) }
      };
      while at_launch(self.clone(), ask, finds, || self.clone(), |_| Heard::new()).await.is_err() {
        first.store(true, SeqCst);
        tokio::time::sleep(Duration::from_millis(500)).await;
      }
    }

    async fn comes(&self, after: Duration) -> tokio::time::Instant {
      tokio::time::sleep(after).await;
      self.there.store(true, SeqCst);
      tokio::time::Instant::now()
    }
  }

  // At a start with the hub off, `first` stood in the line for the sign-in and was not run any more: with its turn come,
  // everything behind it waited, and status and state handed that on to each other for as long as the page asked.
  #[tokio::test(start_paused = true)]
  async fn the_launchs_asks_do_not_wait_for_each_other_once_the_hub_is_there() {
    for (after, looks) in [3, 6, 8, 12, 17, 29, 61].into_iter().flat_map(|after| [(after, true), (after, false)]) {
      let hub = Arc::new(Silent::default());
      let page = || hub.clone().page(looks, false, Duration::ZERO);
      let pages = async {
        tokio::join!(page(), page());
        tokio::time::Instant::now()
      };
      let (came, there) = tokio::join!(hub.comes(Duration::from_secs(after)), tokio::time::timeout(Duration::from_secs(after + 60), pages));
      let took = there.unwrap_or_else(|_| panic!("never there, the hub there after {after} s, looked for: {looks}")).duration_since(came);
      assert!(took < Duration::from_secs(3), "the hub there after {after} s, looked for: {looks}, both answers {took:?} later");
    }
  }

  #[tokio::test(start_paused = true)]
  async fn nobody_waits_while_the_launchs_ask_finds_out_whether_the_line_is_dead() {
    let hub = Arc::new(Silent::default());
    let stream = async {
      tokio::time::sleep(Duration::from_secs(1)).await;
      hub.clone().ask().await.unwrap();
      tokio::time::Instant::now()
    };
    let page = hub.clone().page(false, true, Duration::from_secs(6));
    let (came, there, ()) = tokio::join!(hub.comes(Duration::from_millis(5500)), stream, page);
    assert!(there.duration_since(came) < Duration::from_secs(3), "{:?}", there.duration_since(came));
  }

  #[test]
  fn a_page_of_another_origin_is_told_nothing() {
    let asks = |ours: &str, origin: Option<&str>| {
      let request = Request::builder().uri(format!("{ours}/client/state"));
      super::from_elsewhere(&match origin { Some(origin) => request.header("origin", origin), None => request }.body(Vec::new()).unwrap(), ours)
    };
    // The app's page on a Mac, iPhone and Linux, and on Windows and Android.
    for (ours, not_ours) in [("hub://localhost", "https://hub.localhost"), ("https://hub.localhost", "hub://localhost")] {
      assert!(!asks(ours, None) && !asks(ours, Some(ours)));
      for other in [not_ours, "http://127.0.0.1:41234", "null", "hubws://localhost", "https://hubws.invalid", "hub://localhost.example", "https://hub.localhost.example", "http://hub.localhost", ""] {
        assert!(asks(ours, Some(other)), "{ours}: {other}");
      }
    }
    assert_eq!(super::page_origin(), if cfg!(any(windows, target_os = "android")) { "https://hub.localhost" } else { "hub://localhost" });
  }

  #[test]
  fn a_change_says_that_it_is_the_page_s() {
    for ours in ["hub://localhost", "https://hub.localhost"] {
      let refused = |method: &str, at: &str, headers: &[(&str, &str)]| {
        let request = headers.iter().fold(Request::builder().method(method).uri(format!("{ours}{at}")), |request, (name, value)| request.header(*name, *value));
        super::bare(&request.body(Vec::new()).unwrap(), ours)
      };
      let (send, json) = ("/client/channels/1/messages", ("content-type", "application/json"));
      for given in [&[("x-vocorum-input", "a:b")][..], &[("x-filename", "a.png"), ("content-type", "image/png")], &[("x-vocorum-input", "a:b"), ("content-type", "multipart/form-data; boundary=a")], &[("origin", ours)], &[("origin", "null"), ("x-vocorum-input", "a:b")]] {
        assert!(!refused("POST", send, given), "{given:?}");
      }
      for given in [&[][..], &[json], &[json, ("x-requested-with", "a")], &[("content-type", "text/plain;charset=UTF-8")], &[("content-type", "multipart/form-data; boundary=a")], &[("origin", "null"), json], &[("origin", "http://127.0.0.1:41234"), json]] {
        assert!(refused("POST", send, given), "{given:?}");
      }
      for at in ["/client/auth/local", "/client/auth/register/options", "/client/auth/register/verify", "/client/auth/login/options", "/client/auth/login/verify", "/client/auth/logout", "/client/people/12/view"] {
        assert!(!refused("POST", at, &[json]) && refused("POST", at, &[]) && refused("POST", at, &[("content-type", "text/plain")]), "{at}");
      }
      for at in ["/client/people/12", "/client/people/12/x/view", "/client/people//view", "/client/telemetry", "/client/uploads", "/client/auth/..\\channels\\1\\messages", "/client/people/..\\channels\\1\\messages?/view", "/attachments/..\\client\\channels\\1\\messages", "/app/upload", "/app/upload/", "/app/upload/a/b/done"] {
        assert!(refused("POST", at, &[json]), "{at}");
      }
      assert!(!refused("POST", "/app/upload", &[("x-filename", "a.mp4"), ("content-type", "video/mp4")]) && !refused("POST", "/app/upload/a1b2/done", &[]));
      assert!(!refused("GET", "/client/state", &[]) && !refused("HEAD", "/client/auth/status", &[]));
    }
  }

  #[test]
  fn the_hub_gets_what_the_page_says_to_it_and_nothing_that_names_him() {
    for name in ["content-type", "range", "x-filename", "x-upload-key", "x-size", "x-vocorum-state", "x-vocorum-input", "x-queue-revision", "x-vocorum-not-thought-of-yet"] {
      assert!(passes(name), "{name}");
    }
    for name in ["cookie", "authorization", "host", "origin", "referer", "user-agent", "tailscale-user-login", "x-forwarded-for", "x-real-ip", "x-vocorum-app"] {
      assert!(!passes(name), "{name}");
    }
  }

  #[test]
  fn every_system_s_app_says_the_shared_features_and_none_twice() {
    for os in ["ios", "macos", "windows", "linux"] {
      let words = features_on(os);
      for shared in EVERYWHERE {
        assert!(words.contains(shared), "{os} lacks {shared}");
      }
      let mut once = words.clone();
      once.sort();
      once.dedup();
      assert_eq!(once.len(), words.len(), "{os} says a word twice");
      // The three the desktop app had and did not say; confirming needs an approval key, which Linux lacks.
      assert!(words.contains(&"hub-fresh") && words.contains(&"hub-socket"), "{os}");
      assert_eq!(words.contains(&"step-up"), os != "linux", "{os}");
      assert_eq!(words.contains(&"app-lock"), os != "linux", "{os}");
      assert_eq!(words.contains(&"dock-answer"), os != "linux", "{os}");
      assert_eq!(words.contains(&"dock"), cfg!(feature = "dock"), "{os}");
    }
    // Nothing either list said before is gone.
    let mut ios = features_on("ios");
    ios.sort();
    let mut was = vec!["upload-pieces", "photos", "keyboard", "status-tap", "haptics", "photos-pick", "resumed", "keyboard-overlay", "keyboard-moving", "workspace", "workspace-sites", "photos-edit", "pair-code", "pair-advanced", "scan", "viewport", "hub-fresh", "step-up", "hub-socket", "alerts", "alerts-over", "line-back", "photos-video", "native-moves", "away-files", "away-left", "left-keep", "photos-ready", "photos-keep", "photos-size", "app-icon", "add-computer", "close-local-access", "export-file", "workspace-films", "sign-in-page", "connect-link", "ui-caught", "trial-in-front"];
    was.sort();
    was.extend(["app-lock", "dock-answer"]);
    was.push("mic");
    was.extend(cfg!(feature = "dock").then_some("dock"));
    was.sort();
    assert_eq!(ios, was);
    assert!(features_on("windows").contains(&"alerts-over") && features_on("linux").contains(&"alerts-over") && !features_on("macos").contains(&"alerts-over"));
    for word in ["upload-pieces", "resumed", "copy-image", "open-video", "workspace", "workspace-sites", "pair-code", "pair-advanced", "alerts"] {
      for os in ["macos", "windows", "linux"] {
        assert!(features_on(os).contains(&word), "{os} lost {word}");
      }
    }
    // The icon choices, on the Home Screen and in the Dock or taskbar (Linux says it only off Wayland).
    assert!(features_on("macos").contains(&"app-icon") && features_on("windows").contains(&"app-icon"));
    // What only a phone has stays off the desktop, and the other way round.
    assert!(!features_on("macos").contains(&"photos") && !features_on("ios").contains(&"copy-image") && !features_on("ios").contains(&"open-video"));
  }

  #[test]
  fn only_his_own_hubs_page_hears_that_a_sign_in_can_be_opened() {
    for os in ["ios", "macos", "windows", "linux"] {
      assert_eq!(features_of(os, true), features_on(os), "{os}");
      let further: Vec<_> = features_on(os).into_iter().filter(|word| *word != "sign-in-page").collect();
      assert_eq!(features_of(os, false), further, "{os}");
      assert_eq!(further.len() + 1, features_on(os).len(), "{os}");
    }
  }

  #[test]
  fn the_policy_is_the_config_s_and_allows_no_remote_code() {
    #[allow(non_snake_case)]
    let CSP = csp();
    let directive = |name: &str| CSP.split(';').map(str::trim).find(|d| d.starts_with(&format!("{name} "))).unwrap().to_string();
    // Scripts only from the app itself. 'wasm-unsafe-eval' lets that code compile WebAssembly (pdf.js
    // decodes a PDF's JPEG 2000 pictures with OpenJPEG); it allows no eval of script text.
    assert_eq!(directive("script-src"), "script-src 'self' 'wasm-unsafe-eval'");
    assert_eq!(directive("connect-src"), "connect-src 'self' ipc: http://ipc.localhost");
    // Frames: only the app's own second scheme, which carries Workspace items (workspace.rs), and
    // this device's own loopback, where the app's proxy carries a Workspace site (sites.rs).
    assert_eq!(directive("frame-src"), "frame-src hubws: https://hubws.invalid http://127.0.0.1:*");
    for name in ["worker-src", "object-src", "frame-ancestors", "base-uri", "form-action"] {
      assert!(directive(name).ends_with("'none'"), "{name}");
    }
    assert!(!CSP.replace("'wasm-unsafe-eval'", "").contains("unsafe-eval") && !CSP.contains("http://*") && !CSP.contains("https://*"));
  }

  #[test]
  fn a_request_with_a_pass_is_never_answered_from_what_the_owner_played() {
    let asks = |more: &[&'static str]| HeaderMap::from_iter(["range"].iter().chain(more).map(|name| (HeaderName::from_static(name), HeaderValue::from_static("bytes=0-0"))));
    let get = reqwest::Method::GET;
    assert_eq!(playing(&get, "/attachments/1/a.mp4", &asks(&["accept"])), Some("bytes=0-0"));
    for own in ["x-vocorum-view", "x-vocorum-not-thought-of-yet"] {
      assert_eq!(playing(&get, "/attachments/1/a.mp4", &asks(&[own])), None, "{own}");
    }
    assert_eq!(playing(&get, "/client/state", &asks(&[])), None);
    assert_eq!(playing(&reqwest::Method::HEAD, "/attachments/1/a.mp4", &asks(&[])), None);
  }

  #[tokio::test]
  async fn a_film_waits_while_the_hub_is_away_and_no_longer_than_it_may() {
    let asks = std::cell::Cell::new(0);
    // Away for `away` asks, then there.
    let hub = |away: u32| {
      let asks = &asks;
      asks.set(0);
      move || {
        asks.set(asks.get() + 1);
        let status = [StatusCode::PARTIAL_CONTENT, StatusCode::BAD_GATEWAY, StatusCode::SERVICE_UNAVAILABLE][if asks.get() > away { 0 } else { 1 + asks.get() as usize % 2 }];
        async move { Response::builder().status(status).body(()).unwrap() }
      }
    };
    let (long, short) = (Duration::from_secs(20), Duration::from_millis(1));
    assert_eq!(until_there(long, short, hub(5), || true).await.status(), 206);
    assert_eq!(asks.get(), 6);
    assert_eq!(until_there(Duration::ZERO, short, hub(5), || true).await.status(), 503);
    assert_eq!(asks.get(), 1);
    // Signed out, or paired anew, meanwhile.
    until_there(long, short, hub(5), || asks.get() < 3).await;
    assert_eq!(asks.get(), 3);
    // What the hub itself says goes to the page as it is.
    let gone = until_there(long, short, || async { Response::builder().status(404).body(()).unwrap() }, || true).await;
    assert_eq!(gone.status(), 404);
  }

  /// A hub on a line of its own: it sends `first` of a picture, and the rest only when it is `alive`.
  async fn hub_that(alive: bool, asked: Arc<Mutex<Vec<bool>>>) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = format!("http://{}/picture", listener.local_addr().unwrap());
    tokio::spawn(async move {
      while let Ok((mut socket, _)) = listener.accept().await {
        asked.lock().unwrap().push(alive);
        tokio::spawn(async move {
          let _ = socket.read(&mut [0; 4096]).await;
          let _ = socket.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2000\r\n\r\n").await;
          let _ = socket.write_all(&[1; 1000]).await;
          if alive {
            // Slow, but it never stands still for long.
            for _ in 0..10 {
              tokio::time::sleep(Duration::from_millis(40)).await;
              let _ = socket.write_all(&[2; 100]).await;
            }
          }
          std::future::pending::<()>().await;
        });
      }
    });
    at
  }

  fn picture(line: &str, heard: Heard) -> impl std::future::Future<Output = Result<usize, reqwest::Error>> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let asked = reqwest::Client::builder().no_proxy().build().unwrap().get(line);
    async move {
      let (mut response, mut size) = (asked.send().await?, 0);
      while let Some(part) = response.chunk().await? {
        heard.now();
        size += part.len();
      }
      Ok(size)
    }
  }

  #[tokio::test]
  async fn a_picture_that_stands_on_an_old_line_is_asked_for_again_on_the_new_one() {
    let asked = Arc::new(Mutex::new(Vec::new()));
    let (old, new) = (hub_that(false, asked.clone()).await, hub_that(true, asked.clone()).await);
    let next = |line: &String| (*line == old).then(|| new.clone());
    let came = tokio::time::timeout(Duration::from_secs(5), got(old.clone(), Duration::from_millis(200), next, |_| true, |line: &String, heard| picture(line, heard))).await;
    assert_eq!(came.expect("it stood on the old line").unwrap(), 2000);
    assert_eq!(*asked.lock().unwrap(), [false, true]);
  }

  #[tokio::test]
  async fn a_picture_on_the_line_in_use_is_waited_for_and_a_slow_one_comes_whole() {
    let asked = Arc::new(Mutex::new(Vec::new()));
    let stands = hub_that(false, asked.clone()).await;
    let none = |_: &String| None;
    let waits = tokio::time::timeout(Duration::from_millis(900), got(stands, Duration::from_millis(100), none, |_| true, |line: &String, heard| picture(line, heard))).await;
    assert!(waits.is_err(), "it was given up on the line in use");
    // The line is a new one, but this answer still comes over the old.
    let slow = hub_that(true, asked.clone()).await;
    let other = |_: &String| Some("http://127.0.0.1:1/".to_string());
    assert_eq!(got(slow, Duration::from_millis(300), other, |_| false, |line: &String, heard| picture(line, heard)).await.unwrap(), 2000);
    assert_eq!(*asked.lock().unwrap(), [false, true]);
  }

  #[tokio::test]
  async fn a_read_cut_with_its_line_goes_over_the_new_one_and_a_refusal_is_said_at_once() {
    let next = |line: &u8| (*line == 0).then_some(1);
    let ask = |answers: [Result<u8, &'static str>; 2]| move |line: &u8, _| std::future::ready(answers[*line as usize]);
    let cut = |error: &&str| *error == "cut";
    assert_eq!(got(0, STOOD, next, cut, ask([Err("cut"), Ok(7)])).await, Ok(7));
    assert_eq!(got(0, STOOD, next, cut, ask([Err("cut"), Err("cut")])).await, Err("cut"));
    assert_eq!(got(0, STOOD, next, cut, ask([Err("refused"), Ok(7)])).await, Err("refused"));
  }

  #[test]
  fn only_the_app_says_why_and_only_of_a_hub_it_did_not_reach() {
    let away = not_reached(HubError::Unreachable("Can't reach the hub.".into()), || Some("silent"));
    assert_eq!((away.status(), &away.headers()[APP_SAYS], &away.headers()[WHY]), (StatusCode::BAD_GATEWAY, &HeaderValue::from_static("no-connection"), &HeaderValue::from_static("silent")));
    assert!(!not_reached(HubError::Unreachable(String::new()), || None).headers().contains_key(WHY));
    for other in [HubError::Certificate(String::new()), HubError::KeyLocked(String::new()), HubError::NotAMember(String::new()), HubError::Other(String::new())] {
      assert!(!not_reached(other, || Some("silent")).headers().contains_key(WHY));
    }
    // What a hub sends under these names stays here.
    let sent = HeaderMap::from_iter([WHY, APP_SAYS, "etag", "date"].map(|name| (HeaderName::from_static(name), HeaderValue::from_static("refused"))));
    let answer = passed(StatusCode::BAD_GATEWAY, &sent).body(()).unwrap();
    assert_eq!(answer.headers().keys().map(|name| name.as_str()).collect::<Vec<_>>(), ["etag", "date"]);
  }

  #[test]
  fn what_he_waits_for_is_not_the_page_s_own_look() {
    let asks = |method: &str, path: &str| looks(&Request::builder().method(method).uri(path).body(()).unwrap());
    assert!(asks("HEAD", "/client/auth/status"));
    assert!(!asks("GET", "/client/auth/status") && !asks("HEAD", "/attachments/1/a.png") && !asks("POST", "/client/channels/1/messages"));
  }

  #[test]
  fn only_a_read_and_an_upload_in_parts_are_asked_twice() {
    use reqwest::Method;
    assert!(twice(&Method::GET, "/client/state") && twice(&Method::POST, "/client/uploads/parts"));
    assert!(twice(&Method::PUT, "/client/uploads/parts/a1") && twice(&Method::POST, "/client/uploads/parts/a1/done"));
    // Twice there is a second file, or a second message.
    assert!(!twice(&Method::POST, "/client/uploads") && !twice(&Method::POST, "/client/channels/1/messages"));
  }

  #[test]
  fn open_ranges_are_capped() {
    assert_eq!(capped_range("bytes=0-").as_deref(), Some("bytes=0-4194303"));
    assert_eq!(capped_range("bytes=100-").as_deref(), Some("bytes=100-4194403"));
    assert_eq!(capped_range("bytes=0-99"), None);
    assert_eq!(capped_range("bytes=0-,5-"), None);
    assert_eq!(capped_range("items=0-"), None);
  }
}
