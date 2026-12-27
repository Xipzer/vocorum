//! Who opens a `vocorum:` link on Linux. The .deb says so with an entry of its own; an AppImage is a file the desktop
//! knows nothing of, so "Open in app" in a browser did nothing there. While it runs as one, the app keeps an entry for
//! itself in the person's own folder of applications: not shown in any menu, only for links. No other entry loses its
//! word: where an installed app opens these links, this one goes.
//!
//! Written: `applications/vocorum-app-handler.desktop`, and in `applications/mimeinfo.cache` beside it the entry's name
//! under the kind of link. The desktop makes that list from the entries itself, but only when an installer tells it to.

use std::io;
use std::path::{Path, PathBuf};

const ENTRY: &str = "vocorum-app-handler.desktop";
const KIND: &str = "x-scheme-handler/vocorum";
const LIST: &str = "mimeinfo.cache";

pub fn settle(app: &tauri::AppHandle) {
  use tauri::Manager;
  let Ok(own) = app.path().data_dir().map(|dir| dir.join("applications")) else { return };
  let shared = crate::outside::computers_var("XDG_DATA_DIRS").unwrap_or_else(|| "/usr/local/share:/usr/share".into());
  let shared: Vec<PathBuf> = shared.split(':').filter(|dir| dir.starts_with('/')).map(|dir| Path::new(dir).join("applications")).collect();
  let image = crate::outside::appimage();
  std::thread::spawn(move || {
    if let Err(error) = settled(&own, &shared, image.as_deref()) {
      eprintln!("[vocorum] the entry that opens links could not be kept: {error}");
    }
  });
}

/// `own`: the person's folder of entries, `shared`: the computer's. `image`: the AppImage this app runs from, where it is one.
fn settled(own: &Path, shared: &[PathBuf], image: Option<&Path>) -> io::Result<()> {
  let entry = own.join(ENTRY);
  let another = std::iter::once(own).chain(shared.iter().map(PathBuf::as_path)).any(|dir| entries(dir).any(|file| file != entry && opens(&file)));
  match image.filter(|_| !another).map(words) {
    // Anew at each start: he may have moved or renamed the file since.
    Some(Some(words)) => {
      std::fs::create_dir_all(own)?;
      put(&entry, &words)?;
      list(own, true)
    }
    Some(None) => Err(io::Error::other("its path cannot stand in an entry")),
    None if another || (entry.exists() && !opens(&entry)) => {
      match std::fs::remove_file(&entry) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
      }
      list(own, false)
    }
    None => Ok(()),
  }
}

fn entries(dir: &Path) -> impl Iterator<Item = PathBuf> {
  std::fs::read_dir(dir).into_iter().flatten().flatten().map(|file| file.path()).filter(|path| path.extension().is_some_and(|e| e == "desktop"))
}

/// The entry is for these links, and its program is there.
fn opens(entry: &Path) -> bool {
  let Ok(text) = std::fs::read_to_string(entry) else { return false };
  let main = text.lines().skip_while(|line| line.trim() != "[Desktop Entry]").skip(1).take_while(|line| !line.starts_with('['));
  let value = |key: &str| main.clone().find_map(|line| line.split_once('=').filter(|(k, _)| k.trim() == key).map(|(_, v)| v.trim()));
  value("MimeType").is_some_and(|kinds| kinds.split(';').any(|kind| kind == KIND))
    && value("Hidden") != Some("true")
    && value("Exec").and_then(program).is_some_and(|program| there(&program))
    && value("TryExec").is_none_or(|program| there(&unescaped(program)))
}

fn there(program: &str) -> bool {
  if program.starts_with('/') {
    return Path::new(program).is_file();
  }
  let dirs = crate::outside::computers_var("PATH").unwrap_or_default();
  dirs.split(':').any(|dir| Path::new(dir).join(program).is_file())
}

/// A value as it is meant: a file has a backslash as two.
fn unescaped(value: &str) -> String {
  value.replace("\\\\", "\\")
}

/// The first word of an Exec line, out of its quotes.
fn program(line: &str) -> Option<String> {
  let line = unescaped(line);
  let mut letters = line.chars();
  let mut word = String::new();
  if !line.starts_with('"') {
    return line.split_whitespace().next().map(|word| word.replace("%%", "%"));
  }
  letters.next();
  while let Some(letter) = letters.next() {
    match letter {
      '"' => return Some(word.replace("%%", "%")),
      '\\' => word.push(letters.next()?),
      _ => word.push(letter),
    }
  }
  None
}

/// The entry for a program at `image`. With TryExec a desktop passes over it once the file is gone. None: a path no entry can hold.
fn words(image: &Path) -> Option<String> {
  let path = image.to_str().filter(|path| path.starts_with('/') && !path.contains(char::is_control))?;
  // In quotes only where it must be: some desktops look for a program with the quotes in its name.
  let plain = path.chars().all(|c| c.is_alphanumeric() || "/._-+,:@".contains(c));
  let quoted: String = path.chars().flat_map(|c| "\"`$\\".contains(c).then_some('\\').into_iter().chain([c])).collect();
  let exec = if plain { path.to_string() } else { format!("\"{}\"", quoted.replace('%', "%%")).replace('\\', "\\\\") };
  Some(format!("[Desktop Entry]\nType=Application\nName=Vocorum\nTryExec={}\nExec={exec} %u\nTerminal=false\nNoDisplay=true\nMimeType={KIND};\n", path.replace('\\', "\\\\")))
}

/// Puts the entry's name into the desktop's list of who opens what, or takes it out. All else in it stays.
fn list(own: &Path, with: bool) -> io::Result<()> {
  let file = own.join(LIST);
  let text = match std::fs::read_to_string(&file) {
    Err(error) if error.kind() == io::ErrorKind::NotFound && with => "[MIME Cache]\n".into(),
    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
    read => read?,
  };
  put(&file, &listed(&text, with))
}

fn listed(text: &str, with: bool) -> String {
  let is_kind = |line: &&str| line.split_once('=').is_some_and(|(kind, _)| kind == KIND);
  let others = text.lines().find(is_kind).and_then(|line| line.split_once('=')).map_or("", |(_, names)| names);
  let names: String = with.then_some(ENTRY).into_iter().chain(others.split(';').filter(|name| !name.is_empty() && *name != ENTRY)).map(|name| format!("{name};")).collect();
  let mut lines: Vec<String> = text.lines().filter(|line| !is_kind(line)).map(String::from).collect();
  if !names.is_empty() {
    if !lines.iter().any(|line| line == "[MIME Cache]") {
      lines.push("[MIME Cache]".into());
    }
    lines.push(format!("{KIND}={names}"));
  }
  lines.into_iter().map(|line| line + "\n").collect()
}

/// Whole or not at all, and not touched when it says that already: the desktop reads its folders anew at each change.
fn put(file: &Path, text: &str) -> io::Result<()> {
  if std::fs::read_to_string(file).is_ok_and(|now| now == text) {
    return Ok(());
  }
  let part = file.with_extension(format!("vocorum-{}", std::process::id()));
  let written = std::fs::write(&part, text).and_then(|()| std::fs::rename(&part, file));
  if written.is_err() {
    let _ = std::fs::remove_file(&part);
  }
  written
}

#[cfg(test)]
mod tests {
  use super::*;

  struct Home(crate::kept::tests::Folder);

  impl Home {
    fn new(name: &str) -> Home {
      let home = Home(crate::kept::tests::Folder::new(name));
      std::fs::create_dir_all(home.shared()).unwrap();
      home
    }
    fn own(&self) -> PathBuf {
      self.0 .0.join("own/applications")
    }
    fn shared(&self) -> PathBuf {
      self.0 .0.join("shared/applications")
    }
    fn program(&self, name: &str) -> PathBuf {
      let file = self.0 .0.join(name);
      std::fs::write(&file, "").unwrap();
      file
    }
    fn starts(&self, image: Option<&Path>) {
      settled(&self.own(), &[self.shared()], image).unwrap();
    }
    fn entry(&self) -> Option<String> {
      std::fs::read_to_string(self.own().join(ENTRY)).ok()
    }
    fn list(&self) -> String {
      std::fs::read_to_string(self.own().join(LIST)).unwrap_or_default()
    }
    fn installed(&self, dir: PathBuf, program: &Path) -> PathBuf {
      std::fs::create_dir_all(&dir).unwrap();
      let file = dir.join("Vocorum.desktop");
      std::fs::write(&file, format!("[Desktop Entry]\nName=Vocorum\nExec={} %u\nMimeType={KIND}\n", program.display())).unwrap();
      file
    }
  }

  #[test]
  fn an_appimage_opens_links_from_where_it_is_now() {
    let home = Home::new("links-moved");
    let first = home.program("Vocorum_1.AppImage");
    home.starts(Some(&first));
    let entry = home.entry().unwrap();
    assert!(entry.contains(&format!("\nTryExec={0}\nExec={0} %u\n", first.display())) && entry.contains("\nNoDisplay=true\n") && entry.contains(&format!("\nMimeType={KIND};\n")), "{entry}");
    assert_eq!(home.list(), format!("[MIME Cache]\n{KIND}={ENTRY};\n"));
    // Moved, and started from there.
    let second = home.0 .0.join("Vocorum.AppImage");
    std::fs::rename(&first, &second).unwrap();
    home.starts(Some(&second));
    let entry = home.entry().unwrap();
    assert!(entry.contains(&second.display().to_string()) && !entry.contains("Vocorum_1"), "{entry}");
    // Nothing but the two files, and a start that changes nothing writes nothing.
    let names = || std::fs::read_dir(home.own()).unwrap().flatten().map(|f| (f.file_name(), f.metadata().unwrap().modified().unwrap())).collect::<std::collections::BTreeMap<_, _>>();
    let was = names();
    home.starts(Some(&second));
    assert_eq!((names().len(), names()), (2, was));
  }

  #[test]
  fn an_installed_app_keeps_the_word_and_takes_it_back() {
    let home = Home::new("links-installed");
    let (image, program) = (home.program("Vocorum.AppImage"), home.program("vocorum-app"));
    home.starts(Some(&image));
    assert!(home.entry().is_some());
    // The .deb is put in: whichever of the two starts next, the entry goes.
    let installed = home.installed(home.shared(), &program);
    for by in [Some(image.as_path()), None] {
      home.starts(by);
      assert_eq!((home.entry(), home.list()), (None, "[MIME Cache]\n".into()));
    }
    // One that is left over from an app that is gone has no word.
    std::fs::remove_file(&program).unwrap();
    home.starts(Some(&image));
    assert!(home.entry().is_some() && installed.exists());
    // Another in his own folder counts as well, and is not touched.
    let program = home.program("other");
    let mine = home.installed(home.own(), &program);
    home.starts(Some(&image));
    assert!(home.entry().is_none() && mine.exists());
  }

  #[test]
  fn an_entry_whose_file_is_gone_goes_with_the_next_start() {
    let home = Home::new("links-gone");
    let image = home.program("Vocorum.AppImage");
    home.starts(Some(&image));
    // A start that is no AppImage leaves one that still leads somewhere.
    home.starts(None);
    assert!(home.entry().is_some());
    std::fs::remove_file(&image).unwrap();
    home.starts(None);
    assert_eq!((home.entry(), home.list()), (None, "[MIME Cache]\n".into()));
    // And where nothing was, nothing is made.
    let other = Home::new("links-none");
    other.starts(None);
    assert!(!other.own().exists());
  }

  #[test]
  fn the_list_keeps_what_others_have_in_it() {
    let was = format!("[MIME Cache]\ntext/plain=notes.desktop;\n{KIND}=old.desktop;\nimage/png=draw.desktop;\n");
    let with = listed(&was, true);
    assert_eq!(with, format!("[MIME Cache]\ntext/plain=notes.desktop;\nimage/png=draw.desktop;\n{KIND}={ENTRY};old.desktop;\n"));
    assert_eq!(listed(&with, true), with);
    assert_eq!(listed(&with, false), format!("[MIME Cache]\ntext/plain=notes.desktop;\nimage/png=draw.desktop;\n{KIND}=old.desktop;\n"));
  }

  #[test]
  fn any_path_a_file_may_have_stands_in_the_entry_or_none_does() {
    for path in ["/opt/Vocorum_1.2.3_amd64.AppImage", "/srv/My Apps/Vocorum (1).AppImage", "/srv/a\"b`c$d\\e/100%u.AppImage", "/srv/zoë/Vocorum.AppImage"] {
      let entry = words(Path::new(path)).unwrap();
      let value = |key: &str| entry.lines().find_map(|line| line.strip_prefix(key)).unwrap().to_string();
      assert_eq!(program(&value("Exec=")).as_deref(), Some(path), "{entry}");
      assert_eq!(unescaped(&value("TryExec=")), path);
      assert!(value("Exec=").ends_with(" %u"));
    }
    assert!(words(Path::new("/srv/a\nExec=b")).is_none() && words(Path::new("Vocorum.AppImage")).is_none());
  }
}
