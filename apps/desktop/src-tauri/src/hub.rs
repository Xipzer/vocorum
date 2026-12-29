// The app's connection to one hub. Every request goes out from here, never from
// the page: TLS trusts only the hub's own CA (pinned by its SHA-256 at pairing),
// the hub's name resolves to the address from the pairing link, and requests
// carry a short-lived bearer token instead of cookies. The token comes from
// signing the hub's challenge with this device's Ed25519 key, which stays in the
// OS keychain and never leaves the device.

use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, MutexGuard, Weak};
use std::task::{Context, Poll};
use std::time::Duration;

use base64::Engine;
use ed25519_dalek::{Signer, SigningKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::watch;

use crate::device_key::{keys, Why};
use crate::homes::Home;
use crate::line::{Carried, Heard, Line};
use crate::secrets::{self, Unreadable};
use crate::tries;
use crate::why;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::URL_SAFE_NO_PAD;
const STD64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HubConfig {
  pub name: String,
  pub address: String,
  pub port: u16,
  pub ca_der: String,
  pub ca_sha256: String,
  pub key_id: String,
  pub device_id: String,
  pub device_name: String,
  #[serde(default)]
  pub signed_out: bool,
  // The approval key's name in the Secure Enclave or Windows Hello, when this device has one.
  #[serde(default)]
  pub approval_tag: Option<String>,
  // What the device key is kept under, for a further hub (hubs.rs): two hubs may give the same key id. None: the key id.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub key_entry: Option<String>,
}

impl HubConfig {
  pub fn key_entry(&self) -> &str {
    self.key_entry.as_deref().unwrap_or(&self.key_id)
  }

  /// This device at this hub, and no other pairing.
  pub fn pairing(&self) -> String {
    format!("{}/{}", self.ca_sha256, self.device_id)
  }

  pub fn origin(&self) -> String {
    if self.port == 443 {
      format!("https://{}", self.name)
    } else {
      format!("https://{}:{}", self.name, self.port)
    }
  }

  pub fn socket(&self) -> Result<SocketAddr, String> {
    let ip: IpAddr = self.address.parse().map_err(|_| "Bad hub address".to_string())?;
    Ok(SocketAddr::new(ip, self.port))
  }

  fn file(dir: &Path) -> PathBuf {
    dir.join("hub.json")
  }

  pub fn load(dir: &Path) -> Option<HubConfig> {
    serde_json::from_slice(&std::fs::read(Self::file(dir)).ok()?).ok()
  }

  /// Whether a record is there, or may be: also one that cannot be read.
  pub fn written(dir: &Path) -> bool {
    Self::file(dir).try_exists().unwrap_or(true)
  }

  pub fn save(&self, dir: &Path) -> Result<(), String> {
    secrets::write_private(&Self::file(dir), &serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?)
  }

  pub fn remove(dir: &Path) {
    let _ = std::fs::remove_file(Self::file(dir));
  }
}

// What every connection to the hub has in common: only the hub's own CA is trusted, TLS 1.3 or 1.2.
// Which HTTP it then speaks is the caller's (ALPN), below.
fn tls_trust(ca_der: &[u8]) -> Result<rustls::ClientConfig, String> {
  let mut roots = rustls::RootCertStore::empty();
  roots.add(rustls::pki_types::CertificateDer::from(ca_der.to_vec())).map_err(|e| format!("Bad hub CA: {e}"))?;
  let provider = Arc::new(rustls::crypto::ring::default_provider());
  rustls::ClientConfig::builder_with_provider(provider)
    .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
    .map_err(|e| e.to_string())
    .map(|builder| builder.with_root_certificates(roots).with_no_client_auth())
}

/// For what is HTTP/1.1 by its nature: the hub's sockets (events, voice, the terminal: a WebSocket is
/// opened by an HTTP/1.1 upgrade, which a connection that agreed on HTTP/2 cannot carry), the Workspace
/// site proxy (sites.rs passes the page's own HTTP/1.1 bytes on), the updater's download and the
/// app's file transfers (Hub::transfers).
pub fn tls_config(ca_der: &[u8]) -> Result<rustls::ClientConfig, String> {
  let mut config = tls_trust(ca_der)?;
  config.alpn_protocols = vec![b"http/1.1".to_vec()];
  Ok(config)
}

/// For the app's requests to the hub (Hub::http): HTTP/2 where the hub speaks it, so every request in
/// flight shares one connection, and HTTP/1.1 where it does not. There was one configuration for the
/// requests and the sockets, and because a socket needs HTTP/1.1 it offered only that: each request in
/// flight then took a connection of its own, and a page that asks for many things at once opened a
/// burst of them (20 to 309 TLS connections at once in the hub's journal).
fn tls_config_for_requests(ca_der: &[u8]) -> Result<rustls::ClientConfig, String> {
  let mut config = tls_trust(ca_der)?;
  config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
  Ok(config)
}

pub struct Hub {
  pub config: HubConfig,
  /// For the sockets and the proxy: HTTP/1.1 only (tls_config).
  pub tls: Arc<rustls::ClientConfig>,
  /// The app's requests to the hub.
  pub line: Line,
  /// What the app fetches for itself while he waits for nothing (gives_way.rs). A connection of its own, for on the one above
  /// the hub sends up to 2 MB ahead of what is read: this one at most 32 KB, a quarter of a second of a line of 1 Mbit/s.
  behind: Line,
  /// Files on their way to the hub (uploads.rs, photos.rs), on connections of their own, HTTP/1.1.
  /// On the one HTTP/2 connection a long upload would share a TCP stream with everything the page
  /// asks: on a slow link the upload's bytes already handed to the system go first, and one lost
  /// packet holds every request behind it. Apart, a 1 GB video cannot make a chat slow to open.
  pub transfers: reqwest::Client,
  dir: PathBuf,
  signs: Signs,
  /// Itself, for the sign-in, which nobody's request holds.
  me: Weak<Hub>,
  /// The line these connections went over is known to be dead: nothing on them is answered any more.
  dead: tokio::sync::watch::Sender<bool>,
  /// When others took the place of these connections.
  passed: tokio::sync::watch::Sender<Option<std::time::Instant>>,
  /// What the last try for a connection told of the hub's computer.
  tries: Arc<why::Tries>,
}

/// The session the hub gave this app, and when to ask for the next one: a time of day on this
/// device's clock (milliseconds since 1970), which each use compares with the clock. Not a wait
/// counted from the sign-in: the clock a wait is counted on stops while a laptop or phone sleeps (and
/// runs slow on some virtual machines), so the wait ended after the session had.
#[derive(Clone)]
struct Session {
  token: String,
  // The clock at the sign-in, and when to ask again (none: the hub named no end).
  issued: i64,
  renew: Option<i64>,
}

impl Session {
  fn signed_in(token: String, expires_at: Option<i64>, now: i64) -> Self {
    Session { token, issued: now, renew: expires_at.and_then(|end| renew_at(end, now)) }
  }

  /// Whether to ask for the next session now. Also when the clock reads earlier than it did at the
  /// sign-in: it was set back, and a renewal time then far ahead must not come to mean never.
  fn due(&self, now: i64) -> bool {
    self.renew.is_some_and(|at| now >= at || now < self.issued)
  }

  // After a renewal that failed: asked again a minute on, by the clock as it reads now.
  fn retry(&mut self, now: i64) {
    self.issued = now;
    self.renew = Some(now + 60_000);
  }
}

/// The session and the one sign-in for the next. That runs by itself, and whoever needs a token waits for what comes of it:
/// each request once signed in for all behind a lock, and one that was not run any more (protocol.rs) held up the whole app.
#[derive(Clone, Default)]
struct Signs(Arc<std::sync::Mutex<Signed>>);

#[derive(Default)]
struct Signed {
  session: Option<Session>,
  /// What comes of the sign-in on its way: the token, or why there is none.
  comes: Option<watch::Receiver<Option<Result<String, HubError>>>>,
}

impl Signs {
  fn now(&self) -> MutexGuard<'_, Signed> {
    self.0.lock().unwrap_or_else(|e| e.into_inner())
  }

  /// A valid token, signing in first when there is none or the one held is near its end. A renewal that fails or gets no
  /// answer within `limit` leaves the held one in use: it may still be good, and the hub says when it is not.
  async fn token<F>(&self, limit: Duration, sign_in: impl FnOnce() -> F) -> Result<String, HubError>
  where
    F: std::future::Future<Output = Result<Session, HubError>> + Send + 'static,
  {
    let (held, mut comes) = {
      let mut now = self.now();
      let held = match &now.session {
        Some(session) if !session.due(clock_ms()) => return Ok(session.token.clone()),
        session => session.as_ref().map(|session| session.token.clone()),
      };
      // One that broke off tells nothing any more.
      let comes = now.comes.take().filter(|comes| comes.has_changed().is_ok()).unwrap_or_else(|| self.begins(sign_in()));
      now.comes = Some(comes.clone());
      (held, comes)
    };
    let comes = async {
      let said = comes.wait_for(Option::is_some).await.ok().and_then(|said| said.clone());
      said.unwrap_or_else(|| Err(HubError::Other("The sign-in broke off. Try again.".into())))
    };
    let Some(held) = held else { return comes.await };
    match tokio::time::timeout(limit, comes).await {
      Ok(Ok(token)) => Ok(token),
      _ => {
        self.later(&held);
        Ok(held)
      }
    }
  }

  fn begins(&self, sign_in: impl std::future::Future<Output = Result<Session, HubError>> + Send + 'static) -> watch::Receiver<Option<Result<String, HubError>>> {
    let (signs, (tell, comes)) = (self.clone(), watch::channel(None));
    tokio::spawn(async move {
      let said = tokio::time::timeout(SIGN_IN_LIMIT, sign_in).await.unwrap_or_else(|_| Err(no_way()));
      let mut now = signs.now();
      now.comes = None;
      let said = said.map(|session| now.session.insert(session).token.clone());
      // Within the lock: who asks from here on finds the session, or begins anew.
      tell.send_replace(Some(said));
    });
    comes
  }

  /// A renewal that came to nothing is not asked for at every request: at the next one a minute on.
  fn later(&self, held: &str) {
    if let Some(session) = self.now().session.as_mut().filter(|session| session.token == held) {
      session.retry(clock_ms());
    }
  }

  /// Drops `stale` so that the next one who asks signs in; another may already have.
  fn invalidate(&self, stale: &str) {
    let mut now = self.now();
    if now.session.as_ref().is_some_and(|session| session.token == stale) {
      now.session = None;
    }
  }
}

// This device's clock, in milliseconds since 1970.
pub(crate) fn clock_ms() -> i64 {
  std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// When the app asks for a new session, from the end the hub named (`expires_at`, milliseconds since
/// 1970) and this device's clock: a little before the end, so no request is ever sent with a session
/// that has just run out (the hub's sessions last 12 h; a request in the seconds after their end was
/// answered 401, and a route that cannot repeat itself lost its turn). None when the clocks disagree
/// so far that the end is not ahead: such a device finds out by the 401.
fn renew_at(expires_at: i64, now: i64) -> Option<i64> {
  let life = expires_at.checked_sub(now).filter(|ms| *ms > 0)?;
  Some(expires_at - (life / 10).min(5 * 60_000))
}

/// Whether the hub's answer on the status route says the token sent is not a session (any more).
fn session_ended(status: reqwest::StatusCode, body: &[u8]) -> bool {
  status == reqwest::StatusCode::UNAUTHORIZED
    || serde_json::from_slice::<serde_json::Value>(body).ok().and_then(|v| v.get("signedIn").and_then(serde_json::Value::as_bool)) == Some(false)
}

#[derive(Clone, Debug)]
pub enum HubError {
  Unreachable(String),
  Removed(String),
  /// Nobody on the hub has this account any more, nor does it know this device's key (`not-enrolled`, src/auth.ts): what the app kept goes.
  NotAMember(String),
  /// The hub answered with this HTTP status and refused. The status is kept beside the words, so
  /// whoever passes the refusal on can say it as a number and nobody has to read it out of them.
  Answered(u16, String),
  /// The system's key store cannot give the sign-in key now: the device is locked, or nobody can be asked.
  KeyLocked(String),
  /// It did not give it: the person has to allow it.
  KeyWithheld(String),
  /// What answers does not hold the certificate this app was paired with: the hub was moved or set up anew, or it is not the hub.
  Certificate(String),
  Other(String),
}

const NOT_A_MEMBER: &str = "not-a-member";
/// The app did not reach the hub. Said by itself, never by the hub: also as the header APP_SAYS on such an answer.
pub const NO_CONNECTION: &str = "no-connection";
/// Of a change that went out and was not answered: it may have been made. As the page says it itself (UNSURE in
/// web/src/failure.ts), which knows it by these words.
pub const UNANSWERED: &str = "The hub did not answer. The change may have been made: check before trying again.";
pub const APP_SAYS: &str = "x-vocorum-app";
/// The page's word with a change that it asks again by itself and that then is still one: the hub knows it, or the same again
/// changes nothing (web/src/writes.ts). It does not wait on an old line until that is proven dead.
const AGAIN: &str = "x-vocorum-again";
/// Which key this app holds, said with every request (`nobodys` in src/auth.ts).
pub const KEY_HEADER: &str = "x-vocorum-key";

impl HubError {
  pub fn message(&self) -> String {
    match self {
      HubError::Unreachable(m) | HubError::Removed(m) | HubError::NotAMember(m) | HubError::Answered(_, m) | HubError::KeyLocked(m) | HubError::KeyWithheld(m) | HubError::Certificate(m) | HubError::Other(m) => m.clone(),
    }
  }

  /// The same as a code for the page, which then says what to do in place of "Can't reach the hub".
  pub fn reason(&self) -> Option<&'static str> {
    match self {
      HubError::KeyLocked(_) => Some("key-locked"),
      HubError::KeyWithheld(_) => Some("key-withheld"),
      HubError::NotAMember(_) => Some(NOT_A_MEMBER),
      HubError::Certificate(_) => Some("certificate"),
      HubError::Unreachable(_) => Some(NO_CONNECTION),
      _ => None,
    }
  }
}

/// The words for an answer of the hub that is not a success: the hub's own reason when it gave one,
/// as it gives it to the page. The one place they are made (there were three wordings of the same
/// thing, and the page told them apart by reading them).
pub fn refused_words(status: reqwest::StatusCode, body: &[u8]) -> String {
  serde_json::from_slice::<serde_json::Value>(body)
    .ok()
    .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
    .unwrap_or_else(|| format!("The hub answered {}.", status.as_u16()))
}

// What an answer of the hub that is not a success means.
fn refusal(status: reqwest::StatusCode, body: &[u8]) -> HubError {
  let message = refused_words(status, body);
  if status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::UNAUTHORIZED {
    let reason = serde_json::from_slice::<serde_json::Value>(body).ok().and_then(|v| v.get("reason").and_then(|r| r.as_str().map(str::to_string)));
    if status == reqwest::StatusCode::FORBIDDEN && reason.as_deref() == Some("not-enrolled") {
      return HubError::NotAMember(message);
    }
    return HubError::Removed(message);
  }
  if status == reqwest::StatusCode::NOT_FOUND {
    return HubError::Other("This hub is too old for the app. Update Vocorum on the hub machine.".into());
  }
  HubError::Answered(status.as_u16(), message)
}

// The paired certificate at the wrong time: this device's clock is off, or the hub ran on for longer than it holds.
fn out_of_date(text: &str) -> bool {
  text.contains("certificate expired") || text.contains("certificate not valid yet")
}

/// A change on a connection that ended: it had gone out, and the hub may have made it.
pub fn unanswered() -> HubError {
  HubError::Unreachable(UNANSWERED.into())
}

fn unreachable(error: reqwest::Error) -> HubError {
  let mut text = error.to_string();
  let mut source = std::error::Error::source(&error);
  while let Some(s) = source {
    text = format!("{text}: {s}");
    source = s.source();
  }
  eprintln!("[vocorum] hub request failed: {text}");
  if out_of_date(&text) {
    return HubError::Other("By this device's clock the hub's certificate is out of date. Check this device's date and time. If they are right, restart the hub.".into());
  }
  if text.contains("certificate") || text.contains("UnknownIssuer") || text.contains("NotValidForName") {
    return HubError::Certificate("The hub's certificate has changed since this app was paired. If you didn't change the hub, don't continue. Otherwise pair the app again.".into());
  }
  no_way()
}

fn no_way() -> HubError {
  HubError::Unreachable("Can't reach the hub. Check the connection and try again.".into())
}

impl Hub {
  pub fn new(config: HubConfig, dir: &Path) -> Result<Arc<Hub>, String> {
    Ok(Self::made(config, dir)?.held())
  }

  /// Whoever has it holds it with others: it signs in by itself.
  fn held(self) -> Arc<Hub> {
    Arc::new_cyclic(|me| Hub { me: me.clone(), ..self })
  }

  fn made(config: HubConfig, dir: &Path) -> Result<Hub, String> {
    let ca = STD64.decode(&config.ca_der).map_err(|_| "Bad saved CA".to_string())?;
    let tls = Arc::new(tls_config(&ca)?);
    let trusted = tls_config_for_requests(&ca)?;
    let shared = |ahead: Option<u32>| {
      let (named, trusted) = (config.clone(), trusted.clone());
      Line::new(move || {
        Self::client(&named, trusted.clone())?
          .http2_initial_stream_window_size(ahead)
          // Line lets it go, and never while an answer is still coming.
          .pool_idle_timeout(None)
          .build()
          .map_err(|e| e.to_string())
      })
    };
    let (line, mut behind) = (shared(None)?, shared(Some(32 * 1024))?);
    // One line to the hub, whichever connection brings something.
    behind.heard = line.heard.clone();
    let transfers = Self::client(&config, (*tls).clone())?.http1_only().build().map_err(|e| e.to_string())?;
    Ok(Hub { config, tls, line, behind, transfers, dir: dir.to_path_buf(), signs: Default::default(), me: Weak::new(), dead: tokio::sync::watch::channel(false).0, passed: tokio::sync::watch::channel(None).0, tries: Default::default() })
  }

  // What both of the app's HTTP clients share; `tls` says which HTTP they offer the hub.
  fn client(config: &HubConfig, tls: rustls::ClientConfig) -> Result<reqwest::ClientBuilder, String> {
    Ok(
      reqwest::Client::builder()
        .tls_backend_preconfigured(tls)
        .resolve(&config.name, config.socket()?)
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(8))
        // When the phone's network changes (Wi-Fi off, Tailscale carrying on over cellular), a kept
        // connection can be dead with nothing to say so, and a request on it waited minutes for TCP
        // to give up (2 min 38 s with nothing reaching the hub). A connection now proves
        // itself every 10 s when quiet, so a dead one fails in about 25 s, and a kept connection is
        // dropped after 30 s unused, so the next request opens a fresh one. No read timeout: a large
        // upload hears nothing back until it is sent, which can take longer than any fixed limit.
        .tcp_keepalive(PROVES.0)
        .tcp_keepalive_interval(PROVES.1)
        .tcp_keepalive_retries(PROVES.2)
        .pool_idle_timeout(Duration::from_secs(30))
        // Only on HTTP/1.1, where a request in flight has a connection to itself (a hub that does not
        // speak HTTP/2 yet, and the transfers): six stay open between bursts, as a browser keeps for
        // one host, where four made the fifth and sixth request of each burst connect again. On
        // HTTP/2 there is one connection and nothing to keep beside it.
        .pool_max_idle_per_host(6),
    )
  }

  /// The same hub with a new connection pool (and the token it holds): the kept connections of the
  /// old one may be dead after a network change and would take ~25 s to say so. For the same reason a sign-in on those stays
  /// with them: this one signs in for itself.
  pub fn fresh(&self) -> Result<Arc<Hub>, String> {
    let mut hub = Self::made(self.config.clone(), &self.dir)?;
    // What still comes over the old connections comes over the same line.
    hub.line.heard = self.line.heard.clone();
    hub.behind.heard = self.line.heard.clone();
    hub.tries = self.tries.clone();
    let session = self.signs.now().session.clone();
    hub.signs.now().session = session;
    Ok(hub.held())
  }

  /// Nothing seems to come over these connections any more: what still waits on one hears so now, not when TCP gives up. A
  /// change only where its connection does not answer a question either: a hub that stood still answers on the new line and
  /// on this one in the same moment, and may be at work on it.
  pub fn over(&self) {
    self.dead.send_replace(true);
  }

  /// Others take the place of these connections from now on.
  pub fn pass(&self) {
    self.passed.send_replace(Some(std::time::Instant::now()));
  }

  /// Once the hub has said its first word on an event stream over the ones that took the place of these.
  async fn passed_on(&self) {
    let at = self.passed.subscribe().wait_for(Option::is_some).await.ok().and_then(|at| *at);
    self.line.heard.greeted_since(at.expect("the sender is held")).await;
  }

  /// One of the hub's sockets for a page (voice, a terminal), signed in once more if the hub wants that. The inner error is
  /// the status the hub refused it with.
  pub async fn socket(&self, path_and_query: &str) -> Result<Result<Socket, u16>, String> {
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Error};
    let mut again = true;
    loop {
      let token = self.token().await.map_err(|e| e.message())?;
      let mut request = format!("wss://{}:{}{path_and_query}", self.config.name, self.config.port).into_client_request().map_err(|e| e.to_string())?;
      request.headers_mut().insert("authorization", format!("Bearer {token}").parse().map_err(|_| "bad token")?);
      match greeted(request, self.config.socket()?, self.tls.clone(), &self.line.heard, GREETING).await? {
        Ok(socket) => return Ok(Ok(socket)),
        Err(Error::Http(response)) if response.status() == 401 && std::mem::take(&mut again) => self.invalidate(&token),
        Err(Error::Http(response)) => return Ok(Err(response.status().as_u16())),
        Err(error) => return Err(error.to_string()),
      }
    }
  }

  pub fn url(&self, path_and_query: &str) -> String {
    format!("{}{}", self.config.origin(), path_and_query)
  }

  fn stored_key(&self) -> impl FnOnce(bool) -> Result<Vec<u8>, Unreadable> + Send + 'static {
    let (dir, entry) = (self.dir.clone(), self.config.key_entry().to_string());
    move |may_ask| secrets::read(&dir, &entry, may_ask)
  }

  /// This device's key (device_key.rs).
  pub async fn signing_key(&self, why: Why) -> Result<Arc<SigningKey>, HubError> {
    keys().key(&self.dir, self.config.key_entry(), why, self.stored_key()).await.map_err(|e| match e {
      Unreadable::Refused(_) => HubError::KeyLocked(e.message()),
      Unreadable::Withheld(_) => HubError::KeyWithheld(e.message()),
      _ => HubError::Other(e.message()),
    })
  }

  pub fn key_missing(&self) -> bool {
    keys().missing(&self.dir, self.config.key_entry())
  }

  /// Whether the key store refuses the device key now: a new process could not sign in.
  pub async fn key_refused(&self) -> bool {
    keys().refused(&self.dir, self.config.key_entry(), self.stored_key()).await
  }

  /// The first step of handing the device key to the build an update brings (secrets::HandOver). It asks the
  /// key store itself, not `Keys`: an install that then fails leaves no refusal behind.
  #[cfg(target_os = "macos")]
  pub fn before_update(&self) -> Option<secrets::HandOver> {
    keys().hand_over(|| secrets::HandOver::before(&self.dir, self.config.key_entry())).unwrap_or_else(|error| {
      note(&self.dir, &format!("the update will not get the device key from this version, so macOS may ask for the password: {error}"));
      None
    })
  }

  /// A valid token (`Signs`).
  pub async fn token(&self) -> Result<String, HubError> {
    let me = self.me.clone();
    let sign_in = || async move { me.upgrade().ok_or_else(no_way)?.sign_in().await };
    self.signs.token(RENEWAL_LIMIT, sign_in).await
  }

  /// The hub took this one no more.
  pub fn invalidate(&self, stale: &str) {
    self.signs.invalidate(stale);
  }

  /// A token the hub has just taken, for the requests that cannot be sent a second time when the hub
  /// answers 401 (a body that arrives in pieces, the updater's own request). The status route answers
  /// 200 to any token and says in its body whether it is a session: one the hub no longer knows is
  /// dropped and the app signs in again. (Before, the callers only looked for a 401 there, which
  /// that route never gives, so an upload or an update check right after a session's end failed.)
  pub async fn proved_token(&self) -> Result<String, HubError> {
    let token = self.token().await?;
    let response = self.asked(|http| http.get(self.url("/client/auth/status")).bearer_auth(&token)).await?;
    let status = response.status();
    let body = response.bytes().await.map_err(unreachable)?;
    if !session_ended(status, &body) {
      return Ok(token);
    }
    self.invalidate(&token);
    self.token().await
  }

  // A request approval, signed with the approval key after the OS asks the person.
  pub async fn approve(&self, home: &Home, request_id: &str) -> Result<serde_json::Value, HubError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Options {
      challenge_id: String,
      challenge: String,
    }
    let Some(tag) = self.config.approval_tag.clone() else {
      return Err(HubError::Other("This device can't approve requests. Approve with a passkey in a browser instead.".into()));
    };
    if request_id.is_empty() || !request_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
      return Err(HubError::Other("Bad request id".into()));
    }
    let json = |v: serde_json::Value| {
      let mut headers = reqwest::header::HeaderMap::new();
      headers.insert(reqwest::header::CONTENT_TYPE, reqwest::header::HeaderValue::from_static("application/json"));
      (headers, v.to_string().into_bytes())
    };
    let read = |response: Carried| async move {
      let status = response.status();
      let body: serde_json::Value = response.json().await.map_err(unreachable)?;
      if status.is_success() {
        Ok(body)
      } else {
        Err(HubError::Other(body.get("error").and_then(|e| e.as_str()).unwrap_or("The hub refused the approval").to_string()))
      }
    };
    let (headers, body) = json(serde_json::json!({}));
    let options: Options = serde_json::from_value(read(self.send(reqwest::Method::POST, &format!("/client/requests/{request_id}/approve/options"), headers, body).await?).await?)
      .map_err(|e| HubError::Other(e.to_string()))?;
    let message = format!("vocorum-app-approve\n{}\n{}\n{}", options.challenge, request_id, self.config.key_id);
    let mut signed = home.sign("approve an agent's request", &tag, message).await.map_err(HubError::Other)?;
    signed.insert("challengeId".into(), options.challenge_id.into());
    signed.insert("keyId".into(), self.config.key_id.clone().into());
    let (headers, body) = json(serde_json::Value::Object(signed));
    read(self.send(reqwest::Method::POST, &format!("/client/requests/{request_id}/approve"), headers, body).await?).await
  }

  /// Seeing or changing a secret in the hub's vault (docs/secrets-vault.md): a fresh confirmation with
  /// this device's approval key, signed as an approval with the hub's `purpose` in place of a request id.
  /// `action` is reveal (POST .../reveal) or change (PUT /client/secrets/<name>); `body` carries the
  /// rest of the change (value, machines). Returns the hub's answer.
  pub async fn confirm_secret(&self, home: &Home, name: &str, action: &str, body: serde_json::Value) -> Result<serde_json::Value, HubError> {
    self.step_up(home, &format!("/client/secrets/{name}/confirm"), action, body).await
  }

  /// One confirm path for every step-up the hub asks for (secrets, the Dashboard's terminal): the
  /// hub's confirm route gives a challenge, this device's approval key signs it (Face ID, Touch ID,
  /// Windows Hello), and the follow-up call goes with the signature. Only the routes and actions of
  /// `step_up_route` can be confirmed, so a page cannot have the key sign anything else.
  pub async fn step_up(&self, home: &Home, route: &str, action: &str, body: serde_json::Value) -> Result<serde_json::Value, HubError> {
    let (method, path) = step_up_route(route, action).map_err(HubError::Other)?;
    self.confirmed(home, route, serde_json::json!({ "action": action }), None, &step_up_reason(route, action), method, &path, body).await
  }

  /// The number another device of his shows for a Dock act, and then his press here for it (dock-protocol.md 6e). Only what
  /// the hub calls a confirm for another device is signed this way.
  pub async fn dock_answer(&self, home: &Home, id: &str, digits: &str) -> Result<serde_json::Value, HubError> {
    let (ask, act) = dock_answer_routes(id).map_err(HubError::Other)?;
    self.confirmed(home, &ask, serde_json::json!({ "digits": digits }), Some("dock-for:"), "confirm a change to your docked chats", reqwest::Method::POST, &act, serde_json::Value::Null).await
  }

  // Asks `route` for a challenge with `ask`, has the approval key sign it, and makes the call it is for.
  #[allow(clippy::too_many_arguments)]
  async fn confirmed(&self, home: &Home, route: &str, ask: serde_json::Value, only: Option<&str>, act: &str, method: reqwest::Method, path: &str, body: serde_json::Value) -> Result<serde_json::Value, HubError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Confirm {
      challenge_id: String,
      challenge: String,
      purpose: String,
    }
    let Some(tag) = self.config.approval_tag.clone() else {
      return Err(HubError::Other("This device can't confirm with its own key. Use a passkey in a browser instead.".into()));
    };
    let json = |v: serde_json::Value| {
      let mut headers = reqwest::header::HeaderMap::new();
      headers.insert(reqwest::header::CONTENT_TYPE, reqwest::header::HeaderValue::from_static("application/json"));
      (headers, v.to_string().into_bytes())
    };
    let read = |response: Carried| async move {
      let status = response.status();
      let body: serde_json::Value = response.json().await.map_err(unreachable)?;
      if status.is_success() {
        Ok(body)
      } else {
        Err(HubError::Answered(status.as_u16(), body.get("error").and_then(|e| e.as_str()).unwrap_or("The hub refused it").to_string()))
      }
    };
    let (headers, payload) = json(ask);
    let confirm: Confirm = serde_json::from_value(read(self.send(reqwest::Method::POST, route, headers, payload).await?).await?)
      .map_err(|e| HubError::Other(e.to_string()))?;
    if only.is_some_and(|only| !confirm.purpose.starts_with(only)) {
      return Err(HubError::Other("The hub asked for another confirm than this".into()));
    }
    let message = format!("vocorum-app-approve\n{}\n{}\n{}", confirm.challenge, confirm.purpose, self.config.key_id);
    let signed = home.sign(act, &tag, message).await.map_err(HubError::Other)?;
    let mut out = match body {
      serde_json::Value::Object(map) => map,
      serde_json::Value::Null => serde_json::Map::new(),
      _ => return Err(HubError::Other("body must be an object".into())),
    };
    out.insert("challengeId".into(), confirm.challenge_id.into());
    out.insert("keyId".into(), self.config.key_id.clone().into());
    out.extend(signed);
    let (headers, payload) = json(serde_json::Value::Object(out));
    read(self.send(method, path, headers, payload).await?).await
  }

  /// This device leaves the hub for good: the hub revokes it (sessions, push, sockets), with this
  /// device's own key, as Settings, Devices does. Used whenever the app lets go of a pairing, so a
  /// device the app forgets never stays listed and active on the hub. At most 5 s; a hub that cannot
  /// be reached keeps the device, and its owner removes it in Settings.
  pub async fn retire(&self) -> Result<(), HubError> {
    let path = format!("/client/devices/{}", self.config.device_id);
    let sent = tokio::time::timeout(Duration::from_secs(5), self.send(reqwest::Method::DELETE, &path, reqwest::header::HeaderMap::new(), Vec::new()))
      .await
      .map_err(|_| HubError::Other("the hub did not answer in 5 s".into()))??;
    if sent.status().is_success() || sent.status() == reqwest::StatusCode::NOT_FOUND {
      Ok(())
    } else {
      Err(HubError::Answered(sent.status().as_u16(), refused_words(sent.status(), &[])))
    }
  }

  async fn sign_in(&self) -> Result<Session, HubError> {
    // Read once, for all the tries.
    let key = self.signing_key(Why::Clock).await?;
    // Everything the app asks waits behind this, so one that hangs is not waited out.
    let another = |standing, begun| tokio::time::sleep_until(begun + tries::stands(standing));
    let last_word = |error: &HubError| !matches!(error, HubError::Unreachable(_));
    let session = tries::first(&mut Vec::new(), false, || Box::pin(self.sign_in_with(&key)), last_word, another).await;
    session
  }

  async fn sign_in_with(&self, key: &SigningKey) -> Result<Session, HubError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Challenge {
      challenge_id: String,
      challenge: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Login {
      token: String,
      expires_at: Option<i64>,
    }
    let challenge: Challenge = self.post_json("/client/auth/app/challenge", &serde_json::json!({})).await?;
    let message = format!("vocorum-app-login\n{}\n{}", challenge.challenge, self.config.key_id);
    let signature = B64.encode(key.sign(message.as_bytes()).to_bytes());
    let login: Login = self
      .post_json("/client/auth/app/login", &serde_json::json!({ "challengeId": challenge.challenge_id, "keyId": self.config.key_id, "signature": signature }))
      .await?;
    Ok(Session::signed_in(login.token, login.expires_at, clock_ms()))
  }

  async fn post_json<T: serde::de::DeserializeOwned>(&self, path: &str, body: &serde_json::Value) -> Result<T, HubError> {
    // Signing in stands before everything else, so it never waits without an end.
    // It has no session yet, so it says which key it holds: only of a key the hub no longer knows does it hear `not-enrolled`.
    let response = self.asked(|http| http.post(self.url(path)).header(KEY_HEADER, &self.config.key_id).timeout(Duration::from_secs(20)).json(body)).await?;
    let status = response.status();
    let bytes = response.bytes().await.map_err(unreachable)?;
    if status.is_success() {
      return serde_json::from_slice(&bytes).map_err(|e| HubError::Other(format!("Unexpected answer from the hub: {e}")));
    }
    Err(refusal(status, &bytes))
  }

  /// One question over the shared connection. While another answer still comes in, a new connection that got no further in
  /// its time is tried again: the line is full, not gone, and what was asked over it never left this device.
  pub async fn asked(&self, ask: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder) -> Result<Carried, HubError> {
    self.over_line(&self.line, no_way, ask).await
  }

  /// Whether the hub is there: any answer of it. Without a session, so that it does not wait behind a sign-in that hangs, and a
  /// device the hub has removed hears it too.
  pub async fn there(&self) -> Result<reqwest::StatusCode, HubError> {
    // The page gives each up after 4 s, which does not end it here.
    let asked = self.asked(|http| http.head(self.url("/client/auth/status")).header(KEY_HEADER, &self.config.key_id).timeout(Duration::from_secs(8)));
    asked.await.map(|answer| answer.status())
  }

  /// `there` for the page, which takes four seconds without a word for a hub that is silent: it always hears something before
  /// that. The question itself goes on: a late answer still tells that the line is there.
  pub async fn looked(self: &Arc<Self>) -> Result<reqwest::StatusCode, HubError> {
    self.looks(Duration::from_millis(250), Duration::from_secs(3), why::IN_TIME, || self.why_here()).await
  }

  async fn looks(self: &Arc<Self>, soon: Duration, late: Duration, in_time: Duration, here: impl Fn() -> Option<&'static str>) -> Result<reqwest::StatusCode, HubError> {
    let (hub, to) = (self.clone(), self.config.socket().map_err(HubError::Other)?);
    let began = std::time::Instant::now();
    let mut asked = tokio::spawn(async move { hub.there().await });
    let mut said = tokio::time::timeout(soon, &mut asked).await;
    // An answer goes before what this device believes of itself: another way may lead there.
    if said.is_err() && here().is_none() {
      self.tries.knock(to, in_time);
      said = tokio::time::timeout(late - soon, &mut asked).await;
      if said.is_err() {
        self.tries.hangs(began);
      }
    }
    said.ok().and_then(Result::ok).unwrap_or_else(|| Err(no_way()))
  }

  fn why_here(&self) -> Option<&'static str> {
    let to = self.config.socket().ok()?;
    why::here(to.ip(), &crate::pairing::paths(to), crate::pairing::network().0)
  }

  /// Why the hub is not reached, where that is known (why.rs).
  pub fn why(&self) -> Option<&'static str> {
    let to = self.config.socket().ok()?;
    let paths = crate::pairing::paths(to);
    why::why(to.ip(), self.tries.last(&self.line.heard, &paths), &paths, crate::pairing::network().0)
  }

  /// `cut`: what is said of a question that had gone out.
  async fn over_line(&self, line: &Line, cut: fn() -> HubError, ask: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder) -> Result<Carried, HubError> {
    loop {
      let (http, over) = line.take().map_err(HubError::Other)?;
      let began = std::time::Instant::now();
      let ping = || crate::line::send(http.head(self.url("/client/auth/status")).header(KEY_HEADER, &self.config.key_id));
      let given_up = async {
        self.gone().await;
        if !crate::line::silent(&line.heard, began, GIVEN_UP, ping).await {
          std::future::pending::<()>().await;
        }
      };
      let answer = tokio::select! {
        answer = crate::line::send(ask(&http)) => answer,
        _ = crate::line::died(&line.heard, began, STILL, ping) => return Err(cut()),
        _ = given_up => return Err(cut()),
      };
      match answer {
        Ok(response) => return Ok(over.carries(response)),
        Err(error) if error.is_connect() && error.is_timeout() && line.heard.since(began) => continue,
        Err(error) => {
          let out = !error.is_connect();
          // Whether a connection that did not come in time was taken, the client does not say.
          if let (false, Ok(to)) = (error.is_timeout(), self.config.socket()) {
            let told = if why::refused(&error) { why::Told::Refused } else { why::Told::Nothing };
            self.tries.told(why::Try::new(began, crate::pairing::paths(to)), told);
          }
          return Err(match unreachable(error) {
            HubError::Unreachable(_) if out => cut(),
            other => other,
          });
        }
      }
    }
  }

  /// Once another connection has taken the place of this one.
  pub async fn gone(&self) {
    let _ = self.dead.subscribe().wait_for(|dead| *dead).await;
  }

  // One request with the bearer token; on 401 sign in once more and retry.
  // The body is shared, not copied, when a refused token makes it go again (an upload can be large).
  pub async fn send(&self, method: reqwest::Method, path_and_query: &str, headers: reqwest::header::HeaderMap, body: impl Into<bytes::Bytes>) -> Result<Carried, HubError> {
    self.send_over(&self.line, method, path_and_query, headers, body.into()).await
  }

  /// A file the app wants for itself. How fast it comes is up to who reads it.
  pub async fn behind(&self, path: &str, headers: reqwest::header::HeaderMap) -> Result<Carried, HubError> {
    self.send_over(&self.behind, reqwest::Method::GET, path, headers, Default::default()).await
  }

  async fn send_over(&self, line: &Line, method: reqwest::Method, path_and_query: &str, headers: reqwest::header::HeaderMap, body: bytes::Bytes) -> Result<Carried, HubError> {
    let mut retried = false;
    let _goes_up = line.heard.goes_up(body.len());
    let (writes, known) = (crate::protocol::writes(&method), headers.contains_key(AGAIN));
    let cut = if writes { unanswered } else { no_way };
    let again = !writes || known || crate::protocol::twice(&method, path_and_query);
    loop {
      let token = self.token().await?;
      let asked = self.over_line(line, cut, |http| {
        let request = http.request(method.clone(), self.url(path_and_query)).headers(headers.clone()).bearer_auth(&token);
        // A session that ran out while he is on another account is no removal: the hub looks at the key.
        request.header(KEY_HEADER, &self.config.key_id).body(body.clone())
      });
      let mut dead = self.dead.subscribe();
      let response = tokio::select! {
        response = asked => response?,
        _ = dead.wait_for(|dead| *dead), if again => return Err(cut()),
        _ = self.passed_on(), if known => return Err(cut()),
      };
      if response.status() == reqwest::StatusCode::UNAUTHORIZED && !retried {
        self.invalidate(&token);
        retried = true;
        continue;
      }
      return Ok(response);
    }
  }
}

pub type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<Tcp>>;

/// The connection under a socket to the hub. It tells when anything comes.
pub struct Tcp {
  tcp: tokio::net::TcpStream,
  heard: Heard,
}

/// What comes over `socket` is told to `heard` from now on.
pub fn tells(socket: &mut Socket, heard: &Heard) {
  use tokio_tungstenite::MaybeTlsStream;
  let tcp = match socket.get_mut() {
    MaybeTlsStream::Plain(tcp) => tcp,
    MaybeTlsStream::Rustls(tls) => tls.get_mut().0,
    _ => return,
  };
  tcp.heard = heard.clone();
}

impl AsyncRead for Tcp {
  fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
    let before = buf.filled().len();
    let read = Pin::new(&mut self.tcp).poll_read(cx, buf);
    if buf.filled().len() > before {
      self.heard.on_socket();
    }
    read
  }
}

impl AsyncWrite for Tcp {
  fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
    Pin::new(&mut self.tcp).poll_write(cx, buf)
  }
  fn poll_write_vectored(mut self: Pin<&mut Self>, cx: &mut Context<'_>, bufs: &[std::io::IoSlice<'_>]) -> Poll<std::io::Result<usize>> {
    Pin::new(&mut self.tcp).poll_write_vectored(cx, bufs)
  }
  fn is_write_vectored(&self) -> bool {
    self.tcp.is_write_vectored()
  }
  fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
    Pin::new(&mut self.tcp).poll_flush(cx)
  }
  fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
    Pin::new(&mut self.tcp).poll_shutdown(cx)
  }
}

/// How long an old connection may leave a small question without an answer, the hub being there again on a new one.
const STILL: Duration = Duration::from_secs(5);
/// The same for one that was given up (`Hub::over`): its event stream has left a question open for longer already.
const GIVEN_UP: Duration = Duration::from_secs(1);

/// A quiet connection is asked for a sign of life after the first time, then in rounds of the second, this many before it ends.
const PROVES: (Duration, Duration, u32) = (Duration::from_secs(10), Duration::from_secs(5), 3);

/// The same for a connection that is not the client's: after a sleep or a change of network nothing else tells that it is dead.
pub fn proves_itself(tcp: &tokio::net::TcpStream) {
  let keepalive = socket2::TcpKeepalive::new().with_time(PROVES.0).with_interval(PROVES.1).with_retries(PROVES.2);
  let _ = socket2::SockRef::from(tcp).set_tcp_keepalive(&keepalive);
}

pub const GREETING: Duration = Duration::from_secs(10);

/// A socket to the hub. One that takes the connection and then says nothing (a line that lets only small packets through)
/// is given up after `within`: nobody else would end that wait.
pub async fn greeted(request: tokio_tungstenite::tungstenite::handshake::client::Request, to: SocketAddr, tls: Arc<rustls::ClientConfig>, heard: &Heard, within: Duration) -> Result<Result<Socket, tokio_tungstenite::tungstenite::Error>, String> {
  let tcp = tokio::time::timeout(Duration::from_secs(8), tokio::net::TcpStream::connect(to)).await.map_err(|_| "connect timed out")?.map_err(|e| format!("connect failed: {e}"))?;
  let _ = tcp.set_nodelay(true);
  let greeting = tokio_tungstenite::client_async_tls_with_config(request, Tcp { tcp, heard: heard.clone() }, None, Some(tokio_tungstenite::Connector::Rustls(tls)));
  Ok(tokio::time::timeout(within, greeting).await.map_err(|_| "greeting timed out")?.map(|(socket, _)| socket))
}

// The end of a sign-in that nobody may be waiting for any more: against a hub that says nothing it begins one try after
// another, and each renewal of the connections would leave one such behind. Long enough for its two questions, 20 s each.
const SIGN_IN_LIMIT: Duration = Duration::from_secs(45);
// How long a request of the app waits for a renewal, at most: a hub that takes the connection and then says nothing would hold
// all of them, with a token that is still good for minutes.
const RENEWAL_LIMIT: Duration = Duration::from_secs(10);

const LOG_LIMIT: u64 = 64 * 1024;

/// The app's own short log, `shell.log` beside the hub record: for what leaves no trace anywhere else
/// (a windowed app's stderr goes nowhere on macOS and Windows). One line with its UTC time; past
/// LOG_LIMIT the older half goes.
pub fn note(dir: &Path, line: &str) {
  eprintln!("[vocorum] {line}");
  let file = dir.join("shell.log");
  let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
  let mut text = std::fs::read_to_string(&file).unwrap_or_default();
  if text.len() as u64 > LOG_LIMIT {
    let from = text.len() / 2;
    let from = text[from..].find('\n').map_or(text.len(), |i| from + i + 1);
    text = text[from..].to_string();
  }
  text.push_str(&format!("{} {line}\n", utc(secs)));
  let _ = std::fs::write(&file, text);
}

/// Seconds since 1970 as 2026-12-19T15:47:18Z (days to a date by Howard Hinnant's civil_from_days).
fn utc(secs: u64) -> String {
  let (days, rest) = ((secs / 86_400) as i64, secs % 86_400);
  let z = days + 719_468;
  let era = z.div_euclid(146_097);
  let doe = z.rem_euclid(146_097);
  let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
  let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  let mp = (5 * doy + 2) / 153;
  let (day, month) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
  let year = yoe + era * 400 + i64::from(month <= 2);
  format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

#[cfg(test)]
mod refusal_tests {
  use super::{refusal, HubError};
  use reqwest::StatusCode;

  #[test]
  fn a_refusal_keeps_the_status_the_hub_gave() {
    // With no reason of the hub's, the words name the status; the number is there without them.
    assert!(matches!(refusal(StatusCode::SERVICE_UNAVAILABLE, b"<html>"), HubError::Answered(503, m) if m == "The hub answered 503."));
    // With a reason, the words are the hub's and say no status at all.
    assert!(matches!(refusal(StatusCode::TOO_MANY_REQUESTS, br#"{"error":"Too many tries. Wait a minute."}"#), HubError::Answered(429, m) if m == "Too many tries. Wait a minute."));
    // A device the hub no longer accepts, and a hub without the route, as before.
    assert!(matches!(refusal(StatusCode::UNAUTHORIZED, b"{}"), HubError::Removed(_)));
    let gone = refusal(StatusCode::FORBIDDEN, br#"{"error":"Forbidden","reason":"not-enrolled"}"#);
    assert_eq!((gone.reason(), gone.message().as_str()), (Some("not-a-member"), "Forbidden"));
    // On that word the page deletes what it kept: only the hub's own 403 with exactly this reason says it.
    assert!(matches!(refusal(StatusCode::UNAUTHORIZED, br#"{"error":"x","reason":"not-enrolled"}"#), HubError::Removed(_)));
    // An older hub says this one at a sign-in without having looked at the key: he may only be on another account for now.
    assert!(matches!(refusal(StatusCode::FORBIDDEN, br#"{"error":"x","reason":"not-a-member"}"#), HubError::Removed(_)));
    assert!(matches!(refusal(StatusCode::FORBIDDEN, br#"{"error":"This device was removed."}"#), HubError::Removed(m) if m == "This device was removed."));
    assert!(matches!(refusal(StatusCode::NOT_FOUND, b""), HubError::Other(_)));
  }
}

#[cfg(test)]
mod socket_tests {
  use super::*;
  use tokio_tungstenite::tungstenite::client::IntoClientRequest;

  #[tokio::test]
  async fn a_hub_that_takes_the_connection_and_says_nothing_is_given_up() {
    let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let to = silent.local_addr().unwrap();
    let _held = tokio::spawn(async move {
      let held = silent.accept().await;
      tokio::time::sleep(Duration::from_secs(60)).await;
      drop(held);
    });
    let trust = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider())).with_safe_default_protocol_versions().unwrap();
    let tls = Arc::new(trust.with_root_certificates(rustls::RootCertStore::empty()).with_no_client_auth());
    let heard = Heard::new();
    let asked = greeted("wss://hub.example.com/client/voice".into_client_request().unwrap(), to, tls, &heard, Duration::from_millis(200));
    assert_eq!(tokio::time::timeout(Duration::from_secs(20), asked).await.expect("it still waits").err().as_deref(), Some("greeting timed out"));
  }

  #[tokio::test]
  async fn a_quiet_connection_is_asked_for_a_sign_of_life() {
    let hub = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tcp = tokio::net::TcpStream::connect(hub.local_addr().unwrap()).await.unwrap();
    assert!(!socket2::SockRef::from(&tcp).keepalive().unwrap());
    proves_itself(&tcp);
    assert!(socket2::SockRef::from(&tcp).keepalive().unwrap());
    #[cfg(target_os = "linux")]
    assert_eq!(socket2::SockRef::from(&tcp).tcp_keepalive_time().unwrap(), PROVES.0);
  }
}

#[cfg(test)]
mod session_tests {
  use super::{renew_at, session_ended, HubError, Session, Signs, SIGN_IN_LIMIT};
  use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
  use std::time::Duration;
  use tokio::time::{sleep, timeout};

  const LIMIT: Duration = Duration::from_secs(10);
  type Signed = Result<Session, HubError>;

  fn new() -> Signed {
    Ok(Session::signed_in("new".into(), None, 0))
  }

  /// One that is good for a while yet, and to be renewed.
  fn due() -> Signs {
    let signs = Signs::default();
    signs.now().session = Some(Session { token: "held".into(), issued: 0, renew: Some(0) });
    signs
  }

  #[tokio::test(start_paused = true)]
  async fn a_renewal_the_hub_never_answers_is_given_up_and_the_requests_behind_it_go_on() {
    // A hub that took the connection and says nothing: the sign-in never ends by itself.
    let (signs, silent) = (due(), std::future::pending::<Signed>);
    let all = futures_util::future::join_all((0..5).map(|_| signs.token(LIMIT, silent)));
    let all = timeout(LIMIT * 2, all).await.expect("nobody waits longer");
    assert!(all.into_iter().all(|token| token.unwrap() == "held"));
    // Not asked again at every request.
    assert_eq!(timeout(Duration::from_millis(1), signs.token(LIMIT, silent)).await.unwrap().unwrap(), "held");
    // One that answers in time is taken, one that fails is not.
    assert_eq!(due().token(LIMIT, || async { new() }).await.unwrap(), "new");
    assert_eq!(due().token(LIMIT, || async { Err(HubError::Other("no".into())) }).await.unwrap(), "held");
    // One that comes later is there for the next who asks.
    let signs = due();
    let late = || async {
      sleep(LIMIT * 2).await;
      new()
    };
    assert_eq!(signs.token(LIMIT, late).await.unwrap(), "held");
    sleep(LIMIT * 2).await;
    assert_eq!(signs.token(LIMIT, || async { panic!("it has one") }).await.unwrap(), "new");
  }

  // The launch's first ask was not run any more with its turn come to sign in, and the event line, the uploads and all the
  // page asked waited behind it for as long as it was there.
  #[tokio::test(start_paused = true)]
  async fn one_who_waits_no_more_holds_up_nobody() {
    let (signs, times) = (Signs::default(), AtomicUsize::new(0));
    let sign_in = || {
      times.fetch_add(1, SeqCst);
      async {
        sleep(Duration::from_secs(3)).await;
        new()
      }
    };
    let ask = || signs.token(LIMIT, sign_in);
    // Begun, and not run again: neither the one that began the sign-in, nor one that waits for it, nor is one let go of.
    let (mut first, mut second) = (Box::pin(ask()), Box::pin(ask()));
    let a_moment = Duration::from_secs(1);
    assert!(timeout(a_moment, &mut first).await.is_err() && timeout(a_moment, &mut second).await.is_err());
    assert!(timeout(Duration::from_millis(1), ask()).await.is_err());
    let others = timeout(Duration::from_secs(2), futures_util::future::join_all((0..5).map(|_| ask()))).await;
    assert!(others.expect("nobody waits for those").into_iter().all(|token| token.unwrap() == "new"));
    assert_eq!((first.await.unwrap(), second.await.unwrap()), ("new".into(), "new".into()));
    assert_eq!(times.load(SeqCst), 1, "one sign-in for all");
  }

  #[tokio::test(start_paused = true)]
  async fn a_sign_in_that_the_hub_never_answers_ends_also_with_nobody_waiting() {
    let signs = Signs::default();
    let goes_on = std::sync::Arc::new(());
    let silent = || {
      let goes_on = goes_on.clone();
      async move {
        let _it = goes_on;
        std::future::pending::<Signed>().await
      }
    };
    assert!(timeout(Duration::from_secs(1), signs.token(LIMIT, silent)).await.is_err());
    sleep(SIGN_IN_LIMIT - Duration::from_secs(2)).await;
    assert!(signs.now().comes.is_some(), "it has its time");
    sleep(Duration::from_secs(2)).await;
    assert!(signs.now().comes.is_none() && std::sync::Arc::strong_count(&goes_on) == 1, "nothing of it is left");
    // Who waits hears of it, and the next one begins anew.
    assert!(matches!(signs.token(LIMIT, silent).await, Err(HubError::Unreachable(_))));
    assert_eq!(signs.token(LIMIT, || async { new() }).await.unwrap(), "new");
  }

  #[tokio::test(start_paused = true)]
  async fn a_sign_in_that_failed_tells_all_who_wait_and_the_next_one_begins_anew() {
    let signs = Signs::default();
    let fails = || async {
      sleep(Duration::from_secs(1)).await;
      Err(HubError::Unreachable("no".into()))
    };
    let all = futures_util::future::join_all((0..3).map(|_| signs.token(LIMIT, fails))).await;
    assert!(all.into_iter().all(|token| token.unwrap_err().message() == "no"));
    // One that broke off tells nothing more, and nobody waits for it either.
    assert!(signs.token(LIMIT, || async { panic!("made to break off") }).await.is_err());
    assert_eq!(signs.token(LIMIT, || async { new() }).await.unwrap(), "new");
    // Another one than the hub refused stays.
    signs.invalidate("older");
    assert!(signs.now().session.is_some());
    signs.invalidate("new");
    assert!(signs.now().session.is_none());
  }

  #[test]
  fn the_status_route_says_an_ended_session_in_its_body_not_by_401() {
    let ok = reqwest::StatusCode::OK;
    assert!(session_ended(ok, br#"{"signedIn":false,"device":null,"userId":null}"#));
    assert!(!session_ended(ok, br#"{"signedIn":true,"device":{"id":"d","name":"n"}}"#));
    assert!(session_ended(reqwest::StatusCode::UNAUTHORIZED, b"{}"));
    // An answer that says nothing either way (an old hub, a proxy's page) does not sign the app out.
    assert!(!session_ended(ok, b"<html>"));
  }

  #[test]
  fn a_session_is_renewed_a_little_before_the_hub_ends_it() {
    let hour = 3_600_000;
    // The hub's 12 h: asked again five minutes before the end.
    assert_eq!(renew_at(12 * hour, 0), Some(12 * hour - 300_000));
    // A short one: at nine tenths of its life.
    assert_eq!(renew_at(1_000_000 + 600_000, 1_000_000), Some(1_000_000 + 540_000));
    // An end that is not ahead by this device's clock: no early renewal, the 401 says so.
    assert_eq!(renew_at(1_000, 1_000), None);
    assert_eq!(renew_at(1_000, 9_000), None);
  }

  #[test]
  fn a_device_that_slept_through_the_renewal_time_renews_at_its_next_use() {
    let hour = 3_600_000;
    let signed_in = 1_700_000_000_000;
    let session = Session::signed_in(String::new(), Some(signed_in + 12 * hour), signed_in);
    assert!(!session.due(signed_in + 11 * hour));
    // Thirteen hours on by the clock, however little of that the device was awake: this test takes
    // no time to run, as a device asleep counts none.
    assert!(session.due(signed_in + 13 * hour));
    // A hub that names no end: never early, the 401 says when.
    assert!(!Session::signed_in(String::new(), None, signed_in).due(signed_in + 13 * hour));
  }

  #[test]
  fn a_clock_set_back_does_not_put_the_renewal_off_for_ever() {
    let (hour, day) = (3_600_000, 24 * 3_600_000);
    let signed_in = 1_700_000_000_000;
    let mut session = Session::signed_in(String::new(), Some(signed_in + 12 * hour), signed_in);
    // Set back a month: the renewal time is a month ahead, and the session ends in 12 h all the same.
    let now = signed_in - 30 * day;
    assert!(session.due(now));
    // The sign-in that follows counts from the clock as it reads then.
    let again = Session::signed_in(String::new(), Some(now + 12 * hour), now);
    assert!(!again.due(now + hour));
    assert!(again.due(now + 12 * hour));
    // A renewal that failed is not asked at every request after it, also with the clock set back:
    // a minute on.
    session.retry(now);
    assert!(!session.due(now + 59_000));
    assert!(session.due(now + 60_000));
  }

}

#[cfg(test)]
mod log_tests {
  use super::{note, utc};

  #[test]
  fn the_log_keeps_lines_with_their_time_and_stays_small() {
    assert_eq!(utc(1_797_695_238), "2026-12-19T15:47:18Z");
    assert_eq!(utc(951_782_400), "2000-02-29T00:00:00Z");
    let dir = std::env::temp_dir().join(format!("vocorum-note-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    for n in 0..3000 {
      note(&dir, &format!("line {n} with some words to make it longer than a few bytes"));
    }
    let text = std::fs::read_to_string(dir.join("shell.log")).unwrap();
    assert!(text.len() as u64 <= super::LOG_LIMIT + 200);
    assert!(text.ends_with("line 2999 with some words to make it longer than a few bytes\n"));
    assert!(text.lines().all(|l| l.len() > 21 && l.as_bytes()[20] == b' ' && l.contains("Z line ")));
    let _ = std::fs::remove_dir_all(&dir);
  }
}

/// The confirm routes the app's key answers, and the call each action then makes.
pub fn step_up_route(route: &str, action: &str) -> Result<(reqwest::Method, String), String> {
  let named = |n: &str| !n.is_empty() && n.len() <= 128 && n.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
  let parts: Vec<&str> = route.split('/').collect();
  match (parts.as_slice(), action) {
    (["", "client", "secrets", name, "confirm"], "reveal") if named(name) => Ok((reqwest::Method::POST, format!("/client/secrets/{name}/reveal"))),
    (["", "client", "secrets", name, "confirm"], "change") if named(name) => Ok((reqwest::Method::PUT, format!("/client/secrets/{name}"))),
    (["", "client", "machines", m, "terminal", "confirm"], "switch") if named(m) => Ok((reqwest::Method::PUT, format!("/client/machines/{m}/terminal"))),
    (["", "client", "machines", m, "terminal", "confirm"], "open") if named(m) => Ok((reqwest::Method::POST, format!("/client/machines/{m}/terminal/open"))),
    (["", "client", "computers", "confirm"], "add") => Ok((reqwest::Method::POST, "/client/computers/line".into())),
    (["", "client", "setup", "local-access", "confirm"], "close") => Ok((reqwest::Method::POST, "/client/setup/local-access/close".into())),
    _ => Err(format!("{route} with {action} is not a confirm this app answers")),
  }
}

/// Where the number goes, and then the press, for the request `id` of another device.
fn dock_answer_routes(id: &str) -> Result<(String, String), String> {
  if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
    return Err("not a request".into());
  }
  Ok((format!("/client/docks/asks/{id}/passkey"), format!("/client/docks/asks/{id}")))
}

/// What the system's question says he confirms, for a route `step_up_route` answers.
fn step_up_reason(route: &str, action: &str) -> String {
  let name = route.split('/').nth(3).unwrap_or("");
  match action {
    // The hub's own backup (src/night-copy.ts), which goes the way of the secrets.
    "reveal" if name == "backup-key" => "show the key of your backup".into(),
    "change" if name == "backup-key" => "choose the folder of your backup".into(),
    "reveal" => format!("show the secret {name}"),
    "change" => format!("change the secret {name}"),
    "switch" => format!("turn the terminal of {name} on or off"),
    "add" => "add a computer, whose agents can run commands on the others".into(),
    "close" => "ask every browser to pair, also on the hub's computer".into(),
    _ => format!("open a terminal on {name}"),
  }
}

#[cfg(test)]
mod step_up_tests {
  use super::{dock_answer_routes, step_up_reason, step_up_route};

  #[test]
  fn an_answer_goes_to_the_request_it_names_and_nowhere_else() {
    assert_eq!(dock_answer_routes("aB-_9").unwrap(), ("/client/docks/asks/aB-_9/passkey".into(), "/client/docks/asks/aB-_9".into()));
    for id in ["", "../own", "x/passkey", "x?y", &"x".repeat(65)] {
      assert!(dock_answer_routes(id).is_err(), "{id}");
    }
  }

  #[test]
  fn the_question_names_the_act() {
    assert_eq!(step_up_reason("/client/secrets/api-key/confirm", "reveal"), "show the secret api-key");
    assert_eq!(step_up_reason("/client/machines/desk-pc/terminal/confirm", "open"), "open a terminal on desk-pc");
    assert_eq!(step_up_reason("/client/secrets/backup-key/confirm", "reveal"), "show the key of your backup");
    assert_eq!(step_up_reason("/client/secrets/backup-key/confirm", "change"), "choose the folder of your backup");
    assert_eq!(step_up_reason("/client/setup/local-access/confirm", "close"), "ask every browser to pair, also on the hub's computer");
  }

  #[test]
  fn only_known_confirms_are_signed() {
    assert_eq!(step_up_route("/client/secrets/api-key/confirm", "reveal").unwrap().1, "/client/secrets/api-key/reveal");
    assert_eq!(step_up_route("/client/machines/desk-pc/terminal/confirm", "open").unwrap().1, "/client/machines/desk-pc/terminal/open");
    assert_eq!(step_up_route("/client/machines/desk-pc/terminal/confirm", "switch").unwrap().0, reqwest::Method::PUT);
    assert!(step_up_route("/client/secrets/../admin/confirm", "reveal").is_err());
    assert!(step_up_route("/client/devices/x/confirm", "open").is_err());
    assert_eq!(step_up_route("/client/computers/confirm", "add").unwrap(), (reqwest::Method::POST, "/client/computers/line".into()));
    assert!(step_up_route("/client/computers/confirm", "open").is_err());
    assert_eq!(step_up_route("/client/setup/local-access/confirm", "close").unwrap(), (reqwest::Method::POST, "/client/setup/local-access/close".into()));
    assert!(step_up_route("/client/setup/local-access/confirm", "open").is_err());
    assert!(step_up_route("/client/machines/p/terminal/confirm", "reveal").is_err());
  }
}

// --- Pairing

#[derive(Clone)]
pub struct PairLink {
  pub name: String,
  pub address: String,
  pub port: u16,
  pub http_port: u16,
  pub fingerprint: String,
  pub code: String,
}

fn host_name_ok(name: &str) -> bool {
  !name.is_empty() && name.len() <= 253 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// A pairing link: `vocorum://pair?h=&a=&p=&hp=&fp=&c=`, or the hub's setup address that its QR code
/// holds, `http://<address>:<httpPort>/?code=&h=&p=&fp=` (the address may then be a name; `pair`
/// looks it up).
pub fn parse_link(text: &str) -> Result<PairLink, String> {
  let bad = || "That isn't a Vocorum pairing link. On a signed-in device, open Settings, Devices, Add a device.".to_string();
  let url = url::Url::parse(text.trim()).map_err(|_| bad())?;
  let get = |key: &str| url.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned());
  let setup = matches!(url.scheme(), "http" | "https");
  if !setup && (url.scheme() != "vocorum" || url.host_str() != Some("pair")) {
    return Err(bad());
  }
  let name = get("h").ok_or_else(bad)?.to_ascii_lowercase();
  if !host_name_ok(&name) {
    return Err(bad());
  }
  let (address, http_port) = if setup {
    let host = url.host_str().ok_or_else(bad)?.trim_start_matches('[').trim_end_matches(']').to_string();
    if host.parse::<IpAddr>().is_err() && !host_name_ok(&host) {
      return Err(bad());
    }
    (host, url.port_or_known_default().ok_or_else(bad)?)
  } else {
    let address = get("a").ok_or_else(bad)?;
    address.parse::<IpAddr>().map_err(|_| bad())?;
    (address, get("hp").and_then(|p| p.parse::<u16>().ok()).ok_or_else(bad)?)
  };
  let port = get("p").and_then(|p| p.parse::<u16>().ok()).ok_or_else(bad)?;
  let fingerprint = get("fp").ok_or_else(bad)?.replace(':', "").to_ascii_lowercase();
  if fingerprint.len() != 64 || !fingerprint.chars().all(|c| c.is_ascii_hexdigit()) {
    return Err(bad());
  }
  let code = get(if setup { "code" } else { "c" }).ok_or_else(bad)?.replace([' ', '-'], "").to_ascii_uppercase();
  if code.is_empty() || code.len() > 64 {
    return Err(bad());
  }
  Ok(PairLink { name, address, port, http_port, fingerprint, code })
}

fn hex(bytes: &[u8]) -> String {
  bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// Fetches the CA from the hub's plain enrolment port and keeps it only if its
// SHA-256 matches the link, so the plain transport cannot swap it.
async fn fetch_ca(link: &PairLink) -> Result<Vec<u8>, String> {
  let client = reqwest::Client::builder()
    .no_proxy()
    .redirect(reqwest::redirect::Policy::none())
    .connect_timeout(Duration::from_secs(8))
    .timeout(Duration::from_secs(15))
    .build()
    .map_err(|e| e.to_string())?;
  let host = if link.address.contains(':') { format!("[{}]", link.address) } else { link.address.clone() };
  let response = client
    .get(format!("http://{host}:{}/vocorum-ca.crt", link.http_port))
    .send()
    .await
    .map_err(|_| "HUB_UNREACHABLE: can't reach the hub. Check the hub computer is on and this device is on its network.".to_string())?;
  if !response.status().is_success() {
    return Err(format!("The hub's enrolment page answered {}", response.status()));
  }
  let der = response.bytes().await.map_err(|e| e.to_string())?;
  if der.len() > 16 * 1024 {
    return Err("The hub's CA is too large".into());
  }
  if hex(&Sha256::digest(&der)) != link.fingerprint {
    return Err("CERT_MISMATCH: the hub's certificate doesn't match the pairing link, so pairing stopped. Someone may be intercepting the connection. Make a new link on the hub and try again.".into());
  }
  Ok(der.to_vec())
}

/// How long a register without an answer is asked about again. Its service starts a hub that ended hard after 5 s, and a second
/// later it listens; a slow computer takes longer.
const COMES_BACK: Duration = Duration::from_secs(30);

impl Hub {
  /// Whether the sign-in port takes a connection, or does so before the time is over.
  async fn listens(&self, within: Duration) -> bool {
    let Ok(socket) = self.config.socket() else { return false };
    let opens = async {
      while !tokio::time::timeout(Duration::from_secs(2), tokio::net::TcpStream::connect(socket)).await.is_ok_and(|c| c.is_ok()) {
        tokio::time::sleep(Duration::from_millis(700)).await;
      }
    };
    tokio::time::timeout(within, opens).await.is_ok()
  }

  /// Registers this app's `keys` with the one-time code in them. A hub that ends right after it took them leaves no answer, and
  /// with others it would be another device, or none, for the code is spent. Asked again with these it says the same device.
  /// No question is cut short, also not when the time is over: its answer may be on its way.
  async fn register<T: serde::de::DeserializeOwned>(&self, keys: &serde_json::Value, within: Duration) -> Result<T, HubError> {
    let (began, mut pause) = (std::time::Instant::now(), Duration::from_millis(700));
    loop {
      let said = self.post_json("/client/auth/app/register", keys).await;
      let left = within.saturating_sub(began.elapsed());
      if !matches!(said, Err(HubError::Unreachable(_))) || left <= pause {
        return said;
      }
      tokio::time::sleep(pause).await;
      if !self.listens(left - pause).await {
        return said;
      }
      pause *= 2;
    }
  }
}

/// Pairs this app with the hub in `link`; `device` is the name the device gives itself (the hub keeps
/// its own when it has one for the code).
/// `further`: the id of a hub beside his own (hubs.rs).
pub async fn pair(dir: &Path, link: &PairLink, device: Option<String>, further: Option<&str>) -> Result<HubConfig, String> {
  pair_within(dir, link, device, further, COMES_BACK).await
}

async fn pair_within(dir: &Path, link: &PairLink, device: Option<String>, further: Option<&str>, comes_back: Duration) -> Result<HubConfig, String> {
  #[derive(Deserialize)]
  struct Device {
    id: String,
    name: String,
  }
  #[derive(Deserialize)]
  #[serde(rename_all = "camelCase")]
  struct Registered {
    device: Device,
    key_id: String,
  }
  // A setup address may carry a name: the hub is then reached at what it resolves to.
  let mut link = link.clone();
  if link.address.parse::<IpAddr>().is_err() {
    let found = tokio::net::lookup_host((link.address.as_str(), link.http_port)).await.ok().and_then(|mut a| a.next());
    link.address = found.map(|a| a.ip().to_string()).ok_or("HUB_UNREACHABLE: the hub's name could not be found on this network.")?;
  }
  let link = &link;
  let ca = fetch_ca(link).await?;
  let mut seed = [0u8; 32];
  getrandom::fill(&mut seed).map_err(|e| e.to_string())?;
  let key = SigningKey::from_bytes(&seed);
  let draft = HubConfig {
    name: link.name.clone(),
    address: link.address.clone(),
    port: link.port,
    ca_der: STD64.encode(&ca),
    ca_sha256: link.fingerprint.clone(),
    key_id: String::new(),
    device_id: String::new(),
    device_name: String::new(),
    signed_out: false,
    approval_tag: None,
    key_entry: None,
  };
  let hub = Hub::new(draft.clone(), dir)?;
  // Only at pairing: the hub never lets a signed in app add an approval key later.
  let tag = hex(&seed[..8]);
  // VOCORUM_NO_APPROVAL_KEY=1 pairs without one (unattended test setups, where nobody answers Windows Hello).
  let approval = if std::env::var("VOCORUM_NO_APPROVAL_KEY").is_ok_and(|v| v == "1") {
    Err("VOCORUM_NO_APPROVAL_KEY is set".to_string())
  } else {
    let tag = tag.clone();
    tokio::task::spawn_blocking(move || crate::approval::create(&tag)).await.map_err(|e| e.to_string())?
  };
  let approval = match approval {
    Ok(created) => Some(created),
    Err(error) => {
      eprintln!("[vocorum] pairing without an approval key: {error}");
      None
    }
  };
  // A hub that has just restarted (he pressed Update) answers its setup port before its sign-in port
  // is up: the register waits up to 10 s for that port to take a connection, so the one-time code is
  // only sent to a hub that can take it. Still closed: the error says it was the sign-in port.
  let registered = if hub.listens(Duration::from_secs(10)).await {
    let keys = serde_json::json!({ "code": link.code, "publicKey": B64.encode(key.verifying_key().to_bytes()), "approvalKey": approval.as_ref().map(|k| k.key.clone()), "name": device });
    hub.register::<Registered>(&keys, comes_back).await.map_err(|e| match e {
      HubError::Unreachable(m) => format!("HUB_UNREACHABLE: {m}"),
      other => format!("BAD_CODE: {}", other.message()),
    })
  } else {
    Err(format!("HUB_UNREACHABLE: the hub's sign-in port ({}) did not answer. If the hub was just updated, wait a minute and try again.", link.port))
  };
  let registered = match registered {
    Ok(r) => r,
    Err(error) => {
      if let Some(created) = &approval {
        crate::approval::delete(&created.tag);
      }
      return Err(error);
    }
  };
  if registered.key_id.is_empty() || registered.key_id.len() > 128 || !registered.key_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
    return Err("The hub sent back a bad key id".into());
  }
  let key_entry = further.map(|id| format!("{id}.{}", registered.key_id));
  keys().saving(|| secrets::put(dir, key_entry.as_deref().unwrap_or(&registered.key_id), &seed)).await?;
  let config = HubConfig { key_entry, key_id: registered.key_id, device_id: registered.device.id, device_name: registered.device.name, approval_tag: approval.map(|k| k.tag), ..draft };
  config.save(dir)?;
  Ok(config)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_wrong_clock_is_not_another_certificate() {
    use rustls::pki_types::UnixTime;
    use rustls::CertificateError as E;
    let said = |error: E| rustls::Error::InvalidCertificate(error).to_string();
    let at = |seconds| UnixTime::since_unix_epoch(Duration::from_secs(seconds));
    assert!(out_of_date(&said(E::ExpiredContext { time: at(2), not_after: at(1) })));
    assert!(out_of_date(&said(E::NotValidYetContext { time: at(1), not_before: at(2) })));
    for other in [E::UnknownIssuer, E::BadSignature, E::NotValidForName] {
      assert!(!out_of_date(&said(other)));
    }
  }

  const FP: &str = "260c476ba166446e8ff8b71b92a8052eb32042b6b498b6add3cdf61df5fedc60";

  #[test]
  fn reads_a_pairing_link() {
    let link = parse_link(&format!("vocorum://pair?h=hub.home.arpa&a=10.0.0.2&p=47443&hp=47080&fp={FP}&c=abcd1234")).unwrap();
    assert_eq!(link.name, "hub.home.arpa");
    assert_eq!(link.address, "10.0.0.2");
    assert_eq!((link.port, link.http_port), (47443, 47080));
    assert_eq!(link.code, "ABCD1234");
    assert_eq!(link.fingerprint, FP);
  }

  #[test]
  fn refuses_bad_links() {
    let good = format!("vocorum://pair?h=hub.home.arpa&a=10.0.0.2&p=47443&hp=47080&fp={FP}&c=CODE");
    for bad in [
      good.replace("vocorum://", "https://"),
      good.replace("pair?", "other?"),
      good.replace("a=10.0.0.2", "a=hub.example"),
      good.replace("h=hub.home.arpa", "h=hub/evil"),
      good.replace("p=47443", "p=99999"),
      good.replace(FP, &FP[..60]),
      good.replace("&c=CODE", ""),
    ] {
      assert!(parse_link(&bad).is_err(), "{bad}");
    }
  }

  #[test]
  fn a_bad_ca_is_refused() {
    assert!(tls_config(b"not a certificate").is_err());
    assert!(tls_config(&[]).is_err());
    assert!(tls_config_for_requests(b"not a certificate").is_err());
  }

  // A certificate made for this test alone (its key was never kept).
  const TEST_CA: &str = "MIIBijCCATGgAwIBAgIUD4z16awXJtmInOKBxSrnZgERcOowCgYIKoZIzj0EAwIwGjEYMBYGA1UEAwwPVm9jb3J1bSB0ZXN0IENBMCAXDTI2MTIxMjA0MzYxNloYDzIxMjYxMTE4MDQzNjE2WjAaMRgwFgYDVQQDDA9Wb2NvcnVtIHRlc3QgQ0EwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARtwHNuYGsOmaZCqnVC+vqP67n4VUs0gOitWgPkGVpikagdd4IXkkTqZnikNRcOL6tjtThYyfcLn7ke/ERjJd15o1MwUTAdBgNVHQ4EFgQUcA4UT5KiztHbjW2uXmQg5w2WnTwwHwYDVR0jBBgwFoAUcA4UT5KiztHbjW2uXmQg5w2WnTwwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiAwax/OLkqoEveLapY9IxCJTW7ywP1VQHlYJncnqq2sSgIgWTbckJjDWKRre+XY70GK3hrjvL+Ep+75Uxvo9R7C05g=";

  fn a_hub() -> HubConfig {
    HubConfig {
      name: "hub.home.arpa".into(),
      address: "127.0.0.1".into(),
      port: 47443,
      ca_der: TEST_CA.into(),
      ca_sha256: String::new(),
      key_id: "k".into(),
      device_id: "d".into(),
      device_name: "test".into(),
      approval_tag: None,
      key_entry: None,
      signed_out: false,
    }
  }

  #[test]
  fn requests_offer_http2_first_and_the_sockets_and_transfers_only_http1() {
    let ca = STD64.decode(TEST_CA).unwrap();
    // The hub picks the first it speaks: HTTP/2, or HTTP/1.1 from a hub that does not yet.
    assert_eq!(tls_config_for_requests(&ca).unwrap().alpn_protocols, [b"h2".to_vec(), b"http/1.1".to_vec()]);
    // A WebSocket's upgrade is HTTP/1.1: the sockets must never be offered HTTP/2.
    assert_eq!(tls_config(&ca).unwrap().alpn_protocols, [b"http/1.1".to_vec()]);
    // A paired hub has the three: its sockets' configuration, and a client of each kind.
    let hub = Hub::new(a_hub(), std::path::Path::new("/nonexistent")).unwrap();
    assert_eq!(hub.tls.alpn_protocols, [b"http/1.1".to_vec()]);
    let _ = (hub.line.take().unwrap(), &hub.transfers);
  }

  #[test]
  fn colons_in_the_fingerprint_are_fine() {
    let colons = FP.as_bytes().chunks(2).map(|c| std::str::from_utf8(c).unwrap().to_uppercase()).collect::<Vec<_>>().join(":");
    let link = parse_link(&format!("vocorum://pair?h=h.arpa&a=::1&p=1&hp=2&fp={colons}&c=X")).unwrap();
    assert_eq!(link.fingerprint, FP);
  }

  // At a start on a line that says nothing his page's ask stood behind the sign-in and waited for the new connections, and
  // those waited for the sign-in: the app reached the hub no more until it was started again.
  #[tokio::test]
  async fn what_is_known_again_waits_on_old_connections_only_until_the_hub_speaks_over_new_ones() {
    let hub = Hub::new(a_hub(), std::path::Path::new("/nonexistent")).unwrap();
    let soon = || tokio::time::timeout(Duration::from_millis(100), hub.passed_on());
    hub.line.heard.greets();
    assert!(soon().await.is_err(), "it is the line in use");
    hub.pass();
    assert!(soon().await.is_err(), "nothing was heard over the new one");
    hub.fresh().unwrap().line.heard.greets();
    assert!(soon().await.is_ok());
  }

  #[tokio::test]
  async fn a_change_that_is_cut_may_have_been_made_also_one_the_hub_knows_again() {
    let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = silent.local_addr().unwrap().port();
    let said = |method: reqwest::Method, dies: bool| async move {
      let hub = Hub::new(HubConfig { port, ..a_hub() }, std::path::Path::new("/nonexistent")).unwrap();
      hub.signs.now().session = Some(Session::signed_in("held".into(), None, clock_ms()));
      let known = reqwest::header::HeaderMap::from_iter([(reqwest::header::HeaderName::from_static(AGAIN), reqwest::header::HeaderValue::from_static("1"))]);
      let ends = async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        if dies {
          hub.over();
        } else {
          hub.pass();
          tokio::time::sleep(Duration::from_millis(5)).await;
          hub.line.heard.greets();
        }
      };
      let (said, ()) = tokio::join!(tokio::time::timeout(Duration::from_secs(3), hub.send(method, "/client/interactions", known, Vec::new())), ends);
      said.expect("it ends with the old line").err().unwrap().message()
    };
    for dies in [true, false] {
      assert_eq!(said(reqwest::Method::POST, dies).await, UNANSWERED);
      assert_ne!(said(reqwest::Method::GET, dies).await, UNANSWERED);
    }
  }

  #[tokio::test]
  async fn new_connections_do_not_wait_for_a_sign_in_on_the_old_ones() {
    let hub = Hub::new(a_hub(), std::path::Path::new("/nonexistent")).unwrap();
    let held = |hub: &Hub| hub.signs.now().session.clone().map(|session| session.token);
    hub.signs.now().session = Some(Session::signed_in("held".into(), None, 0));
    assert_eq!(held(&hub.fresh().unwrap()).as_deref(), Some("held"));
    hub.invalidate("held");
    let _signing_in = hub.signs.begins(std::future::pending());
    let fresh = hub.fresh().unwrap();
    assert!(held(&fresh).is_none() && fresh.signs.now().comes.is_none(), "it signs in for itself");
  }

  /// What the page hears as it looks at a hub that does not answer.
  async fn looks_at(hub: &Arc<Hub>) -> Option<&'static str> {
    let [soon, late, in_time] = [50, 600, 400].map(Duration::from_millis);
    assert!(hub.looks(soon, late, in_time, || None).await.is_err());
    hub.why()
  }

  fn hub_at(port: u16) -> Arc<Hub> {
    Hub::new(HubConfig { port, ..a_hub() }, std::path::Path::new("/nonexistent")).unwrap()
  }

  #[tokio::test]
  async fn a_computer_that_answers_without_a_hub_refuses_until_something_listens() {
    let port = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
    let hub = hub_at(port);
    assert_eq!(hub.why(), None, "nothing was tried yet");
    assert_eq!(looks_at(&hub).await, Some("refused"));
    // The connections that take the place of these know it too.
    assert_eq!(hub.fresh().unwrap().why(), Some("refused"));
    hub.line.heard.now();
    assert_eq!(hub.why(), None, "the hub has answered since");
    assert_eq!(looks_at(&hub).await, Some("refused"));
    // It takes the connection and says nothing: a hub that stands still, on a computer that is on.
    let taken = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    assert_eq!(looks_at(&hub).await, None);
    drop(taken);
    assert_eq!(looks_at(&hub).await, Some("refused"));
  }

  #[tokio::test]
  async fn a_connection_that_is_cut_is_no_refusal() {
    let cuts = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let hub = hub_at(cuts.local_addr().unwrap().port());
    hub.tries.told(why::Try::new(std::time::Instant::now(), crate::pairing::paths(hub.config.socket().unwrap())), why::Told::Refused);
    assert_eq!(hub.why(), Some("refused"));
    let cutting = tokio::spawn(async move {
      while let Ok((tcp, _)) = cuts.accept().await {
        let _ = socket2::SockRef::from(&tcp).set_linger(Some(Duration::ZERO));
      }
    });
    assert_eq!(looks_at(&hub).await, None);
    cutting.abort();
  }

  /// An address where nobody says a word, for as long as this is held. Only Linux leaves a caller so once as many wait as may.
  #[cfg(target_os = "linux")]
  async fn nobody() -> (u16, (socket2::Socket, Vec<tokio::net::TcpStream>)) {
    let full = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None).unwrap();
    full.bind(&"127.0.0.1:0".parse::<SocketAddr>().unwrap().into()).unwrap();
    full.listen(0).unwrap();
    let to = full.local_addr().unwrap().as_socket().unwrap();
    let mut waiting = Vec::new();
    while let Ok(Ok(one)) = tokio::time::timeout(Duration::from_millis(200), tokio::net::TcpStream::connect(to)).await {
      waiting.push(one);
    }
    (to.port(), (full, waiting))
  }

  #[cfg(target_os = "linux")]
  #[tokio::test]
  async fn a_computer_that_says_nothing_is_silent() {
    let (port, held) = nobody().await;
    let hub = hub_at(port);
    // Many questions, one try beside them.
    let said = futures_util::future::join_all((0..8).map(|_| looks_at(&hub))).await;
    assert_eq!(said, [Some("silent"); 8]);
    drop(held);
    assert_eq!(looks_at(&hub).await, Some("refused"));
  }

  #[cfg(target_os = "linux")]
  #[tokio::test]
  async fn the_page_hears_something_before_it_gives_up() {
    let (port, _held) = nobody().await;
    let hub = hub_at(port);
    let asked = |hub: Arc<Hub>| async move {
      let began = std::time::Instant::now();
      assert!(hub.looked().await.is_err());
      (began.elapsed(), hub.why())
    };
    let (took, why) = asked(hub.clone()).await;
    assert!(took < Duration::from_secs(4), "{took:?}");
    assert_eq!(why, None, "nobody is called silent so soon");
    let by = why::Try::new(std::time::Instant::now(), crate::pairing::paths(hub.config.socket().unwrap()));
    hub.tries.told(by, why::Told::Silent);
    let (took, why) = asked(hub.clone()).await;
    assert!(took < Duration::from_secs(4), "{took:?}");
    assert_eq!(why, Some("silent"));
    // What this device knows of itself waits for no try.
    let began = std::time::Instant::now();
    assert!(hub.looks(Duration::from_millis(250), Duration::from_secs(3), why::IN_TIME, || Some("off-tailnet")).await.is_err());
    assert!(began.elapsed() < Duration::from_secs(1), "{:?}", began.elapsed());
  }

  #[tokio::test]
  async fn whether_the_hub_is_there_is_asked_without_a_session() {
    let there = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let hub = Hub::new(HubConfig { port: there.local_addr().unwrap().port(), ..a_hub() }, std::path::Path::new("/nonexistent")).unwrap();
    let _signing_in = tokio::spawn({
      let hub = hub.clone();
      async move { hub.signs.token(RENEWAL_LIMIT, std::future::pending).await }
    });
    tokio::select! {
      asked = there.accept() => assert!(asked.is_ok()),
      _ = hub.there() => panic!("not asked"),
      () = tokio::time::sleep(std::time::Duration::from_secs(20)) => panic!("it waits for the sign-in"),
    }
  }
}

// A hub that ends between the register and its answer, and what becomes of the one-time code and the device it was for.
#[cfg(test)]
mod registers {
  use super::*;
  use std::sync::Mutex;
  use tokio::io::{AsyncReadExt, AsyncWriteExt};

  // For h.arpa, made for these tests alone. Its key is 32 times the byte 7.
  const CA: &str = "MIIBGDCBy6ADAgECAgEBMAUGAytlcDATMREwDwYDVQQDDAhTdGFuZC1pbjAgFw0yMDAxMDEwMDAwMDBaGA85OTk5MTIzMTIzNTk1OVowEzERMA8GA1UEAwwIU3RhbmQtaW4wKjAFBgMrZXADIQATmPYsbRpFfFG6aktfPb0vafypMhYhjciZfkFr0X2TyqNCMEAwDwYDVR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAgQwHQYDVR0OBBYEFC4ymLgEYb3SOXo9smhVXtUckvHnMAUGAytlcANBAHt136786z0J25hd6/WupMtDTq0wUlJnkhySsBVLATqXnz7MlNDSGGwAlb7QU7Vyc5B8xtsQrrJdXvxSiMP9xQw=";
  const CERTIFICATE: &str = "MIIBOTCB7KADAgECAgECMAUGAytlcDATMREwDwYDVQQDDAhTdGFuZC1pbjAgFw0yMDAxMDEwMDAwMDBaGA85OTk5MTIzMTIzNTk1OVowEzERMA8GA1UEAwwIU3RhbmQtaW4wKjAFBgMrZXADIQDqSmxj4pxSCr71UHsTLsX5lUd2rr6+e5JCHuppFEbSLKNjMGEwDAYDVR0TAQH/BAIwADARBgNVHREECjAIggZoLmFycGEwHQYDVR0OBBYEFExezkAjoDQe4qz/zE0XFUqFTwLlMB8GA1UdIwQYMBaAFC4ymLgEYb3SOXo9smhVXtUckvHnMAUGAytlcANBAEXg6Gdhr3JT5nBg5X2ma6tS+7yFkL6AQmh3EdcjY2PiXcoXzUFvrdVhgPHNMHtepfcpFdsmTleTMh1Ld6h26Q0=";

  /// How often it ends on a register it has taken, and how long it is then away.
  struct Ends(usize, Duration);

  /// The hub's half (src/auth.ts, registerApp): one code for one key, which is told the same device whenever it asks.
  struct StandIn {
    port: u16,
    asked: Arc<Mutex<Vec<serde_json::Value>>>,
    devices: Arc<Mutex<Vec<String>>>,
    runs: tokio::task::JoinHandle<()>,
  }

  impl StandIn {
    async fn new(ends: Ends) -> StandIn {
      let provider = Arc::new(rustls::crypto::ring::default_provider());
      let key = [b"\x30\x2e\x02\x01\x00\x30\x05\x06\x03\x2b\x65\x70\x04\x22\x04\x20".as_slice(), &[7; 32]].concat();
      let tls = rustls::ServerConfig::builder_with_provider(provider).with_safe_default_protocol_versions().unwrap().with_no_client_auth();
      let tls = tls.with_single_cert(vec![STD64.decode(CERTIFICATE).unwrap().into()], rustls::pki_types::PrivatePkcs8KeyDer::from(key).into()).unwrap();
      let accepts = tokio_rustls::TlsAcceptor::from(Arc::new(tls));
      let mut listens = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
      let (port, Ends(mut times, away)) = (listens.local_addr().unwrap().port(), ends);
      let (asked, devices) = (Arc::<Mutex<Vec<serde_json::Value>>>::default(), Arc::<Mutex<Vec<String>>>::default());
      let (asks, has) = (asked.clone(), devices.clone());
      let runs = tokio::spawn(async move {
        loop {
          let (tcp, _) = listens.accept().await.unwrap();
          // A look whether the port is open says nothing more.
          let Ok(mut line) = accepts.accept(tcp).await else { continue };
          let Some(body) = register(&mut line).await else { continue };
          let answer = takes(&body, &mut has.lock().unwrap());
          asks.lock().unwrap().push(body);
          if times > 0 {
            times -= 1;
            drop((line, listens));
            tokio::time::sleep(away).await;
            listens = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
            continue;
          }
          let _ = line.write_all(answer.as_bytes()).await;
          let _ = line.shutdown().await;
        }
      });
      StandIn { port, asked, devices, runs }
    }

    fn hub(&self) -> Arc<Hub> {
      let config = serde_json::json!({ "name": "h.arpa", "address": "127.0.0.1", "port": self.port, "caDer": CA, "caSha256": "", "keyId": "", "deviceId": "", "deviceName": "" });
      Hub::new(serde_json::from_value(config).unwrap(), Path::new("/nonexistent")).unwrap()
    }

    /// The key of each time it was asked.
    fn keys(&self) -> Vec<String> {
      self.asked.lock().unwrap().iter().map(|body| body["publicKey"].as_str().unwrap().to_string()).collect()
    }
  }

  impl Drop for StandIn {
    fn drop(&mut self) {
      self.runs.abort();
    }
  }

  async fn register(line: &mut (impl AsyncRead + Unpin)) -> Option<serde_json::Value> {
    let (mut got, mut part) = (Vec::new(), [0; 4096]);
    loop {
      let n = line.read(&mut part).await.ok().filter(|n| *n > 0)?;
      got.extend_from_slice(&part[..n]);
      let text = String::from_utf8_lossy(&got);
      let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
      assert!(head.starts_with("POST /client/auth/app/register "), "{head}");
      if let Ok(body) = serde_json::from_str(body) {
        return Some(body);
      }
    }
  }

  fn takes(body: &serde_json::Value, devices: &mut Vec<String>) -> String {
    let key = body["publicKey"].as_str().unwrap().to_string();
    let refused = |why: &str| ("403 Forbidden", serde_json::json!({ "error": why }));
    let (status, said) = match devices.first() {
      _ if body["code"] != "GOOD" => refused("Unknown pairing code"),
      Some(first) if *first != key => refused("Pairing code already used"),
      first => {
        if first.is_none() {
          devices.push(key);
        }
        ("200 OK", serde_json::json!({ "device": { "id": "device-1", "name": "Desk" }, "keyId": "key-1" }))
      }
    };
    let said = said.to_string();
    format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{said}", said.len())
  }

  fn keys_with(code: &str) -> serde_json::Value {
    serde_json::json!({ "code": code, "publicKey": "a-key", "approvalKey": "an-approval-key", "name": "Desk" })
  }

  const SOON: Duration = Duration::from_millis(300);

  #[tokio::test]
  async fn a_hub_that_ends_before_its_answer_is_asked_again_with_the_same_keys() {
    let there = StandIn::new(Ends(1, SOON)).await;
    let said = there.hub().register::<serde_json::Value>(&keys_with("GOOD"), Duration::from_secs(10)).await;
    assert_eq!(said.expect("it came back")["keyId"], "key-1");
    assert_eq!(*there.asked.lock().unwrap(), [keys_with("GOOD"), keys_with("GOOD")]);
    assert_eq!(there.devices.lock().unwrap().len(), 1);
  }

  #[tokio::test]
  async fn a_hub_that_ends_each_time_is_asked_a_few_times_only() {
    let there = StandIn::new(Ends(usize::MAX, Duration::ZERO)).await;
    let began = std::time::Instant::now();
    let said = there.hub().register::<serde_json::Value>(&keys_with("GOOD"), Duration::from_secs(4)).await;
    assert!(matches!(said, Err(HubError::Unreachable(_))));
    assert!(began.elapsed() < Duration::from_secs(5), "{:?}", began.elapsed());
    assert_eq!(there.keys(), ["a-key"; 3]);
  }

  #[tokio::test]
  async fn a_hub_that_stays_away_is_given_up_in_time() {
    let there = StandIn::new(Ends(1, Duration::MAX)).await;
    let began = std::time::Instant::now();
    let said = there.hub().register::<serde_json::Value>(&keys_with("GOOD"), Duration::from_secs(2)).await;
    assert!(matches!(said, Err(HubError::Unreachable(_))));
    assert!(began.elapsed() < Duration::from_secs(4), "{:?}", began.elapsed());
    assert_eq!(there.keys(), ["a-key"]);
  }

  #[tokio::test]
  async fn a_refusal_is_an_answer_and_is_not_asked_about_again() {
    let there = StandIn::new(Ends(0, SOON)).await;
    let long = Duration::from_secs(10);
    let refused = async |keys: serde_json::Value| there.hub().register::<serde_json::Value>(&keys, long).await.err().unwrap().message();
    assert_eq!(refused(keys_with("WRONG")).await, "Unknown pairing code");
    assert!(there.hub().register::<serde_json::Value>(&keys_with("GOOD"), long).await.is_ok());
    let other = serde_json::json!({ "code": "GOOD", "publicKey": "another-key" });
    assert_eq!(refused(other).await, "Pairing code already used");
    assert_eq!(there.keys(), ["a-key", "a-key", "another-key"]);
  }

  // Where the device has no approval key: elsewhere this would ask its owner.
  #[cfg(target_os = "linux")]
  #[tokio::test]
  async fn pairing_that_comes_to_nothing_asks_with_one_key_and_keeps_none() {
    // As the app does at its start.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dir = std::env::temp_dir().join(format!("vocorum-registers-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let setup = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http_port = setup.local_addr().unwrap().port();
    let ca = STD64.decode(CA).unwrap();
    let fingerprint = hex(&Sha256::digest(&ca));
    let gives = tokio::spawn(async move {
      while let Ok((mut line, _)) = setup.accept().await {
        let _ = line.read(&mut [0; 4096]).await;
        let _ = line.write_all(&[format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", ca.len()).as_bytes(), &ca].concat()).await;
      }
    });
    for (ends, code, word, times) in [(Ends(usize::MAX, SOON), "GOOD", "HUB_UNREACHABLE: ", 2..=3), (Ends(0, SOON), "WRONG", "BAD_CODE: Unknown pairing code", 1..=1)] {
      let there = StandIn::new(ends).await;
      let link = PairLink { name: "h.arpa".into(), address: "127.0.0.1".into(), port: there.port, http_port, fingerprint: fingerprint.clone(), code: code.into() };
      let error = pair_within(&dir, &link, None, None, Duration::from_secs(4)).await.err().unwrap();
      assert!(error.starts_with(word), "{error}");
      let keys = there.keys();
      assert!(times.contains(&keys.len()), "{keys:?}");
      assert!(keys.iter().all(|key| *key == keys[0]), "{keys:?}");
      assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    }
    gives.abort();
    std::fs::remove_dir_all(&dir).unwrap();
  }
}
