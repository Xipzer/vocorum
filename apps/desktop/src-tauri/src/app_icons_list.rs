// Written by apps/desktop/scripts/icons.mjs from web/src/app-icons.json. Do not edit.

// The icon choices this app was built with; the first is the default.
pub const IDS: &[&str] = &["blurple-satin", "blurple-liquid", "mercury", "onyx-liquid", "vocorum", "pink", "blurple", "cyan", "paper", "onyx"];

// A choice's picture for the taskbar or the Dock; none for the default, which is the app's own icon.
#[cfg(desktop)]
pub fn image(id: &str) -> Option<&'static [u8]> {
  #[cfg(target_os = "macos")]
  return match id {
    "blurple-liquid" => Some(include_bytes!("../icons/alt/blurple-liquid-mac.png")),
    "mercury" => Some(include_bytes!("../icons/alt/mercury-mac.png")),
    "onyx-liquid" => Some(include_bytes!("../icons/alt/onyx-liquid-mac.png")),
    "vocorum" => Some(include_bytes!("../icons/alt/vocorum-mac.png")),
    "pink" => Some(include_bytes!("../icons/alt/pink-mac.png")),
    "blurple" => Some(include_bytes!("../icons/alt/blurple-mac.png")),
    "cyan" => Some(include_bytes!("../icons/alt/cyan-mac.png")),
    "paper" => Some(include_bytes!("../icons/alt/paper-mac.png")),
    "onyx" => Some(include_bytes!("../icons/alt/onyx-mac.png")),
    _ => None,
  };
  #[cfg(not(target_os = "macos"))]
  return match id {
    "blurple-liquid" => Some(include_bytes!("../icons/alt/blurple-liquid.png")),
    "mercury" => Some(include_bytes!("../icons/alt/mercury.png")),
    "onyx-liquid" => Some(include_bytes!("../icons/alt/onyx-liquid.png")),
    "vocorum" => Some(include_bytes!("../icons/alt/vocorum.png")),
    "pink" => Some(include_bytes!("../icons/alt/pink.png")),
    "blurple" => Some(include_bytes!("../icons/alt/blurple.png")),
    "cyan" => Some(include_bytes!("../icons/alt/cyan.png")),
    "paper" => Some(include_bytes!("../icons/alt/paper.png")),
    "onyx" => Some(include_bytes!("../icons/alt/onyx.png")),
    _ => None,
  };
}
