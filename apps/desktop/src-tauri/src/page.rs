// The page runs in a process of its own (WebKit's web content process, WebView2's renderer), and the
// system may end it: memory is short, it crashed, the phone took it while the app was in the background.
// The web view then stays blank; nothing brings the page back by itself. Here the app notices, loads
// the page again at the address it had (the address carries the chat, and the page keeps its own
// drafts), and tells the hub (reports.rs), so the next blank page arrives with a cause.
//
// A page that takes its process down as it loads must not be loaded for ever: after two reloads within
// a minute that did not end in a drawn page, the page is left (`gave-up`). The count starts over when a
// page says it has drawn (`ui_loaded`) or a minute has passed. A page that was left gets one more try
// each time he comes back to the app: a person's return cannot make a loop.
//
//   macOS, iOS  tauri::Builder::on_web_content_process_terminate (WebKit gives no reason)
//   Windows     ICoreWebView2::ProcessFailed, with the kind of process, the reason and the exit code. Only a
//               page process that exited is loaded again; WebView2 starts a failed GPU or utility process
//               again by itself, and those are only recorded (`process-failed`).
//   Linux       WebKitGTK's web-process-terminated, with its reason

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{Manager, Webview};

use crate::reports;
use crate::homes::{shell, Home};

const WINDOW: Duration = Duration::from_secs(60);
const RELOADS: usize = 2;

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Step {
  /// Load the page again: the first or the second try.
  Reload(usize),
  GiveUp,
}

/// What to do about a page lost at `now`, given when it was loaded again since a page last drew.
pub fn step(reloads: &[Instant], now: Instant) -> Step {
  let recent = reloads.iter().filter(|at| now.saturating_duration_since(**at) < WINDOW).count();
  if recent >= RELOADS {
    Step::GiveUp
  } else {
    Step::Reload(recent + 1)
  }
}

#[derive(Default)]
struct Losses {
  reloads: Vec<Instant>,
  // When the page that is now being brought back was first lost.
  since: Option<Instant>,
  gave_up: bool,
}

impl Losses {
  fn lost(&mut self, now: Instant) -> Step {
    self.reloads.retain(|at| now.saturating_duration_since(*at) < WINDOW);
    let step = step(&self.reloads, now);
    self.since.get_or_insert(now);
    match step {
      Step::Reload(_) => self.reloads.push(now),
      Step::GiveUp => self.gave_up = true,
    }
    step
  }

  // A page drew. After a loss: how many reloads it took and how long the page was gone.
  fn loaded(&mut self, now: Instant) -> Option<(usize, Duration)> {
    let reloads = std::mem::take(&mut self.reloads).len();
    self.gave_up = false;
    self.since.take().map(|since| (reloads, now.saturating_duration_since(since)))
  }

  // Another page takes its place, and what the one before lost is not counted against it. True when that one was left: no
  // process is there that could end.
  fn anew(&mut self) -> bool {
    self.reloads.clear();
    std::mem::take(&mut self.gave_up)
  }

  // He came back to the app. True when the page was left: it gets a new count.
  fn front(&mut self) -> bool {
    if self.gave_up {
      self.gave_up = false;
      self.reloads.clear();
      return true;
    }
    false
  }
}

#[derive(Default)]
pub struct Page(Mutex<Losses>);

// The web view loads its last address again, fragment and all, though it has no process. Asked before
// that, WebKit's web view has no address to give (it is nil from the moment the process ends, which is
// why the reload comes first: asking first sent every lost page to the app's start). A page that never
// finished a first load has none after it either, and gets the app's own.
fn reload(webview: &Webview) -> tauri::Result<()> {
  webview.reload()?;
  match webview.url() {
    Ok(url) if crate::own_origin(&url) => Ok(()),
    _ => webview.navigate(crate::app_url()),
  }
}

/// The app loads the page anew, one whose script hangs too: it hears neither `eval` nor WebKit's reload, which goes through its own
/// process. So on Linux that process is ended, and the page loaded again (`watch`).
pub fn anew(home: &Home) {
  let Some(window) = home.window() else { return };
  #[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
  let left = home.page.0.lock().ok().is_some_and(|mut losses| losses.anew());
  #[cfg(target_os = "linux")]
  if !left && window.with_webview(|webview| webkit2gtk::WebViewExt::terminate_web_process(&webview.inner())).is_ok() {
    return;
  }
  if let Err(error) = reload(window.as_ref()) {
    eprintln!("[vocorum] the page could not be loaded anew: {error}");
  }
}

/// The page stands for good (hangs.rs): its process ends, and it is loaded again at the address it had (`watch`).
#[cfg(target_os = "linux")]
pub fn take(home: &Home) {
  if let Some(window) = home.window() {
    let _ = window.with_webview(|webview| webkit2gtk::WebViewExt::terminate_web_process(&webview.inner()));
  }
}

/// The page's process is gone (`cause`: fixed words and numbers, see reports.rs): the page is loaded
/// again in place, or left when that was tried twice within the last minute.
pub fn lost(webview: &Webview, cause: String) {
  gone(webview, cause, false);
}

/// `by_app`: the app ended the process itself (`anew`, `take`). None was lost then: it is not counted, and the hub hears of none.
fn gone(webview: &Webview, cause: String, by_app: bool) {
  let Some(home) = shell(webview.app_handle()).of(webview.label()) else { return };
  // The page loads again: a link or a tapped alert waits for it (place.rs).
  home.place.unloaded();
  let gone = home.clone();
  tauri::async_runtime::spawn(async move { gone.hang_up().await });
  // So did a file it was sending: the new page says so itself when it goes on with it.
  #[cfg(desktop)]
  crate::closing::page_gone(&home);
  #[cfg(target_os = "ios")]
  crate::stay::ended(&home);
  let Some(step) = home.page.0.lock().ok().map(|mut losses| (!by_app).then(|| losses.lost(Instant::now()))) else { return };
  let webview = webview.clone();
  // Not from inside the web view's own callback: the reload goes through the event loop.
  tauri::async_runtime::spawn(async move {
    crate::mic::page_gone(&home).await;
    match step {
      None => {
        eprintln!("[vocorum] the app took the page away; loading the page anew");
        if let Err(error) = reload(&webview) {
          eprintln!("[vocorum] the page could not be loaded anew: {error}");
        }
      }
      Some(Step::Reload(n)) => {
        eprintln!("[vocorum] the page's process is gone ({cause}); loading the page again (reload {n})");
        if let Err(error) = reload(&webview) {
          eprintln!("[vocorum] the page could not be loaded again: {error}");
        }
        reports::event(&home, "page-lost", format!("{cause}; reload {n}")).await;
      }
      Some(Step::GiveUp) => {
        eprintln!("[vocorum] the page's process is gone ({cause}) after {RELOADS} reloads within {} s; the page is left until he comes back to the app", WINDOW.as_secs());
        reports::event(&home, "gave-up", format!("{cause}; {RELOADS} reloads in {} s did not draw", WINDOW.as_secs())).await;
      }
    }
  });
}

/// The page says it has drawn (`ui_loaded`): after a loss, the page is back. Noted at once; the hub hears
/// of it later, on its own task, so `ui_loaded` never waits on the network.
pub fn loaded(home: &Home) {
  #[cfg(target_os = "ios")]
  crate::stay::drew(home);
  let Some(back) = home.page.0.lock().ok().map(|mut losses| losses.loaded(Instant::now())) else { return };
  if let Some((reloads, gone)) = back {
    eprintln!("[vocorum] the page is back after {} ms (reload {reloads})", gone.as_millis());
    let home = home.clone();
    tauri::async_runtime::spawn(async move {
      reports::event(&home, "page-recovered", format!("reload {reloads} drew after {} ms", gone.as_millis())).await;
    });
  }
}

/// Its process is gone, and nothing loads it until he comes back (`again`).
pub fn left(home: &Home) -> bool {
  home.page.0.lock().is_ok_and(|losses| losses.gave_up)
}

/// He came back to the app (the window has focus again; on a phone the app is in front again): a page
/// that was left is loaded once more.
pub fn front(home: &Home) {
  #[cfg(target_os = "ios")]
  crate::stay::back(home);
  again(home);
}

/// He sees this page now: one that was left is loaded once more.
pub fn again(home: &Home) {
  if !home.page.0.lock().ok().is_some_and(|mut losses| losses.front()) {
    return;
  }
  if let Some(window) = home.window() {
    lost(window.as_ref(), "back at the app after the page was left".into());
  }
}

/// WebView2's account of a failed process, in the words the hub keeps ("render exited code 5 crashed"),
/// and whether the page is gone and must be loaded again. The numbers are WebView2's
/// COREWEBVIEW2_PROCESS_FAILED_KIND and COREWEBVIEW2_PROCESS_FAILED_REASON (`watch` checks them).
#[cfg(any(windows, test))]
fn failure(kind: i32, reason: Option<i32>, code: Option<i32>) -> (bool, String) {
  let what = match kind {
    0 => "browser exited".to_string(),
    1 => "render exited".to_string(),
    2 => "render unresponsive".to_string(),
    3 => "frame render exited".to_string(),
    4 => "utility exited".to_string(),
    5 => "sandbox helper exited".to_string(),
    6 => "gpu exited".to_string(),
    7 => "plugin exited".to_string(),
    8 => "plugin broker exited".to_string(),
    9 => "unknown process exited".to_string(),
    other => format!("process failed kind {other}"),
  };
  let why = reason.map(|reason| match reason {
    0 => "unexpected".to_string(),
    1 => "unresponsive".to_string(),
    2 => "terminated".to_string(),
    3 => "crashed".to_string(),
    4 => "launch failed".to_string(),
    5 => "out of memory".to_string(),
    6 => "profile deleted".to_string(),
    other => format!("reason {other}"),
  });
  let mut text = what;
  if let Some(code) = code {
    text.push_str(&format!(" code {code}"));
  }
  if let Some(why) = why {
    text.push_str(&format!(" {why}"));
  }
  // Only the main page's process, and only when it has exited: an unresponsive page may still answer,
  // and reloading it would take what he was doing.
  (kind == 1, text)
}

/// Hears of every process of this window's web view that fails.
#[cfg(windows)]
pub fn watch(window: &tauri::WebviewWindow) {
  use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE, COREWEBVIEW2_PROCESS_FAILED_REASON, COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED, COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY,
  };
  use webview2_com::ProcessFailedEventHandler;
  use windows::core::Interface;
  // `failure` reads WebView2's numbers.
  const _: () = assert!(
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED.0 == 1
      && COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE.0 == 2
      && COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED.0 == 6
      && COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED.0 == 3
      && COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY.0 == 5
  );
  let app = window.app_handle().clone();
  let label = window.label().to_string();
  let _ = window.with_webview(move |webview| unsafe {
    let Ok(core) = webview.controller().CoreWebView2() else { return };
    let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
      let Some(args) = args else { return Ok(()) };
      let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
      args.ProcessFailedKind(&mut kind)?;
      // An older WebView2 has no reason and no exit code to give.
      let (mut reason, mut code) = (None, None);
      if let Ok(more) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
        let mut value = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
        if more.Reason(&mut value).is_ok() {
          reason = Some(value.0);
        }
        let mut value = 0i32;
        if more.ExitCode(&mut value).is_ok() {
          code = Some(value);
        }
      }
      let (gone, text) = failure(kind.0, reason, code);
      match app.get_webview_window(&label) {
        Some(window) if gone => lost(window.as_ref(), text),
        _ if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
          if let Some(home) = shell(&app).of(&label) {
            crate::hangs::unresponsive(&home);
          }
        }
        _ => {
          eprintln!("[vocorum] a process of the web view failed: {text}");
          if let Some(home) = shell(&app).of(&label) {
            tauri::async_runtime::spawn(async move { reports::event(&home, "process-failed", text).await });
          }
        }
      }
      Ok(())
    }));
    let mut token = 0i64;
    if let Err(error) = core.add_ProcessFailed(&handler, &mut token) {
      eprintln!("[vocorum] the web view's process failures are not heard: {error}");
    }
  });
}

#[cfg(target_os = "linux")]
pub fn watch(window: &tauri::WebviewWindow) {
  use webkit2gtk::{WebProcessTerminationReason, WebViewExt};
  let of = window.clone();
  let _ = window.with_webview(move |webview| {
    webview.inner().connect_web_process_terminated(move |_, reason| {
      let why = match reason {
        WebProcessTerminationReason::Crashed => "crashed",
        WebProcessTerminationReason::ExceededMemoryLimit => "out of memory",
        _ => "terminated",
      };
      gone(of.as_ref(), format!("content process ended {why}"), reason == WebProcessTerminationReason::TerminatedByApi);
    });
  });
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn two_reloads_within_a_minute_then_the_page_is_left() {
    let t0 = Instant::now();
    let at = |secs: u64| t0 + Duration::from_secs(secs);
    assert_eq!(step(&[], at(0)), Step::Reload(1));
    assert_eq!(step(&[at(0)], at(1)), Step::Reload(2));
    assert_eq!(step(&[at(0), at(1)], at(2)), Step::GiveUp);
    assert_eq!(step(&[at(0), at(1)], at(59)), Step::GiveUp);
    // A minute after the first reload it no longer counts; after the second neither does.
    assert_eq!(step(&[at(0), at(1)], at(60)), Step::Reload(2));
    assert_eq!(step(&[at(0), at(1)], at(61)), Step::Reload(1));
    // Reloads spread over more than a minute each never add up.
    assert_eq!(step(&[at(0), at(70), at(140)], at(210)), Step::Reload(1));
  }

  #[test]
  fn a_page_that_takes_its_process_down_as_it_loads_is_not_loaded_for_ever() {
    let t0 = Instant::now();
    let mut losses = Losses::default();
    // It dies every 300 ms and never draws.
    let steps: Vec<Step> = (0..10).map(|n| losses.lost(t0 + Duration::from_millis(300 * n))).collect();
    assert_eq!(steps[..3], [Step::Reload(1), Step::Reload(2), Step::GiveUp]);
    // Nothing loads it after that (and once left, its process cannot end again).
    assert!(steps[3..].iter().all(|s| *s == Step::GiveUp));
    assert!(losses.gave_up);
  }

  #[test]
  fn a_page_that_drew_starts_the_count_over() {
    let t0 = Instant::now();
    let at = |ms: u64| t0 + Duration::from_millis(ms);
    let mut losses = Losses::default();
    // No loss: a page that draws is nothing to report.
    assert_eq!(losses.loaded(at(0)), None);
    // Lost, loaded again, drew: back after one reload and 900 ms.
    assert_eq!(losses.lost(at(1_000)), Step::Reload(1));
    assert_eq!(losses.loaded(at(1_900)), Some((1, Duration::from_millis(900))));
    assert_eq!(losses.loaded(at(2_000)), None);
    // Each later loss within the minute is a first one again, as long as the page draws between.
    for n in 0..5 {
      assert_eq!(losses.lost(at(3_000 + n * 2_000)), Step::Reload(1));
      assert!(losses.loaded(at(3_500 + n * 2_000)).is_some());
    }
    // Lost twice before it drew: the time is from the first loss.
    assert_eq!(losses.lost(at(20_000)), Step::Reload(1));
    assert_eq!(losses.lost(at(20_400)), Step::Reload(2));
    assert_eq!(losses.loaded(at(21_000)), Some((2, Duration::from_millis(1_000))));
  }

  #[test]
  fn another_page_does_not_pay_for_what_the_one_before_lost() {
    let t0 = Instant::now();
    let at = |ms: u64| t0 + Duration::from_millis(ms);
    // Lost twice in its trial, and then it stands without drawing: the app ends its process to load the page before, which has
    // both its tries.
    let mut losses = Losses::default();
    losses.lost(at(0));
    losses.lost(at(100));
    assert!(!losses.anew());
    assert_eq!((losses.lost(at(20_000)), losses.lost(at(20_100))), (Step::Reload(1), Step::Reload(2)));
    assert_eq!(losses.loaded(at(21_000)), Some((2, Duration::from_millis(21_000))));
    // Lost once more and left: the page before is loaded at once, and the next loss is its own first one.
    for n in 0..3 {
      losses.lost(at(30_000 + n));
    }
    assert!(losses.anew());
    assert!(!losses.gave_up);
    assert_eq!(losses.lost(at(50_000)), Step::Reload(1));
  }

  #[test]
  fn a_page_that_was_left_gets_one_more_try_when_he_comes_back() {
    let t0 = Instant::now();
    let at = |ms: u64| t0 + Duration::from_millis(ms);
    let mut losses = Losses::default();
    // Coming back to a page that is there does nothing.
    assert!(!losses.front());
    assert_eq!(losses.lost(at(0)), Step::Reload(1));
    assert!(!losses.front());
    assert_eq!(losses.lost(at(100)), Step::Reload(2));
    assert_eq!(losses.lost(at(200)), Step::GiveUp);
    // He comes back five seconds later: a new count, once.
    assert!(losses.front());
    assert!(!losses.front());
    assert_eq!(losses.lost(at(5_000)), Step::Reload(1));
    assert_eq!(losses.lost(at(5_100)), Step::Reload(2));
    assert_eq!(losses.lost(at(5_200)), Step::GiveUp);
    // And the page that then draws is reported from the first loss.
    assert!(losses.front());
    assert_eq!(losses.lost(at(9_000)), Step::Reload(1));
    assert_eq!(losses.loaded(at(9_500)), Some((1, Duration::from_millis(9_500))));
  }

  #[test]
  fn webview2_s_failures_in_the_hub_s_words() {
    // The page's own process exited: the only one loaded again.
    assert_eq!(failure(1, Some(3), Some(-1073741819)), (true, "render exited code -1073741819 crashed".into()));
    assert_eq!(failure(1, Some(5), Some(-536870904)), (true, "render exited code -536870904 out of memory".into()));
    // An older WebView2 gives the kind alone.
    assert_eq!(failure(1, None, None), (true, "render exited".into()));
    // WebView2 starts these again by itself, or reloading would not help: recorded only.
    assert_eq!(failure(6, Some(3), Some(5)), (false, "gpu exited code 5 crashed".into()));
    assert_eq!(failure(2, Some(1), Some(0)), (false, "render unresponsive code 0 unresponsive".into()));
    assert_eq!(failure(0, Some(0), Some(1)), (false, "browser exited code 1 unexpected".into()));
    assert_eq!(failure(3, Some(2), Some(9)), (false, "frame render exited code 9 terminated".into()));
    assert_eq!(failure(4, None, None).1, "utility exited");
    assert_eq!(failure(42, Some(77), None), (false, "process failed kind 42 reason 77".into()));
    // Whatever WebView2 says, the hub keeps the text whole.
    for kind in -1..12 {
      for reason in -1..9 {
        let text = failure(kind, Some(reason), Some(i32::MIN)).1;
        assert!(text.len() <= 200 && text.chars().all(|c| c.is_ascii_alphanumeric() || " .,:;()-".contains(c)), "{text}");
      }
    }
  }
}
