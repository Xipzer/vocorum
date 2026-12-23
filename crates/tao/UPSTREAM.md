# Changes to tao since 0.37.3

This copy of tao (Tauri Programme and the winit contributors, Apache-2.0) is the crates.io release 0.37.3 without its
examples, with one change taken from tao 0.38.0.

- `src/platform_impl/ios/app_state.rs` and `scene.rs`: a link that starts an app which declares a scene reaches it
  (upstream `03cdd986`, pull request 1376). In 0.37.3 that link was lost.
- `src/event.rs`, `src/platform_impl/macos/view.rs`: a word in a comment each.

Tauri's window layer asks for tao 0.37. Once it asks for 0.38 or newer, remove this folder and the `[patch.crates-io]`
entry in `apps/desktop/src-tauri/Cargo.toml`.
