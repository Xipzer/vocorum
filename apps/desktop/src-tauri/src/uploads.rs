// A large file goes to the hub without ever sitting whole in memory. The web view hands a request
// body to the app in one piece, so the page sends the file in pieces instead, and the app passes
// them on to the hub as one request as they arrive:
//
//   POST   /app/upload            (content-type, x-filename)  -> { "id": ... }
//   PUT    /app/upload/<id>       one piece, in order          -> 204
//   POST   /app/upload/<id>/done                               -> the hub's own answer
//   DELETE /app/upload/<id>       give up                      -> 204
//
// A piece waits until the hub has taken the one before, so at most a few pieces are in memory.
// If the hub ends the request early (refused, connection lost) the next call gets its answer.
// An upload nobody feeds for ten minutes is dropped; the hub keeps nothing of a body cut short.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use bytes::Bytes;
use tauri::http::{header, Request, Response, StatusCode};
use tokio::sync::{mpsc, oneshot};

use crate::hub::HubError;
use crate::homes::Home;

const IDLE: Duration = Duration::from_secs(600);

type Reply = Response<Cow<'static, [u8]>>;
type Outcome = Result<(u16, String, Vec<u8>), String>;

struct Upload {
  pieces: mpsc::Sender<Result<Bytes, std::io::Error>>,
  outcome: oneshot::Receiver<Outcome>,
}

#[derive(Default)]
pub struct Uploads(Mutex<HashMap<String, Upload>>);

fn json(status: StatusCode, body: serde_json::Value) -> Reply {
  Response::builder()
    .status(status)
    .header(header::CONTENT_TYPE, "application/json")
    .header(header::CACHE_CONTROL, "no-store")
    .body(Cow::Owned(body.to_string().into_bytes()))
    .unwrap()
}

fn error(status: StatusCode, message: &str) -> Reply {
  json(status, serde_json::json!({ "error": message }))
}

// The hub was not reached, or the line broke.
fn lost(message: &str) -> Reply {
  let mut answer = json(StatusCode::BAD_GATEWAY, serde_json::json!({ "error": message, "reason": crate::hub::NO_CONNECTION }));
  crate::protocol::not_the_hubs(&mut answer);
  answer
}

fn empty() -> Reply {
  Response::builder().status(StatusCode::NO_CONTENT).body(Cow::Borrowed(&b""[..])).unwrap()
}

// The hub's answer, passed on as it is; or why there is none.
fn relay(outcome: Result<Outcome, oneshot::error::RecvError>) -> Reply {
  match outcome {
    Ok(Ok((status, content_type, body))) => Response::builder()
      .status(status)
      .header(header::CONTENT_TYPE, content_type)
      .header(header::CACHE_CONTROL, "no-store")
      .body(Cow::Owned(body))
      .unwrap(),
    Ok(Err(message)) => lost(&message),
    Err(_) => error(StatusCode::BAD_GATEWAY, "The upload stopped."),
  }
}

pub async fn handle(home: &Home, request: Request<Vec<u8>>) -> Reply {
  let path = request.uri().path().to_string();
  let method = request.method().as_str().to_string();
  let rest = path.strip_prefix("/app/upload").unwrap_or("").trim_start_matches('/');
  let (id, action) = rest.split_once('/').unwrap_or((rest, ""));

  if id.is_empty() {
    if method != "POST" {
      return error(StatusCode::METHOD_NOT_ALLOWED, "POST starts an upload");
    }
    let Some(hub) = home.signed_in() else { return error(StatusCode::UNAUTHORIZED, "Not signed in") };
    // A body that arrives in pieces cannot be sent a second time, so the token is checked first.
    let token = match hub.proved_token().await {
      Ok(token) => token,
      Err(HubError::Unreachable(message)) => return lost(&message),
      Err(e) => return error(StatusCode::BAD_GATEWAY, &e.message()),
    };
    let header_of = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
    let (pieces, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(2);
    let body = futures_util::stream::unfold(rx, |mut rx| async move {
      match tokio::time::timeout(IDLE, rx.recv()).await {
        Ok(Some(piece)) => Some((piece, rx)),
        Ok(None) => None,
        Err(_) => Some((Err(std::io::Error::other("the upload was left unfinished")), rx)),
      }
    });
    let mut call = hub.transfers.post(hub.url("/client/uploads")).bearer_auth(token).body(reqwest::Body::wrap_stream(body));
    call = call.header("content-type", header_of("content-type").unwrap_or_else(|| "application/octet-stream".into()));
    if let Some(name) = header_of("x-filename") {
      call = call.header("x-filename", name);
    }
    let (done, outcome) = oneshot::channel::<Outcome>();
    let goes_up = hub.line.heard.goes_up(usize::MAX);
    tauri::async_runtime::spawn(async move {
      let _goes_up = goes_up;
      let result = match call.send().await {
        Ok(response) => {
          let status = response.status().as_u16();
          let content_type = response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("application/json").to_string();
          response.bytes().await.map(|b| (status, content_type, b.to_vec())).map_err(|_| "The hub closed the connection.".to_string())
        }
        Err(_) => Err("Can't reach the hub. Check the connection and try again.".to_string()),
      };
      let _ = done.send(result);
    });
    // Only this app's own page can reach these routes, so a count is id enough.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed).to_string();
    home.uploads.0.lock().unwrap().insert(id.clone(), Upload { pieces, outcome });
    return json(StatusCode::OK, serde_json::json!({ "id": id }));
  }

  match (method.as_str(), action) {
    ("PUT", "") => {
      let Some(pieces) = home.uploads.0.lock().unwrap().get(id).map(|u| u.pieces.clone()) else { return error(StatusCode::NOT_FOUND, "No such upload") };
      if pieces.send(Ok(Bytes::from(request.into_body()))).await.is_ok() {
        return empty();
      }
      // The hub has already answered (or the connection went): pass that on.
      let upload = home.uploads.0.lock().unwrap().remove(id);
      match upload {
        Some(upload) => relay(upload.outcome.await),
        None => error(StatusCode::NOT_FOUND, "No such upload"),
      }
    }
    ("POST", "done") => {
      let Some(upload) = home.uploads.0.lock().unwrap().remove(id) else { return error(StatusCode::NOT_FOUND, "No such upload") };
      drop(upload.pieces);
      relay(upload.outcome.await)
    }
    ("DELETE", "") => {
      let upload = home.uploads.0.lock().unwrap().remove(id);
      if let Some(upload) = upload {
        let _ = upload.pieces.send(Err(std::io::Error::other("the upload was cancelled"))).await;
      }
      empty()
    }
    _ => error(StatusCode::NOT_FOUND, "Not found"),
  }
}
