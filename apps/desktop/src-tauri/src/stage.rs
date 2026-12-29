//! One window, and in it the page of one hub (two-hubs-contract.md, rule 11). Every hub's page is made as an ordinary
//! window of its own, which nobody sees; its web view is then put into the app's one window (`MAIN`) and taken out again.
//! So a page is all that a page is with one hub, and with one hub nothing here is ever called.
//!
//! A web view that is only hidden believes it is seen and draws at full speed; taken out it knows, and rests. `under`
//! are the pages that go on as if seen, behind the one in front (a call, a recording, an upload). On iPhone and iPad
//! each page keeps its own window there, since the system lays out the keyboard and the safe area by it.

use tauri::{AppHandle, WebviewWindow};

/// `front` in front, `under` behind it, `out` taken out. On the main thread, whoever asks.
pub fn arrange(app: &AppHandle, main: WebviewWindow, front: WebviewWindow, under: Vec<WebviewWindow>, out: Vec<WebviewWindow>) {
  let _ = app.run_on_main_thread(move || {
    #[cfg(any(target_os = "macos", target_os = "ios", windows))]
    unsafe {
      os::arrange(&main, &front, &under, &out);
    }
    #[cfg(target_os = "linux")]
    os::arrange(&main, &front, &under, &out);
  });
}

/// Before a page's own window goes: its web view leaves the app's window.
pub fn forget(window: &WebviewWindow) {
  let window = window.clone();
  let _ = window.clone().run_on_main_thread(move || {
    #[cfg(any(target_os = "macos", windows))]
    unsafe {
      os::out(&window);
    }
    #[cfg(target_os = "ios")]
    unsafe {
      os::gone(&window);
    }
    #[cfg(target_os = "linux")]
    os::out(&window);
    #[cfg(target_os = "macos")]
    os::drop_known(window.label());
    let _ = window.destroy();
  });
}

/// The app's window closes: his own hub's page, which it was made with, stands in it again, alone.
#[cfg(desktop)]
pub fn closes(app: &AppHandle, main: WebviewWindow) {
  arrange(app, main.clone(), main.clone(), Vec::new(), Vec::new());
  #[cfg(target_os = "macos")]
  let _ = app.run_on_main_thread(move || os::drop_known(main.label()));
}

/// The web view of `window`, as `take` reads it. Only on the main thread, where Tauri answers at once.
fn view<T: 'static + Send>(window: &WebviewWindow, take: impl FnOnce(tauri::webview::PlatformWebview) -> Option<T> + Send + 'static) -> Option<T> {
  let (tell, told) = std::sync::mpsc::channel();
  window.with_webview(move |webview| drop(tell.send(take(webview)))).ok()?;
  told.try_recv().ok().flatten()
}

#[cfg(target_os = "macos")]
mod os {
  use super::*;
  use objc2::encode::{Encode, Encoding};
  use objc2::msg_send;
  use objc2::rc::Retained;
  use objc2::runtime::AnyObject;
  use objc2_foundation::NSRect;
  use std::cell::RefCell;
  use std::collections::HashMap;

  type Id = *mut AnyObject;

  thread_local! {
    // By label. Tauri's own way to a web view ends the app when that view stands in no window: each is asked for once,
    // while it does. `forget` and `closes` take it from here again.
    static WEB: RefCell<HashMap<String, Retained<AnyObject>>> = Default::default();
  }

  fn web(window: &WebviewWindow) -> Option<Id> {
    let known = WEB.with_borrow(|all| all.get(window.label()).map(|web| Retained::as_ptr(web).cast_mut()));
    known.or_else(|| {
      let web = view(window, |w| Some(w.inner() as usize))? as Id;
      let kept = unsafe { Retained::retain(web) }?;
      WEB.with_borrow_mut(|all| all.insert(window.label().to_string(), kept));
      Some(web)
    })
  }

  pub fn drop_known(label: &str) {
    WEB.with_borrow_mut(|all| all.remove(label));
  }

  // WKInactiveSchedulingPolicy: a page out of its window is almost stopped by WebKit, and its hub's stream with it.
  const SUSPEND: isize = 0;
  const NONE: isize = 2;

  unsafe fn rests(web: Id, on: bool) {
    let settings: Id = msg_send![web, configuration];
    let settings: Id = msg_send![settings, preferences];
    let _: () = msg_send![settings, setInactiveSchedulingPolicy: if on { NONE } else { SUSPEND }];
  }

  pub unsafe fn arrange(main: &WebviewWindow, front: &WebviewWindow, under: &[WebviewWindow], out: &[WebviewWindow]) {
    let Ok(frame) = main.ns_window() else { return };
    let frame: Id = frame.cast();
    let stage: Id = msg_send![frame, contentView];
    let bounds: NSRect = msg_send![stage, bounds];
    for window in under.iter().chain([front]) {
      let Some(web) = web(window) else { continue };
      rests(web, false);
      let _: () = msg_send![web, setFrame: bounds];
      // The lock may have hidden it as it covered the window (lock.rs), before another page came in front.
      let _: () = msg_send![web, setHidden: false];
      // Width and height follow the window.
      let _: () = msg_send![web, setAutoresizingMask: 18usize];
      // Above the others; one that stands in the window already moves without leaving it.
      let _: () = msg_send![stage, addSubview: web, positioned: 1isize, relativeTo: std::ptr::null_mut::<AnyObject>()];
    }
    for window in out {
      super::os::out(window);
    }
    if let Some(web) = web(front) {
      let _: bool = msg_send![frame, makeFirstResponder: web];
    }
  }

  pub unsafe fn out(window: &WebviewWindow) {
    if let Some(web) = web(window) {
      rests(web, true);
      let _: () = msg_send![web, removeFromSuperview];
    }
  }

  // Keeps the compiler honest about the one struct that crosses.
  const _: Encoding = NSRect::ENCODING;
}

#[cfg(target_os = "ios")]
mod os {
  use super::*;
  use objc2::msg_send;
  use objc2::rc::Retained;
  use objc2::runtime::AnyObject;
  use std::cell::RefCell;
  use std::collections::HashMap;

  // What stands around the web view, with what holds the web view to the keyboard (Keyboard.swift), and what it stood in.
  type Around = (Retained<AnyObject>, Retained<AnyObject>);

  thread_local! {
    static OUT: RefCell<HashMap<String, Around>> = Default::default();
  }

  unsafe fn around(window: &WebviewWindow) -> Option<Around> {
    let web = view(window, |w| Some(w.inner() as usize))? as *mut AnyObject;
    let view: Option<Retained<AnyObject>> = msg_send![web, superview];
    let view = view?;
    let stands: Option<Retained<AnyObject>> = msg_send![&view, superview];
    Some((view, stands?))
  }

  unsafe fn back(window: &WebviewWindow) {
    if let Some((view, stands)) = OUT.with_borrow_mut(|out| out.remove(window.label())) {
      let bounds: objc2_foundation::NSRect = msg_send![&stands, bounds];
      let _: () = msg_send![&view, setFrame: bounds];
      let _: () = msg_send![&stands, addSubview: &*view];
    }
  }

  // First of all, while the keyboard is still its own: a box he was typing in lets go of it.
  unsafe fn types_no_more(window: &WebviewWindow) {
    if OUT.with_borrow(|out| out.contains_key(window.label())) {
      return;
    }
    if let Some(web) = view(window, |w| Some(w.inner() as usize)) {
      vocorum_photos::page::leaves(web as _);
    }
  }

  pub unsafe fn arrange(_main: &WebviewWindow, front: &WebviewWindow, under: &[WebviewWindow], out: &[WebviewWindow]) {
    for window in under.iter().chain(out) {
      types_no_more(window);
    }
    for window in under {
      back(window);
      let _ = window.show();
    }
    back(front);
    let _ = front.show();
    let _ = front.set_focus();
    for window in out {
      super::os::out(window);
      let _ = window.hide();
    }
    // Last, when the other has let go of the keyboard.
    if let Some(web) = view(front, |w| Some(w.inner() as usize)) {
      vocorum_photos::page::front(web as _);
    }
  }

  /// The page is let go: its web view is where it stood, and the app's own parts of it end.
  pub unsafe fn gone(window: &WebviewWindow) {
    back(window);
    if let Some(web) = view(window, |w| Some(w.inner() as usize)) {
      vocorum_photos::page::gone(web as _);
    }
    let _ = window.hide();
  }

  pub unsafe fn out(window: &WebviewWindow) {
    if OUT.with_borrow(|out| out.contains_key(window.label())) {
      return;
    }
    if let Some((view, stands)) = around(window) {
      let _: () = msg_send![&view, removeFromSuperview];
      OUT.with_borrow_mut(|out| out.insert(window.label().to_string(), (view, stands)));
    }
  }
}

#[cfg(target_os = "linux")]
mod os {
  use super::*;
  use gtk::prelude::*;

  // Kept through its way out of one window and into another.
  fn web(window: &WebviewWindow) -> Option<gtk::Widget> {
    view(window, |w| Some(Kept(w.inner().upcast()))).map(|k| k.0)
  }

  // It never leaves the main thread: `with_webview` runs there, and so does everything here.
  struct Kept(gtk::Widget);
  unsafe impl Send for Kept {}

  fn leave(web: &gtk::Widget) {
    if let Some(parent) = web.parent().and_then(|p| p.downcast::<gtk::Container>().ok()) {
      parent.remove(web);
    }
  }

  /// Pages lie over each other in here, once there was a second one.
  fn stage(main: &WebviewWindow) -> Option<gtk::Overlay> {
    let column = main.default_vbox().ok()?;
    if let Some(there) = column.children().into_iter().find_map(|c| c.downcast::<gtk::Overlay>().ok()) {
      return Some(there);
    }
    let stage = gtk::Overlay::new();
    stage.add(&gtk::Box::new(gtk::Orientation::Vertical, 0));
    if let Some(own) = web(main) {
      leave(&own);
      stage.add_overlay(&own);
    }
    column.pack_start(&stage, true, true, 0);
    stage.show_all();
    Some(stage)
  }

  pub fn arrange(main: &WebviewWindow, front: &WebviewWindow, under: &[WebviewWindow], out: &[WebviewWindow]) {
    let Some(stage) = stage(main) else { return };
    for window in under.iter().chain([front]) {
      let Some(web) = web(window) else { continue };
      if web.parent().as_ref() != Some(stage.upcast_ref()) {
        leave(&web);
        web.set_halign(gtk::Align::Fill);
        web.set_valign(gtk::Align::Fill);
        stage.add_overlay(&web);
      }
      stage.reorder_overlay(&web, -1);
      web.show();
    }
    for window in out {
      super::os::out(window);
    }
    if let Some(web) = web(front) {
      web.grab_focus();
    }
  }

  pub fn out(window: &WebviewWindow) {
    if let Some(web) = web(window) {
      leave(&web);
    }
  }
}

#[cfg(windows)]
mod os {
  use super::*;
  use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Controller, COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC};
  use windows::core::w;
  use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
  use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
  use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GetClientRect, GetForegroundWindow, GetParent, IsIconic, SetParent, SetWindowPos, ShowWindow, HWND_TOP, SIZE_MINIMIZED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    SWP_NOZORDER, SW_HIDE, SW_SHOWNA, WM_MOVE, WM_MOVING, WM_SETFOCUS, WM_SIZE,
  };
  use std::cell::RefCell;

  struct Kept(ICoreWebView2Controller);
  // It never leaves the main thread: `with_webview` runs there, and so does everything here.
  unsafe impl Send for Kept {}

  // The page's controller and the child window wry made for it.
  unsafe fn web(window: &WebviewWindow) -> Option<(ICoreWebView2Controller, HWND)> {
    let controller = view(window, |w| Some(Kept(w.controller())))?.0;
    let mut place = HWND::default();
    controller.ParentWindow(&mut place).ok()?;
    Some((controller, place))
  }

  unsafe fn fill(controller: &ICoreWebView2Controller, place: HWND, host: HWND) {
    let mut room = RECT::default();
    if GetClientRect(host, &mut room).is_ok() && room.right > 0 {
      let _ = SetWindowPos(place, None, 0, 0, room.right, room.bottom, SWP_NOACTIVATE | SWP_NOZORDER);
      let _ = controller.SetBounds(room);
    }
  }

  pub unsafe fn arrange(main: &WebviewWindow, front: &WebviewWindow, under: &[WebviewWindow], out: &[WebviewWindow]) {
    let Ok(host) = main.hwnd() else { return };
    for window in under.iter().chain([front]) {
      let Some((controller, place)) = web(window) else { continue };
      if GetParent(place).ok() != Some(host) {
        let _ = SetParent(place, Some(host));
      }
      fill(&controller, place, host);
      // In a minimised window it is told so as that comes back (crates/wry).
      let _ = controller.SetIsVisible(!IsIconic(host).as_bool());
      let _ = ShowWindow(place, SW_SHOWNA);
      let _ = SetWindowPos(place, Some(HWND_TOP), 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
    }
    // The strips at the edge by which a window without a frame is drawn larger lie over the page.
    if let Ok(edges) = FindWindowExW(Some(host), None, w!("TAURI_DRAG_RESIZE_BORDERS"), None) {
      let _ = SetWindowPos(edges, Some(HWND_TOP), 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
    }
    for window in out {
      super::os::out(window);
    }
    welcome(main, host, front, under);
    if GetForegroundWindow() == host {
      if let Some((controller, _)) = web(front) {
        let _ = controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
      }
    }
  }

  pub unsafe fn out(window: &WebviewWindow) {
    if let Some((controller, place)) = web(window) {
      let _ = controller.SetIsVisible(false);
      let _ = ShowWindow(place, SW_HIDE);
      // Back in its own window, or it would end with the app's.
      if let Ok(own) = window.hwnd() {
        if GetParent(place).ok() != Some(own) {
          let _ = SetParent(place, Some(own));
        }
      }
    }
  }

  thread_local! {
    // The pages that are guests in the app's window, and whether the last of them is in front.
    static GUESTS: RefCell<(Vec<(ICoreWebView2Controller, HWND)>, bool)> = const { RefCell::new((Vec::new(), false)) };
  }

  unsafe fn welcome(main: &WebviewWindow, host: HWND, front: &WebviewWindow, under: &[WebviewWindow]) {
    let guests = under.iter().chain([front]).filter(|w| w.label() != main.label()).filter_map(|w| web(w)).collect();
    GUESTS.set((guests, front.label() != main.label()));
    // Set once: the same procedure under the same number again changes nothing.
    let _ = SetWindowSubclass(host, Some(beside), 1, 0);
  }

  /// wry sees to the page it made in this window, this to the guests: they go along with its size and place, and the one
  /// in front has the keyboard when the window gets it (wry gives it to its own, which is out of sight then).
  unsafe extern "system" fn beside(host: HWND, message: u32, w: WPARAM, l: LPARAM, _id: usize, _data: usize) -> LRESULT {
    let done = DefSubclassProc(host, message, w, l);
    if !matches!(message, WM_SIZE | WM_MOVE | WM_MOVING | WM_SETFOCUS) || (message == WM_SIZE && w.0 == SIZE_MINIMIZED as usize) {
      return done;
    }
    // A copy: WebView2 may come back here from within.
    let (guests, front) = GUESTS.with_borrow(|all| all.clone());
    for (controller, place) in &guests {
      match message {
        WM_SIZE => fill(controller, *place, host),
        WM_MOVE | WM_MOVING => drop(controller.NotifyParentWindowPositionChanged()),
        _ => {}
      }
    }
    if let Some((controller, _)) = guests.last().filter(|_| front && message == WM_SETFOCUS) {
      let _ = controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
    }
    done
  }
}
