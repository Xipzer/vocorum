// Workspace items (agents' own pages) inside the app. The hub serves a page at a signed link under
// /w/ and the starter kit under /kit/, on its workspace origin (its own origin today, a second port
// later), each page with a `sandbox` policy that leaves it no origin and no network. The app's web
// view cannot load the hub itself: only this Rust side trusts the hub's CA. So the app gives those
// pages a second scheme of its own, hubws://localhost (https://hubws.invalid on Windows), and
// fetches each request from the hub over the pinned connection, with no token and no cookies. What the hub
// says stays the same is kept on this device (kept.rs).
//
// Why a second scheme and not the app's own (hub://localhost), where /client/ is answered with the
// device's token: the app's page allows frames from this scheme only, so a page cannot send its
// frame to an address that carries the token. Only /w/ and /kit/ exist here, to read only. The
// app's commands are refused in the frame (tests/apps-e2e).
//
// Windows: WebView2 runs the app's start-up scripts in every frame, so a page there holds the
// command bridge and its key (elsewhere they exist in the main frame only). What refuses it is
// where it comes from: Tauri lets a page use the app's commands when its host is
// <a registered scheme>.localhost, and nothing else. The web view hands this scheme every host that
// starts with "hubws.", so pages live on hubws.invalid: a name that is no site, and to Tauri not
// the app. No capability names it, so every command from it is refused.

use std::borrow::Cow;
use std::future::Future;
use std::sync::Arc;

use reqwest::Method;
use tauri::http::{header, HeaderMap, HeaderValue, Request, Response, StatusCode};
use tauri::{AppHandle, UriSchemeResponder};

use crate::hub::HubError;
use crate::homes::{shell, Home};
use crate::kept::{page_of, Copy, Kept, ONE};
use crate::line::Carried;
use crate::pieces::Pieces;

pub const SCHEME: &str = "hubws";

// What the web view calls this scheme's origin, and the app's page, in a policy's source list.
#[cfg(any(windows, target_os = "android"))]
const SELF_SOURCE: &str = "https://hubws.invalid";
#[cfg(not(any(windows, target_os = "android")))]
const SELF_SOURCE: &str = "hubws:";
#[cfg(any(windows, target_os = "android"))]
const PAGE_SOURCE: &str = "https://hub.localhost";
#[cfg(not(any(windows, target_os = "android")))]
const PAGE_SOURCE: &str = "hub:";

const FORWARD: [&str; 5] = ["range", "if-none-match", "if-modified-since", "accept", "accept-language"];
const RETURN: [&str; 13] = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "cache-control",
  "etag",
  "last-modified",
  "content-disposition",
  "x-content-type-options",
  "access-control-allow-origin",
  "location",
  "referrer-policy",
  "cross-origin-resource-policy",
];

/// What the web view is told of a response's cache rule. Under the hub's rule for the kit
/// (stale-while-revalidate) WKWebView keeps a kit file from this scheme and never asks about it
/// again (measured on macOS 27), so a fix made inside a kit version would not reach the
/// app: the web view asks about it at every open instead, with its ETag, and it is this side that keeps the
/// hub's rule (`Keep::AskBehind`). Nothing is lost offline by it: this scheme never keeps a page, so with the hub
/// away the frame draws nothing under any rule.
/// A no-store the hub gives (a refusal, the /kit/latest/ move) is kept: no-cache only takes the
/// place of a rule that would keep the file.
pub fn cache_rule<'a>(path: &str, hub: Option<&'a str>) -> Option<&'a str> {
  let no_store = hub.is_some_and(|rule| rule.split(',').any(|part| part.trim().eq_ignore_ascii_case("no-store")));
  if path.starts_with("/kit/") && !no_store { Some("no-cache") } else { hub }
}

/// A path with no "." or ".." segment, written out or as %2e: what the rules here are decided on
/// (/w/ or /kit/, the cache rule, the sandbox) is then the path the hub serves.
pub fn plain_path(path: &str) -> bool {
  path.split('/').all(|segment| {
    let segment = segment.to_ascii_lowercase().replace("%2e", ".");
    segment != "." && segment != ".."
  })
}

/// The workspace port, from workspace_origin in the hub's state: none when it is empty (the hub's
/// own origin). Only the paired hub's own name is accepted: the page cannot point this scheme at
/// another machine.
pub fn port_of(origin: &str, hub_name: &str) -> Result<Option<u16>, String> {
  if origin.is_empty() {
    return Ok(None);
  }
  let url = url::Url::parse(origin).map_err(|_| "Not an origin")?;
  if url.scheme() != "https" || url.host_str() != Some(hub_name) || url.path() != "/" || url.query().is_some() {
    return Err("Not the hub's content origin".into());
  }
  url.port().map(Some).ok_or_else(|| "The content origin has no port".into())
}

/// The hub's policy for a page, as it must read inside the app. The hub names its own origins: as
/// the frame's ancestors, and with /kit/ as the one place a page may load files from. Here the
/// ancestor is the app's page and the kit is on this scheme. Nothing else in the policy changes.
pub fn rewrite_policy(policy: &str) -> String {
  policy
    .split(';')
    .map(str::trim)
    .filter(|d| !d.is_empty())
    .map(|d| {
      if d.starts_with("frame-ancestors") {
        return format!("frame-ancestors {PAGE_SOURCE}");
      }
      let mut kit = false;
      let kept: Vec<&str> = d.split_whitespace().filter(|source| !(source.ends_with("/kit/") && { kit = true; true })).collect();
      if kit { format!("{} {SELF_SOURCE}", kept.join(" ")) } else { d.to_string() }
    })
    .collect::<Vec<_>>()
    .join("; ")
}

fn refuse(status: StatusCode, message: &'static str) -> Response<Cow<'static, [u8]>> {
  Response::builder()
    .status(status)
    .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
    .header(header::CACHE_CONTROL, "no-store")
    .header("content-security-policy", "sandbox; default-src 'none'")
    .body(Cow::Borrowed(message.as_bytes()))
    .unwrap()
}

pub fn handle(app: &AppHandle, page: &str, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
  let Some(home) = shell(app).of(page) else { return responder.respond(refuse(StatusCode::NOT_FOUND, "Not found.")) };
  tauri::async_runtime::spawn(async move {
    let origin = request.headers().get(header::ORIGIN).cloned();
    let answer = fetch(&home, request).await;
    responder.respond(if !crate::protocol::LOOKS || lets(&answer, origin.as_ref()) { answer } else { refuse(StatusCode::FORBIDDEN, "Not for this page.") });
  });
}

/// Whether a page of this origin may read the answer, by what the answer allows. A request that names none is the frame's own.
fn lets(answer: &Response<Cow<'static, [u8]>>, origin: Option<&HeaderValue>) -> bool {
  let given = answer.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN);
  origin.is_none_or(|origin| given.is_some_and(|given| given == "*" || given == origin))
}

async fn fetch(home: &Home, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
  let method = match request.method().as_str() {
    "GET" => Method::GET,
    "HEAD" => Method::HEAD,
    _ => return refuse(StatusCode::METHOD_NOT_ALLOWED, "Only reading is allowed here."),
  };
  let path = request.uri().path();
  if !(path.starts_with("/w/") || path.starts_with("/kit/")) || !plain_path(path) {
    return refuse(StatusCode::NOT_FOUND, "Not found.");
  }
  let Some(hub) = home.hub() else {
    return refuse(StatusCode::NOT_FOUND, "Not signed in.");
  };
  let origin = match home.workspace_port() {
    Some(port) => format!("https://{}:{port}", hub.config.name),
    None => hub.config.origin(),
  };
  let address = request.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/");
  let (pairing, url) = (hub.config.pairing(), format!("{origin}{address}"));
  let ask = move |method: Method, headers: HeaderMap| {
    let (hub, url) = (hub.clone(), url.clone());
    async move { hub.asked(|http| http.request(method.clone(), &url).headers(headers.clone())).await }
  };
  let headers: HeaderMap = FORWARD.iter().filter_map(|name| Some((header::HeaderName::from_static(name), request.headers().get(*name)?.clone()))).collect();
  let get = || answer(&home.kept, &home.pieces, &pairing, address, method.clone(), headers.clone(), ask.clone());
  if request.headers().contains_key(header::RANGE) && home.pieces.played(address) {
    return crate::protocol::until_back(home, get).await;
  }
  get().await
}

/// One of a page's own files: its number stands last.
fn is_part(path: &str) -> bool {
  page_of(path).is_some() && path.split('/').nth(4).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) && path.split('/').count() == 5
}

/// How the hub lets a file be kept.
#[derive(Debug, PartialEq)]
enum Keep {
  /// It stays the same: it is not asked for again.
  Good,
  /// It may change under its address: what is here is shown, and behind it the hub is asked whether that is still the file.
  /// A change shows at the next opening.
  AskBehind,
}

/// What the hub's own rule for an answer says of keeping it. Never the page itself, nor the lines its frame begins with: asking
/// for those is how the hub gets to say that the link has ended or the page is gone.
fn keeps(address: &str, headers: &HeaderMap) -> Option<Keep> {
  let path = address.split('?').next().unwrap_or_default();
  if !is_part(path) && !path.starts_with("/kit/") {
    return None;
  }
  let rule = headers.get(header::CACHE_CONTROL)?.to_str().ok()?.to_ascii_lowercase();
  let says = |word: &str| rule.split(',').any(|part| part.trim().split('=').next() == Some(word));
  if says("no-store") || says("no-cache") {
    None
  } else if says("immutable") {
    Some(Keep::Good)
  } else {
    (says("stale-while-revalidate") && headers.contains_key(header::ETAG)).then_some(Keep::AskBehind)
  }
}

/// A whole file in an answer: the file itself, or a part that is all of it (a player's first question is "from 0 on").
fn whole(status: StatusCode, headers: &HeaderMap, body: &bytes::Bytes) -> Option<Copy> {
  let all = || headers.get(header::CONTENT_RANGE)?.to_str().ok().map(|range| range == format!("bytes 0-{}/{}", body.len().saturating_sub(1), body.len()));
  if status != StatusCode::OK && !(status == StatusCode::PARTIAL_CONTENT && all() == Some(true)) {
    return None;
  }
  let mut headers = headers.clone();
  headers.remove(header::CONTENT_RANGE);
  headers.remove(header::CONTENT_LENGTH);
  Some(Copy { headers, body: body.clone() })
}

/// The bytes `from..to` a request asks for, as the hub reads it (`askedRange` in src/attachments.ts). None: all of it; Err:
/// past its end.
fn asked_range(range: Option<&HeaderValue>, size: usize) -> Result<Option<(usize, usize)>, ()> {
  let Some((start, end)) = range.and_then(|r| r.to_str().ok()?.strip_prefix("bytes=")?.split_once('-')) else { return Ok(None) };
  if (start.is_empty() && end.is_empty()) || !start.bytes().chain(end.bytes()).all(|b| b.is_ascii_digit()) {
    return Ok(None);
  }
  let number = |text: &str| text.parse::<usize>().unwrap_or(usize::MAX);
  let from = if start.is_empty() { size.saturating_sub(number(end)) } else { number(start) };
  let to = if start.is_empty() || end.is_empty() { size } else { number(end).saturating_add(1).min(size) };
  if from >= to { Err(()) } else { Ok(Some((from, to))) }
}

/// What the hub would answer of a file it has not changed since.
fn from_copy(address: &str, copy: Copy, asked: &HeaderMap) -> Response<Cow<'static, [u8]>> {
  let (mut headers, size) = (copy.headers, copy.body.len());
  if headers.get(header::ETAG).is_some_and(|tag| asked.get(header::IF_NONE_MATCH) == Some(tag)) {
    return told(address, StatusCode::NOT_MODIFIED, &headers, Vec::new());
  }
  let range = if headers.contains_key(header::ACCEPT_RANGES) { asked_range(asked.get(header::RANGE), size) } else { Ok(None) };
  let (status, of, body) = match range {
    Ok(None) => (StatusCode::OK, None, copy.body),
    Ok(Some((from, to))) => (StatusCode::PARTIAL_CONTENT, Some(format!("bytes {from}-{}/{size}", to - 1)), copy.body.slice(from..to)),
    Err(()) => (StatusCode::RANGE_NOT_SATISFIABLE, Some(format!("bytes */{size}")), bytes::Bytes::new()),
  };
  headers.insert(header::CONTENT_LENGTH, body.len().into());
  if let Some(of) = of.and_then(|of| HeaderValue::try_from(of).ok()) {
    headers.insert(header::CONTENT_RANGE, of);
  }
  told(address, status, &headers, body.into())
}

/// An answer of the hub as the web view gets it.
fn told(address: &str, status: StatusCode, headers: &HeaderMap, body: Vec<u8>) -> Response<Cow<'static, [u8]>> {
  let mut out = Response::builder().status(status);
  for name in RETURN {
    if name == "cache-control" {
      let hub = headers.get(name).and_then(|v| v.to_str().ok());
      if let Some(rule) = cache_rule(address, hub) {
        out = out.header(name, rule);
      }
    } else if let Some(value) = headers.get(name) {
      out = out.header(name, value);
    }
  }
  // A page without the hub's policy would not be sandboxed: it gets the strictest one instead.
  // The kit's own files carry none and need none (they are data to the page that loads them).
  match headers.get("content-security-policy").and_then(|v| v.to_str().ok()) {
    Some(policy) => out = out.header("content-security-policy", rewrite_policy(policy)),
    None if address.starts_with("/w/") => out = out.header("content-security-policy", format!("sandbox; default-src 'none'; frame-ancestors {PAGE_SOURCE}")),
    None => {}
  }
  out.body(Cow::Owned(body)).unwrap()
}

/// Files are read and written beside the app's other work.
async fn beside<T: Send + 'static>(kept: &Arc<Kept>, address: &str, act: impl FnOnce(&Kept, &str) -> T + Send + 'static) -> Option<T> {
  let (kept, address) = (kept.clone(), address.to_string());
  tauri::async_runtime::spawn_blocking(move || act(&kept, &address)).await.ok()
}

/// What of an answer is the hub's own and is given on or kept.
fn of_hub(response: &Carried) -> HeaderMap {
  let policy = "content-security-policy";
  RETURN.iter().chain([&policy]).filter_map(|name| Some((header::HeaderName::from_static(name), response.headers().get(*name)?.clone()))).collect()
}

async fn answer<F>(kept: &Arc<Kept>, pieces: &Pieces, pairing: &str, address: &str, method: Method, mut headers: HeaderMap, ask: impl Fn(Method, HeaderMap) -> F + Clone + Send + 'static) -> Response<Cow<'static, [u8]>>
where
  F: Future<Output = Result<Carried, HubError>> + Send + 'static,
{
  let reads = method == Method::GET;
  if reads {
    let of = pairing.to_string();
    let copy = beside(kept, address, move |kept, address| kept.read(&of, address)).await.flatten();
    if let Some((copy, rule)) = copy.and_then(|copy| keeps(address, &copy.headers).map(|rule| (copy, rule))) {
      if let (Keep::AskBehind, Some(tag)) = (rule, copy.headers.get(header::ETAG)) {
        let (kept, pairing, address) = (kept.clone(), pairing.to_string(), address.to_string());
        let still = HeaderMap::from_iter([(header::IF_NONE_MATCH, tag.clone())]);
        tauri::async_runtime::spawn(async move { ask_behind(&kept, pairing, &address, ask(Method::GET, still)).await });
      }
      return from_copy(address, copy, &headers);
    }
    // A film or sound as it plays (pieces.rs).
    let range = headers.get(header::RANGE).filter(|_| is_part(address.split('?').next().unwrap_or_default())).and_then(|r| r.to_str().ok()).map(str::to_string);
    if let Some(range) = range {
      let ask = ask.clone();
      if let Some((said, bytes)) = pieces.part(address, &range, move |headers| ask(Method::GET, headers)).await {
        return told(address, StatusCode::PARTIAL_CONTENT, &said, bytes);
      }
      if let Some(range) = crate::protocol::capped_range(&range).and_then(|r| HeaderValue::try_from(r).ok()) {
        headers.insert(header::RANGE, range);
      }
    }
  }
  let away = |words| {
    let mut answer = refuse(StatusCode::BAD_GATEWAY, words);
    crate::protocol::not_the_hubs(&mut answer);
    answer
  };
  let response = match ask(method, headers).await {
    Ok(response) => response,
    Err(HubError::Unreachable(_)) => return away("Can't reach the hub."),
    Err(_) => return refuse(StatusCode::BAD_GATEWAY, "Can't reach the hub."),
  };
  let (status, headers) = (response.status(), of_hub(&response));
  if matches!(status, StatusCode::FORBIDDEN | StatusCode::NOT_FOUND | StatusCode::GONE) {
    beside(kept, address, |kept, address| kept.drop_page(address)).await;
  }
  let Ok(body) = response.bytes().await else { return away("The hub closed the connection.") };
  let keep = reads && body.len() <= ONE && keeps(address, &headers).is_some();
  if let Some(copy) = keep.then(|| whole(status, &headers, &body)).flatten() {
    let (kept, pairing, address) = (kept.clone(), pairing.to_string(), address.to_string());
    tauri::async_runtime::spawn_blocking(move || kept.keep(&pairing, &address, &copy));
  }
  told(address, status, &headers, body.into())
}

/// Whether what is kept of a file is still the hub's.
async fn ask_behind(kept: &Arc<Kept>, pairing: String, address: &str, asked: impl Future<Output = Result<Carried, HubError>>) {
  let Ok(response) = asked.await else { return };
  let (status, headers) = (response.status(), of_hub(&response));
  if status == StatusCode::NOT_MODIFIED || status.is_server_error() {
    return;
  }
  let Ok(body) = response.bytes().await else { return };
  let copy = whole(status, &headers, &body).filter(|_| keeps(address, &headers).is_some());
  beside(kept, address, move |kept, address| match copy {
    Some(copy) => kept.keep(&pairing, address, &copy),
    None => kept.drop_one(&pairing, address),
  }).await;
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::kept::tests::Folder;
  use crate::line::{send, Line};
  use std::collections::HashMap;
  use std::sync::Mutex;
  use std::time::Duration;
  use tokio::io::{AsyncReadExt, AsyncWriteExt};

  #[test]
  fn a_page_reads_what_another_origin_may() {
    let answer = |given: Option<&str>| match given { Some(given) => Response::builder().header("access-control-allow-origin", given), None => Response::builder() }.body(Cow::Borrowed(&b""[..])).unwrap();
    let (site, none) = (HeaderValue::from_static("http://127.0.0.1:41234"), HeaderValue::from_static("null"));
    assert!(lets(&answer(None), None) && lets(&answer(Some("*")), Some(&none)) && lets(&answer(Some("http://127.0.0.1:41234")), Some(&site)));
    assert!(!lets(&answer(None), Some(&site)) && !lets(&answer(None), Some(&none)) && !lets(&answer(Some("null")), Some(&site)));
  }

  const PART: &str = "cache-control: private, max-age=31536000, immutable\r\naccept-ranges: bytes\r\ncontent-type: image/png\r\ncontent-security-policy: default-src 'none'; sandbox\r\n";
  const PAGE: &str = "/w/12/page.html?ex=1&hm=a";
  const FRAME: &str = "/w/12/page.html/frame?ex=1&hm=a";

  fn tag(body: &[u8]) -> String {
    format!("\"{}-{}\"", body.len(), body.iter().map(|b| u64::from(*b)).sum::<u64>())
  }

  /// A hub that answers /w/ and /kit/ with the real one's headers (src/workspace-items.ts), and what it was asked.
  #[derive(Default)]
  struct Fake {
    files: Mutex<HashMap<String, Vec<u8>>>,
    /// Address, status, and bytes there and back.
    asked: Mutex<Vec<(String, u16, usize)>>,
    restarts: std::sync::atomic::AtomicBool,
  }

  impl Fake {
    fn has(&self, address: &str, body: impl Into<Vec<u8>>) {
      self.files.lock().unwrap().insert(address.into(), body.into());
    }
    fn gone(&self, address: &str) {
      self.files.lock().unwrap().remove(address);
    }
    fn asked(&self) -> Vec<(String, u16, usize)> {
      std::mem::take(&mut self.asked.lock().unwrap())
    }

    fn answers(&self, question: &str) -> Vec<u8> {
      let address = question.split(' ').nth(1).unwrap().to_string();
      let says = |name: &str| question.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix(": ").map(str::to_string));
      let (kit, part) = (address.starts_with("/kit/"), address.split(['/', '?']).nth(4).is_some_and(|n| n.parse::<u32>().is_ok()));
      let (mut status, mut body) = (200, Vec::new());
      let mut head;
      match self.files.lock().unwrap().get(&address).cloned() {
        _ if self.restarts.load(std::sync::atomic::Ordering::Relaxed) => (status, head) = (503, "cache-control: no-store\r\n".to_string()),
        None => (status, head) = (404, "cache-control: no-store\r\n".to_string()),
        Some(file) if kit => {
          head = format!("cache-control: public, max-age=0, stale-while-revalidate=31536000\r\naccess-control-allow-origin: *\r\ncontent-type: text/javascript\r\netag: {}\r\n", tag(&file));
          if says("if-none-match") == Some(tag(&file)) {
            status = 304;
          } else if says("accept-encoding").is_some_and(|how| how.contains("gzip")) && !address.ends_with(".woff2") {
            let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
            std::io::Write::write_all(&mut gz, &file).unwrap();
            head += "content-encoding: gzip\r\n";
            body = gz.finish().unwrap();
          } else {
            body = file;
          }
        }
        Some(file) if part => {
          let range = says("range").map(|range| HeaderValue::try_from(range).unwrap());
          let (from, to) = asked_range(range.as_ref(), file.len()).unwrap().unwrap_or((0, file.len()));
          head = PART.into();
          if range.is_some() {
            status = 206;
            head += &format!("content-range: bytes {from}-{}/{}\r\n", to - 1, file.len());
          }
          body = file[from..to].to_vec();
        }
        Some(file) => {
          let rule = if address.contains("/frame") { "no-store" } else { "private, max-age=31536000, immutable" };
          (head, body) = (format!("cache-control: {rule}\r\ncontent-type: text/html\r\ncontent-security-policy: sandbox\r\n"), file);
        }
      }
      let length = if status == 304 { String::new() } else { format!("content-length: {}\r\n", body.len()) };
      let mut answer = format!("HTTP/1.1 {status} x\r\n{head}{length}connection: close\r\n\r\n").into_bytes();
      answer.extend(body);
      self.asked.lock().unwrap().push((address, status, question.len() + answer.len()));
      answer
    }
  }

  struct Device {
    kept: Arc<Kept>,
    pieces: Pieces,
    hub: Arc<Fake>,
    line: Arc<Line>,
    at: String,
    pairing: &'static str,
  }

  impl Device {
    async fn new(kept: Arc<Kept>, pairing: &'static str) -> Device {
      let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
      let at = format!("http://{}", listener.local_addr().unwrap());
      let hub = Arc::new(Fake::default());
      let answers = hub.clone();
      tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
          let hub = answers.clone();
          tokio::spawn(async move {
            let mut question = Vec::new();
            while !question.ends_with(b"\r\n\r\n") {
              question.push(socket.read_u8().await.unwrap());
            }
            let answer = hub.answers(&String::from_utf8(question).unwrap());
            let _ = socket.write_all(&answer).await;
          });
        }
      });
      let line = Line::new(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder().no_proxy().build().map_err(|e| e.to_string())
      });
      Device { kept, pieces: Pieces::default(), hub, line: Arc::new(line.unwrap()), at, pairing }
    }

    async fn asks(&self, method: Method, address: &str, headers: &[(&'static str, &str)]) -> Response<Cow<'static, [u8]>> {
      let (line, url) = (self.line.clone(), format!("{}{address}", self.at));
      let ask = move |method: Method, headers: HeaderMap| {
        let (line, url) = (line.clone(), url.clone());
        async move {
          let (http, over) = line.take().map_err(HubError::Other)?;
          send(http.request(method, url).headers(headers)).await.map(|r| over.carries(r)).map_err(|e| HubError::Unreachable(e.to_string()))
        }
      };
      let headers = headers.iter().map(|(name, value)| (header::HeaderName::from_static(name), HeaderValue::try_from(*value).unwrap())).collect();
      answer(&self.kept, &self.pieces, self.pairing, address, method, headers, ask).await
    }

    async fn gets(&self, address: &str) -> Vec<u8> {
      self.asks(Method::GET, address, &[]).await.into_body().into_owned()
    }

    /// Until what goes on behind an answer has been written down. The app forces it onto the disk, and a busy one takes seconds.
    async fn holds(&self, address: &str, body: Option<&[u8]>) {
      for _ in 0..3000 {
        if self.kept.read(self.pairing, address).map(|copy| copy.body.to_vec()).as_deref() == body {
          return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
      }
      panic!("{address} is not kept as it should be");
    }
  }

  fn kept(folder: &Folder) -> Arc<Kept> {
    Arc::new(Kept::with(Some(folder.0.clone()), 128 << 20))
  }

  fn part(n: u32) -> String {
    format!("/w/12/page.html/{n}?ex=1&hm=a")
  }

  fn noise(size: usize) -> Vec<u8> {
    (0..size as u32).map(|n| (n.wrapping_mul(2_654_435_761) >> 13) as u8).collect()
  }

  /// A page with three pictures, drawn with a kit of the usual size.
  fn publish(hub: &Fake) -> Vec<String> {
    hub.has(FRAME, "<script></script>");
    let mut files = vec![];
    for (name, size) in [("kit.css", 36_000), ("kit.js", 43_000), ("briefing.js", 21_000), ("viewer.js", 10_000), ("pinch.js", 17_000), ("fonts/inter-latin-wght.woff2", 48_000)] {
      files.push((format!("/kit/v3/{name}"), noise(size)));
    }
    files.extend([180_000, 90_000, 400_000].iter().enumerate().map(|(n, size)| (part(n as u32), noise(*size))));
    files.into_iter().map(|(address, file)| { hub.has(&address, file); address }).collect()
  }

  #[tokio::test]
  async fn a_page_opened_again_asks_the_hub_for_nothing_that_stays_the_same() {
    let folder = Folder::new("again");
    let mut bytes = vec![];
    for keeps in [false, true] {
      let device = Device::new(if keeps { kept(&folder) } else { Arc::new(Kept::with(None, 0)) }, "one").await;
      let addresses = publish(&device.hub);
      for opening in 1..=2 {
        device.gets(FRAME).await;
        for address in &addresses {
          let file = device.hub.files.lock().unwrap()[address].clone();
          assert!(device.gets(address).await == file, "{address}");
          if keeps {
            device.holds(address, Some(&file)).await;
          }
        }
        // The questions behind the kit's files.
        for _ in 0..3000 {
          if device.hub.asked.lock().unwrap().len() == if keeps && opening == 2 { 7 } else { 10 } {
            break;
          }
          tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let asked = device.hub.asked();
        bytes.push(asked.iter().map(|(.., n)| n).sum::<usize>());
        if keeps && opening == 2 {
          assert_eq!(asked.len(), 7, "{asked:?}");
          assert!(asked.iter().all(|(address, status, _)| address == FRAME || (address.starts_with("/kit/") && *status == 304)), "{asked:?}");
        }
      }
    }
    println!("bytes there and back: nothing kept {} then {}, kept {} then {}", bytes[0], bytes[1], bytes[2], bytes[3]);
    assert!(bytes[1] > 700_000 && bytes[3] < 5_000, "{bytes:?}");
  }

  #[tokio::test]
  async fn a_change_to_the_kit_shows_at_the_next_opening_and_a_file_it_no_longer_has_goes() {
    let folder = Folder::new("kit");
    let device = Device::new(kept(&folder), "one").await;
    let at = "/kit/v3/kit.js";
    device.hub.has(at, "one");
    assert_eq!(device.gets(at).await, b"one");
    device.holds(at, Some(b"one")).await;
    device.hub.has(at, "another");
    assert_eq!(device.gets(at).await, b"one");
    device.holds(at, Some(b"another")).await;
    let answer = device.asks(Method::GET, at, &[]).await;
    assert_eq!((answer.headers()["cache-control"].to_str().unwrap(), answer.headers()["access-control-allow-origin"].to_str().unwrap()), ("no-cache", "*"));
    assert_eq!(answer.body().as_ref(), b"another");
    // The web view has it already.
    let same = device.asks(Method::GET, at, &[("if-none-match", &tag(b"another"))]).await;
    assert_eq!((same.status(), same.body().len()), (StatusCode::NOT_MODIFIED, 0));
    device.hub.gone(at);
    device.gets(at).await;
    device.holds(at, None).await;
    assert_eq!(device.asks(Method::GET, at, &[]).await.status(), StatusCode::NOT_FOUND);
  }

  #[tokio::test]
  async fn a_page_is_always_asked_for_and_one_that_is_gone_takes_its_parts_along() {
    let folder = Folder::new("gone");
    let device = Device::new(kept(&folder), "one").await;
    for address in [PAGE, FRAME, &part(0), &part(1)] {
      device.hub.has(address, "x");
      device.gets(address).await;
    }
    device.holds(&part(0), Some(b"x")).await;
    device.holds(&part(1), Some(b"x")).await;
    device.hub.asked();
    device.gets(PAGE).await;
    device.gets(FRAME).await;
    assert_eq!(device.hub.asked().iter().map(|(address, ..)| address.as_str()).collect::<Vec<_>>(), [PAGE, FRAME]);
    assert_eq!(folder.names().len(), 2);
    for address in [PAGE, FRAME, &part(0), &part(1)] {
      device.hub.gone(address);
    }
    assert_eq!(device.asks(Method::GET, FRAME, &[]).await.status(), StatusCode::NOT_FOUND);
    assert!(folder.names().is_empty());
    assert_eq!(device.asks(Method::GET, &part(0), &[]).await.status(), StatusCode::NOT_FOUND);
  }

  #[tokio::test]
  async fn a_kept_file_is_given_in_parts_as_the_hub_gives_it() {
    let folder = Folder::new("range");
    let device = Device::new(kept(&folder), "one").await;
    let (at, file) = (part(0), noise(1000));
    device.hub.has(&at, file.clone());
    let said = |answer: &Response<Cow<'static, [u8]>>| (answer.status().as_u16(), answer.headers().get("content-range").map(|v| v.to_str().unwrap().to_string()), answer.body().to_vec());
    // A part is the hub's answer and is not kept for the whole.
    let some = device.asks(Method::GET, &at, &[("range", "bytes=0-1")]).await;
    assert_eq!(said(&some), (206, Some("bytes 0-1/1000".into()), file[..2].to_vec()));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(folder.names().is_empty());
    // All of it from its beginning on is the file.
    let all = device.asks(Method::GET, &at, &[("range", "bytes=0-")]).await;
    assert_eq!(said(&all), (206, Some("bytes 0-999/1000".into()), file.clone()));
    device.holds(&at, Some(&file)).await;
    device.hub.asked();
    for (range, from, to) in [("bytes=0-1", 0, 2), ("bytes=10-19", 10, 20), ("bytes=990-5000", 990, 1000), ("bytes=-5", 995, 1000), ("bytes=0-", 0, 1000)] {
      let answer = device.asks(Method::GET, &at, &[("range", range)]).await;
      assert_eq!(said(&answer), (206, Some(format!("bytes {from}-{}/1000", to - 1)), file[from..to].to_vec()), "{range}");
      assert_eq!(answer.headers()["content-length"], (to - from).to_string());
      assert_eq!((&answer.headers()["content-type"], &answer.headers()["content-security-policy"]), (&HeaderValue::from_static("image/png"), &HeaderValue::from_static("default-src 'none'; sandbox")));
    }
    for range in ["bytes=1000-", "bytes=9-3", "bytes=-0"] {
      assert_eq!(said(&device.asks(Method::GET, &at, &[("range", range)]).await), (416, Some("bytes */1000".into()), vec![]), "{range}");
    }
    for range in ["bytes=-", "bytes=0-1,4-5", "items=0-1"] {
      assert_eq!(said(&device.asks(Method::GET, &at, &[("range", range)]).await), (200, None, file.clone()), "{range}");
    }
    assert!(device.hub.asked().is_empty());
  }

  #[tokio::test]
  async fn a_film_that_plays_is_asked_for_by_pieces_and_never_whole() {
    let device = Device::new(Arc::new(Kept::with(None, 0)), "one").await;
    let (at, film) = (part(0), noise(6 << 20));
    device.hub.has(&at, film.clone());
    let mut read = Vec::new();
    while read.len() < 1 << 20 {
      let range = format!("bytes={}-{}", read.len(), read.len() + 9_999);
      let answer = device.asks(Method::GET, &at, &[("range", &range)]).await;
      assert_eq!((answer.status(), answer.headers()["content-security-policy"].to_str().unwrap()), (StatusCode::PARTIAL_CONTENT, "default-src 'none'; sandbox"));
      read.extend_from_slice(answer.body());
    }
    assert!(read == film[..read.len()]);
    let asked = device.hub.asked();
    assert!(asked.len() <= 9 && asked.iter().all(|(_, status, size)| *status == 206 && *size < 300_000), "{asked:?}");
    // Played once more later: the hub says that it is still his, and gives none of it again. (What was asked for ahead comes first.)
    tokio::time::sleep(Duration::from_millis(100)).await;
    device.hub.asked();
    device.pieces.ages();
    for start in [0, 9_999, 500_000] {
      let answer = device.asks(Method::GET, &at, &[("range", &format!("bytes={start}-{}", start + 9_999))]).await;
      assert!(answer.body()[..] == film[start..start + 10_000]);
    }
    let asked = device.hub.asked();
    assert!(asked.len() == 1 && asked[0].1 == 206 && asked[0].2 < 1000, "{asked:?}");
    // From here to the end, as a player begins: a part of it, not six megabytes at once.
    let open = device.asks(Method::GET, &at, &[("range", "bytes=0-")]).await;
    assert_eq!(open.headers()["content-range"].to_str().unwrap(), "bytes 0-4194303/6291456");
    // A hub that restarts says nothing of the file: it still counts as played (the player's ask waits, `until_back`), and is here after.
    device.pieces.ages();
    device.hub.restarts.store(true, std::sync::atomic::Ordering::Relaxed);
    assert_eq!(device.asks(Method::GET, &at, &[("range", "bytes=0-9")]).await.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(device.pieces.played(&at));
    device.hub.restarts.store(false, std::sync::atomic::Ordering::Relaxed);
    device.hub.asked();
    assert!(device.asks(Method::GET, &at, &[("range", "bytes=0-9")]).await.body()[..] == film[..10]);
    let asked = device.hub.asked();
    assert!(asked.len() == 1 && asked[0].2 < 1000, "{asked:?}");
    // The link has ended: the hub's own word, and no piece of before.
    device.pieces.ages();
    device.hub.gone(&at);
    assert_eq!(device.asks(Method::GET, &at, &[("range", "bytes=0-9")]).await.status(), StatusCode::NOT_FOUND);
  }

  #[tokio::test]
  async fn what_one_hub_gave_is_not_shown_at_another_nor_after_this_device_left() {
    let folder = Folder::new("hubs");
    let kept = kept(&folder);
    let (one, two) = (Device::new(kept.clone(), "one").await, Device::new(kept.clone(), "two").await);
    let at = part(0);
    one.hub.has(&at, "of one");
    two.hub.has(&at, "of two");
    assert_eq!(one.gets(&at).await, b"of one");
    one.holds(&at, Some(b"of one")).await;
    assert_eq!(two.gets(&at).await, b"of two");
    two.holds(&at, Some(b"of two")).await;
    kept.leave("one");
    assert!(folder.names().is_empty());
    one.hub.asked();
    one.gets(&at).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!((one.hub.asked().len(), folder.names().len()), (1, 0));
  }

  #[test]
  fn what_is_kept_is_what_the_hub_says_and_never_the_page_itself() {
    let says = |address: &str, rule: &'static str, tag: bool| {
      let mut headers = HeaderMap::from_iter([(header::CACHE_CONTROL, HeaderValue::from_static(rule))]);
      if tag {
        headers.insert(header::ETAG, HeaderValue::from_static("\"a\""));
      }
      keeps(address, &headers)
    };
    let (good, behind) = ("private, max-age=31536000, immutable", "public, max-age=0, stale-while-revalidate=31536000");
    assert_eq!(says("/w/12/p.html/0?ex=1", good, false), Some(Keep::Good));
    assert_eq!(says("/kit/v9/kit.js", good, false), Some(Keep::Good));
    assert_eq!(says("/kit/v3/kit.js?parts", behind, true), Some(Keep::AskBehind));
    for (address, rule, tag) in [
      ("/w/12/p.html?ex=1", good, true),
      ("/w/12/p.html/frame", good, true),
      ("/w/12/p.html/0/1", good, true),
      ("/w/x/p.html/0", good, true),
      ("/w/12/p.html/0", "no-store", true),
      ("/w/12/p.html/0", "private, max-age=60", true),
      ("/kit/v3/kit.js", behind, false),
      ("/kit/v3/kit.js", "no-cache", true),
      ("/kit/latest/kit.js", "no-store", true),
    ] {
      assert_eq!(says(address, rule, tag), None, "{address} {rule}");
    }
  }

  #[test]
  fn a_no_store_from_the_hub_is_kept_for_the_kit() {
    assert_eq!(cache_rule("/kit/v1/missing.js", Some("no-store")), Some("no-store"));
    assert_eq!(cache_rule("/kit/latest/kit.js", Some("public, No-Store")), Some("public, No-Store"));
  }

  #[test]
  fn a_path_with_a_dot_segment_is_not_plain() {
    for path in ["/kit/v1/kit.js", "/w/123/page.html", "/kit/v1/fonts/inter.v2.woff2", "/w/123/..page.html"] {
      assert!(plain_path(path), "{path}");
    }
    for path in ["/kit/../w/123/page.html", "/kit/./kit.js", "/kit/%2e%2e/w/1/p.html", "/kit/%2E./w/1/p.html", "/kit/.%2e/w/1/p.html", "/w/123/%2e/page.html", "/kit/v1/.."] {
      assert!(!plain_path(path), "{path}");
    }
  }

  #[test]
  fn a_kit_file_is_asked_about_at_every_open_and_a_page_keeps_the_hubs_rule() {
    let hub = Some("public, max-age=0, stale-while-revalidate=31536000");
    assert_eq!(cache_rule("/kit/v3/kit.js", hub), Some("no-cache"));
    assert_eq!(cache_rule("/kit/v1/fonts/inter-latin-wght.woff2", None), Some("no-cache"));
    assert_eq!(cache_rule("/w/123/page.html", Some("private, max-age=31536000, immutable")), Some("private, max-age=31536000, immutable"));
    assert_eq!(cache_rule("/w/123/page.html", None), None);
  }

  #[test]
  fn only_the_paired_hubs_own_name_is_a_workspace_origin() {
    assert_eq!(port_of("", "hub.home.arpa"), Ok(None));
    assert_eq!(port_of("https://hub.home.arpa:8444", "hub.home.arpa"), Ok(Some(8444)));
    for other in ["https://evil.example:8444", "http://hub.home.arpa:8444", "https://hub.home.arpa", "https://hub.home.arpa:8444/x", "https://hub.home.arpa.evil.example:8444", "hub.home.arpa:8444"] {
      assert!(port_of(other, "hub.home.arpa").is_err(), "{other}");
    }
  }

  #[test]
  fn the_policy_keeps_its_sandbox_and_names_the_app_instead_of_the_hub() {
    let hub = "sandbox allow-scripts allow-forms allow-modals; default-src 'none'; script-src 'unsafe-inline' blob: https://hub.home.arpa:8443/kit/ https://desk.example.ts.net:8443/kit/; img-src data: blob: https://hub.home.arpa:8443/kit/; connect-src 'none'; form-action 'none'; frame-ancestors https://hub.home.arpa:8443 hub: https://hub.localhost";
    let app = rewrite_policy(hub);
    assert!(app.starts_with("sandbox allow-scripts allow-forms allow-modals; default-src 'none'; "));
    assert!(app.contains(&format!("script-src 'unsafe-inline' blob: {SELF_SOURCE};")));
    assert!(app.contains(&format!("img-src data: blob: {SELF_SOURCE};")));
    assert!(app.contains("connect-src 'none'; form-action 'none'"));
    assert!(app.ends_with(&format!("frame-ancestors {PAGE_SOURCE}")));
    assert!(!app.contains("hub.home.arpa") && !app.contains("ts.net"));
  }
}
