// What the hub marks as staying the same of an agent's page, kept on this device's disk: its pictures and films, and the
// starter kit (workspace.rs). Each opening asked for all of it anew, and on a weak line the page stood empty for as long.
//
// It is private: the folder and its files are this user's alone, each hub has a folder of its own, and a file is found only
// by the pairing and the whole address it was asked for with, signature and all. It lies in the app's cache, so it is in no
// backup, and it goes when this device leaves its hub. A file holds the sum of itself and of what it is, so one cut short,
// changed or under another's name is never served.
//
// A page's link is another one each day (src/workspace-items.ts): what is older than a day nobody asks for again, and it
// goes. Past LIMIT the oldest go first.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use bytes::Bytes;
use sha2::{Digest, Sha256};
use tauri::http::{HeaderMap, HeaderName, HeaderValue};

const LIMIT: u64 = 128 << 20;
/// One file is held whole in memory to be checked, for each part of it a player asks for.
pub const ONE: usize = 32 << 20;
pub const DAY: Duration = Duration::from_secs(24 * 3600);
const SUM: usize = 32;

/// A file as the hub gave it.
#[derive(Clone, Debug, PartialEq)]
pub struct Copy {
  pub headers: HeaderMap,
  pub body: Bytes,
}

pub struct Kept {
  dir: Option<PathBuf>,
  limit: u64,
  /// The pairings this device has left: an answer still on its way then is not kept. Held while files are written or go.
  left: Mutex<Vec<String>>,
}

/// The file of a page that `address` is under: what is kept of one page goes together.
pub fn page_of(address: &str) -> Option<&str> {
  address.strip_prefix("/w/")?.split('/').next().filter(|id| !id.is_empty() && id.len() <= 20 && id.bytes().all(|b| b.is_ascii_digit()))
}

fn sum(parts: &[&[u8]]) -> [u8; SUM] {
  let mut sum = Sha256::new();
  for part in parts {
    sum.update((part.len() as u64).to_le_bytes());
    sum.update(part);
  }
  sum.finalize().into()
}

/// Says neither the pairing nor the address.
pub fn key(pairing: &str, address: &str) -> String {
  sum(&[pairing.as_bytes(), address.as_bytes()]).iter().map(|b| format!("{b:02x}")).collect()
}

fn name(pairing: &str, address: &str) -> String {
  let sum = key(pairing, address);
  page_of(address).map_or(format!("kit-{sum}"), |id| format!("w-{id}-{sum}"))
}

fn pack(name: &str, copy: &Copy) -> Option<Vec<u8>> {
  let headers: Vec<(&str, &str)> = copy.headers.iter().filter_map(|(name, value)| Some((name.as_str(), value.to_str().ok()?))).collect();
  let head = serde_json::to_vec(&headers).ok()?;
  let mut file = sum(&[name.as_bytes(), &head, &copy.body]).to_vec();
  file.extend((head.len() as u32).to_le_bytes());
  file.extend(head);
  file.extend_from_slice(&copy.body);
  Some(file)
}

fn unpack(name: &str, file: Vec<u8>) -> Option<Copy> {
  let file = Bytes::from(file);
  let from = SUM + 4;
  let length = u32::from_le_bytes(file.get(SUM..from)?.try_into().ok()?) as usize;
  let head = file.get(from..from.checked_add(length)?)?;
  let body = file.slice(from + length..);
  if file[..SUM] != sum(&[name.as_bytes(), head, &body]) {
    return None;
  }
  let headers: Vec<(String, String)> = serde_json::from_slice(head).ok()?;
  let headers = headers.into_iter().map(|(name, value)| Some((HeaderName::try_from(name).ok()?, HeaderValue::try_from(value).ok()?))).collect::<Option<_>>()?;
  Some(Copy { headers, body })
}

/// Of a page, and nobody asks for it under that address any more.
fn over(name: &str, written: SystemTime) -> bool {
  name.starts_with("w-") && written.elapsed().map_or(true, |age| age >= DAY)
}

impl Kept {
  /// `dir`: None, and nothing is kept.
  pub fn new(dir: Option<PathBuf>) -> Arc<Kept> {
    let kept = Arc::new(Kept::with(dir, LIMIT));
    let tidy = kept.clone();
    std::thread::spawn(move || {
      let _one = tidy.left.lock();
      tidy.sweep();
    });
    kept
  }

  pub fn with(dir: Option<PathBuf>, limit: u64) -> Kept {
    Kept { dir, limit, left: Default::default() }
  }

  /// What is kept of `address`.
  pub fn read(&self, pairing: &str, address: &str) -> Option<Copy> {
    let name = name(pairing, address);
    let file = self.dir.as_ref()?.join(&name);
    if over(&name, std::fs::metadata(&file).ok()?.modified().ok()?) {
      return None;
    }
    unpack(&name, std::fs::read(file).ok()?)
  }

  pub fn keep(&self, pairing: &str, address: &str, copy: &Copy) {
    let name = name(pairing, address);
    if let Some(file) = Some(copy).filter(|copy| !copy.body.is_empty() && copy.body.len() <= ONE).and_then(|copy| pack(&name, copy)) {
      self.write(pairing, &name, &file);
    }
  }

  /// A file that is here under this name (`write`).
  #[cfg(desktop)]
  pub fn file(&self, name: &str) -> Option<PathBuf> {
    self.dir.as_ref().map(|dir| dir.join(name)).filter(|file| file.is_file())
  }

  #[cfg(desktop)]
  pub fn drop_file(&self, name: &str) {
    self.remove(|file| file == name);
  }

  /// `file` as it is, under a name made with `key`.
  pub fn write(&self, pairing: &str, name: &str, file: &[u8]) {
    let Some(dir) = &self.dir else { return };
    let left = self.left.lock().unwrap_or_else(PoisonError::into_inner);
    if left.iter().any(|one| one == pairing) {
      return;
    }
    let written = own_folder(dir).map_err(|e| e.to_string()).and_then(|()| crate::secrets::write_private(&dir.join(name), file));
    if let Err(error) = written {
      eprintln!("[vocorum] a file of the hub was not kept: {error}");
    }
    self.sweep();
  }

  /// The hub has another answer for `address` now.
  pub fn drop_one(&self, pairing: &str, address: &str) {
    self.remove(|file| file == name(pairing, address));
  }

  /// The hub no longer gives the page that `address` is of: nothing of it stays.
  pub fn drop_page(&self, address: &str) {
    if let Some(id) = page_of(address) {
      self.remove(|file| file.starts_with(&format!("w-{id}-")));
    }
  }

  fn remove(&self, which: impl Fn(&str) -> bool) {
    let _one = self.left.lock();
    for (file, ..) in self.files().into_iter().filter(|(file, ..)| file.file_name().is_some_and(|name| which(&name.to_string_lossy()))) {
      let _ = std::fs::remove_file(file);
    }
  }

  pub fn empty(&self) {
    let _one = self.left.lock();
    if let Some(dir) = &self.dir {
      let _ = std::fs::remove_dir_all(dir);
    }
  }

  /// This device leaves its hub.
  pub fn leave(&self, pairing: &str) {
    self.left.lock().unwrap_or_else(PoisonError::into_inner).push(pairing.to_string());
    self.empty();
  }

  fn files(&self) -> Vec<(PathBuf, SystemTime, u64)> {
    let entries = self.dir.as_ref().and_then(|dir| std::fs::read_dir(dir).ok());
    let file = |entry: std::fs::DirEntry| entry.metadata().ok().and_then(|m| Some((entry.path(), m.modified().ok()?, m.len())));
    entries.into_iter().flatten().flatten().filter_map(file).collect()
  }

  fn sweep(&self) {
    let mut files = self.files();
    files.sort_by_key(|(_, written, _)| std::cmp::Reverse(*written));
    let mut size = 0;
    for (file, written, length) in files {
      size += length;
      if size > self.limit || over(&file.file_name().unwrap_or_default().to_string_lossy(), written) {
        let _ = std::fs::remove_file(file);
      }
    }
  }
}

fn own_folder(dir: &Path) -> std::io::Result<()> {
  std::fs::create_dir_all(dir)?;
  #[cfg(unix)]
  std::fs::set_permissions(dir, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
  Ok(())
}

#[cfg(test)]
pub mod tests {
  use super::*;

  /// A folder of its own for a test, gone with it.
  pub struct Folder(pub PathBuf);

  impl Folder {
    pub fn new(what: &str) -> Folder {
      let dir = std::env::temp_dir().join(format!("vocorum-kept-{what}-{}", std::process::id()));
      let _ = std::fs::remove_dir_all(&dir);
      Folder(dir)
    }
    pub fn names(&self) -> Vec<String> {
      let mut names: Vec<String> = std::fs::read_dir(&self.0).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
      names.sort();
      names
    }
  }

  impl Drop for Folder {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  fn copy(size: usize) -> Copy {
    Copy { headers: HeaderMap::from_iter([("content-type".parse().unwrap(), HeaderValue::from_static("image/png"))]), body: vec![7; size].into() }
  }

  fn age(folder: &Folder, name: &str, by: Duration) {
    std::fs::File::options().write(true).open(folder.0.join(name)).unwrap().set_modified(SystemTime::now() - by).unwrap();
  }

  #[test]
  fn a_file_is_found_by_its_hub_its_device_and_its_whole_address_only() {
    let folder = Folder::new("whose");
    let kept = Kept::with(Some(folder.0.clone()), LIMIT);
    kept.keep("one/a", "/w/12/page.html/0?ex=1&hm=a", &copy(100));
    assert_eq!(kept.read("one/a", "/w/12/page.html/0?ex=1&hm=a"), Some(copy(100)));
    for (pairing, address) in [("two/a", "/w/12/page.html/0?ex=1&hm=a"), ("one/b", "/w/12/page.html/0?ex=1&hm=a"), ("one/a", "/w/12/page.html/0?ex=1&hm=b"), ("one/a", "/w/12/page.html/0"), ("one/a", "/w/12/page.html/1?ex=1&hm=a")] {
      assert_eq!(kept.read(pairing, address), None, "{pairing} {address}");
    }
    // Nor does its name or what is in it say the address, which opens the page for whoever has it.
    let name = &folder.names()[0];
    let file = std::fs::read(folder.0.join(name)).unwrap();
    assert!(!name.contains("page.html") && !String::from_utf8_lossy(&file).contains("page.html"));
  }

  #[cfg(unix)]
  #[test]
  fn only_this_user_reads_it() {
    use std::os::unix::fs::PermissionsExt;
    let folder = Folder::new("mode");
    std::fs::create_dir_all(&folder.0).unwrap();
    std::fs::set_permissions(&folder.0, PermissionsExt::from_mode(0o755)).unwrap();
    Kept::with(Some(folder.0.clone()), LIMIT).keep("one", "/w/1/p.html/0", &copy(10));
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!((mode(&folder.0), mode(&folder.0.join(&folder.names()[0]))), (0o700, 0o600));
  }

  #[test]
  fn a_file_that_is_not_whole_or_another_ones_is_not_served() {
    let folder = Folder::new("whole");
    let kept = Kept::with(Some(folder.0.clone()), LIMIT);
    let (one, two) = ("/w/1/p.html/0", "/w/1/p.html/1");
    kept.keep("one", one, &copy(1000));
    let file = folder.0.join(name("one", one));
    let whole = std::fs::read(&file).unwrap();
    for cut in [0, 10, SUM + 3, SUM + 10, whole.len() - 1] {
      std::fs::write(&file, &whole[..cut]).unwrap();
      assert_eq!(kept.read("one", one), None, "cut at {cut}");
    }
    for at in [0, SUM, SUM + 8, whole.len() - 1] {
      let mut changed = whole.clone();
      changed[at] ^= 1;
      std::fs::write(&file, changed).unwrap();
      assert_eq!(kept.read("one", one), None, "changed at {at}");
    }
    std::fs::write(folder.0.join(name("one", two)), &whole).unwrap();
    assert_eq!(kept.read("one", two), None);
    // A write that broke off left only its own half beside it.
    std::fs::write(file.with_extension("tmp"), &whole[..50]).unwrap();
    std::fs::write(&file, &whole).unwrap();
    assert_eq!(kept.read("one", one), Some(copy(1000)));
  }

  #[test]
  fn past_the_limit_the_oldest_go_first() {
    let folder = Folder::new("limit");
    let kept = Kept::with(Some(folder.0.clone()), 3500);
    let address = |n: u64| format!("/w/1/p.html/{n}");
    for n in 0..3 {
      kept.keep("one", &address(n), &copy(1000));
      age(&folder, &name("one", &address(n)), Duration::from_secs(100 - n));
    }
    assert_eq!(folder.names().len(), 3);
    kept.keep("one", &address(3), &copy(1000));
    assert_eq!([0, 1, 2, 3].map(|n| kept.read("one", &address(n)).is_some()), [false, true, true, true]);
    // One that alone is more than a device should hold for it.
    kept.keep("one", &address(4), &copy(ONE + 1));
    assert_eq!(kept.read("one", &address(4)), None);
    assert_eq!(folder.names().len(), 3);
  }

  #[test]
  fn what_is_of_a_page_goes_after_a_day_and_the_kit_stays() {
    let folder = Folder::new("day");
    let kept = Kept::with(Some(folder.0.clone()), LIMIT);
    for address in ["/w/1/p.html/0", "/w/2/p.html/0", "/kit/v3/kit.js"] {
      kept.keep("one", address, &copy(10));
    }
    for address in ["/w/1/p.html/0", "/kit/v3/kit.js"] {
      age(&folder, &name("one", address), DAY);
    }
    assert_eq!(kept.read("one", "/w/1/p.html/0"), None);
    assert_eq!(folder.names().len(), 3);
    kept.sweep();
    assert_eq!(folder.names(), [name("one", "/kit/v3/kit.js"), name("one", "/w/2/p.html/0")]);
  }

  #[test]
  fn a_device_that_left_its_hub_keeps_nothing_not_even_what_still_came() {
    let folder = Folder::new("left");
    let kept = Kept::with(Some(folder.0.clone()), LIMIT);
    kept.keep("one", "/w/1/p.html/0", &copy(10));
    kept.leave("one");
    assert!(!folder.0.exists());
    kept.keep("one", "/w/1/p.html/1", &copy(10));
    assert!(!folder.0.exists());
    // Paired again.
    kept.keep("two", "/w/1/p.html/0", &copy(10));
    assert_eq!(folder.names().len(), 1);
  }

  #[test]
  fn all_of_one_page_goes_and_nothing_of_another() {
    let folder = Folder::new("page");
    let kept = Kept::with(Some(folder.0.clone()), LIMIT);
    for address in ["/w/1/p.html/0", "/w/1/p.html/1", "/w/12/p.html/0", "/kit/v3/kit.js"] {
      kept.keep("one", address, &copy(10));
    }
    kept.drop_page("/w/1/p.html/frame?ex=1");
    assert_eq!(folder.names(), [name("one", "/kit/v3/kit.js"), name("one", "/w/12/p.html/0")]);
    kept.drop_page("/w//p.html");
    kept.drop_page("/kit/v3/kit.js");
    assert_eq!(folder.names().len(), 2);
    kept.drop_one("one", "/kit/v3/kit.js");
    assert_eq!(folder.names().len(), 1);
  }
}
