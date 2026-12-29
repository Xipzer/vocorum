# Changes to wry since 0.57.3

This copy of wry (Tauri Programme, Apache-2.0 or MIT) is the crates.io release 0.57.3 without its examples, with one change
taken from its main branch, which no release has yet (0.58.2 does not), and one of our own.

- `src/wkwebview/class/url_scheme_handler.rs`, `wry_web_view.rs`, `src/wkwebview/mod.rs`, `src/error.rs`, `Cargo.toml`: on
  macOS and iOS every request of a page (the app's own schemes, Tauri's commands, the plugins') is answered on the main
  thread, in one turn (upstream `53c99f5d`, pull request 1988). WebKit takes requests back on that thread, when a page is
  loaded again or a frame goes, and an answer to one it took back throws, which ends the app. From another thread the
  answer could meet that between wry's look and its call. The file is upstream's but for the end of the handler itself
  (their pull request 1960), which 0.57.3 does not have.
- `src/webkitgtk/first_draw.rs`, `mod.rs`: ours. On Linux under X11 a new view leaves its drawing to WebKit only once its first
  page is there, or after a second. WebKit (2.52.6) holds the main thread for up to 500 ms as it draws a view whose page has no
  picture yet, and the page's process waits for an answer of that thread meanwhile. It takes a window that is shown before the
  view is put into it, which is how every window of wry's comes about: each page came half a second late.
  `apps/desktop/src-tauri/src/first_draw.rs` shows it with a real window. Wayland is left alone: a small window of ours waits
  there too, the app's did not in 36 starts, and its page came no sooner. No longer needed once WebKit does not wait there.
- `src/proxy.rs`: another made-up address in a comment.

Tauri's window layer asks for wry 0.57. Once it asks for a release that has pull request 1988, and WebKit no longer waits (above),
remove this folder and its line in the `[patch.crates-io]` part of `apps/desktop/src-tauri/Cargo.toml`.
