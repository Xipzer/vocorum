//! On X11 a window's page is asked for at once, and the window is never left undrawn (crates/wry, `first_draw`). With a real
//! window, so it runs by hand:
//!   cargo test --locked --lib first_draw -- --ignored --nocapture

use std::cell::Cell;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use gtk::glib::{self, ControlFlow, Propagation};
use gtk::prelude::*;
use webkit2gtk::{LoadEvent, WebViewExt};
use wry::{WebViewBuilder, WebViewBuilderExtUnix, WebViewExtUnix};

#[derive(Clone, Copy, PartialEq, Debug)]
enum Page {
  Comes,
  ComesLate,
  NeverComes,
  Fails,
  Dies,
  None,
}

/// All in milliseconds from when the view was made.
#[derive(Default, Debug, Clone)]
struct Seen {
  /// The page was asked for.
  asked: Option<u128>,
  loaded: Option<u128>,
  /// The desktop let the window draw for the first time: before that it is not on the screen. Wayland's took up to 1.4 s.
  shown: Option<u128>,
  /// WebKit itself drew into the window.
  drawn: Option<u128>,
  /// The longest the program stood still before its page was asked for, and after that.
  still: u128,
  later: u128,
}

fn seen(page: Page) -> Seen {
  let window = gtk::Window::new(gtk::WindowType::Toplevel);
  let room = gtk::Box::new(gtk::Orientation::Vertical, 0);
  window.set_default_size(700, 500);
  window.set_focus_on_map(false);
  window.add(&room);
  // As the app's window is: there before its page.
  window.show_all();

  let (start, seen) = (Instant::now(), Arc::new(Mutex::new(Seen::default())));
  let kept = Arc::new(Mutex::new(Vec::new()));
  let builder = WebViewBuilder::new().with_background_color((18, 18, 20, 255)).with_asynchronous_custom_protocol("first".into(), {
    let (seen, kept) = (seen.clone(), kept.clone());
    move |_, _, answer| {
      seen.lock().unwrap().asked.get_or_insert(start.elapsed().as_millis());
      let say = move || answer.respond(wry::http::Response::builder().header("content-type", "text/html").body(&b"<!doctype html><body style='background:#121214;color:#fff'>Here"[..]).unwrap());
      match page {
        Page::NeverComes => kept.lock().unwrap().push(Box::new(say) as Box<dyn FnOnce() + Send>),
        Page::ComesLate => drop(glib::timeout_add_local_once(Duration::from_millis(1600), say)),
        _ => say(),
      }
    }
  });
  let builder = match page {
    Page::None => builder,
    Page::Fails => builder.with_url("http://127.0.0.1:9/"),
    _ => builder.with_url("first://page/"),
  };
  let made = builder.build_gtk(&room).unwrap();
  let view = made.webview();
  window.connect_draw({
    let seen = seen.clone();
    move |_, _| {
      seen.lock().unwrap().shown.get_or_insert(start.elapsed().as_millis());
      Propagation::Proceed
    }
  });
  view.connect_draw({
    let seen = seen.clone();
    move |_, _| {
      seen.lock().unwrap().drawn.get_or_insert(start.elapsed().as_millis());
      Propagation::Proceed
    }
  });
  view.connect_load_changed({
    let seen = seen.clone();
    move |_, event| {
      if event == LoadEvent::Finished {
        seen.lock().unwrap().loaded.get_or_insert(start.elapsed().as_millis());
      }
    }
  });
  if page == Page::Dies {
    let view = view.clone();
    glib::timeout_add_local_once(Duration::from_millis(100), move || view.terminate_web_process());
  }
  let last = Cell::new(Instant::now());
  glib::timeout_add_local(Duration::from_millis(5), {
    let seen = seen.clone();
    move || {
      let still = last.replace(Instant::now()).elapsed().as_millis();
      let mut seen = seen.lock().unwrap();
      if seen.asked.is_none() {
        seen.still = seen.still.max(still);
      } else {
        seen.later = seen.later.max(still);
      }
      if start.elapsed() < Duration::from_millis(3000) {
        return ControlFlow::Continue;
      }
      gtk::main_quit();
      ControlFlow::Break
    }
  });
  gtk::main();
  drop(made);
  unsafe { window.destroy() };
  let seen = seen.lock().unwrap().clone();
  println!("{page:?}: {seen:?}");
  seen
}

/// WebKit holds on to the thread it was first used on, and now and then that one hung as it ended with the test: here it
/// stays, as the app's own does.
fn on_webkits_thread(work: impl FnOnce() + Send + 'static) {
  let (tell, over) = std::sync::mpsc::channel();
  std::thread::spawn(move || {
    gtk::init().unwrap();
    let _ = tell.send(std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)));
    loop {
      std::thread::park();
    }
  });
  if let Err(why) = over.recv().unwrap() {
    std::panic::resume_unwind(why);
  }
}

#[test]
#[ignore = "needs a display"]
fn a_windows_page_is_asked_for_at_once_and_the_window_is_always_drawn() {
  on_webkits_thread(windows);
}

fn windows() {
  assert!(gtk::gdk::Display::default().unwrap().backend().is_x11(), "only X11 has it: GDK_BACKEND=x11");
  // The first of a program waits for much else.
  seen(Page::Comes);
  // Whatever becomes of the page, WebKit draws a second after it was made at the latest.
  for page in [Page::Comes, Page::Comes, Page::Comes, Page::ComesLate, Page::NeverComes, Page::None, Page::Fails, Page::Dies] {
    let here = seen(page);
    // Its 500 ms to the end: the two waited for each other. Less is a busy computer.
    assert!(here.still < 480 && here.later < 480, "WebKit held the program for half a second: {page:?}: {here:?}");
    let (drawn, shown) = (here.drawn.unwrap(), here.shown.unwrap());
    let due = here.loaded.unwrap_or(1000).min(1000);
    assert!(drawn < due.max(shown) + 200, "WebKit's drawing came late: {page:?}: {here:?}");
    assert!(page == Page::Dies || drawn + 20 >= due, "WebKit drew before its page was there: {page:?}: {here:?}");
  }
}
