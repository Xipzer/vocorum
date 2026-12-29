// Copyright 2020-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

use gtk::{
  glib::{self, Propagation},
  prelude::*,
};
use std::{cell::Cell, rc::Rc, time::Duration};
use webkit2gtk::{LoadEvent, WebView, WebViewExt};

/// WebKit draws from here on, whatever has become of the page.
const LIMIT: Duration = Duration::from_secs(1);

/// Leaves a new view's drawing to WebKit only once its first page is there, and shows the view's own colour until then.
///
/// As WebKit draws a view whose page has no picture yet, it holds this thread for up to 500 ms to wait for one. The page's
/// process waits for an answer of this thread meanwhile, before it asks for the page: the page came half a second late.
///
/// On X11 only. On Wayland the app's window did not wait in any of 36 starts, and with this its page came no sooner.
pub(super) fn hold(webview: &WebView) {
  if !webview.display().backend().is_x11() {
    return;
  }
  let held = webview.connect_draw(|webview, cr| {
    let ground = webview.background_color();
    cr.set_source_rgba(ground.red(), ground.green(), ground.blue(), ground.alpha());
    let _ = cr.paint();
    Propagation::Stop
  });
  let held = Rc::new(Cell::new(Some(held)));
  let release = move |webview: &WebView| {
    if let Some(held) = held.take() {
      webview.disconnect(held);
      webview.queue_draw();
    }
  };

  // After a load that failed as well.
  webview.connect_load_changed({
    let release = release.clone();
    move |webview, event| {
      if event == LoadEvent::Finished {
        release(webview);
      }
    }
  });
  webview.connect_web_process_terminated({
    let release = release.clone();
    move |webview, _| release(webview)
  });
  let webview = webview.downgrade();
  glib::timeout_add_local_once(LIMIT, move || {
    if let Some(webview) = webview.upgrade() {
      release(&webview);
    }
  });
}
