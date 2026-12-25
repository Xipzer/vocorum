// Written by apps/desktop/scripts/icons.mjs from web/src/app-icons.json. Do not edit.

// The icon choices this app was built with; the first is the default. An iPhone and an iPad have more: iOS draws those.
#[cfg(target_os = "ios")]
pub const IDS: [&str; 16] = words("blurple-satin vocorum-satin pink-satin cyan-satin paper-satin onyx-satin dusk-satin blurple-glass mercury blurple vocorum pink cyan paper onyx dusk");
#[cfg(not(target_os = "ios"))]
pub const IDS: [&str; 15] = words("blurple-satin vocorum-satin pink-satin cyan-satin paper-satin onyx-satin dusk-satin mercury blurple vocorum pink cyan paper onyx dusk");

// Choices taken out (web/src/app-icons-retired.json), each followed by the one a device that kept it shows.
pub const RETIRED: [&str; 4] = words("blurple-liquid blurple-satin onyx-liquid onyx-satin");

// Cut while compiling, so the program holds each list as one text: names side by side would read like a key.
const fn words<const N: usize>(text: &'static str) -> [&'static str; N] {
  let (mut out, mut rest, mut n) = ([""; N], text, 0);
  while n < N {
    let mut end = 0;
    while end < rest.len() && rest.as_bytes()[end] != b' ' {
      end += 1;
    }
    let (word, after) = rest.split_at(end);
    out[n] = word;
    rest = if after.is_empty() { after } else { after.split_at(1).1 };
    n += 1;
  }
  assert!(rest.is_empty());
  out
}

// A choice's picture for the taskbar or the Dock; none for the default, which is the app's own icon.
#[cfg(desktop)]
pub fn image(id: &str) -> Option<&'static [u8]> {
  #[cfg(target_os = "macos")]
  const PICTURES: [Option<&[u8]>; IDS.len()] = [
    None,
    Some(include_bytes!("../icons/alt/vocorum-satin-mac.png")),
    Some(include_bytes!("../icons/alt/pink-satin-mac.png")),
    Some(include_bytes!("../icons/alt/cyan-satin-mac.png")),
    Some(include_bytes!("../icons/alt/paper-satin-mac.png")),
    Some(include_bytes!("../icons/alt/onyx-satin-mac.png")),
    Some(include_bytes!("../icons/alt/dusk-satin-mac.png")),
    Some(include_bytes!("../icons/alt/mercury-mac.png")),
    Some(include_bytes!("../icons/alt/blurple-mac.png")),
    Some(include_bytes!("../icons/alt/vocorum-mac.png")),
    Some(include_bytes!("../icons/alt/pink-mac.png")),
    Some(include_bytes!("../icons/alt/cyan-mac.png")),
    Some(include_bytes!("../icons/alt/paper-mac.png")),
    Some(include_bytes!("../icons/alt/onyx-mac.png")),
    Some(include_bytes!("../icons/alt/dusk-mac.png")),
  ];
  #[cfg(not(target_os = "macos"))]
  const PICTURES: [Option<&[u8]>; IDS.len()] = [
    None,
    Some(include_bytes!("../icons/alt/vocorum-satin.png")),
    Some(include_bytes!("../icons/alt/pink-satin.png")),
    Some(include_bytes!("../icons/alt/cyan-satin.png")),
    Some(include_bytes!("../icons/alt/paper-satin.png")),
    Some(include_bytes!("../icons/alt/onyx-satin.png")),
    Some(include_bytes!("../icons/alt/dusk-satin.png")),
    Some(include_bytes!("../icons/alt/mercury.png")),
    Some(include_bytes!("../icons/alt/blurple.png")),
    Some(include_bytes!("../icons/alt/vocorum.png")),
    Some(include_bytes!("../icons/alt/pink.png")),
    Some(include_bytes!("../icons/alt/cyan.png")),
    Some(include_bytes!("../icons/alt/paper.png")),
    Some(include_bytes!("../icons/alt/onyx.png")),
    Some(include_bytes!("../icons/alt/dusk.png")),
  ];
  IDS.iter().position(|known| *known == id).and_then(|at| PICTURES[at])
}
