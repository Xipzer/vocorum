// Written by apps/desktop/scripts/icons.mjs from web/src/app-icons.json. Do not edit.

// The icon choices this app was built with; the first is the default.
pub const IDS: &[&str] = &["blurple-satin", "mercury", "vocorum-satin", "pink-satin", "cyan-satin", "paper-satin", "onyx-satin", "vocorum", "pink", "blurple", "cyan", "paper", "onyx", "dusk", "dusk-satin"];

// Choices taken out (web/src/app-icons-retired.json), each with the one a device that kept it shows.
pub const RETIRED: &[(&str, &str)] = &[("blurple-liquid", "blurple-satin"), ("onyx-liquid", "onyx-satin")];

// A choice's picture for the taskbar or the Dock; none for the default, which is the app's own icon.
#[cfg(desktop)]
pub fn image(id: &str) -> Option<&'static [u8]> {
  #[cfg(target_os = "macos")]
  return match id {
    "mercury" => Some(include_bytes!("../icons/alt/mercury-mac.png")),
    "vocorum-satin" => Some(include_bytes!("../icons/alt/vocorum-satin-mac.png")),
    "pink-satin" => Some(include_bytes!("../icons/alt/pink-satin-mac.png")),
    "cyan-satin" => Some(include_bytes!("../icons/alt/cyan-satin-mac.png")),
    "paper-satin" => Some(include_bytes!("../icons/alt/paper-satin-mac.png")),
    "onyx-satin" => Some(include_bytes!("../icons/alt/onyx-satin-mac.png")),
    "vocorum" => Some(include_bytes!("../icons/alt/vocorum-mac.png")),
    "pink" => Some(include_bytes!("../icons/alt/pink-mac.png")),
    "blurple" => Some(include_bytes!("../icons/alt/blurple-mac.png")),
    "cyan" => Some(include_bytes!("../icons/alt/cyan-mac.png")),
    "paper" => Some(include_bytes!("../icons/alt/paper-mac.png")),
    "onyx" => Some(include_bytes!("../icons/alt/onyx-mac.png")),
    "dusk" => Some(include_bytes!("../icons/alt/dusk-mac.png")),
    "dusk-satin" => Some(include_bytes!("../icons/alt/dusk-satin-mac.png")),
    _ => None,
  };
  #[cfg(not(target_os = "macos"))]
  return match id {
    "mercury" => Some(include_bytes!("../icons/alt/mercury.png")),
    "vocorum-satin" => Some(include_bytes!("../icons/alt/vocorum-satin.png")),
    "pink-satin" => Some(include_bytes!("../icons/alt/pink-satin.png")),
    "cyan-satin" => Some(include_bytes!("../icons/alt/cyan-satin.png")),
    "paper-satin" => Some(include_bytes!("../icons/alt/paper-satin.png")),
    "onyx-satin" => Some(include_bytes!("../icons/alt/onyx-satin.png")),
    "vocorum" => Some(include_bytes!("../icons/alt/vocorum.png")),
    "pink" => Some(include_bytes!("../icons/alt/pink.png")),
    "blurple" => Some(include_bytes!("../icons/alt/blurple.png")),
    "cyan" => Some(include_bytes!("../icons/alt/cyan.png")),
    "paper" => Some(include_bytes!("../icons/alt/paper.png")),
    "onyx" => Some(include_bytes!("../icons/alt/onyx.png")),
    "dusk" => Some(include_bytes!("../icons/alt/dusk.png")),
    "dusk-satin" => Some(include_bytes!("../icons/alt/dusk-satin.png")),
    _ => None,
  };
}
