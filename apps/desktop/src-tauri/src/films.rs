// An attached film in the computer's own player, for one this app has no decoder for (the page offers it
// under "open-video"). Only a film by its name: nothing else a message carries is ever opened by the
// system. The copy lies in the app's cache, by the attachment's id, so a second press opens the same one;
// copies older than a day go at the next, and every hour while the app runs. All of them go when this device leaves its
// hub: they came from it, and another hub's film may have the same id.

#[cfg(desktop)]
use crate::homes::Home;

/// The id and the file name of an attachment that is a film, from its path on the hub.
#[cfg(any(desktop, test))]
fn film(path: &str) -> Option<(String, String)> {
  let (id, name) = crate::attachment(path)?;
  let kind = name.rsplit_once('.')?.1.to_ascii_lowercase();
  let known = matches!(kind.as_str(), "mp4" | "m4v" | "mov" | "webm" | "mkv" | "avi" | "3gp" | "mpg" | "mpeg" | "ogv");
  known.then_some((id, name))
}

#[cfg(desktop)]
fn clear_old(dir: &std::path::Path, keep: &str) {
  for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
    let old = entry.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|t| t.as_secs() > 24 * 3600);
    if old && entry.file_name() != keep {
      let _ = std::fs::remove_dir_all(entry.path());
    }
  }
}

/// A copy opened again is one of today: its folder's own time says so, and that changes with what lies in it.
#[cfg(desktop)]
fn used(dir: &std::path::Path) {
  let mark = dir.join("opened");
  let _ = std::fs::write(&mark, b"").and_then(|()| std::fs::remove_file(&mark));
}

#[cfg(desktop)]
fn folder(home: &Home) -> Option<std::path::PathBuf> {
  crate::homes::cache_folder(&home.app, crate::homes::FILMS, &home.label)
}

/// Nobody may ever press again, and the app may run for weeks, so the old copies of every hub go here too.
#[cfg(desktop)]
pub fn watch(app: &tauri::AppHandle) {
  let app = app.clone();
  tauri::async_runtime::spawn(clear_each(std::time::Duration::from_secs(3600), move || crate::homes::shell(&app).all().iter().filter_map(folder).collect()));
}

#[cfg(desktop)]
async fn clear_each(round: std::time::Duration, folders: impl Fn() -> Vec<std::path::PathBuf>) {
  loop {
    let folders = folders();
    let _ = tokio::task::spawn_blocking(move || folders.iter().for_each(|dir| clear_old(dir, ""))).await;
    tokio::time::sleep(round).await;
  }
}

/// This device leaves its hub.
#[cfg(desktop)]
pub fn forget(home: &Home) {
  if let Some(dir) = folder(home) {
    let _ = std::fs::remove_dir_all(dir);
  }
}

// A whole copy takes its name, once: a second press while the first still loads (the chat and the viewer
// each have the button) must not write over the film that is playing.
#[cfg(desktop)]
fn settle(part: &std::path::Path, file: &std::path::Path) -> std::io::Result<()> {
  if file.exists() { std::fs::remove_file(part) } else { std::fs::rename(part, file) }
}

#[cfg(desktop)]
#[tauri::command]
pub async fn open_video(home: Home, path: String) -> Result<(), String> {
  static PRESS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
  let (id, name) = film(&path).ok_or("Only a video can be opened")?;
  let films = folder(&home).ok_or("There is no place for the copy")?;
  clear_old(&films, &id);
  let dir = films.join(&id);
  let file = dir.join(&name);
  if file.exists() {
    used(&dir);
  } else {
    let hub = home.hub().ok_or("Not signed in")?;
    let response = hub.send(reqwest::Method::GET, &path, Default::default(), bytes::Bytes::new()).await.map_err(|e| e.message())?;
    if !response.status().is_success() {
      return Err(crate::hub::refused_words(response.status(), &[]));
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let part = dir.join(format!("part-{}", PRESS.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    if let Err(e) = crate::save(response, &part).await.and_then(|()| settle(&part, &file)) {
      let _ = std::fs::remove_file(&part);
      return Err(e.to_string());
    }
  }
  let file = file.to_string_lossy().into_owned();
  tauri::async_runtime::spawn_blocking(move || crate::outside::open_now(&home.app, &file)).await.map_err(|e| e.to_string())?
}

#[cfg(not(desktop))]
#[tauri::command]
pub async fn open_video(_path: String) -> Result<(), String> {
  Err("Not available here".into())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_a_film_is_opened() {
    assert_eq!(film("/attachments/12/a%20film.MOV?x=1"), Some(("12".into(), "a film.MOV".into())));
    for no in ["/attachments/12/a.sh", "/attachments/12/a.mp4.desktop", "/attachments/12/mp4", "/attachments/x/a.mp4", "/attachments/../a.mp4", "/attachments/12/b/a.mp4", "/client/12/a.mp4", "https://x/attachments/12/a.mp4"] {
      assert_eq!(film(no), None, "{no}");
    }
    assert_eq!(film("/attachments/12/..%2F..%2Fa.mp4").unwrap().1, "_.._a.mp4");
  }

  #[cfg(desktop)]
  #[test]
  fn a_second_press_leaves_the_film_that_plays() {
    let dir = std::env::temp_dir().join(format!("vocorum-film-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (one, two, file) = (dir.join("part-0"), dir.join("part-1"), dir.join("a.mp4"));
    std::fs::write(&one, "first").unwrap();
    std::fs::write(&two, "second").unwrap();
    settle(&one, &file).unwrap();
    settle(&two, &file).unwrap();
    let left = (std::fs::read_to_string(&file).unwrap(), two.exists());
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(left, ("first".into(), false));
  }

  #[cfg(desktop)]
  #[tokio::test]
  async fn copies_go_also_while_the_app_runs_on() {
    let dir = std::env::temp_dir().join(format!("vocorum-films-on-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("1")).unwrap();
    let of = dir.clone();
    let clears = tokio::spawn(clear_each(std::time::Duration::from_millis(50), move || vec![of.clone()]));
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let today = dir.join("1").exists();
    let days_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3 * 24 * 3600);
    std::fs::File::open(dir.join("1")).unwrap().set_modified(days_ago).unwrap();
    for _ in 0..200 {
      if !dir.join("1").exists() {
        break;
      }
      tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let later = dir.join("1").exists();
    clears.abort();
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!((today, later), (true, false));
  }

  #[cfg(all(desktop, unix))]
  #[test]
  fn a_copy_opened_again_stays_for_another_day() {
    let dir = std::env::temp_dir().join(format!("vocorum-films-again-{}", std::process::id()));
    let days_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3 * 24 * 3600);
    for id in ["1", "2"] {
      std::fs::create_dir_all(dir.join(id)).unwrap();
      std::fs::File::open(dir.join(id)).unwrap().set_modified(days_ago).unwrap();
    }
    used(&dir.join("1"));
    clear_old(&dir, "");
    let left = (dir.join("1").exists(), dir.join("2").exists());
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(left, (true, false));
  }

  #[cfg(desktop)]
  #[test]
  fn copies_of_other_days_go() {
    let dir = std::env::temp_dir().join(format!("vocorum-films-{}", std::process::id()));
    for id in ["1", "2", "3"] {
      std::fs::create_dir_all(dir.join(id)).unwrap();
    }
    let days_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3 * 24 * 3600);
    for id in ["1", "2"] {
      std::fs::File::open(dir.join(id)).unwrap().set_modified(days_ago).unwrap();
    }
    clear_old(&dir, "2");
    let left = ["1", "2", "3"].map(|id| dir.join(id).exists());
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(left, [false, true, true]);
  }
}
