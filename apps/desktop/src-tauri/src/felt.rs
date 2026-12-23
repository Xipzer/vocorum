#![cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
// "Something felt wrong" (item 90): the page sends its last ten seconds of gesture records to the hub as
// one flagged batch when it hears the window event "vocorum:felt-wrong" (web/src/telemetry.ts). On a
// computer the mark is a key: Cmd+Shift+Y on a Mac, Ctrl+Shift+Y on Windows. (Cmd/Ctrl+Shift+F, the
// first thought, is the page's own: search every server, App.tsx.) The iPhone and iPad app marks it
// natively (FeltWrong.swift).
//
//   macOS     an item of the app menu with that key (lib.rs): the menu sees the key before the page.
//   Windows   WebView2's accelerator keys: the key is taken before the page sees it.
//   Linux     not yet: WebKitGTK has no hook for the app's keys without the app depending on GTK itself.

use tauri::AppHandle;

#[cfg(target_os = "macos")]
pub const MENU_ID: &str = "felt-wrong";
#[cfg(target_os = "macos")]
pub const ACCELERATOR: &str = "CmdOrCtrl+Shift+Y";

/// Tells the page he sees that something felt wrong.
pub fn mark(app: &AppHandle) {
  crate::homes::shell(app).front().event("vocorum:felt-wrong", "");
}

/// Ctrl+Shift+Y on Windows, from WebView2's accelerator keys.
#[cfg(windows)]
pub fn watch(window: &tauri::WebviewWindow) {
  use tauri::Manager;
  use webview2_com::AcceleratorKeyPressedEventHandler;
  use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN};
  use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};
  let app = window.app_handle().clone();
  let _ = window.with_webview(move |webview| unsafe {
    let controller = webview.controller();
    let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
      let Some(args) = args else { return Ok(()) };
      let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
      args.KeyEventKind(&mut kind)?;
      let mut key = 0u32;
      args.VirtualKey(&mut key)?;
      let down = |vk: u16| GetKeyState(vk as i32) < 0;
      if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && key == u32::from(b'Y') && down(VK_CONTROL.0) && down(VK_SHIFT.0) && !down(VK_MENU.0) {
        args.SetHandled(true)?;
        mark(&app);
      }
      // Plus and minus of the main row and of the number pad, and 0 of both (zoom.rs).
      let way = match key { 0xBB | 0x6B => Some(1), 0xBD | 0x6D => Some(-1), 0x30 | 0x60 => Some(0), _ => None };
      if let Some(way) = way.filter(|_| kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && down(VK_CONTROL.0) && !down(VK_MENU.0)) {
        args.SetHandled(true)?;
        crate::zoom::turn(&app, way);
      }
      Ok(())
    }));
    let mut token = 0i64;
    if let Err(error) = controller.add_AcceleratorKeyPressed(&handler, &mut token) {
      eprintln!("[vocorum] the felt-wrong key is not heard: {error}");
    }
  });
}
