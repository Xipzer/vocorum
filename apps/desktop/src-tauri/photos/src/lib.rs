// The photo library of an iPhone or iPad, for the attach sheet: the Swift side (ios/Sources) asks
// PhotoKit, and the app's commands (src/photos.rs) call it through `Photos::call`. What the Swift side
// has to say by itself (a memory warning) is heard through `Photos::listen`.

use serde::{de::DeserializeOwned, Serialize};
use tauri::plugin::mobile::PluginInvokeError;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{Manager, Runtime};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_vocorum_photos);

pub struct Photos<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Photos<R> {
  /// Runs one of the Swift plugin's methods. The error is the text Swift rejected with.
  pub async fn call<T: DeserializeOwned>(&self, command: &str, payload: impl Serialize) -> Result<T, String> {
    self.0.run_mobile_plugin_async(command, payload).await.map_err(|e| match e {
      PluginInvokeError::InvokeRejected(r) => r.message.unwrap_or_else(|| "The photo library did not answer.".into()),
      other => other.to_string(),
    })
  }
}

impl<R: Runtime> Photos<R> {
  /// Hears one of the Swift plugin's own events (its `trigger`) in Rust: `heard` gets each one's data.
  /// The page has no part in it, so an event is heard while the page is loading or gone.
  pub async fn listen(&self, event: &str, heard: impl Fn(serde_json::Value) + Send + Sync + 'static) -> Result<(), String> {
    let handler = tauri::ipc::Channel::<serde_json::Value>::new(move |body| {
      if let tauri::ipc::InvokeResponseBody::Json(json) = body {
        if let Ok(data) = serde_json::from_str(&json) {
          heard(data);
        }
      }
      Ok(())
    });
    self.call::<serde_json::Value>("registerListener", serde_json::json!({ "event": event, "handler": handler })).await.map(|_| ())
  }
}

/// The calls of the page's own native parts (Page.swift), with its web view, on the main thread. Only an app with more
/// than one hub makes them.
#[cfg(target_os = "ios")]
pub mod page {
  use std::ffi::c_void;

  extern "C" {
    fn vocorum_page_front(webview: *const c_void);
    fn vocorum_page_leaves(webview: *const c_void);
    fn vocorum_page_gone(webview: *const c_void);
    #[cfg(target_abi = "sim")]
    fn vocorum_layers(webview: *const c_void, what: *const std::ffi::c_char, to: *const std::ffi::c_char);
  }

  /// # Safety
  /// `webview` is a living WKWebView.
  pub unsafe fn front(webview: *const c_void) {
    vocorum_page_front(webview)
  }

  /// # Safety
  /// `webview` is a living WKWebView.
  pub unsafe fn leaves(webview: *const c_void) {
    vocorum_page_leaves(webview)
  }

  /// # Safety
  /// `webview` is a living WKWebView.
  pub unsafe fn gone(webview: *const c_void) {
    vocorum_page_gone(webview)
  }

  /// For a test: the window's layers, or what a picture of it costs, written to the file `to` (Layers.swift).
  ///
  /// # Safety
  /// `webview` is a living WKWebView.
  #[cfg(target_abi = "sim")]
  pub unsafe fn layers(webview: *const c_void, what: &std::ffi::CStr, to: &std::ffi::CStr) {
    vocorum_layers(webview, what.as_ptr(), to.as_ptr())
  }
}

/// Whether "Lock Vocorum" covers the app (Lock.swift): what stands below the cover he does not see.
#[cfg(target_os = "ios")]
pub mod lock {
  use std::sync::atomic::{AtomicBool, Ordering};
  use std::sync::OnceLock;

  static COVERED: AtomicBool = AtomicBool::new(false);
  static TOLD: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

  pub fn covered() -> bool {
    COVERED.load(Ordering::SeqCst)
  }

  /// `told` runs at each change of `covered`, and once now: the cover may stand already.
  pub fn watch(told: impl Fn() + Send + Sync + 'static) {
    TOLD.get_or_init(|| Box::new(told))();
  }

  #[no_mangle]
  extern "C" fn vocorum_lock_covers(covered: bool) {
    COVERED.store(covered, Ordering::SeqCst);
    if let Some(told) = TOLD.get() {
      told();
    }
  }
}

/// Whether a call runs or is being joined, asked by the app's Swift side (Leaving.swift).
#[cfg(target_os = "ios")]
pub mod call {
  use std::sync::OnceLock;

  static ASKED: OnceLock<Box<dyn Fn() -> bool + Send + Sync>> = OnceLock::new();

  pub fn known(asked: impl Fn() -> bool + Send + Sync + 'static) {
    ASKED.get_or_init(|| Box::new(asked));
  }

  #[no_mangle]
  extern "C" fn vocorum_in_call() -> bool {
    ASKED.get().is_some_and(|asked| asked())
  }
}

/// He put a finger on the page (Moves.swift).
#[cfg(target_os = "ios")]
pub mod touch {
  use std::sync::OnceLock;

  static TOLD: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

  pub fn watch(told: impl Fn() + Send + Sync + 'static) {
    let _ = TOLD.set(Box::new(told));
  }

  #[no_mangle]
  extern "C" fn vocorum_touched() {
    if let Some(told) = TOLD.get() {
      told();
    }
  }
}

/// What the phone is connected over (NetworkPath.swift).
#[cfg(target_os = "ios")]
pub mod network {
  use std::ffi::{c_char, CStr};
  use std::sync::Mutex;

  static NOW: Mutex<Option<String>> = Mutex::new(None);

  /// As the page's event vocorum:network says it, "up cellular"; none until iOS has said it once.
  pub fn now() -> Option<String> {
    NOW.lock().unwrap_or_else(|e| e.into_inner()).clone()
  }

  #[no_mangle]
  unsafe extern "C" fn vocorum_network(path: *const c_char) {
    if let Ok(path) = CStr::from_ptr(path).to_str() {
      *NOW.lock().unwrap_or_else(|e| e.into_inner()) = Some(path.into());
    }
  }
}

/// iOS wakes the app while he is away, for a new page (Night.swift; night.rs).
#[cfg(target_os = "ios")]
pub mod night {
  use std::ffi::{c_char, CStr};
  use std::sync::OnceLock;
  use std::time::Duration;

  extern "C" {
    fn vocorum_night_over(new: bool);
  }

  pub enum News {
    /// iOS lets the app run for half a minute, until `over`; `since` of it is gone. `path`: what it goes over by now, in the words of
    /// `network::now`; `costs`: iOS calls that expensive or mobile; `saves`: Low Data Mode or Low Power Mode.
    Woken { path: String, costs: bool, saves: bool, since: Duration },
    /// It stops the app in a moment.
    Ends,
    /// He is back after an hour or more: how often iOS woke the app, and what it says to that.
    Back(serde_json::Value),
  }

  static TOLD: OnceLock<Box<dyn Fn(News) + Send + Sync>> = OnceLock::new();

  pub fn watch(told: impl Fn(News) + Send + Sync + 'static) {
    let _ = TOLD.set(Box::new(told));
  }

  /// The app is done with this wake.
  pub fn over(new: bool) {
    unsafe { vocorum_night_over(new) }
  }

  /// False: iOS had ended the app and started it without a window, and nobody here hears of it.
  #[no_mangle]
  unsafe extern "C" fn vocorum_night_woken(path: *const c_char, costs: bool, saves: bool, since: f64) -> bool {
    let (path, since) = (CStr::from_ptr(path).to_string_lossy().into_owned(), Duration::try_from_secs_f64(since).unwrap_or_default());
    TOLD.get().map(|told| told(News::Woken { path, costs, saves, since })).is_some()
  }

  #[no_mangle]
  extern "C" fn vocorum_night_ends() {
    if let Some(told) = TOLD.get() {
      told(News::Ends);
    }
  }

  #[no_mangle]
  unsafe extern "C" fn vocorum_night_back(facts: *const c_char) -> bool {
    let facts = CStr::from_ptr(facts).to_str().ok().and_then(|facts| serde_json::from_str(facts).ok());
    TOLD.get().zip(facts).map(|(told, facts)| told(News::Back(facts))).is_some()
  }
}

/// Files that go on while the app is away (Away.swift; away.rs).
#[cfg(target_os = "ios")]
pub mod away {
  use std::ffi::{c_char, c_void, CStr, CString};
  use std::sync::OnceLock;

  extern "C" {
    fn vocorum_away_start();
    fn vocorum_away_told();
    fn vocorum_away_send(job: *const c_char) -> bool;
    fn vocorum_away_go(which: *const c_char);
    fn vocorum_away_early_do(which: *const c_char, how: u8);
    fn vocorum_away_hold();
    fn vocorum_away_rest();
    fn vocorum_away_stop(which: *const c_char, done: extern "C" fn(*mut c_void), context: *mut c_void);
  }

  /// Of a request that begins at once.
  pub enum Early {
    /// iOS is about to send, and waits.
    Asks,
    /// So many bytes have gone.
    Sent(u64),
    /// It is over: the hub's answer or 0, and a line about it for the hub's log, or none.
    Over(u16, String),
    /// Not of the early one: iOS asks for the one that waited, and the app is stopped in so many milliseconds.
    Waits(u64),
  }

  /// What becomes of one.
  #[derive(Clone, Copy)]
  pub enum Do {
    /// The app sends nothing of this any more.
    Go = 0,
    /// It takes the place of the request that waits until the app has stopped.
    Keep = 1,
    Stop = 2,
  }

  pub enum News {
    /// He begins to leave: the app is still in front, and what it asks of iOS now is not put off.
    Leaves,
    /// The app is in the background.
    Gone,
    /// iOS stops it in some seconds.
    Ends,
    /// It is on the screen.
    Front,
    /// He can use it, and iOS lets go of every request.
    Back,
    /// iOS has a request of this from an earlier start of the app, and the key it began with.
    Earlier(String, String),
    /// iOS sends this without having asked.
    Began(String),
    /// iOS is done with this, however it ended: the hub's answer or 0, the bytes sent, the seconds it was made to wait, and a
    /// line about it for the hub's log, or none.
    Over(String, u16, u64, u64, String),
    Early(String, Early),
    /// A line for the hub's log about a request of this whose place another one takes.
    Line(String, String),
  }

  static TOLD: OnceLock<Box<dyn Fn(News) + Send + Sync>> = OnceLock::new();

  /// First of all in the app's life: iOS may have started it only to say what became of a file.
  pub fn start() {
    unsafe { vocorum_away_start() }
  }

  pub fn watch(told: impl Fn(News) + Send + Sync + 'static) {
    let _ = TOLD.set(Box::new(told));
    unsafe { vocorum_away_told() }
  }

  pub fn send(job: &serde_json::Value) -> bool {
    CString::new(job.to_string()).is_ok_and(|job| unsafe { vocorum_away_send(job.as_ptr()) })
  }

  /// The app sends nothing of this any more: iOS may. Empty: of anything.
  pub fn go(which: &str) {
    if let Ok(which) = CString::new(which) {
      unsafe { vocorum_away_go(which.as_ptr()) }
    }
  }

  pub fn early(which: &str, what: Do) {
    if let Ok(which) = CString::new(which) {
      unsafe { vocorum_away_early_do(which.as_ptr(), what as u8) }
    }
  }

  /// iOS lets the app run on for some time when he leaves, until `rest`.
  pub fn hold() {
    unsafe { vocorum_away_hold() }
  }

  pub fn rest() {
    unsafe { vocorum_away_rest() }
  }

  /// `done` once iOS has let go of this, also where it never had it.
  pub fn stop(which: &str, done: impl FnOnce() + Send + 'static) {
    extern "C" fn call(context: *mut c_void) {
      // SAFETY: Away.swift calls once, with what it was given below.
      unsafe { Box::from_raw(context.cast::<Box<dyn FnOnce() + Send>>())() }
    }
    let Ok(which) = CString::new(which) else { return };
    let done: Box<Box<dyn FnOnce() + Send>> = Box::new(Box::new(done));
    unsafe { vocorum_away_stop(which.as_ptr(), call, Box::into_raw(done).cast()) }
  }

  /// `news`: its place in Away.swift's `News`.
  #[no_mangle]
  extern "C" fn vocorum_away(news: u8) {
    if let Some(told) = TOLD.get() {
      told(match news {
        0 => News::Leaves,
        1 => News::Gone,
        2 => News::Ends,
        3 => News::Front,
        _ => News::Back,
      });
    }
  }

  #[no_mangle]
  unsafe extern "C" fn vocorum_away_earlier(which: *const c_char, key: *const c_char) {
    if let (Some(told), Ok(which), Ok(key)) = (TOLD.get(), CStr::from_ptr(which).to_str(), CStr::from_ptr(key).to_str()) {
      told(News::Earlier(which.into(), key.into()));
    }
  }

  #[no_mangle]
  unsafe extern "C" fn vocorum_away_began(which: *const c_char) {
    if let (Some(told), Ok(which)) = (TOLD.get(), CStr::from_ptr(which).to_str()) {
      told(News::Began(which.into()));
    }
  }

  #[no_mangle]
  unsafe extern "C" fn vocorum_away_over(which: *const c_char, status: u16, sent: u64, waited: u64, line: *const c_char) {
    if let (Some(told), Ok(which), Ok(line)) = (TOLD.get(), CStr::from_ptr(which).to_str(), CStr::from_ptr(line).to_str()) {
      told(News::Over(which.into(), status, sent, waited, line.into()));
    }
  }

  /// `news`: its place in Away.swift's `EarlyNews`.
  #[no_mangle]
  unsafe extern "C" fn vocorum_away_early(which: *const c_char, news: u8, n: u64, line: *const c_char) {
    if let (Some(told), Ok(which), Ok(line)) = (TOLD.get(), CStr::from_ptr(which).to_str(), CStr::from_ptr(line).to_str()) {
      told(News::Early(which.into(), match news {
        0 => Early::Asks,
        1 => Early::Sent(n),
        3 => Early::Waits(n),
        _ => Early::Over(n as u16, line.into()),
      }));
    }
  }

  #[no_mangle]
  unsafe extern "C" fn vocorum_away_line(which: *const c_char, line: *const c_char) {
    if let (Some(told), Ok(which), Ok(line)) = (TOLD.get(), CStr::from_ptr(which).to_str(), CStr::from_ptr(line).to_str()) {
      told(News::Line(which.into(), line.into()));
    }
  }
}

/// The colour the web view shows before the page draws (the app's ground.rs), as 0xRRGGBB.
static GROUND: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// Read by the Swift side (Keyboard.fallback) when the web view is made.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn vocorum_photos_ground() -> u32 {
  GROUND.load(std::sync::atomic::Ordering::Relaxed)
}

pub fn init<R: Runtime>(ground: [u8; 3]) -> TauriPlugin<R> {
  GROUND.store(u32::from_be_bytes([0, ground[0], ground[1], ground[2]]), std::sync::atomic::Ordering::Relaxed);
  Builder::new("vocorum-photos")
    .setup(|app, api| {
      #[cfg(target_os = "ios")]
      app.manage(Photos(api.register_ios_plugin(init_plugin_vocorum_photos)?));
      let _ = (app, api);
      Ok(())
    })
    .build()
}
