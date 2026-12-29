# Changes to wry since 0.57.3

This copy of wry (Tauri Programme, Apache-2.0 or MIT) is the crates.io release 0.57.3 without its examples, with one change
taken from its main branch, which no release has yet (0.58.2 does not), and one of our own.

- `src/wkwebview/class/url_scheme_handler.rs`, `wry_web_view.rs`, `src/wkwebview/mod.rs`, `src/error.rs`, `Cargo.toml`: on
  macOS and iOS every request of a page (the app's own schemes, Tauri's commands, the plugins') is answered on the main
  thread, in one turn (upstream `53c99f5d`, pull request 1988). WebKit takes requests back on that thread, when a page is
  loaded again or a frame goes, and an answer to one it took back throws, which ends the app. From another thread the
  answer could meet that between wry's look and its call. The file is upstream's but for the end of the handler itself
  (their pull request 1960), which 0.57.3 does not have.
- `src/webview2/mod.rs`: ours. On Windows the web views that stand in a window are told as it is minimised and as it comes back
  (`tell_pages`), as Microsoft asks of a program with WebView2. Without it a page there goes on as visible. Also those that the
  app moved into that window from another.
- `src/proxy.rs`: another made-up address in a comment.

Tauri's window layer asks for wry 0.57. Once it asks for a release that has pull request 1988 and tells the pages of a minimised
window, remove this folder and its line in the `[patch.crates-io]` part of `apps/desktop/src-tauri/Cargo.toml`.
