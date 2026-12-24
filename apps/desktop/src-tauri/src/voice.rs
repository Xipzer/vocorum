// The hub's voice socket, held by the app as the event socket is (events.rs): the page cannot open
// it itself, since its origin is the app's own and only the app holds the hub's token. The page
// opens one call at a time (voice_open), sends frames with voice_send, and gets back the hub's
// frames on its IPC channel: text as JSON, audio as raw bytes, plus {"__voice":"open"} and
// {"__voice":"close","code","reason"} for the socket's own state (web/src/native.ts).
//
// No speaker's audio crosses to the page more than a second ahead of real time. Each audio frame from
// the hub is one 20 ms Opus packet of one speaker (src/voice.ts: a byte with the length of the
// speaker's id, the id, the packet). After a stall (the hub's backlog, a moment without network) a
// speaker's frames arrive in a burst; handed over whole, the page played seconds behind, or two
// stretches over each other (garbled voice in a call on an iPhone). Now everything already
// waiting on the socket is read before any of it is handed over, and of each speaker's frames only
// as many of the newest as fit within a second of real time cross (`Playout`); the older ones are
// dropped here and the page is told, once per burst and speaker:
// {"__voice":"late","user_id":"<id>","dropped":<frames>,"kept":<frames>} (the page passes an
// unknown __voice on as a text frame without `op`, which voice.ts ignores).

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{FutureExt, SinkExt, StreamExt};
use serde_json::json;
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use crate::hub::Hub;

// What one speaker's frame plays for.
const FRAME: Duration = Duration::from_millis(20);
// How far ahead of real time a speaker's audio may be when it crosses to the page.
const AHEAD: Duration = Duration::from_secs(1);
// The most frames read off the socket before any is handed over (10 s of one speaker).
const BURST: usize = 500;

/// Per speaker, the instant the audio already handed to the page would finish playing.
#[derive(Default)]
struct Playout {
  clocks: HashMap<String, Instant>,
}

/// What one burst came to for one speaker.
#[derive(Debug, PartialEq)]
struct Late {
  speaker: String,
  dropped: usize,
  kept: usize,
}

impl Playout {
  /// Which of a burst's frames cross to the page, given each frame's speaker in arrival order and
  /// `now`, when they are handed over (the newest frame's arrival). A speaker's clock starts from
  /// now, or from where it already is if that is later, and each frame kept moves it 20 ms: of a
  /// speaker's frames, the newest that keep it within a second of now are kept, the older dropped.
  /// A speaker whose clock is behind now (a gap in the speech) starts again from now.
  fn admit(&mut self, speakers: &[Option<&str>], now: Instant) -> (Vec<bool>, Vec<Late>) {
    let mut count: HashMap<&str, usize> = HashMap::new();
    for speaker in speakers.iter().flatten() {
      *count.entry(speaker).or_default() += 1;
    }
    let mut room: HashMap<&str, usize> = HashMap::new();
    let mut late = Vec::new();
    for (speaker, &n) in &count {
      let start = self.clocks.get(*speaker).map_or(now, |clock| (*clock).max(now));
      let free = (now + AHEAD).saturating_duration_since(start);
      let fits = (free.as_millis() / FRAME.as_millis()) as usize;
      let kept = n.min(fits);
      self.clocks.insert(speaker.to_string(), start + FRAME * kept as u32);
      // The first n - kept of this speaker's frames are the ones dropped.
      room.insert(speaker, n - kept);
      if kept < n {
        late.push(Late { speaker: speaker.to_string(), dropped: n - kept, kept });
      }
    }
    late.sort_by(|a, b| a.speaker.cmp(&b.speaker));
    let keep = speakers
      .iter()
      .map(|speaker| match speaker {
        // Not a speaker's frame as the hub makes them: passed on as it came.
        None => true,
        Some(speaker) => {
          let drop = room.get_mut(speaker).expect("counted");
          if *drop > 0 {
            *drop -= 1;
            false
          } else {
            true
          }
        }
      })
      .collect();
    (keep, late)
  }
}

/// The speaker's id at the head of an audio frame from the hub, if the frame has one.
fn speaker(frame: &[u8]) -> Option<&str> {
  let n = *frame.first()? as usize;
  frame.get(1..1 + n).and_then(|id| std::str::from_utf8(id).ok()).filter(|_| frame.len() > 1 + n)
}

#[derive(Default)]
struct Inner {
  call: u64,
  outbox: Option<mpsc::UnboundedSender<Message>>,
  /// Why the app itself ended it (`give_way`).
  why: Option<&'static str>,
}

/// Rung whenever a call begins or ends, however it does (the tray says that one runs, lib.rs).
pub static CHANGED: tokio::sync::Notify = tokio::sync::Notify::const_new();

#[derive(Clone, Default)]
pub struct Voice(Arc<Mutex<Inner>>);

fn closed(page: &Channel<InvokeResponseBody>, code: u16, reason: &str) {
  let _ = page.send(InvokeResponseBody::Json(json!({ "__voice": "close", "code": code, "reason": reason }).to_string()));
}

impl Voice {
  // Opens a call; any call before it ends. `query` is the page's own (channel=...&format=...).
  /// `over`: told when it has ended by itself.
  pub async fn open(&self, hub: Arc<Hub>, query: String, page: Channel<InvokeResponseBody>, over: impl FnOnce() + Send + 'static) {
    let (tx, rx) = mpsc::unbounded_channel::<Message>();
    let call = {
      let mut inner = self.0.lock().await;
      inner.call += 1;
      inner.why = None;
      inner.outbox = Some(tx);
      inner.call
    };
    CHANGED.notify_one();
    let voice = self.clone();
    tauri::async_runtime::spawn(async move {
      let ended = voice.session(&hub, &query, &page, rx).await;
      let mut inner = voice.0.lock().await;
      if inner.call != call {
        return;
      }
      inner.outbox = None;
      let why = inner.why.take();
      drop(inner);
      CHANGED.notify_one();
      match ended {
        _ if why.is_some() => closed(&page, 1000, why.unwrap_or_default()),
        Ok((code, reason)) => closed(&page, code, &reason),
        Err(error) => {
          eprintln!("[vocorum] voice socket: {error}");
          closed(&page, 1006, "Could not reach the hub for voice. Join again to retry.");
        }
      }
      over();
    });
  }

  pub async fn send(&self, message: Message) -> Result<(), String> {
    let inner = self.0.lock().await;
    let outbox = inner.outbox.as_ref().ok_or("Not in a call")?;
    outbox.send(message).map_err(|_| "Not in a call".into())
  }

  /// Whether a call runs or is being joined.
  pub fn busy(&self) -> bool {
    self.0.try_lock().map_or(true, |inner| inner.outbox.is_some())
  }

  /// The same, once a call that is just changing has done so.
  #[cfg(desktop)]
  pub async fn runs(&self) -> bool {
    self.0.lock().await.outbox.is_some()
  }

  /// The app itself ends the call, and its page hears why: "" when he did it.
  pub async fn give_way(&self, why: &'static str) {
    let mut inner = self.0.lock().await;
    if let Some(outbox) = inner.outbox.take() {
      inner.why = Some(why);
      let _ = outbox.send(Message::Close(Some(CloseFrame { code: CloseCode::Normal, reason: "".into() })));
      CHANGED.notify_one();
    }
  }

  pub async fn close(&self) {
    let mut inner = self.0.lock().await;
    inner.call += 1;
    if let Some(outbox) = inner.outbox.take() {
      let _ = outbox.send(Message::Close(Some(CloseFrame { code: CloseCode::Normal, reason: "".into() })));
      CHANGED.notify_one();
    }
  }

  async fn session(&self, hub: &Hub, query: &str, page: &Channel<InvokeResponseBody>, mut rx: mpsc::UnboundedReceiver<Message>) -> Result<(u16, String), String> {
    let mut token = hub.token().await.map_err(|e| e.message())?;
    let mut tries = 0;
    let socket = loop {
      tries += 1;
      let url = format!("wss://{}:{}/client/voice?{query}", hub.config.name, hub.config.port);
      let mut request = url.into_client_request().map_err(|e| e.to_string())?;
      request.headers_mut().insert("authorization", format!("Bearer {token}").parse().map_err(|_| "bad token")?);
      let tcp = tokio::time::timeout(Duration::from_secs(8), tokio::net::TcpStream::connect(hub.config.socket()?))
        .await
        .map_err(|_| "connect timed out")?
        .map_err(|e| e.to_string())?;
      let _ = tcp.set_nodelay(true);
      let connector = tokio_tungstenite::Connector::Rustls(hub.tls.clone());
      match tokio_tungstenite::client_async_tls_with_config(request, tcp, None, Some(connector)).await {
        Ok((socket, _)) => break socket,
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) if response.status() == 401 && tries == 1 => {
          hub.invalidate(&token).await;
          token = hub.token().await.map_err(|e| e.message())?;
        }
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
          let reason = if response.status() == 403 { "You cannot join this voice channel.".to_string() } else { format!("The hub refused the call ({}).", response.status().as_u16()) };
          return Ok((1008, reason));
        }
        Err(error) => return Err(error.to_string()),
      }
    };
    let _ = page.send(InvokeResponseBody::Json(json!({ "__voice": "open" }).to_string()));
    let (mut write, mut read) = socket.split();
    let mut playout = Playout::default();
    loop {
      tokio::select! {
        frame = read.next() => match frame {
          Some(Ok(Message::Text(text))) => { let _ = page.send(InvokeResponseBody::Json(text.to_string())); }
          Some(Ok(Message::Binary(data))) => {
            // Everything else already waiting is read now, before any of it is handed over, so a burst
            // is seen whole. What ends the burst (not audio, or nothing more ready) is dealt with after.
            let mut burst = vec![(data, Instant::now())];
            let mut after = None;
            while burst.len() < BURST {
              match read.next().now_or_never() {
                Some(Some(Ok(Message::Binary(data)))) => burst.push((data, Instant::now())),
                Some(other) => {
                  after = Some(other);
                  break;
                }
                None => break,
              }
            }
            let now = burst.last().map(|(_, at)| *at).unwrap_or_else(Instant::now);
            let speakers: Vec<Option<&str>> = burst.iter().map(|(data, _)| speaker(data)).collect();
            let (keep, late) = playout.admit(&speakers, now);
            for ((data, _), keep) in burst.iter().zip(keep) {
              if keep {
                let _ = page.send(InvokeResponseBody::Raw(data.to_vec()));
              }
            }
            for late in late {
              let _ = page.send(InvokeResponseBody::Json(json!({ "__voice": "late", "user_id": late.speaker, "dropped": late.dropped, "kept": late.kept }).to_string()));
            }
            match after {
              None | Some(Some(Ok(Message::Binary(_)))) => {}
              Some(Some(Ok(Message::Text(text)))) => { let _ = page.send(InvokeResponseBody::Json(text.to_string())); }
              Some(Some(Ok(Message::Ping(data)))) => { let _ = write.send(Message::Pong(data)).await; }
              Some(Some(Ok(Message::Close(frame)))) => {
                return Ok(frame.map(|f| (u16::from(f.code), f.reason.to_string())).unwrap_or((1005, String::new())));
              }
              Some(None) => return Ok((1006, String::new())),
              Some(Some(Ok(_))) => {}
              Some(Some(Err(error))) => return Err(error.to_string()),
            }
          }
          Some(Ok(Message::Ping(data))) => { let _ = write.send(Message::Pong(data)).await; }
          Some(Ok(Message::Close(frame))) => {
            return Ok(frame.map(|f| (u16::from(f.code), f.reason.to_string())).unwrap_or((1005, String::new())));
          }
          None => return Ok((1006, String::new())),
          Some(Ok(_)) => {}
          Some(Err(error)) => return Err(error.to_string()),
        },
        out = rx.recv() => match out {
          Some(Message::Close(frame)) => {
            let _ = write.send(Message::Close(frame)).await;
            return Ok((1000, String::new()));
          }
          Some(message) => write.send(message).await.map_err(|e| e.to_string())?,
          None => return Ok((1000, String::new())),
        },
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
  }

  // Frames of one speaker arriving one by one, each its own burst: how many cross.
  fn one_by_one(playout: &mut Playout, speaker: &str, arrivals: impl IntoIterator<Item = Instant>) -> usize {
    arrivals.into_iter().map(|at| playout.admit(&[Some(speaker)], at).0.into_iter().filter(|k| *k).count()).sum()
  }

  #[test]
  fn audio_arriving_in_real_time_is_all_kept() {
    let t0 = Instant::now();
    let mut playout = Playout::default();
    // A minute of speech at 20 ms, with up to 15 ms of jitter either way.
    let arrivals = (0..3000u64).map(|i| t0 + ms(i * 20 + [0, 15, 3, 9][i as usize % 4]));
    assert_eq!(one_by_one(&mut playout, "a", arrivals), 3000);
  }

  #[test]
  fn a_three_second_burst_keeps_its_newest_second() {
    let t0 = Instant::now();
    let mut playout = Playout::default();
    // 150 frames (3 s) at once, after a stall.
    let burst = vec![Some("a"); 150];
    let (keep, late) = playout.admit(&burst, t0);
    // The newest 50 (1.0 s) are kept, the oldest 100 dropped, and the page is told once.
    assert_eq!(keep.iter().filter(|k| **k).count(), 50);
    assert!(keep[..100].iter().all(|k| !k) && keep[100..].iter().all(|k| *k));
    assert_eq!(late, [Late { speaker: "a".into(), dropped: 100, kept: 50 }]);
    // Speech goes on in real time: the second it holds plays first, nothing more is dropped, and it
    // stays a second ahead, not more.
    assert_eq!(one_by_one(&mut playout, "a", (1..=100u64).map(|i| t0 + ms(i * 20))), 100);
    assert_eq!(playout.clocks["a"], t0 + ms(2000) + AHEAD);
    // A second burst on top of that second: all of it is late, the newest frame only fits as time passes.
    let (keep, late) = playout.admit(&vec![Some("a"); 10], t0 + ms(2000));
    assert!(keep.iter().all(|k| !k));
    assert_eq!(late, [Late { speaker: "a".into(), dropped: 10, kept: 0 }]);
  }

  #[test]
  fn two_speakers_are_bounded_each_on_their_own() {
    let t0 = Instant::now();
    let mut playout = Playout::default();
    // One speaker's 2 s burst and another's 0.4 s, interleaved, with the hub's text and a frame
    // that is not a speaker's between them.
    let mut burst = Vec::new();
    for i in 0..100 {
      burst.push(Some("a"));
      if i < 20 {
        burst.push(Some("b"));
      }
      if i == 50 {
        burst.push(None);
      }
    }
    let (keep, late) = playout.admit(&burst, t0);
    let kept = |who: &str| burst.iter().zip(&keep).filter(|(s, k)| **s == Some(who) && **k).count();
    assert_eq!((kept("a"), kept("b")), (50, 20));
    assert!(burst.iter().zip(&keep).all(|(s, k)| s.is_some() || *k));
    assert_eq!(late, [Late { speaker: "a".into(), dropped: 50, kept: 50 }]);
    // The newest of a's: the last 50 of a's frames in arrival order.
    let a_kept: Vec<bool> = burst.iter().zip(&keep).filter(|(s, _)| **s == Some("a")).map(|(_, k)| *k).collect();
    assert!(a_kept[..50].iter().all(|k| !k) && a_kept[50..].iter().all(|k| *k));
  }

  #[test]
  fn a_gap_in_the_speech_starts_the_clock_again_from_now() {
    let t0 = Instant::now();
    let mut playout = Playout::default();
    // A full second handed over at once.
    assert_eq!(playout.admit(&vec![Some("a"); 50], t0).1, []);
    // Five seconds of silence, then another full second at once: nothing is dropped, the old clock
    // is long past.
    let (keep, late) = playout.admit(&vec![Some("a"); 50], t0 + ms(5000));
    assert!(keep.iter().all(|k| *k) && late.is_empty());
    assert_eq!(playout.clocks["a"], t0 + ms(6000));
    // Half a second later the first half of that second has played: half a second fits.
    let (keep, _) = playout.admit(&vec![Some("a"); 40], t0 + ms(5500));
    assert_eq!(keep.iter().filter(|k| **k).count(), 25);
  }

  #[test]
  fn a_speaker_is_read_from_the_hub_s_frame() {
    let mut frame = vec![3u8];
    frame.extend(b"123");
    frame.extend([0xfc, 0xff, 0xfe]);
    assert_eq!(speaker(&frame), Some("123"));
    // No packet after the id, an id longer than the frame, an empty frame: none.
    assert_eq!(speaker(&[3, b'1', b'2', b'3']), None);
    assert_eq!(speaker(&[9, b'1']), None);
    assert_eq!(speaker(&[]), None);
  }
}
