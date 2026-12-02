// The Swift side is called from the app's own Rust commands only (run_mobile_plugin), never by
// the page, so the one command named here exists to give the plugin a permission file.
const COMMANDS: &[&str] = &["status"];

fn main() {
  tauri_plugin::Builder::new(COMMANDS).ios_path("ios").build();
}
