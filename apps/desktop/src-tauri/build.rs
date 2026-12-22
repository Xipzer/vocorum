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
  // The colour before the page draws (ground.rs) is the page's own first colour: index.html's
  // theme-color, which is the default theme's ground. The page as built into the app (../dist) when
  // the build has it; the Mac and iPhone builds are sent only that and this folder. A tree with only
  // a stand-in page (the shell's unit tests) reads the page's source, web/index.html.
  let tag = r##"<meta name="theme-color" content="#"##;
  let ground = ["../dist/index.html", "../../../web/index.html"].into_iter().find_map(|page| {
    println!("cargo:rerun-if-changed={page}");
    let html = std::fs::read_to_string(page).ok()?;
    let at = html.find(tag)? + tag.len();
    html.get(at..at + 6).filter(|hex| hex.chars().all(|c| c.is_ascii_hexdigit())).map(str::to_owned)
  });
  let ground = ground.expect("neither ../dist/index.html nor web/index.html names a six-digit theme-color");
  println!("cargo:rustc-env=VOCORUM_GROUND={ground}");
  enclave();
  tauri_build::build()
}

/// mac/Enclave.swift as a static library: CryptoKit is Swift only.
fn enclave() {
  if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
    return;
  }
  println!("cargo:rerun-if-changed=mac/Enclave.swift");
  // Swift's own libraries are part of macOS. A build for an older one than the app's asks for them by @rpath.
  println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
  let out = std::env::var("OUT_DIR").unwrap();
  let arch = if std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("aarch64") { "arm64" } else { "x86_64" };
  // The app's own oldest macOS (tauri.conf.json, minimumSystemVersion).
  let made = std::process::Command::new("xcrun")
    .args(["--sdk", "macosx", "swiftc", "-O", "-parse-as-library", "-emit-library", "-static", "-module-name", "VocorumEnclave", "-target", &format!("{arch}-apple-macos12.0"), "-o", &format!("{out}/libvocorum_enclave.a"), "mac/Enclave.swift"])
    .status()
    .expect("swiftc could not be started");
  assert!(made.success(), "mac/Enclave.swift does not build");
  let swiftc = std::process::Command::new("xcrun").args(["--find", "swiftc"]).output().expect("xcrun").stdout;
  let tools = std::path::PathBuf::from(String::from_utf8(swiftc).unwrap().trim());
  println!("cargo:rustc-link-search=native={out}");
  println!("cargo:rustc-link-search=native={}", tools.parent().unwrap().parent().unwrap().join("lib/swift/macosx").display());
  println!("cargo:rustc-link-search=native=/usr/lib/swift");
  println!("cargo:rustc-link-lib=static=vocorum_enclave");
}
