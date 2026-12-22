// The colour the app shows before the page draws: the window on a computer, the web view and its
// window on an iPhone or iPad. It is the default theme's ground, read at build time (build.rs) from
// the page's own first colour, index.html's theme-color, so a new default look needs no change here.

pub const GROUND: [u8; 3] = {
  let hex = env!("VOCORUM_GROUND").as_bytes();
  [byte(hex, 0), byte(hex, 2), byte(hex, 4)]
};

const fn byte(hex: &[u8], at: usize) -> u8 {
  const fn digit(c: u8) -> u8 {
    match c {
      b'0'..=b'9' => c - b'0',
      b'a'..=b'f' => c - b'a' + 10,
      b'A'..=b'F' => c - b'A' + 10,
      _ => panic!("VOCORUM_GROUND is not hex"),
    }
  }
  digit(hex[at]) * 16 + digit(hex[at + 1])
}

#[cfg(test)]
mod tests {
  #[test]
  fn ground_is_the_pages_first_colour() {
    let html = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../web/index.html")).unwrap();
    let tag = r##"<meta name="theme-color" content="#"##;
    let at = html.find(tag).expect("index.html names a theme-color") + tag.len();
    let hex = &html[at..at + 6];
    let page: Vec<u8> = (0..3).map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap()).collect();
    assert_eq!(super::GROUND.to_vec(), page, "the colour before the page draws is not the page's #{hex}");
  }
}
