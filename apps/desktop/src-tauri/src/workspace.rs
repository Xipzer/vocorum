// Workspace items (agents' own pages) inside the app. The hub serves a page at a signed link under
// /w/ and the starter kit under /kit/, on its workspace origin (its own origin today, a second port
// later), each page with a `sandbox` policy that leaves it no origin and no network. The app's web
// view cannot load the hub itself: only this Rust side trusts the hub's CA. So the app gives those
// pages a second scheme of its own, hubws://localhost (https://hubws.invalid on Windows), and
// fetches each request from the hub over the pinned connection, with no token and no cookies.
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

use tauri::http::{header, Request, Response, StatusCode};
use tauri::AppHandle;

use crate::hub::HubError;
use crate::homes::{shell, Home};
use crate::protocol::Answer;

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
/// app: here it is asked about at every open instead, with its ETag, and an unchanged file is a
/// 304. Nothing is lost offline by it: this scheme never keeps a page, so with the hub away the
/// frame draws nothing under any rule.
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

pub fn handle(app: &AppHandle, page: &str, request: Request<Vec<u8>>, responder: Answer) {
  let Some(home) = shell(app).of(page) else { return responder.respond(refuse(StatusCode::NOT_FOUND, "Not found.")) };
  tauri::async_runtime::spawn(async move { responder.respond(fetch(&home, request).await) });
}

async fn fetch(home: &Home, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
  let method = match request.method().as_str() {
    "GET" => reqwest::Method::GET,
    "HEAD" => reqwest::Method::HEAD,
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
  let path_and_query = request.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/");
  let asked = hub.asked(|http| {
    FORWARD.iter().filter_map(|name| Some((*name, request.headers().get(*name)?))).fold(http.request(method.clone(), format!("{origin}{path_and_query}")), |call, (name, value)| call.header(name, value.as_bytes()))
  });
  let away = |words| {
    let mut answer = refuse(StatusCode::BAD_GATEWAY, words);
    crate::protocol::not_the_hubs(&mut answer);
    answer
  };
  let response = match asked.await {
    Ok(response) => response,
    Err(HubError::Unreachable(_)) => return away("Can't reach the hub."),
    Err(_) => return refuse(StatusCode::BAD_GATEWAY, "Can't reach the hub."),
  };
  let mut out = Response::builder().status(response.status().as_u16());
  for name in RETURN {
    if name == "cache-control" {
      let hub = response.headers().get(name).and_then(|v| v.to_str().ok());
      if let Some(rule) = cache_rule(path, hub) {
        out = out.header(name, rule);
      }
    } else if let Some(value) = response.headers().get(name) {
      out = out.header(name, value.as_bytes());
    }
  }
  // A page without the hub's policy would not be sandboxed: it gets the strictest one instead.
  // The kit's own files carry none and need none (they are data to the page that loads them).
  match response.headers().get("content-security-policy").and_then(|v| v.to_str().ok()) {
    Some(policy) => out = out.header("content-security-policy", rewrite_policy(policy)),
    None if path.starts_with("/w/") => out = out.header("content-security-policy", format!("sandbox; default-src 'none'; frame-ancestors {PAGE_SOURCE}")),
    None => {}
  }
  match response.bytes().await {
    Ok(bytes) => out.body(Cow::Owned(Vec::from(bytes))).unwrap(),
    Err(_) => away("The hub closed the connection."),
  }
}

#[cfg(test)]
mod tests {
  use super::{cache_rule, plain_path, port_of, rewrite_policy, PAGE_SOURCE, SELF_SOURCE};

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
