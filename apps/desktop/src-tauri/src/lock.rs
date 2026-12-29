// "Lock Vocorum" (Settings, Privacy): after a time away the app asks for Touch ID or Windows Hello before it
// shows a chat again. For a computer or phone that is open and in other hands; it stops nobody who runs
// programs here. On an iPhone and iPad the Swift side does all of it (Lock.swift) and this file only passes
// the setting on.
//
// On a computer he is away once the screen locks, or once the window is closed to the tray. From that moment
// a window of the app's own (lock.html) stands where the main one was, and the main one is hidden with its
// page as it was: a draft, an upload or a call goes on. The page can neither open it nor lift it; it only
// chooses the time and the two colours. Back within the time, the main window returns by itself. After it,
// the system asks as soon as the cover is in front, and once refused only at a press of its button.

// Linux has nothing to ask with, and an iPhone or iPad keeps the time in Swift.
#![cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]

use serde_json::{json, Value};
use tauri::AppHandle;
#[cfg(any(target_os = "macos", windows))]
use tauri::Manager;

const FILE: &str = "lock";
const LOOK: &str = "lock-look";
/// The times to choose from, in minutes.
const TIMES: [u32; 3] = [0, 5, 60];

/// What the lock remembers. Times are a clock's that also runs asleep and that nobody can set back.
#[derive(Default, Debug)]
struct Gate {
  minutes: Option<u32>,
  since: Option<u64>,
  shut: bool,
  refused: bool,
}

impl Gate {
  /// He leaves: true if the cover goes up.
  fn leave(&mut self, now: u64) -> bool {
    if self.minutes.is_some() {
      self.since.get_or_insert(now);
      self.refused = false;
    }
    self.minutes.is_some()
  }

  /// He is back: true if the lock is shut.
  fn back(&mut self, now: u64) -> bool {
    if let (Some(minutes), Some(since)) = (self.minutes, self.since.take()) {
      self.shut |= now.saturating_sub(since) >= u64::from(minutes) * 60_000;
    }
    self.shut
  }

  /// The screen is open again: true if the lock is shut. With no `window` of the app's he closed it before that,
  /// and is still away: the time runs on until he opens it.
  fn screen_open(&mut self, now: u64, window: bool) -> bool {
    if window { self.back(now) } else { self.shut }
  }

  /// The system's question ended without a yes. One that ended because he left is no "no".
  fn not_now(&mut self) {
    self.refused = self.since.is_none();
  }

  fn opened(&mut self) {
    (self.shut, self.since, self.refused) = (false, None, false);
  }

  /// A choice that locks less than the one before is asked for like an opening.
  fn weaker(&self, to: Option<u32>) -> bool {
    self.minutes.is_some_and(|from| to.is_none_or(|to| to > from))
  }
}

fn minutes_of(text: &str) -> Option<u32> {
  text.trim().parse().ok().filter(|m| TIMES.contains(m))
}

/// A colour as the page writes it, or the usual one: nothing else ever reaches the cover.
fn colour(text: &str, usual: &str) -> String {
  let ok = text.len() == 7 && text.starts_with('#') && text[1..].bytes().all(|b| b.is_ascii_hexdigit());
  if ok { text.into() } else { usual.into() }
}

fn look(text: &str) -> (String, String) {
  let mut words = text.split_whitespace();
  (colour(words.next().unwrap_or(""), "#1a1a1e"), colour(words.next().unwrap_or(""), "#fbfbfb"))
}

fn dir(app: &AppHandle) -> std::path::PathBuf {
  crate::homes::shell(app).dir.clone()
}

/// The cover's page. It holds no script; its button is a link the app catches (UNLOCK).
pub fn page(app: &AppHandle) -> String {
  let (ground, ink) = look(&std::fs::read_to_string(dir(app).join(LOOK)).unwrap_or_default());
  include_str!("lock.html").replace("#1a1a1e", &ground).replace("#fbfbfb", &ink)
}

/// What the cover is drawn in: the ground and the words of the look he chose.
#[tauri::command]
pub async fn lock_look(app: AppHandle, ground: String, ink: String) -> Result<(), String> {
  let (ground, ink) = look(&format!("{ground} {ink}"));
  #[cfg(target_os = "ios")]
  crate::photos::plugin(&app).call::<Value>("lockLook", json!({ "ground": ground, "ink": ink })).await?;
  std::fs::write(dir(&app).join(LOOK), format!("{ground} {ink}")).map_err(|e| e.to_string())
}

#[cfg(target_os = "ios")]
mod imp {
  use super::*;

  #[tauri::command]
  pub async fn lock_state(app: AppHandle) -> Result<Value, String> {
    crate::photos::plugin(&app).call("lockState", json!({})).await
  }

  #[tauri::command]
  pub async fn lock_set(app: AppHandle, minutes: Option<u32>) -> Result<Value, String> {
    crate::photos::plugin(&app).call("lockSet", json!({ "minutes": minutes.filter(|m| TIMES.contains(m)) })).await
  }
}

#[cfg(target_os = "linux")]
mod imp {
  use super::*;

  #[tauri::command]
  pub async fn lock_state(_app: AppHandle) -> Result<Value, String> {
    Ok(json!({ "minutes": null, "by": null }))
  }

  #[tauri::command]
  pub async fn lock_set(_app: AppHandle, minutes: Option<u32>) -> Result<Value, String> {
    let _ = minutes;
    Err("This computer has nothing to ask for.".into())
  }
}

#[cfg(any(target_os = "macos", windows))]
mod imp {
  use super::*;
  use std::sync::atomic::{AtomicBool, Ordering};
  use std::sync::{Mutex, MutexGuard};
  use tauri::{WebviewUrl, WebviewWindowBuilder};

  pub const COVER: &str = "lock";

  pub struct Lock {
    gate: Mutex<Gate>,
    asking: AtomicBool,
    /// The main window filled a Mac's screen when it was covered.
    full: AtomicBool,
  }

  impl Lock {
    /// The app starts shut, unless an update restarted it while it was open.
    pub fn new(dir: &std::path::Path, open: bool) -> Self {
      let minutes = std::fs::read_to_string(dir.join(FILE)).ok().and_then(|s| minutes_of(&s));
      Lock { gate: Mutex::new(Gate { minutes, shut: minutes.is_some() && !open, ..Default::default() }), asking: AtomicBool::new(false), full: AtomicBool::new(false) }
    }

    fn gate(&self) -> MutexGuard<'_, Gate> {
      self.gate.lock().unwrap_or_else(|e| e.into_inner())
    }
  }

  fn lock(app: &AppHandle) -> tauri::State<'_, Lock> {
    app.state::<Lock>()
  }

  /// Shut, or he is away and it may be soon: after an update's restart the time is not known any more.
  pub fn is_shut(app: &AppHandle) -> bool {
    let gate = lock(app);
    let gate = gate.gate();
    gate.shut || gate.since.is_some()
  }

  fn answer(app: &AppHandle) -> Value {
    json!({ "minutes": lock(app).gate().minutes, "by": system::by() })
  }

  #[tauri::command]
  pub async fn lock_state(app: AppHandle) -> Result<Value, String> {
    Ok(answer(&app))
  }

  #[tauri::command]
  pub async fn lock_set(app: AppHandle, minutes: Option<u32>) -> Result<Value, String> {
    let minutes = minutes.filter(|m| TIMES.contains(m));
    if app.get_webview_window(COVER).is_some() {
      return Err("Vocorum is locked.".into());
    }
    if minutes.is_some() && system::by().is_none() {
      return Err("This computer has nothing to ask for. Set up Windows Hello or a password first.".into());
    }
    let weaker = lock(&app).gate().weaker(minutes);
    if weaker && !asked(&app, crate::MAIN, "change the lock of Vocorum").await {
      return Err("Not confirmed.".into());
    }
    let file = dir(&app).join(FILE);
    match minutes {
      Some(m) => std::fs::write(file, m.to_string()).map_err(|e| e.to_string())?,
      None => match std::fs::remove_file(file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {}
      },
    }
    lock(&app).gate().minutes = minutes;
    Ok(answer(&app))
  }

  /// The system's own question over one of the app's windows. One at a time.
  async fn asked(app: &AppHandle, over: &'static str, reason: &'static str) -> bool {
    if lock(app).asking.swap(true, Ordering::SeqCst) {
      return false;
    }
    #[cfg(debug_assertions)]
    if let Some(said) = crate::e2e::face() {
      lock(app).asking.store(false, Ordering::SeqCst);
      return said;
    }
    let on = app.clone();
    let yes = tauri::async_runtime::spawn_blocking(move || system::ask(&on, over, reason)).await.unwrap_or(false);
    lock(app).asking.store(false, Ordering::SeqCst);
    yes
  }

  /// The one door to the main window (show_main) comes by here first. True: the lock is shut, and the cover
  /// stands there and asks.
  pub fn holds(app: &AppHandle) -> bool {
    if !lock(app).gate().back(system::now()) {
      page_seen(app, true);
      return false;
    }
    cover(app, true);
    unlock(app);
    true
  }

  /// The cover stands in the place of the app's window.
  pub fn covers(app: &AppHandle) -> bool {
    app.get_webview_window(COVER).is_some()
  }

  /// Another page came in front (hubs.rs): below the cover it is as little on screen as the one before it.
  pub fn arranged(app: &AppHandle) {
    let on = app.clone();
    let _ = app.run_on_main_thread(move || {
      if covers(&on) {
        page_seen(&on, false);
      }
    });
  }

  /// The main window is back: the cover has nothing left to hide.
  pub fn lift(app: &AppHandle) {
    let front = crate::homes::shell(app).front();
    tauri::async_runtime::spawn(async move { front.events.set_away(false).await });
    if let Some(cover) = app.get_webview_window(COVER) {
      let _ = cover.destroy();
    }
    if lock(app).full.swap(false, Ordering::SeqCst) {
      if let Some(main) = app.get_webview_window(crate::MAIN) {
        let _ = main.set_fullscreen(true);
      }
    }
  }

  /// The screen locks or the computer goes to sleep: docked chats shut, whatever the lock's own setting says.
  fn gone(_app: &AppHandle) {
    #[cfg(feature = "dock")]
    crate::dock::left(_app);
  }

  /// He leaves the computer or closes the window.
  pub fn leave(app: &AppHandle) {
    if lock(app).gate().leave(system::now()) {
      cover(app, false);
    }
  }

  /// He closes the window and its page goes on out of sight (closing.rs): he leaves as ever, and no cover comes up. Where it does
  /// not go on for longer than a moment (`stays`), a Mac window that fills its screen goes from there, as it is, and only empty.
  pub fn tuck(app: &AppHandle, main: &tauri::WebviewWindow, stays: bool) {
    if stays || !cfg!(target_os = "macos") || !main.is_fullscreen().unwrap_or(false) {
      put_away(app, main);
    } else {
      page_seen(app, false);
    }
    lock(app).gate().leave(system::now());
  }

  /// The main window ended: the next one does not take over that this one filled the screen.
  pub fn ended(app: &AppHandle) {
    lock(app).full.store(false, Ordering::SeqCst);
  }

  /// The screen is open again. Within the time the main window returns, without taking the keyboard; after
  /// it, the cover stays, and asks when it comes to the front.
  pub fn back(app: &AppHandle) {
    let window = app.get_webview_window(COVER).is_some() || (app.get_webview_window(crate::MAIN).is_some() && !crate::closing::tucked());
    let shut = lock(app).gate().screen_open(system::now(), window);
    if let (false, Some(cover)) = (shut, app.get_webview_window(COVER)) {
      if let Some(main) = app.get_webview_window(crate::MAIN) {
        crate::updates::Resume::of(Some(&cover), false).apply(&main);
        page_seen(app, true);
        let _ = main.show();
      }
      lift(app);
    } else if app.get_webview_window(COVER).is_some_and(|c| c.is_focused().unwrap_or(false)) {
      in_front(app);
    }
  }

  /// The cover came to the front: ask, unless he has just said no.
  pub fn in_front(app: &AppHandle) {
    let ask = {
      let gate = lock(app);
      let gate = gate.gate();
      gate.shut && !gate.refused
    };
    if ask {
      unlock(app);
    }
  }

  /// Its button. A return the system did not tell of is one now.
  fn pressed(app: &AppHandle) {
    let on = app.clone();
    let _ = app.run_on_main_thread(move || {
      back(&on);
      if lock(&on).gate().shut {
        unlock(&on);
      }
    });
  }

  /// Nothing on this computer can ask him.
  fn nothing() -> bool {
    #[cfg(debug_assertions)]
    if crate::e2e::face().is_some() {
      return false;
    }
    system::nothing()
  }

  fn unlock(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      if !lock(&app).gate().shut || lock(&app).asking.load(Ordering::SeqCst) {
        return;
      }
      // With nothing left to ask with (Hello or the password was taken away) it opens, or he could never come in.
      if !asked(&app, COVER, "open Vocorum").await && !nothing() {
        lock(&app).gate().not_now();
        return;
      }
      lock(&app).gate().opened();
      let front = app.clone();
      let _ = app.run_on_main_thread(move || {
        if let (Some(cover), Some(main)) = (front.get_webview_window(COVER), front.get_webview_window(crate::MAIN)) {
          crate::updates::Resume::of(Some(&cover), false).apply(&main);
        }
        crate::show_main(&front);
      });
    });
  }

  /// The cover where the main window is. `opening`: there may be no main window yet; else none gets no cover.
  fn cover(app: &AppHandle, opening: bool) {
    let main = app.get_webview_window(crate::MAIN);
    if let Some(cover) = app.get_webview_window(COVER) {
      let _ = cover.unminimize();
      let _ = cover.show();
      if opening && crate::data_dir().is_none() {
        let _ = cover.set_focus();
      }
      if let Some(main) = main {
        put_away(app, &main);
      }
      return;
    }
    if !opening && (main.is_none() || crate::closing::tucked()) {
      return;
    }
    let at = crate::app_url().join("app/lock").expect("an address of the app");
    let door = app.clone();
    let made = crate::own_store(WebviewWindowBuilder::new(app, COVER, WebviewUrl::CustomProtocol(at)))
      .title(crate::app_name(app))
      .use_https_scheme(true)
      .inner_size(1180.0, 780.0)
      .min_inner_size(380.0, 520.0)
      .visible(false)
      .focused(opening && crate::data_dir().is_none())
      .on_navigation(move |url| {
        if url.path() == "/app/unlock" {
          pressed(&door);
        }
        url.path() == "/app/lock"
      })
      .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
      .build();
    let cover = match made {
      Ok(cover) => cover,
      Err(error) => return eprintln!("[vocorum] the lock has no window: {error}"),
    };
    if let Some(main) = &main {
      crate::updates::Resume::of(Some(main), false).apply(&cover);
    }
    let _ = cover.show();
    if let Some(main) = main {
      let _ = main.eval("window.dispatchEvent(new Event('vocorum:locked'))");
      put_away(app, &main);
    }
  }

  /// The page is told whether it is on screen: in a hidden window alone, Windows' web view still calls itself
  /// visible, and the hub would take him to be reading.
  fn page_seen(app: &AppHandle, seen: bool) {
    if let Some(shows) = crate::homes::shell(app).front().window() {
      let page: &tauri::Webview = shows.as_ref();
      let _ = if seen { page.show() } else { page.hide() };
    }
  }

  /// Out of sight, its page as it was. A Mac window that fills its screen leaves an empty black screen when it
  /// is hidden: it goes once it is a window again.
  fn put_away(app: &AppHandle, main: &tauri::WebviewWindow) {
    page_seen(app, false);
    if !cfg!(target_os = "macos") || !main.is_fullscreen().unwrap_or(false) {
      let _ = main.hide();
      return;
    }
    lock(app).full.store(true, Ordering::SeqCst);
    let _ = main.set_fullscreen(false);
    let (app, main) = (app.clone(), main.clone());
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
      if app.get_webview_window(COVER).is_some() || crate::closing::tucked() {
        let _ = main.hide();
      }
    });
  }

  /// Hears the screen lock and open again, for as long as the app runs.
  pub fn watch(app: &AppHandle) {
    system::watch(app);
  }

  #[cfg(target_os = "macos")]
  mod system {
    use super::*;
    use objc2_foundation::NSString;
    use objc2_local_authentication::{LABiometryType, LAContext, LAPolicy};

    pub fn now() -> u64 {
      let mut t = libc::timespec { tv_sec: 0, tv_nsec: 0 };
      // Darwin's monotonic clock goes on while the Mac sleeps.
      unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC_RAW, &mut t) };
      t.tv_sec as u64 * 1000 + t.tv_nsec as u64 / 1_000_000
    }

    pub fn by() -> Option<&'static str> {
      let context = unsafe { LAContext::new() };
      unsafe { context.canEvaluatePolicy_error(LAPolicy::DeviceOwnerAuthentication) }.ok()?;
      let finger = unsafe { context.canEvaluatePolicy_error(LAPolicy::DeviceOwnerAuthenticationWithBiometrics) }.is_ok() && unsafe { context.biometryType() } == LABiometryType::TouchID;
      Some(if finger { "Touch ID or your password" } else { "your password" })
    }

    pub fn nothing() -> bool {
      let context = unsafe { LAContext::new() };
      // LAErrorPasscodeNotSet
      unsafe { context.canEvaluatePolicy_error(LAPolicy::DeviceOwnerAuthentication) }.is_err_and(|e| e.code() == -5)
    }

    pub fn ask(_: &AppHandle, _: &str, reason: &str) -> bool {
      let (tell, told) = std::sync::mpsc::channel();
      let context = unsafe { LAContext::new() };
      let answer = block2::RcBlock::new(move |yes: objc2::runtime::Bool, _: *mut objc2_foundation::NSError| {
        let _ = tell.send(yes.as_bool());
      });
      unsafe { context.evaluatePolicy_localizedReason_reply(LAPolicy::DeviceOwnerAuthentication, &NSString::from_str(reason), &answer) };
      told.recv().unwrap_or(false)
    }

    static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

    pub fn watch(app: &AppHandle) {
      use core_foundation::base::TCFType;
      use core_foundation::string::{CFString, CFStringRef};
      use std::ffi::c_void;
      type Heard = extern "C" fn(*const c_void, *mut c_void, CFStringRef, *const c_void, *const c_void);
      extern "C" {
        fn CFNotificationCenterGetDistributedCenter() -> *const c_void;
        fn CFNotificationCenterAddObserver(center: *const c_void, observer: *const c_void, heard: Heard, name: CFStringRef, object: *const c_void, behaviour: isize);
      }
      extern "C" fn heard(_: *const c_void, _: *mut c_void, name: CFStringRef, _: *const c_void, _: *const c_void) {
        let Some(app) = APP.get() else { return };
        let open = unsafe { CFString::wrap_under_get_rule(name) }.to_string().ends_with("Unlocked");
        crate::screen::locked(app, !open);
        if open {
          back(app);
        } else {
          // The cover first: it never waits for the chats to be shut.
          leave(app);
          gone(app);
        }
      }
      if APP.set(app.clone()).is_err() {
        return;
      }
      for name in ["com.apple.screenIsLocked", "com.apple.screenIsUnlocked"] {
        let name = CFString::new(name);
        // 4: at once, also while the app is in the background.
        unsafe { CFNotificationCenterAddObserver(CFNotificationCenterGetDistributedCenter(), std::ptr::null(), heard, name.as_concrete_TypeRef(), std::ptr::null(), 4) };
        std::mem::forget(name);
      }
      crate::screen::ask(app);
    }
  }

  #[cfg(windows)]
  mod system {
    use super::*;
    use windows::core::{factory, w, HSTRING};
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability};
    use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Power::RegisterSuspendResumeNotification;
    use windows::Win32::System::RemoteDesktop::{WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION};
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
    use windows::Win32::UI::WindowsAndMessaging::*;

    pub fn now() -> u64 {
      // Counts the time asleep too.
      unsafe { windows::Win32::System::SystemInformation::GetTickCount64() }
    }

    fn has() -> Option<UserConsentVerifierAvailability> {
      UserConsentVerifier::CheckAvailabilityAsync().and_then(|op| op.join()).ok()
    }

    pub fn by() -> Option<&'static str> {
      matches!(has(), Some(UserConsentVerifierAvailability::Available | UserConsentVerifierAvailability::DeviceBusy)).then_some("Windows Hello")
    }

    pub fn nothing() -> bool {
      matches!(has(), Some(UserConsentVerifierAvailability::NotConfiguredForUser | UserConsentVerifierAvailability::DeviceNotPresent | UserConsentVerifierAvailability::DisabledByPolicy))
    }

    pub fn ask(app: &AppHandle, over: &str, reason: &str) -> bool {
      let Some(window) = app.get_webview_window(over).and_then(|w| w.hwnd().ok()) else { return false };
      let words = HSTRING::from(format!("To {reason}"));
      let asked = (|| -> windows::core::Result<UserConsentVerificationResult> {
        let verifier = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
        let op: windows_future::IAsyncOperation<UserConsentVerificationResult> = unsafe { verifier.RequestVerificationForWindowAsync(HWND(window.0 as _), &words)? };
        op.join()
      })();
      matches!(asked, Ok(UserConsentVerificationResult::Verified))
    }

    static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

    unsafe extern "system" fn heard(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
      if message == WM_WTSSESSION_CHANGE {
        if let Some(app) = APP.get().cloned() {
          let on = app.clone();
          match w.0 as u32 {
            WTS_SESSION_LOCK => {
              crate::screen::locked(&app, true);
              drop(app.run_on_main_thread(move || leave(&on)));
              gone(&app);
            }
            WTS_SESSION_UNLOCK => {
              crate::screen::locked(&app, false);
              drop(app.run_on_main_thread(move || back(&on)));
            }
            _ => {}
          }
        }
      }
      if let (WM_POWERBROADCAST, Some(app)) = (message, APP.get()) {
        match w.0 as u32 {
          PBT_APMSUSPEND => gone(app),
          PBT_APMRESUMEAUTOMATIC => crate::screen::ask(app),
          _ => {}
        }
      }
      DefWindowProcW(window, message, w, l)
    }

    // A window of its own that is never shown: the main one comes and goes.
    pub fn watch(app: &AppHandle) {
      if APP.set(app.clone()).is_err() {
        return;
      }
      std::thread::spawn(|| unsafe {
        let class = WNDCLASSW { lpfnWndProc: Some(heard), lpszClassName: w!("VocorumLock"), ..Default::default() };
        RegisterClassW(&class);
        let made = CreateWindowExW(Default::default(), w!("VocorumLock"), w!(""), Default::default(), 0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None);
        let window = match made.and_then(|window| WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION).map(|()| window)) {
          Ok(window) => window,
          Err(error) => return eprintln!("[vocorum] the lock does not hear the screen lock: {error}"),
        };
        if let Some(app) = APP.get() {
          crate::screen::ask(app);
        }
        // A window that is never shown is told of sleep only when it asks.
        if let Err(error) = RegisterSuspendResumeNotification(HANDLE(window.0), DEVICE_NOTIFY_WINDOW_HANDLE) {
          eprintln!("[vocorum] the app does not hear the computer go to sleep: {error}");
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).as_bool() {
          DispatchMessageW(&message);
        }
      });
    }
  }
}

pub use imp::*;

#[cfg(test)]
mod tests {
  use super::*;

  fn gate(minutes: Option<u32>) -> Gate {
    Gate { minutes, ..Default::default() }
  }
  const MINUTE: u64 = 60_000;

  #[test]
  fn it_shuts_after_the_time_away_and_not_before() {
    let mut five = gate(Some(5));
    assert!(five.leave(1000) && !five.back(1000 + 5 * MINUTE - 1));
    assert!(five.leave(1000));
    // The screen locks after the window was closed: the time runs from the first.
    five.leave(1000 + 4 * MINUTE);
    assert!(five.back(1000 + 5 * MINUTE));
    // It stays shut until it is opened, however often he looks in.
    assert!(five.back(9000 * MINUTE));
    five.opened();
    assert!(!five.back(9001 * MINUTE));
    let mut at_once = gate(Some(0));
    at_once.leave(7);
    assert!(at_once.back(7));
    // Never away: nothing to shut.
    assert!(!gate(Some(0)).back(1));
  }

  #[test]
  fn closed_to_the_tray_he_is_away_until_he_opens_it() {
    let mut five = gate(Some(5));
    five.leave(0);
    // The screen locks and opens again within the time, and he does not open the app.
    five.leave(MINUTE);
    assert!(!five.screen_open(2 * MINUTE, false));
    assert!(five.back(200 * MINUTE));
    // With its window there, the open screen is his return.
    let mut there = gate(Some(5));
    there.leave(0);
    assert!(!there.screen_open(2 * MINUTE, true) && !there.back(200 * MINUTE));
  }

  #[test]
  fn off_it_never_covers_or_shuts() {
    let mut off = gate(None);
    assert!(!off.leave(0) && !off.back(u64::MAX));
  }

  #[test]
  fn a_no_is_kept_until_he_leaves_again() {
    let mut g = Gate { minutes: Some(0), shut: true, ..Default::default() };
    g.not_now();
    assert!(g.back(5) && g.refused);
    g.leave(6);
    assert!(!g.refused && g.shut);
    // He left while the question stood there: the system ends it, and he is asked again.
    g.not_now();
    assert!(g.back(7) && !g.refused);
  }

  #[test]
  fn only_a_choice_that_locks_less_is_asked_for() {
    assert!(!gate(None).weaker(Some(5)) && !gate(Some(5)).weaker(Some(0)) && !gate(Some(5)).weaker(Some(5)));
    assert!(gate(Some(5)).weaker(None) && gate(Some(5)).weaker(Some(60)) && gate(Some(0)).weaker(Some(5)));
  }

  #[test]
  fn only_a_known_time_and_plain_colours_are_taken() {
    assert_eq!(["0", "5\n", "60", "1", "", "-5", "off"].map(minutes_of), [Some(0), Some(5), Some(60), None, None, None, None]);
    assert_eq!(look("#101114 #ffffff"), ("#101114".into(), "#ffffff".into()));
    assert_eq!(look("red;}</style> #fff"), ("#1a1a1e".into(), "#fbfbfb".into()));
    assert_eq!(look(""), ("#1a1a1e".into(), "#fbfbfb".into()));
  }
}
