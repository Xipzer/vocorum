// Photos and films he has picked and not sent yet, prepared in the order he is likely to need them: read out of the library,
// and hashed. Left a second after Send, a file that is only then prepared is not known to the hand-over while the app is still
// in front (away.rs), and every upload begins later than it could. One at a time, the newest first.
//
// The page names all that lie in his message boxes each time that changes (photos_ready). What is not named any more goes,
// except where an upload has it: it is kept for as long as somebody holds it.

#![cfg_attr(not(target_os = "ios"), allow(dead_code))]

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::{watch, Semaphore, SemaphorePermit};

/// Of all of them together. A film is a clone of the library's own file and takes no room, a photo as a JPEG some MB: this is
/// for films that cannot be cloned, and small beside what a phone needs free to work at all.
const MOST: u64 = 1024 * 1024 * 1024;

/// Uploads at once of what is not prepared: each writes a file on the phone first, so ten ticked films never fill it at the
/// same time. A film keeps its room until the hub has it. A photo needs it only while it is written: all of a message are
/// ready in some seconds then, and with iOS if he leaves.
pub struct Rooms {
  films: Semaphore,
  photos: Semaphore,
}

impl Rooms {
  pub const fn new() -> Rooms {
    Rooms { films: Semaphore::const_new(2), photos: Semaphore::const_new(2) }
  }

  /// By the name it is sent under, before anything is read. What does not say what it is counts as a film.
  pub fn of(&self, filename: Option<&str>) -> &Semaphore {
    let photo = filename.and_then(|name| name.rsplit_once('.')).is_some_and(|(_, ext)| ["jpg", "jpeg", "png", "gif", "heic", "webp"].contains(&ext.to_ascii_lowercase().as_str()));
    if photo { &self.photos } else { &self.films }
  }

  /// Whether it keeps its room, now that it is written.
  pub fn keeps(content_type: &str) -> bool {
    !content_type.starts_with("image/")
  }
}

struct Shelf<T> {
  /// The newest last.
  wanted: Vec<String>,
  kept: HashMap<String, (u64, Arc<T>)>,
  /// Not to be had, or no room: not tried again until there is more room.
  passed: HashSet<String>,
  now: Option<String>,
}

pub struct Ready<T> {
  shelf: Mutex<Shelf<T>>,
  turn: watch::Sender<()>,
}

impl<T> Default for Ready<T> {
  fn default() -> Self {
    Ready { shelf: Mutex::new(Shelf { wanted: Vec::new(), kept: HashMap::new(), passed: HashSet::new(), now: None }), turn: Default::default() }
  }
}

/// Two pages may name a photo alike.
fn named(of: &str, id: &str) -> String {
  format!("{of} {id}")
}

impl<T> Ready<T> {
  fn shelf(&self) -> MutexGuard<'_, Shelf<T>> {
    self.shelf.lock().unwrap_or_else(|e| e.into_inner())
  }

  /// All that the page `of` wants, the newest last. `work` does it.
  pub fn want(&self, of: &str, ids: &[String]) {
    let mut shelf = self.shelf();
    let mine = named(of, "");
    shelf.wanted.retain(|name| !name.starts_with(&mine));
    shelf.wanted.extend(ids.iter().map(|id| named(of, id)));
    let Shelf { wanted, kept, passed, .. } = &mut *shelf;
    let had = kept.len();
    kept.retain(|name, _| wanted.contains(name));
    if kept.len() < had {
      passed.clear();
    }
    passed.retain(|name| wanted.contains(name));
  }

  /// `prepare`: one of them by its id, with its size; none where it is not to be had now.
  pub async fn work<F: Future<Output = Option<(u64, T)>>>(&self, prepare: impl Fn(String) -> F) {
    loop {
      let next = {
        let mut shelf = self.shelf();
        if shelf.now.is_some() {
          return;
        }
        let next = shelf.wanted.iter().rev().find(|name| !shelf.kept.contains_key(*name) && !shelf.passed.contains(*name)).cloned();
        shelf.now.clone_from(&next);
        next
      };
      let Some(name) = next else { return };
      let made = prepare(name.split_once(' ').map(|(_, id)| id).unwrap_or_default().to_string()).await;
      {
        let mut shelf = self.shelf();
        shelf.now = None;
        shelf.put(name, made);
      }
      self.turn.send_replace(());
    }
  }

  /// This one, if it is prepared or just being so.
  pub async fn take(&self, of: &str, id: &str) -> Option<Arc<T>> {
    let (name, mut turn) = (named(of, id), self.turn.subscribe());
    loop {
      {
        let shelf = self.shelf();
        if let Some((_, one)) = shelf.kept.get(&name) {
          return Some(one.clone());
        }
        if shelf.now.as_ref() != Some(&name) || !shelf.wanted.contains(&name) {
          return None;
        }
      }
      let _ = turn.changed().await;
    }
  }

  /// One that is not prepared needs room of its own on the phone: that room as soon as there is some, or none once it is
  /// prepared meanwhile.
  pub async fn room<'a>(&self, of: &str, id: &str, rooms: &'a Semaphore) -> Option<SemaphorePermit<'a>> {
    let (name, mut turn) = (named(of, id), self.turn.subscribe());
    let comes = async {
      while !self.shelf().kept.contains_key(&name) {
        let _ = turn.changed().await;
      }
    };
    tokio::select! {
      biased;
      _ = comes => None,
      room = rooms.acquire() => room.ok(),
    }
  }

  /// It is not what he sees any more: prepared anew the next time.
  pub fn drop_one(&self, of: &str, id: &str) {
    self.shelf().kept.remove(&named(of, id));
  }
}

impl<T> Shelf<T> {
  fn put(&mut self, name: String, made: Option<(u64, T)>) {
    let Some(place) = self.wanted.iter().position(|one| *one == name) else { return };
    let Some((size, one)) = made.filter(|(size, _)| *size <= MOST) else {
      self.passed.insert(name);
      return;
    };
    // The older ones make room, never a newer one.
    let mut used: u64 = self.kept.values().map(|(size, _)| size).sum();
    for older in self.wanted[..place].to_vec() {
      if used + size <= MOST {
        break;
      }
      if let Some((freed, _)) = self.kept.remove(&older) {
        used -= freed;
        self.passed.insert(older);
      }
    }
    if used + size > MOST {
      self.passed.insert(name);
    } else {
      self.kept.insert(name, (size, Arc::new(one)));
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::cell::RefCell;
  use std::time::Duration;

  const MB: u64 = 1024 * 1024;

  fn ids(of: &[&str]) -> Vec<String> {
    of.iter().map(|id| id.to_string()).collect()
  }

  #[tokio::test]
  async fn the_newest_is_prepared_first_and_each_once() {
    let (ready, made) = (Ready::default(), RefCell::new(Vec::new()));
    let prepare = |id: String| {
      made.borrow_mut().push(id.clone());
      async move { (id != "in iCloud").then_some((MB, id)) }
    };
    ready.want("own", &ids(&["a", "in iCloud", "b"]));
    ready.work(prepare).await;
    ready.want("own", &ids(&["a", "in iCloud", "b", "c"]));
    ready.work(prepare).await;
    assert_eq!(*made.borrow(), ["b", "in iCloud", "a", "c"]);
    assert_eq!(ready.take("own", "a").await.as_deref(), Some(&"a".to_string()));
    assert!(ready.take("own", "in iCloud").await.is_none() && ready.take("own", "unknown").await.is_none());
  }

  #[tokio::test]
  async fn what_is_not_named_any_more_goes_but_not_from_an_upload_nor_from_another_hub() {
    let ready = Ready::default();
    let prepare = |id: String| async move { Some((MB, id)) };
    ready.want("own", &ids(&["a", "b"]));
    ready.want("h2", &ids(&["a"]));
    ready.work(prepare).await;
    let sending = ready.take("own", "a").await.unwrap();
    ready.want("own", &[]);
    assert!(ready.take("own", "a").await.is_none() && ready.take("own", "b").await.is_none() && ready.take("h2", "a").await.is_some());
    assert_eq!((Arc::strong_count(&sending), sending.as_str()), (1, "a"));
  }

  #[tokio::test]
  async fn the_older_ones_make_room_and_nothing_goes_over_the_limit() {
    let ready = Ready::default();
    let prepare = |id: String| async move { Some((id.parse::<u64>().unwrap() * MB, id)) };
    ready.want("own", &ids(&["500", "400"]));
    ready.work(prepare).await;
    ready.want("own", &ids(&["500", "400", "300", "2000"]));
    ready.work(prepare).await;
    let mut here = Vec::new();
    for id in ["500", "400", "300", "2000"] {
      here.push(ready.take("own", id).await.is_some());
    }
    assert_eq!(here, [false, true, true, false]);
    // One goes, and there is room again.
    ready.want("own", &ids(&["500", "300", "2000"]));
    ready.work(prepare).await;
    assert!(ready.take("own", "500").await.is_some());
  }

  #[tokio::test]
  async fn what_is_not_prepared_waits_for_room_and_goes_without_once_it_is() {
    let (ready, rooms) = (Ready::default(), Semaphore::new(1));
    let prepare = |id: String| async move { (id != "in iCloud").then_some((MB, id)) };
    ready.want("own", &ids(&["a", "in iCloud"]));
    let taken = ready.room("own", "a", &rooms).await;
    assert!(taken.is_some());
    let waits = |id: &'static str| tokio::time::timeout(Duration::from_millis(50), ready.room("own", id, &rooms));
    assert!(waits("a").await.is_err());
    let (_, a) = tokio::join!(ready.work(prepare), waits("a"));
    assert!(matches!(a, Ok(None)));
    assert!(waits("in iCloud").await.is_err());
    drop(taken);
    assert!(matches!(waits("in iCloud").await, Ok(Some(_))));
  }

  #[test]
  fn photos_do_not_wait_for_films() {
    let rooms = Rooms::new();
    let _films = [rooms.of(Some("a.mov")).try_acquire().unwrap(), rooms.of(None).try_acquire().unwrap()];
    assert!(rooms.of(Some("b.MP4")).try_acquire().is_err() && rooms.of(Some("SPOILER_c.JPG")).try_acquire().is_ok());
    assert!(Rooms::keeps("video/quicktime") && !Rooms::keeps("image/jpeg"));
  }

  #[tokio::test]
  async fn send_waits_for_the_one_just_being_prepared_and_one_taken_out_meanwhile_is_not_kept() {
    let ready = Arc::new(Ready::default());
    let slowly = |id: String| async move {
      tokio::time::sleep(Duration::from_millis(100)).await;
      Some((MB, id))
    };
    ready.want("own", &ids(&["a"]));
    let (_, taken) = tokio::join!(ready.work(slowly), async {
      tokio::time::sleep(Duration::from_millis(20)).await;
      ready.take("own", "a").await
    });
    assert!(taken.is_some());
    ready.want("own", &ids(&["b"]));
    tokio::join!(ready.work(slowly), async {
      tokio::time::sleep(Duration::from_millis(20)).await;
      ready.want("own", &[]);
    });
    assert!(ready.shelf().kept.is_empty());
  }
}
