//! A page that answers nothing any more while he uses it. He presses or types, and a little later the app asks the page for a
//! sign of life. From `COUNTS` seconds without one the hub hears of it (`stood-still`, reports.rs): how long, at what kind of
//! place, and on Linux what the page's process does. Nothing is shown to him.
//!
//! Only on Linux is there a page known to stand for good: a film's own pause can stop WebKit's page for ever, each of two threads
//! waiting for the other. That page is loaded anew after `GONE` seconds, at the same address and at most `TIMES` within `SPAN`.
//! A page that only has long to do is never taken away, so all of this has to be true through all that time:
//!   its main thread had no processor time at all, and waits, but not for something to do (that one would answer)
//!   a film or sound is open in it; no thread of it or of WebKit's network process waits for the disk
//!   no dialog of a page (`alert`, print) waits for him, he sees the window, the app itself goes on, no call runs

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::homes::{shell, Home};
use crate::reports;

/// After a press the page has this long before it is asked at all: one question for all he does meanwhile.
const SOON: u32 = 3;
/// It is asked again this often, in seconds: a page that came in the place of the one asked answers too.
const AGAIN: u32 = 5;
const COUNTS: u32 = 15;
const BEAT: Duration = Duration::from_secs(1);
/// A second that took longer: the device slept, or had no time for anybody.
const LATE: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct Hangs {
  looks: AtomicBool,
  /// A dialog of the page has waited for him since it last answered. One that is still open as he leaves the window is there when
  /// he comes back.
  dialog: AtomicBool,
}

/// He pressed or typed in this page.
#[cfg_attr(any(target_os = "android", windows), allow(dead_code))]
pub fn pressed(home: &Home) {
  begins(home, 0);
}

/// WebView2 says that this page has not taken what he did. It says so 15 seconds after that, and again and again.
#[cfg(windows)]
pub fn unresponsive(home: &Home) {
  begins(home, 15);
}

/// `stood`: for how many seconds it has answered nothing by now.
fn begins(home: &Home, stood: u32) {
  if home.hangs.looks.swap(true, Ordering::SeqCst) {
    return;
  }
  let home = home.clone();
  tauri::async_runtime::spawn(async move {
    looks(&home, stood).await;
    home.hangs.looks.store(false, Ordering::SeqCst);
  });
}

type Answered = Arc<Mutex<HashSet<String>>>;

/// On the app's main thread: whether he sees the page, and at what kind of place it is. None where that thread does not come to it.
async fn turn(home: &Home, ask: bool, answered: &Answered) -> Option<(bool, String)> {
  let (tell, told) = tokio::sync::oneshot::channel();
  let (home, answered) = (home.clone(), answered.clone());
  let app = home.app.clone();
  let _ = app.run_on_main_thread(move || {
    let window = home.window().filter(|_| home.on_screen() && !crate::page::left(&home));
    if ask {
      // What another page answered before says nothing of it now: it can have stopped since.
      answered.lock().unwrap_or_else(|e| e.into_inner()).retain(|label| *label == home.label);
    }
    // On Linux the other hubs' pages too: a process that is not quiet has to be one of theirs (`Still`).
    for page in shell(&home.app).all().into_iter().filter(|page| ask && window.is_some() && (cfg!(target_os = "linux") || page.label == home.label)) {
      let (answered, of) = (answered.clone(), page.clone());
      let heard = move |said: String| {
        if said == "1" {
          // Here, where a dialog is heard too: one that opens right after this answer waits for him.
          of.hangs.dialog.store(false, Ordering::SeqCst);
          answered.lock().unwrap_or_else(|e| e.into_inner()).insert(of.label.clone());
        }
      };
      let _ = page.window().map(|window| window.eval_with_callback("1", heard));
    }
    let _ = tell.send((window.is_some(), window.and_then(|window| window.url().ok()).map(|url| place(&url)).unwrap_or_default()));
  });
  tokio::time::timeout(BEAT, told).await.ok()?.ok()
}

/// The kind of place an address names, never which chat: "c", "x usage", "start" where it names none.
fn place(url: &tauri::Url) -> String {
  let word = |part: &&str| !part.is_empty() && part.len() < 20 && part.bytes().all(|b| b.is_ascii_lowercase() || b == b'-');
  let words: Vec<_> = url.fragment().unwrap_or_default().trim_start_matches('/').split('/').take(2).take_while(word).collect();
  if words.is_empty() { "start".into() } else { words.join(" ") }
}

async fn looks(home: &Home, stood: u32) {
  tokio::time::sleep(BEAT * SOON).await;
  let answered = Answered::default();
  let (mut stood, mut beats, mut told) = (stood + SOON, 0, None);
  #[cfg(target_os = "linux")]
  let mut still = linux::Still::default();
  loop {
    let since = Instant::now();
    let turned = turn(home, beats % AGAIN == 0, &answered).await;
    beats += 1;
    tokio::time::sleep(BEAT).await;
    let answers = answered.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let seen = !matches!(turned, Some((false, _)));
    if answers.contains(&home.label) || !seen {
      if let Some((told, stood)) = told {
        let how = if seen { "answered" } else { "left" };
        reports::event(home, "stood-still", format!("{how} after {} s", Instant::now().duration_since(told).as_secs() + u64::from(stood))).await;
      }
      return;
    }
    let Some((_, place)) = turned.filter(|_| since.elapsed() < LATE && !home.hangs.dialog.load(Ordering::SeqCst)) else {
      stood = 0;
      #[cfg(target_os = "linux")]
      still.over();
      continue;
    };
    stood += 1;
    #[cfg(target_os = "linux")]
    {
      still = tokio::task::spawn_blocking(move || { still.look(); still }).await.unwrap_or_default();
    }
    #[cfg(target_os = "linux")]
    let does = still.does();
    #[cfg(not(target_os = "linux"))]
    let does = "";
    if stood >= COUNTS && told.is_none() {
      told = Some((Instant::now(), stood));
      reports::event(home, "stood-still", format!("no answer for {stood} s after a press; at {place}{does}")).await;
    }
    #[cfg(target_os = "linux")]
    if still.for_good(answers.len()) && !shell(&home.app).all().iter().any(|home| home.voice.busy()) && linux::may() {
      reports::event(home, "stood-still", format!("loaded anew after {stood} s; at {place}{does}")).await;
      crate::page::take(home);
      return;
    }
  }
}

/// Hears of what he does in this window, and of a page's dialogs.
#[cfg(target_os = "linux")]
pub fn watch(window: &tauri::WebviewWindow) {
  use gtk::glib::Propagation::Proceed;
  use gtk::prelude::WidgetExt;
  use tauri::Manager;
  use webkit2gtk::WebViewExt;
  let Some(home) = shell(window.app_handle()).of(window.label()) else { return };
  let _ = window.with_webview(move |webview| {
    let view = webview.inner();
    let on = |home: &Home| { let home = home.clone(); move || pressed(&home) };
    let (press, key, touch) = (on(&home), on(&home), on(&home));
    view.connect_button_press_event(move |_, _| { press(); Proceed });
    view.connect_key_press_event(move |_, _| { key(); Proceed });
    view.connect_touch_event(move |_, _| { touch(); Proceed });
    // WebKit's own dialog comes all the same.
    let asks = home.clone();
    view.connect_script_dialog(move |_, _| { asks.hangs.dialog.store(true, Ordering::SeqCst); false });
    view.connect_print(move |_, _| { home.hangs.dialog.store(true, Ordering::SeqCst); false });
  });
}

/// The system tells the app of each press and key in its own windows, before they have them.
#[cfg(target_os = "macos")]
pub fn watch(app: &tauri::AppHandle) {
  use objc2::runtime::AnyObject;
  // NSEventMask: left and right button down, key down.
  const MASK: u64 = 1 << 1 | 1 << 3 | 1 << 10;
  let app = app.clone();
  let heard = block2::RcBlock::new(move |event: *mut AnyObject| {
    pressed(&shell(&app).front());
    event
  });
  let _: *mut AnyObject = unsafe { objc2::msg_send![objc2::class!(NSEvent), addLocalMonitorForEventsMatchingMask: MASK, handler: &*heard] };
}

#[cfg(target_os = "ios")]
pub fn watch(app: &tauri::AppHandle) {
  let app = app.clone();
  vocorum_photos::touch::watch(move || pressed(&shell(&app).front()));
}

#[cfg(target_os = "linux")]
mod linux {
  use super::*;
  use std::collections::HashMap;
  use std::fs;

  const GONE: u32 = 30;
  const TIMES: usize = 2;
  const SPAN: Duration = Duration::from_secs(600);

  /// A page's process at one moment.
  #[derive(Clone, Default, PartialEq, Debug)]
  pub(super) struct Now {
    /// What its main thread has had of the processor since it began, in nanoseconds.
    pub ran: u64,
    pub state: u8,
    pub waits: String,
    /// A film or sound is open in it.
    pub film: bool,
    /// A thread waits for the disk.
    pub disk: bool,
  }

  impl Now {
    /// Without its main thread doing anything since `was`, or being about to.
    fn stands(&self, was: &Now) -> bool {
      // Linux says "0", or nothing, where it does not tell what a process waits for.
      let told = !matches!(self.waits.trim(), "" | "0");
      self.ran == was.ran && self.state == b'S' && told && !self.waits.contains("poll") && self.film && !self.disk
    }
  }

  /// The pages' processes, from one second to the next.
  #[derive(Default)]
  pub(super) struct Still(HashMap<i32, (Now, u32)>);

  impl Still {
    pub fn look(&mut self) {
      let (pages, disk) = processes();
      self.add(pages.into_iter().map(|(pid, mut now)| { now.disk |= disk; (pid, now) }).collect());
    }

    pub(super) fn add(&mut self, now: Vec<(i32, Now)>) {
      let mut was = std::mem::take(&mut self.0);
      self.0 = now.into_iter().map(|(pid, now)| {
        let quiet = was.remove(&pid).filter(|(was, _)| now.stands(was)).map_or(0, |(_, quiet)| quiet + 1);
        (pid, (now, quiet))
      }).collect();
    }

    pub fn over(&mut self) {
      self.0.clear();
    }

    /// The page that answers nothing stands for good. WebKit does not say which process is whose. So: one has stood still all the
    /// while, and there are no more others than pages that `answered`.
    pub fn for_good(&self, answered: usize) -> bool {
      let still = self.0.values().filter(|(_, quiet)| *quiet >= GONE).count();
      still > 0 && self.0.len() - still <= answered
    }

    /// For the hub: what the page does that has done least.
    pub fn does(&self) -> String {
      self.0.values().max_by_key(|(_, quiet)| *quiet).map_or_else(String::new, |(now, quiet)| {
        let film = if now.film { ", film" } else { "" };
        format!("; still for {quiet} s, {} {}{film}", now.state as char, now.waits.replace('_', " "))
      })
    }
  }

  static ANEW: Mutex<Vec<Instant>> = Mutex::new(Vec::new());

  pub fn may() -> bool {
    once_more(&mut ANEW.lock().unwrap_or_else(|e| e.into_inner()), Instant::now())
  }

  pub(super) fn once_more(anew: &mut Vec<Instant>, now: Instant) -> bool {
    anew.retain(|at| now.saturating_duration_since(*at) < SPAN);
    let may = anew.len() < TIMES;
    if may {
      anew.push(now);
    }
    may
  }

  /// The words after a process' name in its `stat`: its state, its parent.
  pub(super) fn stat(text: &str) -> Option<(u8, i32)> {
    let mut words = text.rsplit_once(')')?.1.split_ascii_whitespace();
    Some((*words.next()?.as_bytes().first()?, words.next()?.parse().ok()?))
  }

  pub(super) fn plays(thread: &str) -> bool {
    ["vqueue", "aqueue", "multiqueue", "webkitwebsrc"].iter().any(|name| thread.starts_with(name))
  }

  fn read(path: String) -> String {
    fs::read_to_string(path).unwrap_or_default()
  }

  fn numbers(folder: &str) -> Vec<i32> {
    fs::read_dir(folder).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().to_str()?.parse().ok()).collect()
  }

  fn at_disk(pid: i32) -> bool {
    numbers(&format!("/proc/{pid}/task")).into_iter().any(|thread| stat(&read(format!("/proc/{pid}/task/{thread}/stat"))).is_some_and(|(state, _)| state == b'D'))
  }

  /// The processes of this app's pages, and whether WebKit's network process waits for the disk. One that cannot be read is left out,
  /// and then nothing is taken away.
  fn processes() -> (Vec<(i32, Now)>, bool) {
    let parents: HashMap<i32, i32> = numbers("/proc").into_iter().filter_map(|pid| Some((pid, stat(&read(format!("/proc/{pid}/stat")))?.1))).collect();
    let me = std::process::id() as i32;
    let ours = |pid: i32| std::iter::successors(Some(pid), |pid| parents.get(pid).copied()).take(9).any(|pid| pid == me);
    let (mut pages, mut disk) = (Vec::new(), false);
    for pid in parents.keys().copied().filter(|pid| *pid != me && ours(*pid)) {
      let name = read(format!("/proc/{pid}/comm"));
      if name.starts_with("WebKitNetwork") {
        disk |= at_disk(pid);
      }
      if !name.starts_with("WebKitWebProc") {
        continue;
      }
      let main = format!("/proc/{pid}/task/{pid}");
      let ran = read(format!("{main}/schedstat")).split(' ').next().and_then(|ran| ran.parse().ok());
      let state = stat(&read(format!("{main}/stat"))).map(|(state, _)| state);
      let film = numbers(&format!("/proc/{pid}/task")).into_iter().any(|thread| plays(&read(format!("/proc/{pid}/task/{thread}/comm"))));
      if let (Some(ran), Some(state)) = (ran, state) {
        pages.push((pid, Now { ran, state, waits: read(format!("{main}/wchan")), film, disk: at_disk(pid) }));
      }
    }
    (pages, disk)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_place_says_no_chat() {
    let at = |url: &str| place(&url.parse().unwrap());
    assert_eq!(at("hub://localhost/#/c/1234567890"), "c");
    assert_eq!(at("hub://localhost/#/x/usage"), "x usage");
    assert_eq!(at("hub://localhost/#/x/Some-name/2"), "x");
    assert_eq!(at("hub://localhost/"), "start");
  }

  #[cfg(target_os = "linux")]
  mod linux {
    use super::super::linux::*;
    use std::time::{Duration, Instant};

    fn stopped() -> Now {
      Now { ran: 7, state: b'S', waits: "futex_do_wait".into(), film: true, disk: false }
    }

    fn after(seconds: u32, pages: impl Fn(u32) -> Vec<Now>) -> Still {
      let mut still = Still::default();
      for second in 0..seconds {
        still.add(pages(second).into_iter().enumerate().map(|(pid, now)| (pid as i32, now)).collect());
      }
      still
    }

    #[test]
    fn only_a_page_that_stood_all_the_while_is_gone_for_good() {
      assert!(after(31, |_| vec![stopped()]).for_good(0));
      assert!(!after(30, |_| vec![stopped()]).for_good(0));
      assert!(!Still::default().for_good(0));
      let once = |other: Now| after(31, move |second| vec![if second == 15 { other.clone() } else { stopped() }]).for_good(0);
      // It works, if only for a moment.
      assert!(!after(31, |second| vec![Now { ran: 7 + u64::from(second / 20), ..stopped() }]).for_good(0));
      assert!(!once(Now { state: b'R', ..stopped() }));
      // It waits for the disk, or a thread beside it does.
      assert!(!once(Now { state: b'D', ..stopped() }));
      assert!(!once(Now { disk: true, ..stopped() }));
      // Somebody holds it in a debugger.
      assert!(!once(Now { state: b't', ..stopped() }));
      // It has nothing to do, or waits for an answer with no film in it.
      assert!(!once(Now { waits: "poll_schedule_timeout.constprop.0".into(), ..stopped() }));
      assert!(!once(Now { film: false, ..stopped() }));
      // What it waits for is not told.
      assert!(!once(Now { waits: "0".into(), ..stopped() }));
      assert!(!once(Now { waits: String::new(), ..stopped() }));
    }

    #[test]
    fn of_several_pages_the_others_have_answered() {
      let two = |second| vec![stopped(), Now { ran: u64::from(second), ..stopped() }];
      assert!(after(31, two).for_good(1));
      // Which of them works is not known then: it may be the one that does not answer.
      assert!(!after(31, two).for_good(0));
    }

    #[test]
    fn at_most_twice_in_ten_minutes() {
      let (began, mut anew) = (Instant::now(), Vec::new());
      let mut may = |seconds| once_more(&mut anew, began + Duration::from_secs(seconds));
      assert_eq!([may(0), may(100), may(200), may(599)], [true, true, false, false]);
      assert_eq!([may(600), may(650), may(700)], [true, false, true]);
    }

    #[test]
    fn a_process_is_read_as_linux_writes_it() {
      assert_eq!(stat("12 (a ) b) S 34 5 6"), Some((b'S', 34)));
      assert_eq!(stat(""), None);
      assert!(plays("vqueue:src\n") && plays("multiqueue135:s\n") && !plays("WebKitWebProces\n"));
    }
  }
}
