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
  tauri_build::build()
}
