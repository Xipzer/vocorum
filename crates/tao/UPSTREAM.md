# Changes to tao since 0.37.3

This copy of tao (Tauri Programme and the winit contributors, Apache-2.0) is the crates.io release 0.37.3 without its
examples, with one change taken from tao 0.38.0 and thirteen of our own.

- `src/platform_impl/ios/app_state.rs` and `scene.rs`: a link that starts an app which declares a scene reaches it
  (upstream `03cdd986`, pull request 1376). In 0.37.3 that link was lost.
- The same two files: only a scene with the role of an app window starts the app or gets its window. With a monitor or
  AirPlay connected at the start, that screen's scene may come first and would have taken the window. Ours: 0.38.0
  does not have it, so offer it upstream or carry it over before this folder goes.
- The same two files and `view.rs`: the app is set up as its scene comes to the front, not as it connects. iOS connects one
  also where it starts the app behind another, for a push that shows nothing, and the app made its page and its line to the
  hub for nobody. Where iOS starts the app for a background URL session it is set up at once, as before: the app has to go
  on with its files. Ours; 0.38.0 has the same fault, so offer it upstream or carry it over before this folder goes.
- `src/platform_impl/ios/window.rs`: a window that ends says so (`WindowEvent::Destroyed`), as on every other system.
  Without it Tauri keeps the window's name and its page for ever, and none of that name can be made again. Ours too.
- `src/platform_impl/ios/view.rs`: the app delegate answers `application:handleEventsForBackgroundURLSession:` with a
  notification, `TaoBackgroundSession`, whose `done` is the block iOS waits for. Ours, for files that go on while the
  app is away (`Away.swift`).
- `src/platform_impl/ios/view.rs`, `window.rs`: a redraw is told in `displayLayer:`, not in `drawRect:`. For the latter UIKit
  kept a picture of the whole window in memory, black and under the page, about 15 MB on an iPhone Pro Max. Ours; 0.38.0 has
  the same fault, so offer it upstream or carry it over before this folder goes.
- `src/platform_impl/ios/event_loop.rs`, `ffi.rs`: events are handed over while a finger scrolls too. iOS runs the main
  thread's loop in `UITrackingRunLoopMode` then, and tao watched it in the default mode alone, so nothing the app said
  to its page (a call's sound, new messages) arrived until the scrolling ended. Ours; 0.38.0 has the same fault, so
  offer it upstream or carry it over before this folder goes.
- `src/platform_impl/windows/window_state.rs`: a window shown maximized is not hidden and shown again a few milliseconds
  later. Ours; offer it upstream or carry it over before this folder goes.
- The same file and `event_loop.rs`: a hidden window that is minimized and then shown goes to the taskbar at once, in front
  of nothing, and is maximized or has its own size and place when it is opened from there. It was shown open first, and one
  that is not to take the keyboard stayed open. Ours too, likewise.
- `src/platform_impl/linux/window.rs`: on X11 a window made maximized is so from the start, not small first and large once
  it has been shown. Under Wayland it stays as it was, which guards against an error there. Ours; offer it upstream or
  carry it over before this folder goes.
- The same file: on X11 `outer_position` asks GTK for the place, as `set_outer_position` gives it to GTK. What was kept from
  the last event could be from before the window manager put its frame around the window. Ours too, for upstream as well.
- The same file, `util.rs` and `event_loop.rs`: on X11 the window's background colour is given to the X server too, so that it
  stands from the moment the window is seen. It was black until GTK first drew, up to two seconds. Ours too, likewise.
- `src/platform_impl/macos/window_delegate.rs`: a hidden window that is minimized and then shown goes to the Dock and is not
  seen on the way, as on Windows. Shown right after it was minimized, it stayed open. Ours; offer it upstream or
  carry it over before this folder goes.
- `src/platform_impl/macos/app_state.rs`: a link or a click on the Dock's icon that comes while the app is in the middle of an
  event waits for its end, as every event of a window does. It locked the event handler a second time, and the app hung for
  good. Ours; offer it upstream or carry it over before this folder goes.
- `src/event.rs`, `src/platform_impl/macos/view.rs`: a word in a comment each.

Tauri's window layer asks for tao 0.37. Once it asks for 0.38 or newer, remove this folder and the `[patch.crates-io]`
entry in `apps/desktop/src-tauri/Cargo.toml`.
