// A film or sound that plays is read from pieces kept here. Apple's player asks for every short run of picture and of
// sound by itself, some 90 to 100 times for each second of a film, and one after the other: each was a trip to the hub, so
// the film ran no faster than the line could make that many (at 40 a second, less than half its speed, the sound gone).
// Now the hub is asked for whole pieces, the next ones before they are needed.
//
// An answer waits only until its own bytes are here, never for the rest of its piece, so nothing starts later than
// without this. What the hub does not give as a piece goes the plain way, and its answer with it.
//
// Kept in memory only, KEPT pieces at most. The hub says who may read a file, so a piece answers for it no longer than
// FRESH after it came, however often it is read. Then the hub is asked for one byte of the file: it gives that only to one who
// may still read it, and the pieces answer for as long again. A film played once more a few minutes later, or one that goes round
// and round, was fetched whole each time. All go once nothing was read for REST, and when this device leaves its hub.
// A request that says anything of its own to the hub, as one in a look at the hub as a guest does, never comes here (protocol.rs).

use crate::hub::HubError;
use crate::line::Carried;
use reqwest::{header, header::HeaderMap, header::HeaderValue, StatusCode};
use std::collections::VecDeque;
use std::future::Future;
use std::ops::RangeInclusive;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::watch;

const PIECE: u64 = 256 * 1024;
const AHEAD: u64 = 4;
const KEPT: usize = 32;
const REST: Duration = Duration::from_secs(600);
const FRESH: Duration = Duration::from_secs(60);

fn lock<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
  of.lock().unwrap_or_else(|e| e.into_inner())
}

/// The bytes a request asks for, where it names both ends and they are few. An open or a long one is a piece itself.
fn wanted(range: &str) -> Option<(u64, u64)> {
  let (start, end) = range.strip_prefix("bytes=")?.split_once('-')?;
  let number = |text: &str| text.bytes().all(|b| b.is_ascii_digit()).then(|| text.parse::<u64>().ok()).flatten();
  let (start, end) = (number(start)?, number(end)?);
  (start <= end && end - start < PIECE).then_some((start, end))
}

/// The size of the whole file, from "bytes 0-9/100".
pub fn total(content_range: &HeaderValue) -> Option<u64> {
  content_range.to_str().ok()?.rsplit_once('/')?.1.parse().ok()
}

/// What the hub said with a piece.
#[derive(Clone)]
struct Head {
  total: u64,
  headers: HeaderMap,
}

#[derive(Default)]
struct Come {
  head: Option<Head>,
  bytes: Vec<u8>,
  /// Since when nothing more comes.
  over: Option<Instant>,
}

/// One piece, as it comes in.
struct Piece {
  come: watch::Sender<Come>,
}

impl Piece {
  fn new() -> Arc<Piece> {
    Arc::new(Piece { come: watch::Sender::new(Come::default()) })
  }
  fn begins(&self, total: u64, headers: HeaderMap) {
    self.come.send_modify(|c| c.head = Some(Head { total, headers }));
  }
  fn adds(&self, bytes: &[u8]) {
    self.come.send_modify(|c| c.bytes.extend_from_slice(bytes));
  }
  fn ends(&self) {
    self.come.send_if_modified(|c| c.over.is_none() && c.over.replace(Instant::now()).is_none());
  }
  fn over(&self) -> bool {
    self.come.borrow().over.is_some()
  }
  /// It broke off.
  fn broke(&self, index: u64) -> bool {
    let c = self.come.borrow();
    c.over.is_some() && !c.head.as_ref().is_some_and(|h| c.bytes.len() as u64 == PIECE.min(h.total.saturating_sub(index * PIECE)))
  }
  /// It came, or the hub was last asked about it, too long ago.
  fn old(&self) -> bool {
    self.come.borrow().over.is_some_and(|at| at.elapsed() >= FRESH)
  }
  fn stale(&self, index: u64) -> bool {
    self.old() || self.broke(index)
  }
  /// Of the file as the hub's answer names it: as large, and with the hub's own mark for what is in it, or one that never
  /// changes under its name. That is so of what is attached to a message; of others the hub says it.
  fn of(&self, path: &str, said: &HeaderMap) -> bool {
    let mark = said.get(header::ETAG);
    let stays = || path.starts_with("/attachments/") || said.get(header::CACHE_CONTROL).and_then(|rule| rule.to_str().ok()).is_some_and(|rule| rule.contains("immutable"));
    let same = |head: &Head| said.get(header::CONTENT_RANGE).and_then(total) == Some(head.total) && head.headers.get(header::ETAG) == mark;
    self.come.borrow().head.as_ref().is_some_and(same) && (mark.is_some() || stays())
  }
  /// The hub was asked about it just now.
  fn renew(&self) {
    self.come.send_modify(|c| c.over = c.over.map(|_| Instant::now()));
  }

  /// Its bytes `from..to`, as far as the file goes, once they are here.
  async fn read(&self, index: u64, from: u64, to: u64) -> Option<(Head, Vec<u8>)> {
    let mut come = self.come.subscribe();
    let upto = |c: &Come| c.head.as_ref().map(|h| to.min(h.total.saturating_sub(index * PIECE)));
    let c = come.wait_for(|c| c.over.is_some() || upto(c).is_some_and(|to| c.bytes.len() as u64 >= to)).await.ok()?;
    let part = c.bytes.get(from as usize..upto(&c)? as usize)?.to_vec();
    Some((c.head.clone()?, part))
  }
}

struct Kept {
  path: String,
  index: u64,
  piece: Arc<Piece>,
}

#[derive(Default)]
struct Shelf {
  /// The one read last stands last.
  kept: VecDeque<Kept>,
  read: Option<Instant>,
  swept: bool,
}

#[derive(Default)]
pub struct Pieces(Arc<Mutex<Shelf>>, Asks);

/// Whether a file is still his is asked by one at a time: a player asks for many parts at once.
struct Asks {
  /// When the hub last could not be asked.
  turn: tokio::sync::Mutex<Option<Instant>>,
  /// Each new line to the hub.
  line: watch::Sender<()>,
}
impl Default for Asks {
  fn default() -> Asks {
    Asks { turn: Default::default(), line: watch::Sender::new(()) }
  }
}

impl Pieces {
  pub fn forget(&self) {
    lock(&self.0).kept.clear();
  }

  /// The line to the hub is a new one. What still comes over the old may never end: who waits for it asks again.
  pub fn renewed(&self) {
    self.1.line.send_replace(());
    for kept in &lock(&self.0).kept {
      kept.piece.ends();
    }
  }

  /// Something of it was read here, and not long ago.
  pub fn played(&self, path: &str) -> bool {
    lock(&self.0).kept.iter().any(|k| k.path == path && k.piece.come.borrow().head.is_some())
  }

  fn has(&self, path: &str, index: u64) -> bool {
    lock(&self.0).kept.iter().any(|k| k.index == index && k.path == path && !k.piece.stale(index))
  }

  /// One of these pieces of it is here whole, and answers only once the hub was asked again.
  fn old(&self, path: &str, needed: RangeInclusive<u64>) -> bool {
    lock(&self.0).kept.iter().any(|k| needed.contains(&k.index) && k.path == path && k.piece.old() && !k.piece.broke(k.index))
  }

  /// What the hub said about the file: his still, all that is here of it answers for as long again. Nothing: not his any more.
  fn said(&self, path: &str, said: Option<&HeaderMap>) {
    lock(&self.0).kept.retain(|k| {
      if k.path != path || !k.piece.over() {
        return true;
      }
      let holds = !k.piece.broke(k.index) && said.is_some_and(|said| k.piece.of(path, said));
      if holds {
        k.piece.renew();
      }
      holds
    });
  }

  /// Asks the hub about a file where a piece that is needed is old. False: it is not there, so nobody can say.
  async fn asked<A: Future<Output = Result<Carried, HubError>>>(&self, path: &str, needed: RangeInclusive<u64>, ask: impl FnOnce(HeaderMap) -> A) -> bool {
    let old = || self.old(path, needed.clone());
    if !old() {
      return true;
    }
    let began = Instant::now();
    let mut away = self.1.turn.lock().await;
    if !old() {
      return true;
    }
    // Who waited for his turn meanwhile does not wait for the same hub once more.
    if away.is_some_and(|at| at >= began) {
      return false;
    }
    let mut line = self.1.line.subscribe();
    let said = async {
      let mut answer = match ask(HeaderMap::from_iter([(header::RANGE, HeaderValue::from_static("bytes=0-0"))])).await {
        Err(HubError::Removed(_) | HubError::NotAMember(_)) => {
          self.said(path, None);
          return true;
        }
        // No word about the file: what is here stays, and answers nothing until there is one.
        Err(_) => return false,
        // Of a hub that restarts, or of what stands before it.
        Ok(answer) if matches!(answer.status(), StatusCode::BAD_GATEWAY | StatusCode::SERVICE_UNAVAILABLE | StatusCode::GATEWAY_TIMEOUT) => return false,
        Ok(answer) => answer,
      };
      self.said(path, Some(answer.headers()).filter(|_| answer.status() == StatusCode::PARTIAL_CONTENT));
      let _ = answer.chunk().await;
      true
    };
    let said = tokio::select! { said = said => said, _ = line.changed() => !old() };
    if !said {
      *away = Some(Instant::now());
    }
    said
  }

  /// A minute goes by.
  #[cfg(test)]
  pub fn ages(&self) {
    lock(&self.0).kept.iter().for_each(|k| k.piece.come.send_modify(|c| c.over = c.over.map(|at| at - FRESH)));
  }

  /// The piece, and whether it is new: then whoever asked has it fetched.
  fn piece(&self, path: &str, index: u64) -> (Arc<Piece>, bool) {
    let mut shelf = lock(&self.0);
    let at = shelf.kept.iter().position(|k| k.index == index && k.path == path);
    let old = at.and_then(|at| shelf.kept.remove(at)).filter(|k| !k.piece.stale(index));
    let new = old.is_none();
    let kept = old.unwrap_or_else(|| Kept { path: path.to_string(), index, piece: Piece::new() });
    let piece = kept.piece.clone();
    shelf.kept.push_back(kept);
    while shelf.kept.len() > KEPT {
      shelf.kept.pop_front();
    }
    (piece, new)
  }

  /// The bytes `start..=end` of a file, and what the hub says of it. None: not from here. `fetch` has a piece come in.
  async fn read(&self, path: &str, start: u64, end: u64, fetch: impl Fn(u64, Arc<Piece>)) -> Option<(Head, Vec<u8>)> {
    let get = |index| {
      let (piece, new) = self.piece(path, index);
      if new {
        fetch(index, piece.clone());
      }
      piece
    };
    let (first, last) = (start / PIECE, end / PIECE);
    let (head, mut bytes) = get(first).read(first, start % PIECE, if last > first { PIECE } else { end % PIECE + 1 }).await?;
    if bytes.is_empty() {
      return None;
    }
    if last > first && last * PIECE < head.total {
      bytes.extend(get(last).read(last, 0, end % PIECE + 1).await?.1);
    }
    // He plays on, and has not only looked at how long it is or gone to a place in it: the next ones too.
    if last > 0 && self.has(path, last - 1) {
      for index in (last + 1..=last + AHEAD).take_while(|index| index * PIECE < head.total) {
        if !self.has(path, index) {
          get(index);
        }
      }
    }
    Some((head, bytes))
  }

  /// Nothing is read any more: the memory goes back.
  fn sweep(&self) {
    let mut shelf = lock(&self.0);
    shelf.read = Some(Instant::now());
    if std::mem::replace(&mut shelf.swept, true) {
      return;
    }
    let shelf = self.0.clone();
    tauri::async_runtime::spawn(async move {
      let mut left = REST;
      while !left.is_zero() {
        tokio::time::sleep(left).await;
        let mut shelf = lock(&shelf);
        left = shelf.read.map_or(Duration::ZERO, |at| REST.saturating_sub(at.elapsed()));
        if left.is_zero() {
          shelf.kept.clear();
          shelf.swept = false;
        }
      }
    });
  }
}

/// Has a piece come in, with the hub's answer to `ask` for its bytes.
async fn fetch<A: Future<Output = Result<Carried, HubError>>>(ask: impl FnOnce(HeaderMap) -> A, index: u64, piece: Arc<Piece>) {
  let range = format!("bytes={}-{}", index * PIECE, (index + 1) * PIECE - 1);
  let asked = HeaderMap::from_iter([(header::RANGE, HeaderValue::from_str(&range).expect("digits"))]);
  if let Ok(mut answer) = ask(asked).await {
    let size = answer.headers().get(header::CONTENT_RANGE).and_then(total);
    if let (StatusCode::PARTIAL_CONTENT, Some(size)) = (answer.status(), size) {
      piece.begins(size, answer.headers().clone());
      while let Ok(Some(bytes)) = answer.chunk().await {
        if piece.over() {
          return;
        }
        piece.adds(&bytes);
      }
    }
  }
  piece.ends();
}

impl Pieces {
  /// A part of a file, with the hub's own headers for it. `ask` asks the hub for the file with these headers.
  pub async fn part<A>(&self, path: &str, range: &str, ask: impl Fn(HeaderMap) -> A + Clone + Send + 'static) -> Option<(HeaderMap, Vec<u8>)>
  where
    A: Future<Output = Result<Carried, HubError>> + Send + 'static,
  {
    let (start, end) = wanted(range)?;
    self.sweep();
    if !self.asked(path, start / PIECE..=end / PIECE, ask.clone()).await {
      return None;
    }
    let come = |index, piece| {
      tauri::async_runtime::spawn(fetch(ask.clone(), index, piece));
    };
    let (head, bytes) = self.read(path, start, end, come).await?;
    let mut headers = head.headers;
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(bytes.len()));
    headers.insert(header::CONTENT_RANGE, HeaderValue::from_str(&format!("bytes {start}-{}/{}", start + bytes.len() as u64 - 1, head.total)).ok()?);
    Some((headers, bytes))
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::atomic::{AtomicUsize, Ordering};

  fn file(size: u64) -> Vec<u8> {
    (0..size).map(|n| (n * 31 % 251) as u8).collect()
  }

  /// A hub that gives every piece at once, and which ones it was asked for.
  fn gives<'a>(file: &'a [u8], asked: &'a Mutex<Vec<u64>>) -> impl Fn(u64, Arc<Piece>) + 'a {
    move |index, piece| {
      lock(asked).push(index);
      let from = (index * PIECE) as usize;
      if from < file.len() {
        piece.begins(file.len() as u64, HeaderMap::new());
        piece.adds(&file[from..file.len().min(from + PIECE as usize)]);
      }
      piece.ends();
    }
  }

  #[test]
  fn only_a_short_part_with_both_ends_is_read_from_pieces() {
    assert_eq!(wanted("bytes=0-1"), Some((0, 1)));
    assert_eq!(wanted("bytes=5-262148"), Some((5, 262_148)));
    for no in ["bytes=5-262149", "bytes=0-", "bytes=-5", "bytes=9-3", "bytes=0-1,4-5", "bytes=+1-2", "items=0-1", ""] {
      assert_eq!(wanted(no), None, "{no}");
    }
    assert_eq!(total(&HeaderValue::from_static("bytes 0-9/100")), Some(100));
    assert_eq!(total(&HeaderValue::from_static("bytes 0-9/*")), None);
  }

  #[tokio::test]
  async fn a_film_read_in_crumbs_is_asked_for_once_a_piece_and_comes_whole() {
    let (film, asked, pieces) = (file(9 * PIECE + 77), Mutex::default(), Pieces::default());
    let (mut at, mut crumbs, mut read) = (0, 0, Vec::new());
    while at < film.len() as u64 {
      // The player's last ask reaches past the end.
      let (_, bytes) = pieces.read("/a", at, at + 4999, gives(&film, &asked)).await.unwrap();
      at += bytes.len() as u64;
      read.extend(bytes);
      crumbs += 1;
    }
    assert!(read == film);
    assert_eq!(crumbs, 472);
    assert_eq!(*lock(&asked), (0..10).collect::<Vec<_>>());
  }

  #[tokio::test]
  async fn the_next_pieces_come_before_they_are_read_but_not_for_a_look_or_a_jump() {
    let (film, asked, pieces) = (file(40 * PIECE), Mutex::default(), Pieces::default());
    pieces.read("/a", 0, 1, gives(&film, &asked)).await.unwrap();
    pieces.read("/a", 20 * PIECE, 20 * PIECE + 9, gives(&film, &asked)).await.unwrap();
    assert_eq!(*lock(&asked), [0, 20]);
    pieces.read("/a", 21 * PIECE - 5, 21 * PIECE + 4, gives(&film, &asked)).await.unwrap();
    assert_eq!(*lock(&asked), [0, 20, 21, 22, 23, 24, 25]);
  }

  #[tokio::test]
  async fn a_part_is_given_as_soon_as_its_own_bytes_are_here() {
    let pieces = Pieces::default();
    let coming = Mutex::new(None);
    let start = |_, piece: Arc<Piece>| {
      piece.begins(PIECE, HeaderMap::new());
      piece.adds(&[7; 100]);
      *lock(&coming) = Some(piece);
    };
    assert_eq!(pieces.read("/a", 90, 99, start).await.unwrap().1, [7; 10]);
    let more = pieces.read("/a", 95, 104, |_, _| panic!("asked twice"));
    tokio::pin!(more);
    assert!(tokio::time::timeout(Duration::from_millis(20), &mut more).await.is_err());
    lock(&coming).as_ref().unwrap().adds(&[8; 5]);
    assert_eq!(more.await.unwrap().1, [7, 7, 7, 7, 7, 8, 8, 8, 8, 8]);
  }

  #[tokio::test]
  async fn a_piece_that_broke_off_is_not_kept_and_goes_the_plain_way() {
    let (film, asked, pieces) = (file(1000), Mutex::default(), Pieces::default());
    let breaks = |_, piece: Arc<Piece>| {
      piece.begins(1000, HeaderMap::new());
      piece.adds(&film[..100]);
      piece.ends();
    };
    assert_eq!(pieces.read("/a", 0, 99, breaks).await.unwrap().1, film[..100]);
    assert!(pieces.read("/a", 0, 199, |_, piece| piece.ends()).await.is_none());
    assert_eq!(pieces.read("/a", 0, 199, gives(&film, &asked)).await.unwrap().1, film[..200]);
    // Past its end there is nothing: the hub's own answer says so.
    assert!(pieces.read("/a", 1000, 1001, gives(&film, &asked)).await.is_none());
    assert_eq!(*lock(&asked), [0]);
  }

  #[tokio::test]
  async fn a_piece_is_asked_for_again_a_minute_after_it_came_however_often_it_is_read() {
    let (film, asked, pieces) = (file(1000), Mutex::default(), Pieces::default());
    let ages = |by: Duration| lock(&pieces.0).kept[0].piece.come.send_modify(|c| c.over = c.over.map(|at| at - by));
    pieces.read("/a", 0, 99, gives(&film, &asked)).await.unwrap();
    ages(FRESH / 2);
    pieces.read("/a", 0, 99, gives(&film, &asked)).await.unwrap();
    assert_eq!(*lock(&asked), [0]);
    ages(FRESH / 2);
    assert!(!pieces.has("/a", 0));
    pieces.read("/a", 0, 99, gives(&film, &asked)).await.unwrap();
    assert_eq!(*lock(&asked), [0, 0]);
  }

  #[tokio::test]
  async fn a_film_played_again_is_asked_about_and_fetched_anew_only_when_it_is_another_or_not_his() {
    let (film, asked, pieces) = (file(3 * PIECE + 5), Mutex::default(), Pieces::default());
    let says = |size: u64, mark: Option<&'static str>| {
      let range = HeaderValue::from_str(&format!("bytes 0-0/{size}")).unwrap();
      HeaderMap::from_iter([(header::CONTENT_RANGE, range)].into_iter().chain(mark.map(|m| (header::ETAG, HeaderValue::from_static(m)))))
    };
    let (size, a, b) = (film.len() as u64, "/attachments/1/a.mp4", "/attachments/2/b.mp4");
    for index in 0..4 {
      pieces.read(a, index * PIECE, index * PIECE + 4, gives(&film, &asked)).await.unwrap();
    }
    pieces.read(b, 0, 4, gives(&film, &asked)).await.unwrap();
    assert!(!pieces.old(a, 0..=3));
    pieces.ages();
    assert!(pieces.old(a, 0..=0) && !pieces.has(a, 0));
    // A piece that came since asks nothing.
    pieces.said(a, None);
    pieces.read(a, 0, 4, gives(&film, &asked)).await.unwrap();
    assert!(!pieces.old(a, 0..=3) && !pieces.has(a, 1));
    for index in 1..4 {
      pieces.read(a, index * PIECE, index * PIECE + 4, gives(&film, &asked)).await.unwrap();
    }
    // He may still read it: all of it answers again, and nothing of another film.
    pieces.ages();
    pieces.said(a, Some(&says(size, None)));
    assert!((0..4).all(|index| pieces.has(a, index)) && !pieces.has(b, 0) && pieces.old(b, 0..=0));
    assert_eq!(pieces.read(a, PIECE - 5, PIECE + 4, |_, _| panic!("asked again")).await.unwrap().1, film[PIECE as usize - 5..PIECE as usize + 5]);
    // Another file under that name, and one that is not his any more.
    pieces.said(a, Some(&says(7, None)));
    assert!(!pieces.played(a));
    pieces.said(b, None);
    assert!(!pieces.played(b));
    // A file that can change under its name: only by the hub's own mark.
    for (mark, stays) in [(None, false), (Some("\"new\""), false)] {
      pieces.read("/w/film", 0, 4, gives(&film, &asked)).await.unwrap();
      pieces.said("/w/film", Some(&says(size, mark)));
      assert_eq!(pieces.has("/w/film", 0), stays);
    }
  }

  #[tokio::test]
  async fn with_no_hub_an_old_piece_stays_and_does_not_answer() {
    let (film, asked, pieces) = (file(1000), Mutex::default(), Pieces::default());
    pieces.read("/a", 0, 99, gives(&film, &asked)).await.unwrap();
    pieces.ages();
    let away = |_| async { Err(HubError::Unreachable("away".into())) };
    assert!(pieces.part("/a", "bytes=0-99", away).await.is_none());
    // A hub that restarts says 502 or 503 itself, or what stands before it does: no word about the file.
    for status in [502, 503, 504] {
      let restarts = move |_| async move { Err(HubError::Answered(status, "restarting".into())) };
      assert!(pieces.part("/a", "bytes=0-99", restarts).await.is_none());
      assert!(pieces.played("/a") && pieces.old("/a", 0..=0), "{status}");
    }
    // Many at once: the hub is asked by one of them.
    let asks = AtomicUsize::new(0);
    let slow = |_| async {
      asks.fetch_add(1, Ordering::Relaxed);
      tokio::time::sleep(Duration::from_millis(30)).await;
      Err(HubError::Unreachable("away".into()))
    };
    assert_eq!(tokio::join!(pieces.asked("/a", 0..=0, slow), pieces.asked("/a", 0..=0, slow), pieces.asked("/a", 0..=0, slow)), (false, false, false));
    assert_eq!(asks.load(Ordering::Relaxed), 1);
    // On a line that died nobody waits until its end.
    let never = |_| std::future::pending::<Result<Carried, HubError>>();
    let begun = Instant::now();
    let renewed = async {
      tokio::time::sleep(Duration::from_millis(30)).await;
      pieces.renewed();
    };
    assert_eq!(tokio::join!(pieces.asked("/a", 0..=0, never), renewed).0, false);
    assert!(begun.elapsed() < Duration::from_secs(5));
    // He played it until now: his ask waits for the hub (protocol.rs `until_back`).
    assert!(pieces.played("/a") && pieces.old("/a", 0..=0));
  }

  #[tokio::test]
  async fn who_waits_for_a_piece_on_a_line_that_died_is_let_go_and_the_next_ask_begins_anew() {
    let (film, asked, pieces) = (file(1000), Mutex::default(), Pieces::default());
    let hangs = |_, piece: Arc<Piece>| {
      piece.begins(1000, HeaderMap::new());
      piece.adds(&film[..100]);
    };
    let waits = pieces.read("/a", 0, 199, hangs);
    tokio::pin!(waits);
    assert!(tokio::time::timeout(Duration::from_millis(20), &mut waits).await.is_err());
    assert!(pieces.played("/a") && !pieces.played("/b"));
    pieces.renewed();
    assert!(tokio::time::timeout(Duration::from_secs(1), waits).await.expect("let go").is_none());
    assert_eq!(pieces.read("/a", 0, 199, gives(&film, &asked)).await.unwrap().1, film[..200]);
    // What was whole by then stays.
    pieces.renewed();
    assert_eq!(pieces.read("/a", 0, 199, gives(&film, &asked)).await.unwrap().1, film[..200]);
    assert_eq!(*lock(&asked), [0]);
  }

  #[tokio::test]
  async fn a_few_are_kept_and_none_of_another_hub() {
    let (film, asked, pieces) = (file(40 * PIECE), Mutex::default(), Pieces::default());
    for index in (0..40).rev() {
      pieces.read("/a", index * PIECE, index * PIECE, gives(&film, &asked)).await.unwrap();
    }
    assert_eq!(lock(&pieces.0).kept.len(), KEPT);
    pieces.read("/b", 0, 1, gives(&film, &asked)).await.unwrap();
    assert_eq!(lock(&asked).len(), 41);
    pieces.forget();
    assert!(!pieces.has("/b", 0));
  }
}
