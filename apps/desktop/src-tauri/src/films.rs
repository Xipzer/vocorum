// An attached film in the computer's own player, for one this app has no decoder for (the page offers it
// under "open-video"). Only a film by its name: nothing else a message carries is ever opened by the
// system. The copy lies in the app's cache, by the attachment's id, so a second press opens the same one;
// copies older than a day go at the next.

/// The id and the file name of an attachment that is a film, from its path on the hub.
#[cfg(any(desktop, test))]
fn film(path: &str) -> Option<(String, String)> {
  let mut parts = path.split(['?', '#']).next()?.strip_prefix("/attachments/")?.split('/');
  let (id, name) = (parts.next()?, crate::download_name(parts.next()?));
  let kind = name.rsplit_once('.')?.1.to_ascii_lowercase();
  let known = matches!(kind.as_str(), "mp4" | "m4v" | "mov" | "webm" | "mkv" | "avi" | "3gp" | "mpg" | "mpeg" | "ogv");
  (parts.next().is_none() && !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) && known).then(|| (id.to_string(), name))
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

#[cfg(desktop)]
#[tauri::command]
pub async fn open_video(app: tauri::AppHandle, state: tauri::State<'_, crate::State>, path: String) -> Result<(), String> {
  use tauri::Manager;
  let (id, name) = film(&path).ok_or("Only a video can be opened")?;
  let films = match crate::data_dir() {
    Some(dir) => dir,
    None => app.path().app_cache_dir().map_err(|e| e.to_string())?,
  }
  .join("films");
  clear_old(&films, &id);
  let dir = films.join(&id);
  let file = dir.join(&name);
  if !file.exists() {
    let hub = state.hub().ok_or("Not signed in")?;
    let response = hub.send(reqwest::Method::GET, &path, Default::default(), bytes::Bytes::new()).await.map_err(|e| e.message())?;
    if !response.status().is_success() {
      return Err(crate::hub::refused_words(response.status(), &[]));
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let part = dir.join("part");
    if let Err(e) = crate::save(response, &part).await.and_then(|()| std::fs::rename(&part, &file)) {
      let _ = std::fs::remove_file(&part);
      return Err(e.to_string());
    }
  }
  let file = file.to_string_lossy().into_owned();
  tauri::async_runtime::spawn_blocking(move || crate::outside::open_now(&app, &file)).await.map_err(|e| e.to_string())?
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
