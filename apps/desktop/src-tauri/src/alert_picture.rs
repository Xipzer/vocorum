// The picture of who wrote, beside the words of an alert on a computer. The hub names it in the alert ("picture"), as a path of
// its own; an alert that names none has none, and the app never looks for one itself: the hub leaves out a writer on purpose.
//
// What comes is bytes of the hub's, and a friend's hub is not his own: only a path under /client/ of that same hub is asked,
// with this device's login there, and only a picture of a known kind and size is opened. What is kept of it is a small round
// copy, a file because Windows and macOS read it from one: in a folder for each hub, that goes when this device leaves it.

use std::future::Future;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use reqwest::{Method, StatusCode};
use tokio::time::{timeout, timeout_at, Instant};

use crate::homes::Home;
use crate::hub::HubError;
use crate::kept::{key, Kept, DAY};
use crate::line::Carried;

/// An alert waits no longer than this for its picture. A new connection to a hub far away takes four ways there and back,
/// about a second; a call that rings later than this is noticed.
const WAIT: Duration = Duration::from_millis(1500);
/// One that comes later is for the next alert.
const COMES: Duration = Duration::from_secs(30);
/// The hub takes none larger (src/machine-icons.ts).
const LARGEST: usize = 4 << 20;
/// A photo of 12 megapixels is in, and nothing small that unpacks to a gigabyte.
const SIDE: u32 = 4096;
const MEMORY: u64 = 96 << 20;
/// What the systems draw at their largest scale, and a little more.
const SIZE: u32 = 128;
/// Some hundred of them. Windows lists 20 alerts of an app and reads their pictures when it draws them.
const KEPT: u64 = 4 << 20;

pub struct Pictures {
  kept: Kept,
  /// One comes at a time: two alerts of one writer ask once, and one picture is unpacked in memory.
  one: tokio::sync::Mutex<()>,
}

/// The path of the alert's picture. Only one that is asked as it is written: what a dot, a backslash or a line break in it would
/// turn into is another path.
fn path_in(alert: &serde_json::Value) -> Option<&str> {
  let path = alert.get("picture")?.as_str().filter(|path| path.starts_with("/client/") && path.len() <= 1024)?;
  let url = url::Url::parse(&format!("https://hub.invalid{path}")).ok()?;
  (url.host_str() == Some("hub.invalid") && url[url::Position::BeforePath..] == *path && url.fragment().is_none()).then_some(path)
}

/// The picture of an alert that came just now, if it is here or comes in time.
pub async fn of(home: &Home, alert: &serde_json::Value) -> Option<PathBuf> {
  let until = Instant::now() + WAIT;
  let (hub, path) = (home.signed_in()?, path_in(alert)?.to_string());
  let pictures = home.pictures.clone();
  in_time(until, async move {
    let ask = || hub.send(Method::GET, &path, Default::default(), bytes::Bytes::new());
    pictures.get(&hub.config.pairing(), &path, ask).await
  })
  .await
}

/// What does not come in time still comes, and is kept.
async fn in_time(until: Instant, get: impl Future<Output = Option<PathBuf>> + Send + 'static) -> Option<PathBuf> {
  timeout_at(until, tauri::async_runtime::spawn(get)).await.ok()?.ok()?
}

impl Pictures {
  pub fn new(dir: Option<PathBuf>) -> Arc<Pictures> {
    Arc::new(Pictures { kept: Kept::with(dir, KEPT), one: Default::default() })
  }

  /// This device leaves its hub.
  pub fn leave(&self, pairing: &str) {
    self.kept.leave(pairing);
  }

  pub fn empty(&self) {
    self.kept.empty();
  }

  /// The file with the picture of this path, whose `?v=` changes with the picture.
  async fn get<A: Future<Output = Result<Carried, HubError>>>(&self, pairing: &str, path: &str, ask: impl FnOnce() -> A) -> Option<PathBuf> {
    let name = format!("{}.png", key(pairing, path));
    if let Some(file) = self.kept.file(&name) {
      return Some(file);
    }
    let _one = self.one.lock().await;
    if let Some(file) = self.kept.file(&name) {
      return Some(file);
    }
    let trying = format!("{name}.trying");
    if self.kept.file(&trying).and_then(|file| file.metadata().ok()?.modified().ok()?.elapsed().ok()).is_some_and(|age| age < DAY) {
      return None;
    }
    let bytes = timeout(COMES, fetched(ask())).await.ok()??;
    // Should opening it end the app, the hub sends the alert again to the next start: it is not opened a second time that day.
    self.kept.write(pairing, &trying, b"-");
    let small = tauri::async_runtime::spawn_blocking(move || small(&bytes)).await.ok()?;
    self.kept.drop_file(&trying);
    self.kept.write(pairing, &name, &small?);
    self.kept.file(&name)
  }
}

async fn fetched(ask: impl Future<Output = Result<Carried, HubError>>) -> Option<Vec<u8>> {
  let mut answer = ask.await.ok()?;
  if answer.status() != StatusCode::OK || answer.content_length().is_some_and(|length| length > LARGEST as u64) {
    return None;
  }
  let mut bytes = Vec::new();
  while let Some(part) = answer.chunk().await.ok()? {
    if bytes.len() + part.len() > LARGEST {
      return None;
    }
    bytes.extend_from_slice(&part);
  }
  Some(bytes)
}

/// The middle of the picture, small and round.
fn small(bytes: &[u8]) -> Option<Vec<u8>> {
  let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?;
  if !matches!(reader.format()?, ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::Gif | ImageFormat::WebP) {
    return None;
  }
  let mut limits = Limits::default();
  (limits.max_image_width, limits.max_image_height, limits.max_alloc) = (Some(SIDE), Some(SIDE), Some(MEMORY));
  reader.limits(limits);
  let mut decoder = reader.into_decoder().ok()?;
  let (width, height) = decoder.dimensions();
  // Not every decoder keeps to the limits by itself.
  if width.max(height) > SIDE || width.min(height) == 0 || decoder.total_bytes() > MEMORY {
    return None;
  }
  let turned = decoder.orientation().ok()?;
  let mut image = DynamicImage::from_decoder(decoder).ok()?;
  image.apply_orientation(turned);
  // Cut first: a strip one pixel high, made to fill the circle, would be a hundred thousand wide.
  let (width, height) = (image.width(), image.height());
  let side = width.min(height);
  let image = image.crop_imm((width - side) / 2, (height - side) / 2, side, side);
  let mut image = image.resize_exact(SIZE, SIZE, image::imageops::FilterType::Triangle).into_rgba8();
  let middle = SIZE as f32 / 2.0;
  for (x, y, pixel) in image.enumerate_pixels_mut() {
    let away = (x as f32 + 0.5 - middle).hypot(y as f32 + 0.5 - middle);
    pixel.0[3] = (f32::from(pixel.0[3]) * (middle - away + 0.5).clamp(0.0, 1.0)).round() as u8;
  }
  let mut png = Cursor::new(Vec::new());
  image.write_to(&mut png, ImageFormat::Png).ok()?;
  Some(png.into_inner())
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::kept::tests::Folder;
  use crate::line::{send, Line};
  use serde_json::json;
  use std::sync::atomic::{AtomicUsize, Ordering};
  use tokio::io::{AsyncReadExt, AsyncWriteExt};

  const FACE: &str = "/client/avatars/100000000000000001?v=a1";

  fn picture(width: u32, height: u32, kind: ImageFormat) -> Vec<u8> {
    let mut file = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(image::RgbImage::from_fn(width, height, |x, y| image::Rgb([(x % 251) as u8, (y % 241) as u8, 200]))).write_to(&mut file, kind).unwrap();
    file.into_inner()
  }

  /// A hub that gives the same answer each time, once it is let go, and how often it was asked.
  struct Fake {
    at: String,
    asked: Arc<AtomicUsize>,
    held: tokio::sync::watch::Sender<bool>,
    line: Line,
  }

  impl Fake {
    async fn new(head: &str, body: Vec<u8>) -> Arc<Fake> {
      let hub = Fake::held(head, body).await;
      hub.let_go();
      hub
    }

    async fn held(head: &str, body: Vec<u8>) -> Arc<Fake> {
      let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
      let at = format!("http://{}", listener.local_addr().unwrap());
      let asked = Arc::new(AtomicUsize::new(0));
      let answer = Arc::new([format!("HTTP/1.1 {head}\r\nconnection: close\r\n\r\n").into_bytes(), body].concat());
      let count = asked.clone();
      let (held, go) = tokio::sync::watch::channel(true);
      tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
          let (answer, count, mut go) = (answer.clone(), count.clone(), go.clone());
          tokio::spawn(async move {
            let mut question = Vec::new();
            while !question.ends_with(b"\r\n\r\n") {
              question.push(socket.read_u8().await.unwrap());
            }
            count.fetch_add(1, Ordering::SeqCst);
            let _ = go.wait_for(|held| !held).await;
            let _ = socket.write_all(&answer).await;
          });
        }
      });
      let line = Line::new(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).build().map_err(|e| e.to_string())
      });
      Arc::new(Fake { at, asked, held, line: line.unwrap() })
    }

    async fn asks(&self, path: &str) -> Result<Carried, HubError> {
      let (http, over) = self.line.take().map_err(HubError::Other)?;
      send(http.get(format!("{}{path}", self.at))).await.map(|r| over.carries(r)).map_err(|e| HubError::Unreachable(e.to_string()))
    }

    fn asked(&self) -> usize {
      self.asked.load(Ordering::SeqCst)
    }

    async fn is_asked(&self) {
      let asked = async {
        while self.asked() == 0 {
          tokio::time::sleep(Duration::from_millis(5)).await;
        }
      };
      timeout(COMES, asked).await.expect("the hub was never asked");
    }

    fn let_go(&self) {
      self.held.send_replace(false);
    }
  }

  #[test]
  fn only_a_path_of_the_hub_that_is_asked_as_it_stands() {
    let of = |path: serde_json::Value| path_in(&json!({ "title": "Sam", "picture": path })).map(str::to_string);
    for good in [FACE, "/client/machine-icons/desk/avatar?v=0a1b", "/client/machine-icons/my%20desk/avatar?v=0a1b"] {
      assert_eq!(of(json!(good)).as_deref(), Some(good));
    }
    for bad in [
      "", "/", "/client", "client/avatars/1", "/clients/avatars/1", "/admin/avatars/1", "https://example.com/client/avatars/1", "//example.com/client/a", "@example.com/client/a", " /client/a",
      "/client/../admin/a", "/client/%2e%2e/admin/a", "/client/.%2E/admin/a", "/client/./a", "/client/\\..\\admin", "/client/.\t./admin/a", "/client/a\n", "/client/a b", "/client/a#b",
    ] {
      assert_eq!(of(json!(bad)), None, "{bad:?}");
    }
    assert_eq!(of(json!(format!("/client/{}", "a".repeat(2000)))), None);
    assert_eq!((of(json!(null)), of(json!(7)), path_in(&json!({ "title": "Sam" }))), (None, None, None));
  }

  #[test]
  fn each_kind_becomes_a_small_round_picture() {
    for (kind, width, height) in [(ImageFormat::Png, 300, 200), (ImageFormat::Jpeg, 200, 300), (ImageFormat::Gif, 64, 64), (ImageFormat::WebP, 500, 500), (ImageFormat::Png, 1, 1), (ImageFormat::Png, SIDE, 1)] {
      let round = small(&picture(width, height, kind)).unwrap_or_else(|| panic!("{kind:?} {width} x {height}"));
      assert!(round.len() < 80_000, "{kind:?}: {} bytes", round.len());
      let round = image::load_from_memory_with_format(&round, ImageFormat::Png).unwrap().into_rgba8();
      assert_eq!(round.dimensions(), (SIZE, SIZE));
      let alpha = |x: u32, y: u32| round.get_pixel(x, y).0[3];
      assert_eq!([alpha(0, 0), alpha(SIZE - 1, 0), alpha(0, SIZE - 1), alpha(SIZE - 1, SIZE - 1)], [0; 4], "{kind:?}");
      assert_eq!([alpha(SIZE / 2, SIZE / 2), alpha(SIZE / 2, 1), alpha(1, SIZE / 2)], [255; 3], "{kind:?}");
    }
  }

  #[test]
  fn what_is_too_large_or_no_picture_is_not_opened() {
    assert_eq!(small(&picture(SIDE + 1, 1, ImageFormat::Png)), None);
    assert_eq!(small(&picture(1, SIDE + 1, ImageFormat::Gif)), None);
    assert_eq!(small(&picture(20, 20, ImageFormat::Bmp)), None);
    assert_eq!(small(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"), None);
    assert_eq!(small(b""), None);
    // A few bytes that say they are 60000 x 60000.
    let mut bomb = picture(8, 8, ImageFormat::Png);
    bomb[16..24].copy_from_slice(&[0, 0, 0xea, 0x60, 0, 0, 0xea, 0x60]);
    let sum = {
      let mut crc = flate2::Crc::new();
      crc.update(&bomb[12..29]);
      crc.sum()
    };
    bomb[29..33].copy_from_slice(&sum.to_be_bytes());
    assert_eq!(small(&bomb), None);
  }

  // The app ends at a panic, so none may come of what a hub sends.
  #[test]
  fn a_damaged_picture_is_none_and_ends_nothing() {
    let mut seed = 7u32;
    let mut next = |below: usize| {
      seed ^= seed << 13;
      seed ^= seed >> 17;
      seed ^= seed << 5;
      seed as usize % below
    };
    for kind in [ImageFormat::Png, ImageFormat::Jpeg, ImageFormat::Gif, ImageFormat::WebP] {
      let whole = picture(40, 30, kind);
      for round in 0..400 {
        let mut broken = whole.clone();
        for _ in 0..=round % 4 {
          let at = next(broken.len());
          broken[at] = next(256) as u8;
        }
        if round % 5 == 0 {
          broken.truncate(next(broken.len()));
        }
        let _ = small(&broken);
      }
    }
  }

  #[tokio::test]
  async fn it_is_asked_for_once_and_again_when_it_changes_and_goes_with_the_hub() {
    let folder = Folder::new("faces");
    let pictures = Pictures::new(Some(folder.0.clone()));
    let hub = Fake::held("200 OK", picture(64, 64, ImageFormat::Png)).await;
    // Two alerts of one writer at once: both wait before the hub answers.
    let answers = async {
      hub.is_asked().await;
      hub.let_go();
    };
    let (one, two, ()) = tokio::join!(pictures.get("one/a", FACE, || hub.asks(FACE)), pictures.get("one/a", FACE, || hub.asks(FACE)), answers);
    assert!(one.is_some() && one == two);
    assert_eq!(hub.asked(), 1);
    let file = one.unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), small(&picture(64, 64, ImageFormat::Png)).unwrap());
    assert!(!file.to_string_lossy().contains("100000000000000001"));
    let changed = FACE.replace("a1", "b2");
    let other = pictures.get("one/a", &changed, || hub.asks(&changed)).await.unwrap();
    // The same path at another hub is another picture.
    let friend = pictures.get("two/a", FACE, || hub.asks(FACE)).await.unwrap();
    assert!(file != other && file != friend && other != friend);
    assert_eq!((hub.asked(), folder.names().len()), (3, 3));
    pictures.leave("one/a");
    assert!(!folder.0.exists());
    // What still came is not written down.
    assert_eq!(pictures.get("one/a", FACE, || hub.asks(FACE)).await, None);
    assert!(!folder.0.exists());
  }

  #[tokio::test]
  async fn an_answer_that_is_not_the_picture_leaves_the_alert_without() {
    let folder = Folder::new("faces-none");
    let pictures = Pictures::new(Some(folder.0.clone()));
    let good = picture(64, 64, ImageFormat::Png);
    let large = LARGEST + 1;
    for (head, body) in [
      ("404 Not Found".to_string(), good.clone()),
      ("302 Found\r\nlocation: /client/avatars/2".into(), good.clone()),
      ("206 Partial Content".into(), good.clone()),
      ("200 OK".into(), b"{}".to_vec()),
      (format!("200 OK\r\ncontent-length: {large}"), good.clone()),
      // One that does not say its length.
      ("200 OK".into(), [good.clone(), vec![0; large]].concat()),
    ] {
      let hub = Fake::new(&head, body).await;
      assert_eq!(pictures.get("one", FACE, || hub.asks(FACE)).await, None, "{head}");
      assert_eq!(hub.asked(), 1, "{head}");
    }
    assert!(folder.names().is_empty());
  }

  #[tokio::test]
  async fn one_that_ended_the_app_is_not_opened_again() {
    let folder = Folder::new("faces-ended");
    let hub = Fake::new("200 OK", picture(64, 64, ImageFormat::Png)).await;
    let get = |path: &'static str| {
      let (pictures, hub) = (Pictures::new(Some(folder.0.clone())), hub.clone());
      async move { pictures.get("one", path, || hub.asks(path)).await }
    };
    let name = format!("{}.png", key("one", FACE));
    assert!(get(FACE).await.is_some());
    assert_eq!(folder.names(), [name.clone()]);
    // As the app leaves it that ends while it opens the picture.
    std::fs::rename(folder.0.join(&name), folder.0.join(format!("{name}.trying"))).unwrap();
    assert_eq!(get(FACE).await, None);
    assert_eq!(hub.asked(), 1);
    assert!(get("/client/avatars/100000000000000001?v=b2").await.is_some());
  }

  #[tokio::test]
  async fn an_alert_does_not_wait_for_a_slow_one_and_the_next_has_it() {
    let folder = Folder::new("faces-slow");
    let pictures = Pictures::new(Some(folder.0.clone()));
    let hub = Fake::held("200 OK", picture(64, 64, ImageFormat::Png)).await;
    let get = |within: Duration| {
      let (pictures, hub) = (pictures.clone(), hub.clone());
      in_time(Instant::now() + within, async move { pictures.get("one", FACE, || hub.asks(FACE)).await })
    };
    assert_eq!(get(Duration::from_millis(20)).await, None);
    // The alert has gone, and its picture is still on the way.
    hub.is_asked().await;
    assert!(pictures.one.try_lock().is_err());
    hub.let_go();
    assert!(get(COMES).await.is_some());
    assert_eq!(hub.asked(), 1);
  }
}
