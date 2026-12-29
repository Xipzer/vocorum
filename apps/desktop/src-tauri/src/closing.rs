//! He closes the window: it goes out of sight at once, and its page only once all it keeps is on the device. Told as it is put
//! away, a page keeps the list of his chats and more in several steps, and one taken away in between never made the last. The
//! same as the app ends. While a call runs or a file is still going up the page goes on out of sight, for only the page has the
//! microphone, the speaker and the rest of the file; once nothing runs any more it closes as ever.
//!
//! The page hears of it as of any other time it is out of sight (`visibilitychange`) and says `page_kept` when it is done
//! (feature "close-keeps"). Of a page from before that word nothing is heard, nor of one that hangs: each has `LIMIT`.
//!
//! He opens the app again meanwhile, and the page is there as it was. One that hangs he does not get back: a page that answers
//! nothing at all is waited for out of sight, and at `LIMIT` it goes with its window, and a new one opens.

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use tauri::{AppHandle, CloseRequestApi, ExitRequestApi, Manager};
use tokio::sync::watch;

use crate::homes::{shell, Home};
use crate::{hubs, page, MAIN};

/// Some Linux desktops have no tray, so an app whose window he closed goes on with nothing that could end it: Ctrl+Q does, as
/// in other programs there. The page hears it, as WebKitGTK has no hook for the app's keys.
#[cfg(target_os = "linux")]
pub const SCRIPT: &str = "if (window === window.top) addEventListener('keydown', (e) => {
  if (e.key !== 'q' || !e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.repeat) return
  e.preventDefault()
  window.__TAURI_INTERNALS__.invoke('window_control', { action: 'quit' })
}, true)";

/// How long the pages have. Windows waits five seconds for an app as he logs off, and the app's own end is still to come then.
/// A big hub's list is kept in a fraction of one.
const LIMIT: Duration = Duration::from_secs(3);

/// What follows once the pages have kept all: the window goes, or the app ends with this code.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Then {
  Window,
  End(i32),
}

#[derive(Debug, PartialEq)]
enum Asked {
  Begins(u64),
  /// One is under way already.
  Goes,
  /// The end was asked for before: nothing is waited for any more.
  Over,
}

/// The closing there is. The app opened again meanwhile, it is off; one that he asks for after that is another.
struct Closing {
  turn: u64,
  then: Option<Then>,
  /// The app ends, and its pages are waited for no more: all have kept what they keep, or he asked twice.
  over: bool,
  /// He opened the app again, and a page has not answered yet: it is shown once it does, or a new one in its place.
  wanted: bool,
}

impl Closing {
  const NONE: Closing = Closing { turn: 0, then: None, over: false, wanted: false };

  fn asks(&mut self, then: Then) -> Asked {
    match (self.then, then) {
      (None, _) => {
        self.turn += 1;
        self.then = Some(then);
        self.wanted = false;
        Asked::Begins(self.turn)
      }
      (Some(Then::End(_)), Then::End(_)) => {
        self.over = true;
        Asked::Over
      }
      (Some(Then::Window), Then::End(_)) => {
        self.then = Some(then);
        self.wanted = false;
        Asked::Goes
      }
      (Some(_), Then::Window) => Asked::Goes,
    }
  }

  fn now(&self, turn: u64) -> Option<Then> {
    self.then.filter(|_| self.turn == turn)
  }

  fn off(&mut self) -> bool {
    self.wanted = false;
    self.then.take().is_some()
  }

  /// He opens the app again. True when he has to wait, for a page that has not answered.
  fn waits(&mut self, silent: bool) -> bool {
    self.wanted = silent && self.then.is_some();
    self.wanted
  }

  /// The app does not end. Its window may still go.
  fn stays(&mut self) {
    self.over = false;
    if let Some(Then::End(_)) = self.then {
      self.then = Some(Then::Window);
    }
  }
}

static CLOSING: Mutex<Closing> = Mutex::new(Closing::NONE);

fn closing() -> MutexGuard<'static, Closing> {
  CLOSING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Told whenever a page has said something, or something else is to follow.
static TOLD: LazyLock<watch::Sender<()>> = LazyLock::new(Default::default);

fn told() {
  TOLD.send_replace(());
}

/// Until `is`, and no longer than `limit`.
async fn until(is: impl Fn() -> bool, limit: Duration) {
  let mut told = TOLD.subscribe();
  let _ = tokio::time::timeout(limit, async {
    while !is() {
      let _ = told.changed().await;
    }
  })
  .await;
}

/// The window from the moment it is let go until its page's things are put away. Shown in between it goes all the same, so one
/// that is asked for then is opened anew after it.
struct Leaves(AtomicU8);
const GOES: u8 = 1;
const WANTED: u8 = 2;
static LEAVES: Leaves = Leaves(AtomicU8::new(0));

impl Leaves {
  fn goes(&self) {
    let _ = self.0.compare_exchange(0, GOES, Ordering::SeqCst, Ordering::SeqCst);
  }

  fn wanted(&self) -> bool {
    self.0.compare_exchange(GOES, WANTED, Ordering::SeqCst, Ordering::SeqCst).map_or_else(|now| now == WANTED, |_| true)
  }

  fn gone(&self) -> bool {
    self.0.swap(0, Ordering::SeqCst) == WANTED
  }
}

/// The window is asked for: true while the one there is on its way out, and a new one comes after it.
pub fn comes_anew() -> bool {
  LEAVES.wanted()
}

/// The window and what its page had are gone: true when it has been asked for since it was let go.
pub fn gone() -> bool {
  LEAVES.gone()
}

/// How long nothing has run before the window goes: a message leaves right after its last file.
const QUIET: u8 = 5;

/// The window was closed, and is there only for what still runs or is still being kept.
pub fn tucked() -> bool {
  closing().then.is_some()
}

fn runs(app: &AppHandle) -> bool {
  shell(app).all().iter().any(|home| home.voice.busy() || home.sends.load(Ordering::Relaxed))
}

/// The page sends a file, or has none on its way any more (feature "close-waits").
#[tauri::command]
pub fn page_sends(home: Home, on: bool) {
  home.sends.store(on, Ordering::Relaxed);
}

/// Out of sight, the page has all it keeps on the device (feature "close-keeps").
#[tauri::command]
pub fn page_kept(home: Home) {
  home.kept_all.store(true, Ordering::SeqCst);
  told();
  answers(&home);
}

/// The page is gone, or its process: it sends nothing and keeps nothing any more.
pub fn page_gone(home: &Home) {
  home.sends.store(false, Ordering::Relaxed);
  home.kept_all.store(true, Ordering::SeqCst);
  told();
  // Nothing is waited for from it either.
  answers(home);
}

/// The page lives. He may be waiting for that.
pub fn answers(home: &Home) {
  home.silent.store(false, Ordering::SeqCst);
  let app = home.app.clone();
  let _ = home.app.run_on_main_thread(move || {
    let wanted = closing().wanted;
    if wanted && !silent(&app) {
      crate::show_main(&app);
    }
  });
}

/// Asked as the app or its window goes, a page has not answered yet.
pub fn silent(app: &AppHandle) -> bool {
  closing().then.is_some() && shell(app).all().iter().any(|home| home.silent.load(Ordering::SeqCst))
}

/// Every page there is keeps what it keeps now. One that was out of sight before (minimised, in the tray for a call, behind
/// another hub's) hears nothing of the window: it is sent the event it would hear. That a page answers at all is heard at once,
/// also of one that has long to do, is older than `page_kept`, or was shown again before it knew that it was hidden. One without
/// a process that was left (page.rs) is not waited for.
fn ask(app: &AppHandle) -> Vec<Home> {
  let homes: Vec<_> = shell(app).all().into_iter().filter(|home| home.window().is_some()).collect();
  for home in &homes {
    let left = page::left(home);
    home.kept_all.store(left, Ordering::SeqCst);
    home.silent.store(!left, Ordering::SeqCst);
    let Some(window) = home.window().filter(|_| !left) else { continue };
    let page = home.clone();
    let heard = move |said: String| {
      if said == "1" {
        answers(&page);
      }
    };
    let _ = window.eval_with_callback("if (document.hidden) document.dispatchEvent(new Event('visibilitychange')); 1", heard);
  }
  homes
}

fn kept(homes: &[Home]) -> bool {
  homes.iter().all(|home| home.kept_all.load(Ordering::SeqCst))
}

/// `stays`: the page goes on for longer than it takes to keep its things.
fn out_of_sight(app: &AppHandle, stays: bool) {
  let Some(main) = app.get_webview_window(MAIN) else { return };
  #[cfg(any(target_os = "macos", windows))]
  crate::lock::tuck(app, &main, stays);
  #[cfg(target_os = "linux")]
  let _ = (main.hide(), stays);
}

/// The app ends: whatever else of it he sees goes too.
fn all_out_of_sight(app: &AppHandle) {
  out_of_sight(app, false);
  for (label, window) in app.webview_windows() {
    if label != MAIN {
      let _ = window.hide();
    }
  }
}

fn begins(app: &AppHandle, turn: u64) {
  let front = shell(app).front();
  tauri::async_runtime::spawn(async move { front.events.set_away(true).await });
  tauri::async_runtime::spawn(goes(app.clone(), turn));
}

async fn goes(app: AppHandle, turn: u64) {
  let now = || closing().now(turn);
  let mut quiet = if runs(&app) { 0 } else { QUIET };
  loop {
    match now() {
      None => return,
      Some(Then::Window) if quiet < QUIET => {
        until(|| now() != Some(Then::Window), Duration::from_secs(1)).await;
        quiet = if runs(&app) { 0 } else { quiet + 1 };
        continue;
      }
      _ => {}
    }
    let homes = ask(&app);
    until(|| now().is_none() || kept(&homes), LIMIT).await;
    if now() == Some(Then::Window) && !closing().wanted && runs(&app) {
      quiet = 0;
      let on = app.clone();
      let _ = app.run_on_main_thread(move || {
        if tucked() {
          out_of_sight(&on, true);
        }
      });
      continue;
    }
    let on = app.clone();
    let _ = app.run_on_main_thread(move || {
      let then = closing().now(turn);
      match then {
        Some(Then::Window) => {
          let wanted = closing().wanted;
          closing().off();
          if let Some(main) = on.get_webview_window(MAIN) {
            LEAVES.goes();
            // Asked for already: a new window comes after it.
            if wanted {
              LEAVES.wanted();
            }
            // The further pages stand in this window: they go first.
            hubs::close_pages(&on);
            let _ = main.destroy();
          }
        }
        Some(Then::End(code)) => {
          on.exit(code);
        }
        None => {}
      }
    });
    return;
  }
}

/// He closes the window.
pub fn asked(app: &AppHandle, api: &CloseRequestApi) {
  api.prevent_close();
  let asked = closing().asks(Then::Window);
  if let Asked::Begins(turn) = asked {
    out_of_sight(app, runs(app));
    begins(app, turn);
  }
}

/// The app is to end with this code: he quits it, or the system asks. Asked once more it ends as it stands.
pub fn ends(app: &AppHandle, code: i32, api: &ExitRequestApi) {
  if code == tauri::RESTART_EXIT_CODE || app.get_webview_window(MAIN).is_none() {
    return;
  }
  let asked = closing().asks(Then::End(code));
  told();
  if asked == Asked::Over {
    return;
  }
  api.prevent_exit();
  all_out_of_sight(app);
  // Out of sight is no reason to go on hearing him.
  for home in shell(app).all() {
    tauri::async_runtime::spawn(async move { home.hang_up().await });
  }
  if let Asked::Begins(turn) = asked {
    begins(app, turn);
  }
}

/// An update is about to end the app, which nothing stops then: the pages keep their things first.
pub async fn before_restart(app: &AppHandle) {
  let (tell, seen) = tokio::sync::oneshot::channel();
  let on = app.clone();
  let _ = app.run_on_main_thread(move || {
    all_out_of_sight(&on);
    let _ = tell.send(());
  });
  let _ = seen.await;
  let homes = ask(app);
  until(|| kept(&homes), LIMIT).await;
  closing().over = true;
}

/// The system ends the app and asks nothing: Quit in a Mac's menu and Dock, logging off and shutting down there and on Windows.
/// It is over when this answers, so the main thread's own loop is turned here: the pages' words come by it.
#[cfg(any(target_os = "macos", windows))]
pub fn at_once(app: &AppHandle) {
  if closing().over || app.get_webview_window(MAIN).is_none() {
    return;
  }
  all_out_of_sight(app);
  let (homes, since) = (ask(app), std::time::Instant::now());
  while !kept(&homes) && since.elapsed() < LIMIT {
    turn_loop();
  }
}

#[cfg(target_os = "macos")]
fn turn_loop() {
  use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop};
  CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, Duration::from_millis(20), true);
}

#[cfg(windows)]
fn turn_loop() {
  use windows::Win32::UI::WindowsAndMessaging::*;
  let mut message = MSG::default();
  unsafe {
    MsgWaitForMultipleObjectsEx(None, 20, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
    // One at a time, with a look at the clock after each: while the app is in the middle of an event, tao answers each request to
    // paint with the next, and there is always one more.
    if PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
      let _ = TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
}

/// Windows ends the web view's processes too as he logs off: this app is asked before them, or no page would be left to keep
/// anything.
#[cfg(windows)]
pub fn watch(_: &AppHandle) {
  // 0x280 is every program's place, the higher ones go first.
  if let Err(error) = unsafe { windows::Win32::System::Threading::SetProcessShutdownParameters(0x300, 0) } {
    eprintln!("[vocorum] the app is not asked first as Windows ends: {error}");
  }
}

/// The app is told to end by a signal (a computer that shuts down, `kill`), which ended it in the middle of anything.
#[cfg(target_os = "linux")]
pub fn watch(app: &AppHandle) {
  use tokio::signal::unix::{signal, SignalKind};
  let app = app.clone();
  tauri::async_runtime::spawn(async move {
    let (Ok(mut ends), Ok(mut stops)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else { return };
    loop {
      tokio::select! {
        _ = ends.recv() => {}
        _ = stops.recv() => {}
      }
      app.exit(0);
      // An app that hangs ends all the same.
      let (tell, lives) = tokio::sync::oneshot::channel();
      let _ = app.run_on_main_thread(move || {
        let _ = tell.send(());
      });
      if tokio::time::timeout(LIMIT, lives).await.is_err() {
        std::process::exit(0);
      }
    }
  });
}

/// The app is opened while it is about to end: it does not.
pub fn stays() {
  closing().stays();
}

/// He opens the app again, and its page has not answered yet: true, and it is shown once it does, or a new one.
pub fn waits(app: &AppHandle) -> bool {
  let silent = silent(app);
  closing().waits(silent)
}

/// He opens the app again: the same page, as it was.
pub fn back(app: &AppHandle) {
  let was = closing().off();
  if was {
    told();
    let front = shell(app).front();
    tauri::async_runtime::spawn(async move { hubs::looks(&front).await });
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_window_asked_for_while_it_goes_comes_anew_once() {
    let leaves = Leaves(AtomicU8::new(0));
    assert!(!leaves.wanted() && !leaves.gone());
    leaves.goes();
    assert!(!leaves.gone());
    leaves.goes();
    assert!(leaves.wanted() && leaves.wanted());
    leaves.goes();
    assert!(leaves.gone());
    assert!(!leaves.wanted() && !leaves.gone());
  }

  #[test]
  fn the_window_closes_once_and_the_apps_end_goes_before_it() {
    let mut closing = Closing::NONE;
    assert_eq!(closing.asks(Then::Window), Asked::Begins(1));
    assert_eq!((closing.asks(Then::Window), closing.now(1)), (Asked::Goes, Some(Then::Window)));
    // He quits while the closed window's page still keeps its things, or a call runs in it.
    assert_eq!((closing.asks(Then::End(0)), closing.now(1)), (Asked::Goes, Some(Then::End(0))));
    assert_eq!((closing.asks(Then::Window), closing.now(1)), (Asked::Goes, Some(Then::End(0))));
    // The app's own word that it ends now, or his second one.
    assert!(!closing.over);
    assert_eq!((closing.asks(Then::End(0)), closing.over), (Asked::Over, true));
  }

  #[test]
  fn opened_again_the_app_stays_and_an_earlier_closing_takes_nothing_away() {
    let mut closing = Closing::NONE;
    closing.asks(Then::End(0));
    closing.asks(Then::End(0));
    // Behind the lock's question the window may go, the app may not.
    closing.stays();
    assert_eq!((closing.now(1), closing.over), (Some(Then::Window), false));
    assert!(closing.off() && !closing.off());
    closing.stays();
    assert_eq!(closing.now(1), None);
    assert_eq!(closing.asks(Then::Window), Asked::Begins(2));
    assert_eq!((closing.now(1), closing.now(2)), (None, Some(Then::Window)));
  }

  #[test]
  fn opened_again_he_waits_for_a_page_that_has_not_answered_and_quits_for_good_with_a_second_word() {
    let mut closing = Closing::NONE;
    // Nothing closes, whatever a page said of an earlier one.
    assert!(!closing.waits(true));
    closing.asks(Then::End(0));
    closing.stays();
    assert!(closing.waits(true));
    assert_eq!(closing.now(1), Some(Then::Window));
    // It answered: shown as it was.
    assert!(!closing.waits(false) && closing.off());
    closing.asks(Then::End(0));
    closing.stays();
    closing.waits(true);
    // He quits once more: the same time runs on, and nothing opens after it.
    assert_eq!((closing.asks(Then::End(0)), closing.now(2), closing.wanted), (Asked::Goes, Some(Then::End(0)), false));
    // An earlier wish is none of the next closing's.
    closing.stays();
    closing.waits(true);
    closing.off();
    closing.asks(Then::Window);
    assert!(!closing.wanted);
  }

  #[tokio::test(start_paused = true)]
  async fn a_page_is_waited_for_until_it_says_so_and_one_that_says_nothing_no_longer_than_the_limit() {
    let (since, said) = (tokio::time::Instant::now(), std::sync::Arc::new(AtomicBool::new(false)));
    let page = said.clone();
    tokio::spawn(async move {
      tokio::time::sleep(Duration::from_millis(200)).await;
      page.store(true, Ordering::SeqCst);
      told();
    });
    until(|| said.load(Ordering::SeqCst), LIMIT).await;
    assert!(said.load(Ordering::SeqCst) && since.elapsed() < Duration::from_millis(250));
    let since = tokio::time::Instant::now();
    until(|| false, LIMIT).await;
    assert!(since.elapsed() >= LIMIT && since.elapsed() < LIMIT + Duration::from_millis(50));
    // Windows' five seconds as he logs off, with the end of the app itself.
    assert!(LIMIT <= Duration::from_secs(4));
  }
}
