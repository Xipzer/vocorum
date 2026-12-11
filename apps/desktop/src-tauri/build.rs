fn main() {
  // The commit the app's built-in UI comes from (it tells the hub which UI it draws). `git archive`,
  // which every release and phone build is made from, writes it into ui-commit.txt (export-subst in
  // .gitattributes); a build from working files leaves the placeholder and the app names no commit.
  println!("cargo:rerun-if-changed=ui-commit.txt");
  if let Ok(text) = std::fs::read_to_string("ui-commit.txt") {
    let commit = text.trim();
    if commit.len() == 40 && commit.chars().all(|c| c.is_ascii_hexdigit()) {
      println!("cargo:rustc-env=VOCORUM_UI_COMMIT={commit}");
    }
  }
  // The UI key and the built-in UI's number (bundles.rs) come from the environment, or from
  // ui-pubkey.txt beside this file (line 1 the key, line 2 the number): the iPhone build compiles
  // inside Xcode, which does not hand the caller's environment on, so that build writes the file.
  println!("cargo:rerun-if-changed=ui-pubkey.txt");
  println!("cargo:rerun-if-env-changed=VOCORUM_UI_PUBKEY");
  println!("cargo:rerun-if-env-changed=VOCORUM_UI_SEQ");
  if std::env::var("VOCORUM_UI_PUBKEY").map_or(true, |key| key.is_empty()) {
    if let Ok(text) = std::fs::read_to_string("ui-pubkey.txt") {
      let mut lines = text.lines().map(str::trim);
      let key = lines.next().unwrap_or("");
      // 32 bytes in base64, nothing else: the line goes to the compiler as it is.
      if key.len() == 44 && key.chars().all(|c| c.is_ascii_alphanumeric() || "+/=".contains(c)) {
        println!("cargo:rustc-env=VOCORUM_UI_PUBKEY={key}");
        if let Some(seq) = lines.next().filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit())) {
          println!("cargo:rustc-env=VOCORUM_UI_SEQ={seq}");
        }
      } else {
        panic!("ui-pubkey.txt does not hold a UI key (32 bytes in base64 on its first line)");
      }
    }
  }
  tauri_build::build()
}
