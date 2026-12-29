// What is still on its way to the hub when he puts the iPhone or iPad away. The app goes on with it by itself for as long
// as iOS lets it run (`busy`, `awake`: about half a minute, less where nothing is under way). What is not there by then iOS
// sends: a request that carries a file's rest, or anything else with a body, made while the app is still in front, for iOS
// puts off for hours what an app asks for from the background (Away.swift). It stands there until the app has stopped
// sending the same thing: at the hub a newer request ends the one before it, so there is one sender at a time. Back in the
// app, iOS lets go of it and the app goes on from what the hub has by then. The hub passes over bytes it has already
// (`again=1`), since iOS sends the same request again after a cut line.
//
// The app's own uploads (parts.rs) are here from the moment the hub has named them, also while they wait for their turn
// on the line: what is not here as he leaves, iOS never hears of, and iOS wakes the app only once it is done with all it
// has. A file the page sends itself is put aside by the page (`away_keep`): nobody else can read it, and the page stands
// still while the app is away. What he sent and the hub has not heard of, the page leaves here as one body
// (`away_left`): the app brings that itself as soon as he leaves, or iOS.

#![cfg_attr(not(target_os = "ios"), allow(dead_code))]

use std::collections::{HashMap, HashSet, VecDeque};
use std::future::Future;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use futures_util::future::BoxFuture;
use serde_json::{json, Value};
use tokio::sync::watch;

use crate::homes::Home;
use crate::in_order::{locked, At, Locked};

const PATH: &str = "/client/uploads/parts/";
/// Where the hub takes what he left behind (its src/left-behind.ts), and how that is called here: no upload has such an id.
const BEHIND_PATH: &str = "/client/left-behind";
const BEHIND: &str = "left behind";
/// When iOS begins what it has given up just before, in seconds: twice as long each time, or a hub that is off all night would
/// wake the app over and over.
const LATER: std::ops::RangeInclusive<u64> = 15..=900;
/// When iOS may begin what it is given as he leaves, in seconds from then. The app is stopped at about 25, and on an iPhone iOS
/// began 6 s later than it might: asked for at 30, nothing went for 11 s. As it asks, the app stops (`waited`). Not at once: what
/// began as he left and stood at the certificate was ended there within a tenth of a second (-999), and the next one was made
/// from the background, which iOS sends when it sees fit.
const FROM_IOS: u64 = 20;
/// The same for what the app will have up before it is stopped (`soon_up`): where iOS has a line open already it begins
/// without asking, and sends again all that was missing as he left. And for what the page left behind: it is small, the app
/// brings it by itself, and nobody can say how far it is.
const AFTER_STOP: u64 = 30;
/// So much sooner than the app is stopped a file has to be up to be left to the app.
const SPARE: Duration = Duration::from_secs(1);
/// When iOS begins what goes to it at once (`early`), in seconds: by then a look at Control Centre and a leaving are told apart.
const EARLY: u64 = 1;
/// What would be up sooner than this the app brings itself: it is stopped a little later.
const LONG: f64 = 25.0;
/// The same in bytes, where nothing went up lately to go by.
const MUCH: u64 = 25_000_000;
/// So long none of an early one's bytes go, and the app takes it back.
const STANDS: Duration = Duration::from_secs(3);
/// So long it has to show that it is no slower than a third of what the app was.
const LOOK: Duration = Duration::from_secs(5);
/// How many files of the phone's library the app sends at once. The others have all they need and wait, in his order.
const AT_ONCE: usize = 2;
/// A piece of a file the page puts aside.
const PIECE: usize = 1024 * 1024;

/// What iOS is asked to do with the file it is given, which begins at this place of the upload. An error: why not, in fixed
/// words and numbers, for the hub's log.
type Ask = Box<dyn Fn(u64, PathBuf) -> BoxFuture<'static, Result<Value, String>> + Send + Sync>;

/// The app's own request with all of it: the hub's status, or none where it was not reached.
type Own = Box<dyn Fn() -> BoxFuture<'static, Option<u16>> + Send + Sync>;

struct Up {
  name: String,
  file: PathBuf,
  /// Where the file begins in the upload: the page puts aside only what the hub lacks.
  from: u64,
  size: u64,
  have: AtomicU64,
  ask: Ask,
  /// Where the rest of it is written, under what name.
  rest: (PathBuf, String),
  /// The last one that was, and the place it begins at.
  written: Mutex<Option<(u64, PathBuf)>>,
  /// iOS has a request of it.
  given: AtomicBool,
  /// It is iOS's turn: the app sends nothing of it.
  handed: AtomicBool,
  /// The leaving in which iOS was last asked.
  tried: AtomicU64,
  /// Of what the page left behind: the app sends that itself while he is away, once at a time.
  own: Option<Own>,
  brings: AtomicBool,
  /// The app's own try of it is over (`Going::leave`): only iOS has it, and this name for its bytes.
  spare: OnceLock<PathBuf>,
  /// Its place on the line, for a file of the phone's library: the lower ones go first.
  place: AtomicU64,
  /// Of a file of the page's own, which the page sends as it likes: only for its number.
  number: Option<Place>,
  /// Which of how many files it was as iOS was first asked: one that is missing there shows in the hub's log.
  nth: OnceLock<String>,
  /// iOS may get it to begin at once.
  may_early: bool,
  early: Mutex<Option<Early>>,
  /// iOS had it since the app last heard where the hub is.
  took: AtomicBool,
  /// The early one took the other's place in this leaving.
  kept_early: AtomicBool,
  /// The other one goes: the end of an early one does not bring the file back to the app.
  goes: AtomicBool,
  /// When iOS may begin what it was given of it last, in seconds from his leaving.
  begins: AtomicU64,
  /// The bytes the hub lacked as the app last stopped with it, and the leaving in which that was.
  stopped: Mutex<Option<(u64, u64)>>,
}

/// A request that iOS begins at once, beside the one that waits until the app has stopped. The app stops as iOS begins; what
/// would go up twice in that half minute goes up once.
struct Early {
  leaving: u64,
  /// Where it begins, and where the app was as iOS did: what lies between goes up twice.
  at: u64,
  from: u64,
  began: Option<Instant>,
  /// iOS asked before he was gone, and waits for the answer: it may have been a look at Control Centre.
  asks: bool,
  /// How much had gone when, as far back as `LOOK`; and how fast the first of it was.
  seen: VecDeque<(Instant, u64)>,
  first: Option<u64>,
}

impl Early {
  fn sent(&mut self, bytes: u64) {
    let (now, Some(began)) = (Instant::now(), self.began) else { return };
    if self.seen.back().is_some_and(|(_, had)| *had >= bytes) {
      return;
    }
    self.seen.push_back((now, bytes));
    while self.seen.len() > 2 && now - self.seen[1].0 > LOOK {
      self.seen.pop_front();
    }
    if self.first.is_none() && now - began >= LOOK {
      self.first = Some((bytes as f64 / (now - began).as_secs_f64()) as u64);
    }
  }

  fn stands(&self) -> bool {
    let last = self.seen.back().map(|(at, _)| *at).or(self.began);
    last.is_some_and(|last| last.elapsed() >= STANDS)
  }

  /// Bytes a second of late; none before it has gone for as long as it takes to say.
  fn rate(&self) -> Option<f64> {
    let (began, (_, had)) = (self.began.filter(|began| began.elapsed() >= LOOK)?, self.seen.front()?);
    let since = self.seen.front().map_or(began, |(at, _)| *at);
    Some((self.seen.back()?.1 - had) as f64 / since.elapsed().as_secs_f64().max(0.1))
  }

  fn line(&self, how: &str) -> String {
    let left = locked(At::Left, &LEFT);
    let began = self.began.zip(*left).map_or("never began".into(), |(began, left)| format!("began after {} ms", began.saturating_duration_since(left).as_millis()));
    let first = self.first.map_or(String::new(), |first| format!("; first {} s at {} kB a second", LOOK.as_secs(), first / 1000));
    format!("early {how}; {began}{first}; {} kB of it twice", self.from.saturating_sub(self.at) / 1000)
  }
}

/// What the app itself sent lately to one hub, over all files: when, and how much. And the last speed that came of it.
#[derive(Default)]
struct Pace {
  went: VecDeque<(Instant, u64)>,
  last: Option<(Instant, f64)>,
}

/// By the hub's label: each is on a way of its own.
fn paces() -> Locked<'static, HashMap<String, Pace>> {
  static PACES: OnceLock<Mutex<HashMap<String, Pace>>> = OnceLock::new();
  locked(At::Paces, PACES.get_or_init(Default::default))
}

/// Bytes a second to that hub, where that is known.
fn speed(label: &str) -> Option<f64> {
  paces().get(label).and_then(Pace::known)
}

impl Pace {
  fn went(&mut self, bytes: u64) {
    let now = Instant::now();
    // After a rest it is another line perhaps, and the rest is none of its speed.
    if self.went.back().is_some_and(|(at, _)| now - *at > Duration::from_secs(10)) {
      self.went.clear();
    }
    self.went.push_back((now, bytes));
    while self.went.front().is_some_and(|(at, _)| now - *at > Duration::from_secs(10)) {
      self.went.pop_front();
    }
    let took = (now - self.went[0].0).as_secs_f64();
    if took >= 1.0 {
      // The first one began before it was counted.
      self.last = Some((now, self.went.iter().skip(1).map(|(_, bytes)| bytes).sum::<u64>() as f64 / took));
    }
  }

  /// Bytes a second, where that is known.
  fn known(&self) -> Option<f64> {
    self.last.filter(|(at, rate)| at.elapsed() < Duration::from_secs(300) && *rate > 0.0).map(|(_, rate)| rate)
  }

  /// The same, where it can be counted on: it went for some seconds, and goes still.
  fn steady(&self) -> Option<f64> {
    let (last, first) = (self.last?.0, self.went.front()?.0);
    self.known().filter(|_| last.elapsed() < LOOK && last - first >= STANDS)
  }
}

/// What is still to go to that hub, over the one line there is.
fn missing(label: &str) -> u64 {
  ups().values().filter(|up| up.own.is_none() && hub(&up.name) == label).map(|up| up.lacks()).sum()
}

/// Whether all that is still to go to that hub would keep the app longer than iOS lets it run.
fn takes_long(label: &str) -> bool {
  let rest = missing(label);
  speed(label).map_or(rest > MUCH, |rate| rest as f64 / rate > LONG)
}

/// Whether the app will have up all that goes to this hub before it is stopped, at the speed of now. No, where that is not sure:
/// then iOS may begin sooner, and asks (`waited`).
fn soon_up(label: &str) -> bool {
  // Of a file the hub has not named yet nobody knows the size. Read first: `ups` is not taken while `places` is held (`At`).
  let open = places().get(label).map_or(0, |places| places.open);
  let here = ups().values().filter(|up| up.own.is_none() && hub(&up.name) == label).count();
  let rate = paces().get(label).and_then(Pace::steady);
  let away = locked(At::Left, &LEFT).map_or(0.0, |left| left.elapsed().as_secs_f64());
  open <= here && rate.is_some_and(|rate| away + missing(label) as f64 / rate < LONG - SPARE.as_secs_f64())
}

/// When iOS may begin these, which it is about to be given: what it has already begins as it was told. Reckoned once for all of a
/// hub: they share its line, and iOS asks once.
fn reckon(these: &[Arc<Up>]) {
  let mut soon = HashMap::new();
  for up in these {
    let label = hub(&up.name);
    // The page's own files nobody sends while he is away.
    let after = up.own.is_some() || (*soon.entry(label).or_insert_with(|| soon_up(label)) && up.number.is_none());
    up.begins.store(if after { AFTER_STOP } else { FROM_IOS }, Ordering::SeqCst);
  }
}

impl Up {
  fn new(home: &Home, upload: &str, file: &Path, from: u64, size: u64, have: u64) -> Arc<Up> {
    let (of, id, named) = (home.clone(), upload.to_string(), name(home, upload));
    let ask = move |at, rest: PathBuf| {
      let (of, name, path) = (of.clone(), named.clone(), format!("{PATH}{id}?at={at}&again=1"));
      Box::pin(async move { asks(&of, &name, "PUT", &path, "application/octet-stream", &rest).await }) as BoxFuture<'static, _>
    };
    Up::of(name(home, upload), file, from, size, have, Box::new(ask), (folder(home), upload.into()), None)
  }

  #[allow(clippy::too_many_arguments)]
  fn of(name: String, file: &Path, from: u64, size: u64, have: u64, ask: Ask, rest: (PathBuf, String), own: Option<Own>) -> Arc<Up> {
    Arc::new(Up { name, file: file.into(), from, size, have: have.into(), ask, rest, written: None.into(), given: false.into(), handed: false.into(), tried: 0.into(), own, brings: false.into(), spare: OnceLock::new(), may_early: false, early: None.into(), took: false.into(), kept_early: false.into(), goes: false.into(), begins: AFTER_STOP.into(), stopped: None.into(), place: u64::MAX.into(), number: None, nth: OnceLock::new() })
  }

  fn bytes(&self) -> &Path {
    self.spare.get().unwrap_or(&self.file)
  }

  /// The bytes the hub does not have yet.
  fn lacks(&self) -> u64 {
    self.size.saturating_sub(self.have.load(Ordering::SeqCst))
  }

  fn hand(&self, to_ios: bool) {
    self.whose(to_ios);
    self.took.fetch_or(to_ios, Ordering::SeqCst);
    turned();
  }

  fn whose(&self, ios: bool) {
    if !self.handed.swap(ios, Ordering::SeqCst) && ios {
      *locked(At::Stopped, &self.stopped) = Some((LEAVINGS.load(Ordering::SeqCst), self.lacks()));
    }
  }

  /// The app got nowhere with it. Whether it stays here all the same, with iOS or for another try of the app's own: only
  /// while he is away, for in front iOS sends nothing. iOS has it from when it begins; before that nobody else would send it.
  fn give_way(&self) -> bool {
    let given = AWAY.load(Ordering::SeqCst) && self.given.load(Ordering::SeqCst);
    if given && self.begins_in() == 0 && !self.handed.load(Ordering::SeqCst) {
      self.lets_go();
    }
    given
  }

  /// From here on iOS sends it, with the request that waited.
  fn lets_go(&self) {
    self.goes.store(true, Ordering::SeqCst);
    if self.early().take().is_some() {
      system::early(&self.name, Do::Stop);
    }
    self.hand(true);
    system::go(&self.name);
  }

  /// Whether iOS is to be asked for it in this leaving. True once: whoever hears it does that.
  fn is_to_go(&self, leaving: u64) -> bool {
    self.lacks() > 0 && self.tried.swap(leaving, Ordering::SeqCst) != leaving
  }

  fn begins_in(&self) -> u64 {
    begins_in(self.begins.load(Ordering::SeqCst))
  }

  fn early(&self) -> Locked<'_, Option<Early>> {
    locked(At::Early, &self.early)
  }

  /// The early one has it from the app, and is not over.
  fn goes_early(&self) -> bool {
    self.early().as_ref().is_some_and(|early| early.began.is_some())
  }

  fn nth(&self) -> Option<&String> {
    if self.nth.get().is_none() {
      let mine = self.number.as_ref().map_or(self.place.load(Ordering::SeqCst), |place| place.0);
      // How many the page still brings is not known here.
      let known = |nth: String| if self.number.is_some() { nth.split(" of ").next().unwrap_or_default().into() } else { nth };
      let _ = places().get(hub(&self.name)).and_then(|places| places.nth(mine)).map(|nth| self.nth.set(known(nth)));
    }
    self.nth.get()
  }

  /// Whether as many as go at once are before it on the line to its hub: one hub that takes nothing holds up no file for
  /// another. What iOS sends takes no place there.
  fn waits(&self) -> bool {
    let (mine, rest) = (self.place.load(Ordering::SeqCst), |up: &Up| up.have.load(Ordering::SeqCst) < up.size);
    let before = |up: &Up| hub(&up.name) == hub(&self.name) && up.place.load(Ordering::SeqCst) < mine && rest(up) && !up.handed.load(Ordering::SeqCst) && !earlier_ones().contains(&up.name);
    rest(self) && ups().values().filter(|up| before(up)).count() >= AT_ONCE
  }

  /// It is at the hub, or not wanted any more. Whether it still stood here: another try may stand in its place by now.
  fn done(self: &Arc<Up>) -> bool {
    let mut ups = ups();
    let here = ups.get(&self.name).is_some_and(|now| Arc::ptr_eq(now, self));
    if here {
      ups.remove(&self.name);
      if self.given.load(Ordering::SeqCst) {
        system::stop(&self.name, || ());
      }
    }
    drop(ups);
    turned();
    here
  }
}

impl Drop for Up {
  fn drop(&mut self) {
    if let Some(spare) = self.spare.get() {
      let _ = std::fs::remove_file(spare);
    }
    if let Some((_, file)) = self.written.get_mut().unwrap_or_else(|e| e.into_inner()).take() {
      let _ = std::fs::remove_file(file);
    }
  }
}

/// A request to `home` as iOS makes it: `body` is a file, and goes when the app itself is gone.
async fn asks(home: &Home, name: &str, method: &str, path: &str, content_type: &str, body: &Path) -> Result<Value, String> {
  let hub = home.signed_in().ok_or("not signed in")?;
  let token = hub.token().await.map_err(|e| format!("no sign-in: {}", e.reason().unwrap_or("other")))?;
  let config = &hub.config;
  Ok(json!({
    "name": name,
    "method": method,
    "url": format!("https://{}{path}", config.socket().map_err(|_| "no address")?),
    "host": config.name,
    "ca": config.ca_der,
    "file": body,
    "headers": {
      "Host": config.origin().trim_start_matches("https://"),
      "Authorization": format!("Bearer {token}"),
      crate::hub::KEY_HEADER: config.key_id,
      "Content-Type": content_type,
    },
  }))
}

/// Told whenever a file goes to iOS, comes back, or is not here any more.
fn turns() -> &'static watch::Sender<()> {
  static TURNS: OnceLock<watch::Sender<()>> = OnceLock::new();
  TURNS.get_or_init(Default::default)
}

fn turned() {
  turns().send_replace(());
}

/// By `name`, what iOS still sends for an earlier start of the app. It ended the app and started it again from behind, to ask
/// about the hub's certificate: the page then begins its files anew, and at the hub a newer part ends the one before it. So the
/// app leaves these to iOS until it is done with them, or he is back.
fn earlier_ones() -> Locked<'static, HashSet<String>> {
  static EARLIER: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
  locked(At::Earlier, EARLIER.get_or_init(Default::default))
}

/// By `name`, the key under which each upload begins at the hub.
fn keys() -> Locked<'static, HashMap<String, String>> {
  static KEYS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
  locked(At::Keys, KEYS.get_or_init(Default::default))
}

/// The hub calls the upload with this key `upload`. `label`: the hub's, here (homes.rs).
pub fn named(label: &str, key: &str, upload: &str) {
  keys().insert(format!("{label} {upload}"), key.into());
}

/// The key of a photo of the library that has begun at the hub, is not whole there as far as the app knows, and has no try
/// running here. Its keys alone say what they are of (parts.rs).
pub fn at_rest(home: &Home, upload: &str) -> Option<String> {
  resting(&name(home, upload))
}

fn resting(name: &str) -> Option<String> {
  let key = keys().get(name).filter(|key| key.starts_with("sha256-")).cloned();
  key.filter(|_| ups().get(name).is_none_or(|up| up.spare.get().is_some()))
}

/// The hub has all of it.
pub fn whole(label: &str, upload: &str) {
  keys().remove(&format!("{label} {upload}"));
}

/// Before a new try of an upload begins at the hub: that alone ends the request before it there, and the page tries again each
/// time iOS wakes the app. So it waits for as long as iOS has the upload, or until he is back.
pub async fn may_begin(label: &str, key: &str) {
  let with_ios = || {
    let named: Vec<_> = keys().iter().filter(|(name, of)| *of == key && hub(name) == label).map(|(name, _)| name.clone()).collect();
    AWAY.load(Ordering::SeqCst) && named.iter().any(|name| ups().get(name).is_some_and(|up| up.handed.load(Ordering::SeqCst) || (sleeping() && up.given.load(Ordering::SeqCst))) || earlier_ones().contains(name))
  };
  let mut turn = turns().subscribe();
  if with_ios() {
    let _still = Counted::new(&STILL);
    while with_ios() {
      let _ = turn.changed().await;
    }
  }
}

/// By `name`: two hubs may call an upload alike.
fn all() -> &'static Mutex<HashMap<String, Arc<Up>>> {
  static ALL: OnceLock<Mutex<HashMap<String, Arc<Up>>>> = OnceLock::new();
  ALL.get_or_init(Default::default)
}

fn ups() -> Locked<'static, HashMap<String, Arc<Up>>> {
  locked(At::Ups, all())
}

/// When the page last brought a piece, of any file, or he left. It puts one file aside after the other, and begins only
/// once the hub knows the message: so after a whole file, and after his leaving, the next piece may be on its way.
static LAST: Mutex<Option<Instant>> = Mutex::new(None);

fn may_come() {
  *locked(At::Last, &LAST) = Some(Instant::now());
}

/// A page that brings nothing for a while has stopped.
fn still_coming() -> bool {
  locked(At::Last, &LAST).is_some_and(|last| last.elapsed() < Duration::from_secs(3))
}

fn name(home: &Home, upload: &str) -> String {
  format!("{} {upload}", home.label)
}

/// The label of the hub that a `name` is of.
fn hub(name: &str) -> &str {
  name.split(' ').next().unwrap_or_default()
}

/// It stands in an address and in a file's name.
fn is_id(upload: &str) -> bool {
  (1..=80).contains(&upload.len()) && upload.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// A file's place in his order, from Send until it is over with, also while it is not ready yet; and the label of the hub it
/// goes to. No hub hears of how many go to another.
pub struct Place(u64, String);

#[derive(Default)]
struct Places {
  next: u64,
  /// The first of those that count together: from when none was under way until none is any more.
  first: u64,
  open: usize,
}

impl Places {
  fn take(&mut self) -> u64 {
    if self.open == 0 {
      self.first = self.next;
    }
    self.open += 1;
    self.next += 1;
    self.next - 1
  }

  fn nth(&self, place: u64) -> Option<String> {
    place.checked_sub(self.first).filter(|_| place < self.next).map(|n| format!("file {} of {}", n + 1, self.next - self.first))
  }
}

fn places() -> Locked<'static, HashMap<String, Places>> {
  static PLACES: OnceLock<Mutex<HashMap<String, Places>>> = OnceLock::new();
  locked(At::Places, PLACES.get_or_init(Default::default))
}

pub fn place(label: &str) -> Place {
  Place(places().entry(label.into()).or_default().take(), label.into())
}

impl Drop for Place {
  fn drop(&mut self) {
    if let Some(places) = places().get_mut(&self.1) {
      places.open -= 1;
    }
  }
}

/// An upload of the app's own, for as long as it runs.
pub struct Going(Arc<Up>);

impl Going {
  fn stands(up: Arc<Up>) -> Going {
    let before = ups().insert(up.name.clone(), up.clone());
    // Another try of it: what iOS has of the one before is the same file.
    if let Some(before) = before.filter(|before| before.given.load(Ordering::SeqCst)) {
      up.given.store(true, Ordering::SeqCst);
      up.tried.store(before.tried.load(Ordering::SeqCst), Ordering::SeqCst);
      up.handed.store(before.handed.load(Ordering::SeqCst), Ordering::SeqCst);
      up.goes.store(before.goes.load(Ordering::SeqCst), Ordering::SeqCst);
      up.begins.store(before.begins.load(Ordering::SeqCst), Ordering::SeqCst);
      let stopped = *locked(At::Stopped, &before.stopped);
      *locked(At::Stopped, &up.stopped) = stopped;
    }
    stands(&up);
    Going(up)
  }

  /// This try is over, not the upload: what iOS has of it goes on. The page ends a try that stands still, by a clock that does
  /// not know that the app slept.
  pub fn leave(&self) {
    let up = &self.0;
    if !AWAY.load(Ordering::SeqCst) || !up.given.load(Ordering::SeqCst) {
      return;
    }
    let spare = rest_of(&up.rest.0, &up.rest.1).with_extension("kept");
    match same(&up.file, &spare) {
      Ok(()) => drop(up.spare.set(spare)),
      Err(e) => eprintln!("[vocorum] away: no name for a file that goes on: {e}"),
    }
  }

  pub fn new(home: &Home, upload: &str, file: &Path, size: u64, have: u64, place: &Place, may_early: bool) -> Going {
    let mut up = Up::new(home, upload, file, 0, size, have);
    if let Some(up) = Arc::get_mut(&mut up) {
      up.may_early = may_early;
    }
    up.place.store(place.0, Ordering::SeqCst);
    Going::stands(up)
  }

  pub fn has(&self, have: u64) {
    let had = self.0.have.swap(have, Ordering::SeqCst);
    // Not what iOS brought in between.
    if have > had && !self.0.took.swap(false, Ordering::SeqCst) {
      paces().entry(hub(&self.0.name).into()).or_default().went(have - had);
    }
    // The next one on the line may go.
    if have >= self.0.size {
      turned();
    }
  }

  /// Until it is this one's turn on the line.
  pub async fn turn(&self) {
    let mut turn = turns().subscribe();
    while self.0.waits() {
      let _ = turn.changed().await;
    }
  }

  /// One request of it, in its turn and only while the app sends it itself: dropped when it is iOS's turn, and made again after that.
  /// The hub then says where it is. `lost`: the hub was not reached.
  pub async fn here<T, F: Future<Output = T>>(&self, lost: impl Fn(&T) -> bool, request: impl Fn() -> F) -> T {
    here(|| self.0.handed.load(Ordering::SeqCst) || earlier_ones().contains(&self.0.name), |said| lost(said) && self.0.give_way(), || async {
      self.turn().await;
      request().await
    })
    .await
  }
}

impl Drop for Going {
  fn drop(&mut self) {
    if self.0.spare.get().is_none() {
      self.0.done();
    }
  }
}

/// `stays`: what the request said is no answer, and it is made again, by the app or by iOS.
async fn here<T, F: Future<Output = T>>(handed: impl Fn() -> bool, stays: impl Fn(&T) -> bool, request: impl Fn() -> F) -> T {
  let mut turn = turns().subscribe();
  loop {
    if handed() {
      let _still = Counted::new(&STILL);
      while handed() {
        let _ = turn.changed().await;
      }
    }
    let taken = async {
      while !handed() {
        let _ = turn.changed().await;
      }
    };
    let sends = async {
      let said = request().await;
      if !stays(&said) {
        return Some(said);
      }
      tokio::time::sleep(Duration::from_secs(1)).await;
      None
    };
    tokio::select! {
      biased;
      _ = taken => {}
      said = sends => if let Some(said) = said {
        return said;
      },
    }
  }
}

// MARK: files the page sends itself

fn folder(home: &Home) -> PathBuf {
  home.dir.join("away")
}

/// A piece of a file whose upload the hub calls `upload`, at its place. `from`: the place of the first piece. With the
/// last one the file can go on without the page.
pub fn keep(home: &Home, upload: &str, from: u64, at: u64, size: u64, bytes: &[u8]) -> Result<(), String> {
  if !is_id(upload) || bytes.len() > PIECE || at < from || at + bytes.len() as u64 > size {
    return Err("Not a piece of an upload.".into());
  }
  let file = folder(home).join(format!("{upload}.kept"));
  let name = name(home, upload);
  if at == from {
    // A page that began anew, from another place than the one before: what stood here is not the file any more.
    forget(&mut ups(), &name, &file);
  }
  let length = add(&file, at - from, bytes).map_err(|e| e.to_string())?;
  if from + length == size {
    let new = || {
      let mut up = Up::new(home, upload, &file, from, size, from);
      if let Some(up) = Arc::get_mut(&mut up) {
        up.number = Some(place(&home.label));
      }
      up
    };
    let up = ups().entry(name).or_insert_with(new).clone();
    stands(&up);
  }
  may_come();
  if AWAY.load(Ordering::SeqCst) {
    stay_awake();
  }
  Ok(())
}

/// Not one of the app's own.
fn forget(ups: &mut HashMap<String, Arc<Up>>, name: &str, kept: &Path) {
  if ups.get(name).is_some_and(|up| up.file == kept) {
    ups.remove(name);
    turned();
  }
}

/// One whose try is over (`Going::leave`): or iOS would be asked for it again.
fn forget_left(name: &str) {
  let mut ups = ups();
  if ups.get(name).is_some_and(|up| up.spare.get().is_some()) {
    ups.remove(name);
    drop(ups);
    turned();
  }
}

/// It is to rest, and its try is over: iOS lets go of it.
pub fn rests(label: &str, upload: &str) {
  let name = format!("{label} {upload}");
  if ups().get(&name).is_some_and(|up| up.spare.get().is_some()) {
    forget_left(&name);
    system::stop(&name, || ());
  }
}

/// The file's length now. A piece that does not follow the last one is refused.
fn add(file: &Path, at: u64, bytes: &[u8]) -> std::io::Result<u64> {
  if let Some(folder) = file.parent() {
    std::fs::create_dir_all(folder)?;
  }
  if at == 0 {
    // Not written over: iOS may still have the one before under a name of its own (`rest_for`).
    let _ = std::fs::remove_file(file);
  }
  let mut kept = std::fs::OpenOptions::new().create(true).append(true).open(file)?;
  if kept.seek(SeekFrom::End(0))? != at {
    return Err(std::io::Error::other("a piece is missing"));
  }
  kept.write_all(bytes)?;
  Ok(at + bytes.len() as u64)
}

/// The upload is over, or not wanted any more. When this answers, iOS sends nothing of it: what he took back must not
/// arrive after all. The app's own uploads go on; the page ends them by their token.
pub async fn let_go(home: &Home, upload: &str) -> Result<(), String> {
  if !is_id(upload) {
    return Err("Not an upload.".into());
  }
  let kept = folder(home).join(format!("{upload}.kept"));
  forget(&mut ups(), &name(home, upload), &kept);
  forget_left(&name(home, upload));
  if earlier_ones().remove(&name(home, upload)) {
    turned();
  }
  let _ = std::fs::remove_file(kept);
  stopped(&name(home, upload)).await
}

/// iOS may have it from an earlier start of the app too.
async fn stopped(name: &str) -> Result<(), String> {
  let (tell, told) = tokio::sync::oneshot::channel();
  system::stop(name, move || tell.send(()).unwrap_or_default());
  tokio::time::timeout(Duration::from_secs(5), told).await.map_err(|_| "iOS still has the file.".to_string())?.map_err(|e| e.to_string())
}

/// What the page itself writes to an upload in parts, as it passes through the app; a part is `PUT <PATH><id>?at=<n>`. The
/// page runs on for some seconds after he left, and at the hub a newer part ends the one before it: so it goes only while it
/// is not iOS's turn, as the app's own do, and before the app sleeps it is ended. The hub then says where it is, and the page
/// goes on from there. `taken`: the hub took it; `lost`: the hub was not reached.
pub async fn part<T, F: Future<Output = T>>(home: &Home, path_and_query: &str, length: usize, request: impl Fn() -> F, taken: impl Fn(&T) -> bool, lost: impl Fn(&T) -> bool) -> T {
  let part = path_and_query.strip_prefix(PATH).and_then(|rest| rest.split_once('?'));
  let Some((name, query)) = part.map(|(upload, query)| (name(home, upload), query)) else { return here(sleeping, |_| false, request).await };
  let up = || ups().get(&name).cloned();
  let said = here(|| sleeping() || up().is_some_and(|up| up.handed.load(Ordering::SeqCst)) || earlier_ones().contains(&name), |said| lost(said) && up().is_some_and(|up| up.give_way()), request).await;
  if let Some(at) = query.split('&').find_map(|part| part.strip_prefix("at=")?.parse::<u64>().ok()).filter(|_| taken(&said)) {
    if let Some(up) = up() {
      up.have.fetch_max(at + length as u64, Ordering::SeqCst);
    }
  }
  said
}

// MARK: what the page leaves behind

/// By `behind`: the last one of each hub's page.
static VERSIONS: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);

fn behind(home: &Home) -> String {
  format!("{} {BEHIND}", home.label)
}

/// A piece of the body of a version that lies here, for a later one: the page hands no file over twice.
pub fn had(home: &Home, version: u64, from: u64, size: u64) -> Result<Vec<u8>, String> {
  had_in(&folder(home), version, from, size).map_err(|e| e.to_string())
}

fn had_in(folder: &Path, version: u64, from: u64, size: u64) -> std::io::Result<Vec<u8>> {
  let mut bytes = vec![0; size.min(PIECE as u64) as usize];
  let mut kept = std::fs::File::open(folder.join(format!("{BEHIND}-{version}.kept")))?;
  kept.seek(SeekFrom::Start(from))?;
  kept.read_exact(&mut bytes)?;
  Ok(bytes)
}

/// A piece of all that he sent and the hub has not heard of, as one body for BEHIND_PATH: a later version takes the place of
/// the one before once it is whole, an older one is refused, and one of no size says that nothing is left.
pub async fn left(home: &Home, version: u64, at: u64, size: u64, bytes: &[u8]) -> Result<(), String> {
  let (name, folder, of) = (behind(home), folder(home), home.clone());
  let up = |file: &Path| {
    let (named, own, body) = (name.clone(), of.clone(), file.to_path_buf());
    let ask = move |_, rest: PathBuf| {
      let (of, name) = (of.clone(), named.clone());
      Box::pin(async move { asks(&of, &name, "POST", BEHIND_PATH, "application/octet-stream", &rest).await }) as BoxFuture<'static, _>
    };
    let own = move || Box::pin(bring_behind(own.clone(), body.clone(), size)) as BoxFuture<'static, _>;
    Up::of(name.clone(), file, 0, size, 0, Box::new(ask), (folder.clone(), BEHIND.into()), Some(Box::new(own)))
  };
  left_in(&name, &folder, version, at, size, bytes, up).await
}

async fn left_in(name: &str, folder: &Path, version: u64, at: u64, size: u64, bytes: &[u8], up: impl FnOnce(&Path) -> Arc<Up>) -> Result<(), String> {
  if bytes.len() > PIECE || at.checked_add(bytes.len() as u64).is_none_or(|end| end > size) {
    return Err("Not a piece of it.".into());
  }
  let last = |is: &dyn Fn(&mut u64) -> bool| is(locked(At::Versions, &VERSIONS).get_or_insert_default().entry(name.into()).or_default());
  if !last(&|last| {
    *last = version.max(*last);
    *last == version
  }) {
    return Err("A later one is here.".into());
  }
  let file = folder.join(format!("{BEHIND}-{version}.kept"));
  if size > 0 {
    if at == 0 {
      forget(&mut ups(), name, &file);
    }
    if add(&file, at, bytes).map_err(|e| e.to_string())? < size {
      return Ok(());
    }
  }
  // What an earlier start of the app gave iOS ends too: two of them would cut each other's files at the hub.
  let old = ups().remove(name);
  turned();
  let ended = stopped(name).await;
  drop(old);
  if !last(&|last| *last == version) {
    return Ok(());
  }
  for old in std::fs::read_dir(folder).into_iter().flatten().flatten().map(|f| f.path()).filter(|f| size == 0 || *f != file) {
    if old.extension().is_some_and(|e| e == "kept") && old.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(BEHIND)) {
      let _ = std::fs::remove_file(old);
    }
  }
  if size == 0 {
    return ended;
  }
  let up = up(&file);
  ups().insert(name.into(), up.clone());
  stands(&up);
  if GONE.load(Ordering::SeqCst) {
    bring(up);
  }
  Ok(())
}

/// The hub has said what becomes of it, and the same body would hear the same again.
fn ends_it(status: u16) -> bool {
  !matches!(status, 0 | 401 | 408 | 429 | 500..)
}

/// It is up to the hub now.
fn taken(up: &Arc<Up>) {
  if up.done() {
    let _ = std::fs::remove_file(&up.file);
  }
}

/// While he is away the app sends it itself, again as long as the hub says nothing, and iOS once the app is not to.
fn bring(up: Arc<Up>) {
  if up.own.is_none() || up.brings.swap(true, Ordering::SeqCst) {
    return;
  }
  let busy = busy();
  tauri::async_runtime::spawn(async move {
    let Some(own) = &up.own else { return };
    let wanted = || AWAY.load(Ordering::SeqCst) && ups().get(&up.name).is_some_and(|now| Arc::ptr_eq(now, &up));
    loop {
      let mut turn = turns().subscribe();
      let unwanted = async {
        while wanted() {
          let _ = turn.changed().await;
        }
      };
      let sends = async {
        loop {
          let said = here(|| !wanted() || sleeping() || up.handed.load(Ordering::SeqCst), |said: &Option<u16>| said.is_none() && up.give_way(), own).await;
          if let Some(status) = said.filter(|status| ends_it(*status)) {
            return status;
          }
          tokio::time::sleep(Duration::from_secs(1)).await;
        }
      };
      tokio::select! {
        biased;
        _ = unwanted => {}
        status = sends => {
          tell(&up.name, &format!("status {status}, sent by the app; {} bytes", up.size));
          taken(&up);
        }
      }
      up.brings.store(false, Ordering::SeqCst);
      // He may have left again meanwhile.
      if !wanted() || up.brings.swap(true, Ordering::SeqCst) {
        break;
      }
    }
    drop(busy);
  });
}

async fn bring_behind(home: Home, file: PathBuf, size: u64) -> Option<u16> {
  let hub = home.signed_in()?;
  // A body that is streamed cannot be sent a second time, so the sign-in is checked first.
  let token = hub.proved_token().await.ok()?;
  let file = std::fs::File::open(file).ok()?;
  let body = futures_util::stream::try_unfold(file, |mut file| async move {
    let read = tokio::task::spawn_blocking(move || {
      let mut piece = vec![0u8; PIECE];
      file.read(&mut piece).map(|n| {
        piece.truncate(n);
        (n > 0).then(|| (bytes::Bytes::from(piece), file))
      })
    });
    read.await.map_err(std::io::Error::other)?
  });
  let request = hub.transfers.post(hub.url(BEHIND_PATH)).bearer_auth(token).header(crate::hub::KEY_HEADER, &hub.config.key_id);
  let request = request.header("content-type", "application/octet-stream").header("content-length", size).body(reqwest::Body::wrap_stream(body));
  let _goes_up = hub.line.heard.goes_up(size as usize);
  let said = async {
    let response = request.send().await.ok()?;
    let status = response.status().as_u16();
    response.bytes().await.ok().map(|_| status)
  };
  tokio::select! {
    said = said => said,
    _ = hub.gone() => None,
  }
}

/// Log Out, or a hub that knows this device no more: nothing of his waits for it here, nor with iOS.
pub fn empty(home: &Home) {
  forget_all(&home.label);
  let _ = std::fs::remove_dir_all(folder(home));
}

fn forget_all(label: &str) {
  let behind = format!("{label} {BEHIND}");
  let mut names = HashSet::from([behind.clone()]);
  names.extend(ups().keys().filter(|name| hub(name) == label).cloned());
  // Also what iOS has from an earlier start of the app.
  names.extend(keys().extract_if(|name, _| hub(name) == label).map(|(name, _)| name));
  earlier_ones().retain(|name| hub(name) != label);
  for name in names {
    ups().remove(&name);
    system::stop(&name, || ());
  }
  turned();
  if let Some(versions) = locked(At::Versions, &VERSIONS).as_mut() {
    versions.remove(&behind);
  }
}

/// What a page left here that has ended since: it puts its files aside anew. What iOS was given goes away when iOS says
/// that it is over; it gives up after seven days.
pub fn tidy(home: &Home) {
  for file in std::fs::read_dir(folder(home)).into_iter().flatten().flatten() {
    if file.path().extension().is_some_and(|e| e == "kept") || is_old(&file.path()) {
      let _ = std::fs::remove_file(file.path());
    }
  }
}

/// By its name (`rest_of`): the file itself may be a film of his, and as old as that.
fn is_old(rest: &Path) -> bool {
  let made = rest.file_name().and_then(|name| name.to_str()).and_then(|name| name.rsplit('-').nth(1)).and_then(|ms| ms.parse::<u64>().ok()).map(Duration::from_millis);
  let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
  made.is_none_or(|made| now.saturating_sub(made) > Duration::from_secs(8 * 24 * 3600))
}

// MARK: he leaves, and is back

/// A name of its own each time: iOS may still be reading what an earlier start of the app gave it of the same upload, and
/// other bytes put in its place would become part of his file.
fn rest_of(folder: &Path, upload: &str) -> PathBuf {
  static NEXT: AtomicU64 = AtomicU64::new(0);
  let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
  folder.join(format!("{upload}-{now}-{}.rest", NEXT.fetch_add(1, Ordering::SeqCst)))
}

/// The rest of it as a file of iOS's own, for the hub has `have`; and the place it begins at. What lies here already serves
/// again (the file itself, or the rest of the last leaving), as long as no more than a sixteenth goes up twice, which the hub
/// passes over. So he leaves within a second of Send, or pulls down Control Centre, and no film is written for that; and iOS
/// is asked while the app is still in front.
fn rest_for(up: &Up, have: u64) -> std::io::Result<(u64, PathBuf)> {
  let to = rest_of(&up.rest.0, &up.rest.1);
  std::fs::create_dir_all(&up.rest.0)?;
  let mut written = up.written.lock().unwrap_or_else(|e| e.into_inner());
  let mut here = vec![(up.from, up.bytes().to_path_buf())];
  here.extend(written.clone());
  here.retain(|(at, _)| *at <= have && have - at <= (up.size - have) / 16);
  if let Some((at, file)) = here.into_iter().max_by_key(|(at, _)| *at) {
    return same(&file, &to).map(|()| (at, to));
  }
  if let Some((_, old)) = written.take() {
    let _ = std::fs::remove_file(old);
  }
  let rest = to.with_extension("kept");
  if let Err(e) = cut(up.bytes(), have - up.from, &rest).and_then(|()| same(&rest, &to)) {
    let _ = std::fs::remove_file(rest);
    return Err(e);
  }
  *written = Some((have, rest));
  Ok((have, to))
}

/// Another name for the same bytes, or a copy, which on the iPhone's disk is a clone.
fn same(file: &Path, to: &Path) -> std::io::Result<()> {
  std::fs::hard_link(file, to).or_else(|_| std::fs::copy(file, to).map(drop))
}

/// `file` from `at` on, into `rest`.
fn cut(file: &Path, at: u64, rest: &Path) -> std::io::Result<()> {
  let (mut from, mut to) = (std::fs::File::open(file)?, std::fs::File::create(rest)?);
  from.seek(SeekFrom::Start(at))?;
  let mut piece = vec![0u8; PIECE];
  loop {
    match from.read(&mut piece)? {
      0 => return Ok(()),
      n => to.write_all(&piece[..n])?,
    }
  }
}

/// From the moment he begins to leave until the app is in front again. A pull of Control Centre counts: whether he goes on
/// from there to another app shows only when it is too late to ask iOS for anything.
static AWAY: AtomicBool = AtomicBool::new(false);
/// The app is in the background.
static GONE: AtomicBool = AtomicBool::new(false);
/// Since when, by the clock on the wall: the other one stands still while the phone sleeps.
static GONE_AT: Mutex<Option<SystemTime>> = Mutex::new(None);
/// So long after he has left, whatever runs is iOS's doing.
const RESTS: Duration = Duration::from_secs(60);

pub fn is_gone() -> bool {
  GONE.load(Ordering::SeqCst)
}

/// For how long he has been away; no time at all while the app is in front.
fn away_for() -> Duration {
  let at = *GONE_AT.lock().unwrap_or_else(|e| e.into_inner());
  at.filter(|_| is_gone()).and_then(|at| at.elapsed().ok()).unwrap_or_default()
}

/// He has left some time ago, and the app runs all the same: iOS woke it, or a call goes on.
pub fn long_gone() -> bool {
  away_for() >= RESTS
}
/// For a test in the Simulator, which cannot wait for it: he left two hours ago.
#[cfg(target_os = "ios")]
pub fn left_long_ago() {
  *GONE_AT.lock().unwrap_or_else(|e| e.into_inner()) = SystemTime::now().checked_sub(Duration::from_secs(7200));
}
/// iOS is about to stop the app, or has.
static SLEEPS: AtomicBool = AtomicBool::new(false);
/// How often he has left, and when he did last.
static LEAVINGS: AtomicU64 = AtomicU64::new(0);
static LEFT: Mutex<Option<Instant>> = Mutex::new(None);

/// In how many seconds iOS begins what it was given as he left. The clock may stand still while the phone sleeps: some seconds too
/// many then, never too few.
fn begins_in(from: u64) -> u64 {
  let left = locked(At::Left, &LEFT);
  left.map_or(0, |left| from.saturating_sub(left.elapsed().as_secs()))
}

/// Between an early one and the one that waits is chosen before that begins: they go over one line, on which iOS does not ask.
fn chooses() -> bool {
  begins_in(FROM_IOS) <= 4
}

/// `awake` runs.
static AWAKE: AtomicBool = AtomicBool::new(false);
/// What the app writes to a hub just now, and how many of those wait because it is iOS's turn.
static BUSY: AtomicUsize = AtomicUsize::new(0);
static STILL: AtomicUsize = AtomicUsize::new(0);

/// How many are just being given to iOS, and how many uploads begin that the hub has not named yet.
static GIVES: AtomicUsize = AtomicUsize::new(0);
static BEGINS: AtomicUsize = AtomicUsize::new(0);

struct Counted(&'static AtomicUsize);

impl Counted {
  fn new(of: &'static AtomicUsize) -> Counted {
    of.fetch_add(1, Ordering::SeqCst);
    Counted(of)
  }
}

impl Drop for Counted {
  fn drop(&mut self) {
    self.0.fetch_sub(1, Ordering::SeqCst);
  }
}

/// Something of his on its way to a hub: the app runs on for it when he leaves, for as long as this is kept.
pub struct Busy(#[allow(dead_code)] Counted);

pub fn busy() -> Busy {
  let busy = Busy(Counted::new(&BUSY));
  if AWAY.load(Ordering::SeqCst) {
    stay_awake();
  }
  busy
}

impl Drop for Busy {
  fn drop(&mut self) {
    // The next step of the same thing (the message, once its voice note is up) follows on its heels.
    may_come();
  }
}

/// It waits for something that comes without the app: that alone keeps the app awake no longer.
pub struct Still(#[allow(dead_code)] Counted);

pub fn still() -> Still {
  Still(Counted::new(&STILL))
}

/// An upload that will stand here (`Going`) as soon as the hub has named it.
pub struct Begins(#[allow(dead_code)] Counted);

pub fn begins() -> Begins {
  Begins(Counted::new(&BEGINS))
}

/// It is here from now on: while he is away iOS gets it at once. In an app that is only woken for some seconds iOS sends it, not
/// the app.
fn stands(up: &Arc<Up>) {
  if AWAY.load(Ordering::SeqCst) && !earlier_ones().contains(&up.name) {
    if sleeping() {
      up.hand(true);
    }
    give_now(std::slice::from_ref(up), LEAVINGS.load(Ordering::SeqCst));
  }
}

fn give_now(these: &[Arc<Up>], leaving: u64) {
  let these: Vec<_> = these.iter().filter(|up| up.is_to_go(leaving)).cloned().collect();
  reckon(&these);
  for up in these {
    let gives = Counted::new(&GIVES);
    tauri::async_runtime::spawn(async move {
      give(&up, leaving, false).await;
      drop(gives);
    });
  }
}

/// All that is here goes to iOS before this ends: with the side button the app is in the background as soon as the word that he
/// leaves is done with, and what is asked from there iOS may put off for hours. It takes some milliseconds; longer only where
/// the hub is just naming an upload, and never so long that he would see it.
fn give_all(leaving: u64) {
  let (start, most) = (Instant::now(), Duration::from_millis(if BEGINS.load(Ordering::SeqCst) > 0 { 500 } else { 150 }));
  let here: Vec<_> = ups().values().filter(|up| !earlier_ones().contains(&up.name)).cloned().collect();
  give_now(&here, leaving);
  while GIVES.load(Ordering::SeqCst) + BEGINS.load(Ordering::SeqCst) > 0 && start.elapsed() < most {
    std::thread::sleep(Duration::from_millis(1));
  }
  eprintln!("[vocorum] he leaves, {} for iOS, after {} ms", ups().values().filter(|up| up.given.load(Ordering::SeqCst)).count(), start.elapsed().as_millis());
}

fn sleeping() -> bool {
  SLEEPS.load(Ordering::SeqCst)
}

/// Once the app is about to be stopped.
pub async fn sleeps() {
  let mut turn = turns().subscribe();
  while !sleeping() {
    let _ = turn.changed().await;
  }
}

/// `request`, ended by the app itself before it sleeps (None): one that is left open stands at the hub for minutes, and the
/// next one waits behind it.
pub async fn before_sleep<T>(request: impl Future<Output = T>) -> Option<T> {
  tokio::select! {
    biased;
    said = request => Some(said),
    _ = sleeps() => None,
  }
}

fn under_way(still: usize) -> bool {
  still_coming() || GIVES.load(Ordering::SeqCst) > 0 || BUSY.load(Ordering::SeqCst) > still
}

/// Whether something of his goes to a hub, or did a moment ago, sent by the app or by iOS.
pub fn on_its_way() -> bool {
  under_way(0) || !earlier_ones().is_empty()
}

fn stay_awake() {
  if !sleeping() && !AWAKE.swap(true, Ordering::SeqCst) {
    system::hold();
    tauri::async_runtime::spawn(awake());
  }
}

/// While he is away and something is under way: the app is kept awake, and what is whole here and not yet at the hub gets a
/// request of iOS's own beside it, also what the page brings meanwhile.
async fn awake() {
  let more = || under_way(STILL.load(Ordering::SeqCst));
  loop {
    while AWAY.load(Ordering::SeqCst) && !sleeping() {
      // Asked first: a file that becomes whole after this is found below or in the next round.
      let (more, leaving) = (more(), LEAVINGS.load(Ordering::SeqCst));
      let going: Vec<_> = ups().values().filter(|up| !earlier_ones().contains(&up.name) && up.is_to_go(leaving)).cloned().collect();
      reckon(&going);
      futures_util::future::join_all(going.iter().map(|up| give(up, leaving, false))).await;
      if !more && GONE.load(Ordering::SeqCst) {
        break;
      }
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    if AWAY.load(Ordering::SeqCst) {
      let now = || (sleeping(), LEAVINGS.load(Ordering::SeqCst));
      let was = now();
      if !sleeping() {
        // Nobody here sends any more.
        to_ios(|up| up.given.load(Ordering::SeqCst));
      }
      // The last words get out: that a request is ended, and the app's to iOS.
      tokio::time::sleep(Duration::from_secs(1)).await;
      // He was back, or something more came: this hold is not over.
      if now() != was || (!sleeping() && more()) {
        continue;
      }
    }
    // Back in the app, Away.swift has ended it already; he may have left again since.
    if sleeping() || AWAY.load(Ordering::SeqCst) {
      system::rest();
    }
    AWAKE.store(false, Ordering::SeqCst);
    if !AWAY.load(Ordering::SeqCst) || sleeping() || !more() || AWAKE.swap(true, Ordering::SeqCst) {
      return;
    }
    system::hold();
  }
}

/// From here on iOS sends these.
fn to_ios(which: impl Fn(&Up) -> bool) {
  ups().values().filter(|up| which(up)).for_each(|up| up.whose(true));
  turned();
  // Also those whose upload is not known here any more.
  system::go("");
}

/// The app has them again.
fn from_ios(which: impl Fn(&Up) -> bool) {
  for up in ups().values().filter(|up| which(up)) {
    up.goes.store(false, Ordering::SeqCst);
    up.handed.store(false, Ordering::SeqCst);
  }
  turned();
}

/// The line about a request that is over, with what was left as the app stopped in this leaving: that iOS does not know.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn told(which: &str, line: String) -> String {
  let stopped = ups().get(which).and_then(|up| *locked(At::Stopped, &up.stopped));
  match stopped.filter(|(leaving, _)| *leaving == LEAVINGS.load(Ordering::SeqCst) && !line.is_empty()) {
    Some((_, left)) => format!("{} kB left at the stop; {line}", left / 1000),
    None => line,
  }
}

/// `later`: not at once.
async fn give(up: &Arc<Up>, leaving: u64, later: bool) {
  if let Err(why) = hand_over(up, leaving, later).await {
    if let Some(why) = why {
      tell(&up.name, &format!("not made: {why}; {} of {} bytes left", up.size - up.have.load(Ordering::SeqCst), up.size));
    }
  }
}

/// iOS gets a request for the rest of it, beside the app, which goes on. An error: why not; none, where it is not needed any more.
async fn hand_over(up: &Arc<Up>, leaving: u64, later: bool) -> Result<(), Option<String>> {
  let (of, have) = (up.clone(), up.have.load(Ordering::SeqCst));
  if have < up.from {
    return Err(Some("the hub has less than the page put aside".into()));
  }
  let written = tokio::task::spawn_blocking(move || rest_for(&of, have)).await.map_err(|_| "not written".to_string())?;
  let (at, rest) = written.map_err(|e| format!("not written: {:?} {}", e.kind(), e.raw_os_error().unwrap_or(0)))?;
  let mut job = (up.ask)(at, rest.clone()).await;
  if let (Ok(job), true) = (&mut job, later) {
    job["later"] = json!(waits().get(&up.name).unwrap_or(LATER.start()));
  }
  if let Ok(job) = &mut job {
    job["begins"] = json!(up.begins_in());
    job["nth"] = json!(up.nth());
  }
  if let (Ok(job), Some(key)) = (&mut job, keys().get(&up.name)) {
    job["key"] = json!(key);
  }
  // Not from behind: that iOS begins when it sees fit.
  let early = job.as_ref().ok().filter(|_| up.may_early && !later && !GONE.load(Ordering::SeqCst) && takes_long(hub(&up.name))).and_then(|job| {
    let file = rest_of(&up.rest.0, &up.rest.1);
    same(&rest, &file).ok()?;
    let mut early = job.clone();
    (early["file"], early["begins"], early["early"]) = (json!(file), json!(EARLY), json!(true));
    Some((early, file))
  });
  let asked = given_to_ios(up, leaving, job);
  if asked.is_err() {
    let _ = std::fs::remove_file(rest);
  } else if early.is_none() && up.may_early && !later && up.size - have > MUCH {
    let speed = speed(hub(&up.name)).map_or("no speed known".into(), |rate| format!("{} kB a second", rate as u64 / 1000));
    tell(&up.name, &format!("no early one: {} kB left, {speed}{}", (up.size - have) / 1000, if GONE.load(Ordering::SeqCst) { ", he was gone" } else { "" }));
  }
  if let Some((job, file)) = early {
    if asked.is_ok() {
      *up.early() = Some(Early { leaving, at, from: at, began: None, asks: false, seen: Default::default(), first: None });
    }
    if asked.is_err() || !system::send(&job) {
      *up.early() = None;
      let _ = std::fs::remove_file(file);
    }
  }
  asked
}

/// iOS is about to send it, or does: the app stops, unless it is over, or he is still there or again.
fn early_begins(up: &Arc<Up>) -> bool {
  let (leaving, have) = (LEAVINGS.load(Ordering::SeqCst), up.have.load(Ordering::SeqCst));
  let begins = AWAY.load(Ordering::SeqCst) && GONE.load(Ordering::SeqCst) && !sleeping() && !chooses() && have < up.size;
  match &mut *up.early() {
    Some(early) if begins && early.leaving == leaving => (early.from, early.began) = (have, Some(Instant::now())),
    _ => return false,
  }
  up.hand(true);
  tauri::async_runtime::spawn(look_after(up.clone(), leaving, busy()));
  true
}

/// While the app runs: iOS keeps it only for as long as it moves. Then, before the one that waits would begin, that one goes.
async fn look_after(up: Arc<Up>, leaving: u64, _awake: Busy) {
  loop {
    tokio::time::sleep(Duration::from_millis(200)).await;
    if !AWAY.load(Ordering::SeqCst) || LEAVINGS.load(Ordering::SeqCst) != leaving || !up.goes_early() {
      return;
    }
    // Of all together that go to this hub: they share the line, as the app's own did.
    let rate = || ups().values().filter(|one| hub(&one.name) == hub(&up.name)).map(|up| up.early().as_ref().map_or(Some(0.0), |early| if early.began.is_some() { early.rate() } else { Some(0.0) })).sum::<Option<f64>>();
    let before = speed(hub(&up.name));
    let crawls = rate().zip(before).is_some_and(|(now, before)| now < before / 3.0);
    let stands = up.early().as_ref().is_some_and(Early::stands);
    if stands || crawls {
      return ends_early(&up, if stands { "stood" } else { "crawled" });
    }
    if chooses() {
      return settles(&up);
    }
  }
}

/// The app goes on with it as soon as iOS has let go (`early_over`), and does not wait for that for ever.
fn ends_early(up: &Arc<Up>, how: &str) {
  let Some(early) = up.early().take() else { return };
  tell(&up.name, &early.line(how));
  system::early(&up.name, Do::Stop);
  let up = up.clone();
  tauri::async_runtime::spawn(async move {
    tokio::time::sleep(Duration::from_secs(2)).await;
    if up.early().is_none() && !up.kept_early.load(Ordering::SeqCst) {
      from_early(&up);
    }
  });
}

/// About to be stopped the app begins nothing more: the one that waits brings it.
fn from_early(up: &Up) {
  if !sleeping() && !up.goes.load(Ordering::SeqCst) {
    up.hand(false);
  }
}

/// The app stops soon. An early one that goes takes the place of the one that waits, or that would send all of it again.
fn settles(up: &Arc<Up>) {
  if up.early().as_ref().is_some_and(|early| early.began.is_some() && !early.stands()) {
    let early = up.early().take();
    if let Some(early) = early {
      tell(&up.name, &early.line("keeps it"));
      up.kept_early.store(true, Ordering::SeqCst);
      up.given.store(true, Ordering::SeqCst);
      system::early(&up.name, Do::Keep);
    }
  } else if up.early().is_some() {
    ends_early(up, "goes");
  }
}

/// iOS asks for one that waited, and the app would be stopped after `left`. What is up by then the app brings itself, or it would
/// go twice: iOS waits meanwhile, for the few seconds there are. All others go, together: iOS asks once for all that go to this hub.
/// Not those that it may begin later only (`reckon`): nobody would send them until then.
fn waited(up: &Arc<Up>, left: Duration) {
  // In a call the app runs on.
  let (until, leaving) = (Instant::now() + left.min(Duration::from_secs(3600)), LEAVINGS.load(Ordering::SeqCst));
  let (one, label, begins) = (up.clone(), hub(&up.name).to_string(), up.begins.load(Ordering::SeqCst));
  let asked = move || {
    let here = AWAY.load(Ordering::SeqCst) && GONE.load(Ordering::SeqCst) && !sleeping() && LEAVINGS.load(Ordering::SeqCst) == leaving;
    here && one.own.is_none() && one.given.load(Ordering::SeqCst) && !one.handed.load(Ordering::SeqCst) && ups().get(&one.name).is_some_and(|now| Arc::ptr_eq(now, &one))
  };
  let goes = move || {
    let here: Vec<_> = ups().values().filter(|up| hub(&up.name) == label && up.own.is_none() && !up.handed.load(Ordering::SeqCst)).cloned().collect();
    let soon = one_is_soon_up(&label, &here, until.saturating_duration_since(Instant::now()));
    if !soon {
      here.iter().filter(|up| up.given.load(Ordering::SeqCst) && up.begins.load(Ordering::SeqCst) <= begins).for_each(|up| up.lets_go());
    }
    !soon
  };
  if asked() && !goes() {
    tauri::async_runtime::spawn(async move {
      while asked() && !goes() {
        tokio::time::sleep(Duration::from_millis(200)).await;
      }
    });
  }
}

/// Whether the app brings one of these to its end within `left`, by what is missing and how fast it went of late. One the hub has
/// all of is nearly there: only the last word is missing.
fn one_is_soon_up(label: &str, these: &[Arc<Up>], left: Duration) -> bool {
  // The page's own files nobody sends while he is away.
  let rests: Vec<_> = these.iter().filter(|up| up.number.is_none() && !up.waits()).map(|up| up.lacks()).collect();
  let (left, go) = (left.saturating_sub(SPARE).as_secs_f64(), rests.iter().filter(|rest| **rest > 0).count() as u64);
  left > 0.0 && (rests.contains(&0) || speed(label).is_some_and(|rate| rests.iter().any(|rest| (*rest * go) as f64 / rate < left)))
}

#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn early(which: &str, news: News) {
  let up = ups().get(which).cloned();
  match (news, up) {
    (News::Asks, up) => {
      if AWAY.load(Ordering::SeqCst) && !GONE.load(Ordering::SeqCst) {
        if let Some(early) = up.as_ref().map(|up| up.early()).as_mut().and_then(|early| early.as_mut()) {
          early.asks = true;
          return;
        }
      }
      let begins = up.is_some_and(|up| early_begins(&up));
      if begins {
        // The others go over the same line, unasked: the hub would refuse them for as long as the app sends the same file.
        let others: Vec<_> = ups().values().filter(|up| hub(&up.name) == hub(which) && up.early().as_ref().is_some_and(|early| early.began.is_none())).cloned().collect();
        for up in &others {
          early_begins(up);
        }
      }
      system::early(which, if begins { Do::Go } else { Do::Stop });
    }
    (News::Sent(bytes), Some(up)) => {
      // Over a line that is there already iOS does not ask.
      if !up.goes_early() && !early_begins(&up) {
        return system::early(which, Do::Stop);
      }
      if let Some(early) = &mut *up.early() {
        early.sent(bytes);
      }
    }
    (News::Over(status, line), up) => {
      if !line.is_empty() {
        tell(which, &line);
      }
      let Some(up) = up else { return };
      let ended = up.early().take();
      // Away.swift has no line of what ends before he is gone, for most of that is a look at Control Centre.
      if ended.is_some() && line.is_empty() && AWAY.load(Ordering::SeqCst) {
        tell(which, "early ended before he was gone");
      }
      if let Some(early) = ended.as_ref().filter(|early| early.began.is_some()) {
        tell(which, &early.line(if status == 200 { "brought it" } else { "ended" }));
      }
      if ended.is_none_or(|early| early.began.is_some()) {
        from_early(&up);
      }
    }
    (News::Waits(left), Some(up)) => waited(&up, Duration::from_millis(left)),
    _ => {}
  }
}

fn given_to_ios(up: &Arc<Up>, leaving: u64, job: Result<Value, String>) -> Result<(), Option<String>> {
  let job = job?;
  let ups = ups();
  // It is up meanwhile, or the page put the file aside anew: these are not its bytes. Or he is back.
  if !ups.get(&up.name).is_some_and(|now| Arc::ptr_eq(now, up)) || !AWAY.load(Ordering::SeqCst) || LEAVINGS.load(Ordering::SeqCst) != leaving {
    return Err(None);
  }
  up.given.store(true, Ordering::SeqCst);
  up.kept_early.store(false, Ordering::SeqCst);
  if !system::send(&job) {
    up.given.store(false, Ordering::SeqCst);
    return Err(Some("not understood".into()));
  }
  // The app went to sleep over it.
  if up.handed.load(Ordering::SeqCst) {
    system::go(&up.name);
  }
  Ok(())
}

/// A line about what became of a request, for the hub's log of this device: counts and codes, in the signs the hub keeps
/// and no longer than it keeps them (src/ui-bundles.ts). What matters most stands first.
fn tell(which: &str, line: &str) {
  let line: String = line.chars().filter(|c| c.is_ascii_alphanumeric() || " .,:;()-".contains(*c)).take(200).collect();
  if !line.is_empty() {
    eprintln!("[vocorum] away: {line}");
    system::tell(which, line);
  }
}

fn leaves() {
  if !AWAY.swap(true, Ordering::SeqCst) {
    *locked(At::Left, &LEFT) = Some(Instant::now());
    let leaving = LEAVINGS.fetch_add(1, Ordering::SeqCst) + 1;
    waits().clear();
    give_all(leaving);
  }
  may_come();
  stay_awake();
}

fn gone() {
  if !GONE.swap(true, Ordering::SeqCst) {
    *GONE_AT.lock().unwrap_or_else(|e| e.into_inner()) = Some(SystemTime::now());
  }
  leaves();
  // Not before: the page hears nothing of a look at Control Centre, and what he takes back there would go all the same.
  let left: Vec<_> = ups().values().filter(|up| up.own.is_some()).cloned().collect();
  left.into_iter().for_each(bring);
  let asked: Vec<_> = ups().values().filter(|up| up.early().as_mut().is_some_and(|early| std::mem::take(&mut early.asks))).map(|up| up.name.clone()).collect();
  asked.iter().for_each(|which| early(which, News::Asks));
}

/// iOS stops the app in some seconds.
fn ends() {
  let here: Vec<_> = ups().values().cloned().collect();
  here.iter().for_each(settles);
  SLEEPS.store(true, Ordering::SeqCst);
  to_ios(|_| true);
}

/// On the screen, and perhaps still behind the lock or a question of the system.
fn front() {
  GONE.store(false, Ordering::SeqCst);
  SLEEPS.store(false, Ordering::SeqCst);
  from_ios(|up| !up.given.load(Ordering::SeqCst));
}

fn back() {
  AWAY.store(false, Ordering::SeqCst);
  earlier_ones().clear();
  ups().retain(|_, up| up.spare.get().is_none());
  front();
  // iOS says of each request that it has let go of it (`over`). Should it not, the app does not wait for ever.
  let leaving = LEAVINGS.load(Ordering::SeqCst);
  tauri::async_runtime::spawn(async move {
    tokio::time::sleep(Duration::from_secs(5)).await;
    waited_enough(leaving);
  });
}

/// `leaving`: the one he was back from. He may have left and come back again since, and that return has a time of its own.
fn waited_enough(leaving: u64) {
  if !AWAY.load(Ordering::SeqCst) && LEAVINGS.load(Ordering::SeqCst) == leaving {
    from_ios(|_| true);
  }
}

/// iOS has a request of it from an earlier start of the app. Not of what was left behind: a new one takes its place.
fn earlier(which: &str, key: &str) {
  keys().insert(which.into(), key.into());
  if AWAY.load(Ordering::SeqCst) && !which.ends_with(BEHIND) {
    earlier_ones().insert(which.into());
    turned();
  }
}

/// iOS sends it, unasked: it had a line to the hub already.
fn began(which: &str) {
  if let Some(up) = ups().get(which) {
    up.lets_go();
  }
}

/// By `name`, how long iOS waits the next time (`LATER`), since he left.
fn waits() -> Locked<'static, HashMap<String, u64>> {
  static WAITS: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
  locked(At::Waits, WAITS.get_or_init(Default::default))
}

/// iOS is done with it, however it ended. `status`: the hub's answer, or 0. `sent`: the bytes that went out. `waited`: the
/// seconds it was made to wait, which the request itself knows, for the app may have been ended since.
fn over(which: &str, status: u16, sent: u64, waited: u64) {
  {
    let mut waits = waits();
    // The line is there.
    let before = if status == 0 && sent > 0 { 0 } else { waits.get(which).copied().unwrap_or(0).max(waited * 2) };
    waits.insert(which.into(), before.clamp(*LATER.start(), *LATER.end()));
  }
  let earlier = earlier_ones().remove(which);
  if earlier {
    turned();
  }
  let up = ups().get(which).cloned();
  if let Some(up) = up {
    // One from an earlier start of the app was given to iOS as much as its own.
    let given = up.given.swap(false, Ordering::SeqCst) || earlier;
    up.goes.store(false, Ordering::SeqCst);
    if given && up.own.is_some() && ends_it(status) {
      taken(&up);
    }
    // At the hub a newer part ends the one before it, and one of the app's own may be on a slow line still as iOS begins.
    let late = status == 409 && up.own.is_none();
    let again = given && (late || !ends_it(status)) && AWAY.load(Ordering::SeqCst);
    // About to sleep, the app itself begins nothing more.
    if !up.goes_early() {
      up.hand(again && sleeping());
    }
    if again {
      ask_again(up);
    } else if up.spare.get().is_some() {
      // Another try may stand in its place by now.
      up.done();
    }
  }
}

/// iOS waits where there is no line at all, but gives up over one that breaks as it is made, or when the app is ended over the
/// question about the certificate. While he is away nobody else would ask. It is asked again after some seconds, as the app
/// sends as well, or as the app is about to sleep: then for a little later, or it would give up as fast as it is asked.
fn ask_again(up: Arc<Up>) {
  let leaving = LEAVINGS.load(Ordering::SeqCst);
  tauri::async_runtime::spawn(async move {
    let _busy = busy();
    // Not once he is back, or it is up meanwhile: nothing keeps the app awake for what is over.
    let wanted = || AWAY.load(Ordering::SeqCst) && LEAVINGS.load(Ordering::SeqCst) == leaving && ups().get(&up.name).is_some_and(|now| Arc::ptr_eq(now, &up));
    let over = async {
      let mut turn = turns().subscribe();
      while wanted() {
        let _ = turn.changed().await;
      }
    };
    before_sleep(async {
      tokio::select! {
        _ = tokio::time::sleep(Duration::from_secs(10)) => {}
        _ = over => {}
      }
    })
    .await;
    if wanted() && !up.given.load(Ordering::SeqCst) {
      reckon(std::slice::from_ref(&up));
      give(&up, leaving, sleeping()).await;
    }
  });
}

#[cfg(target_os = "ios")]
mod system {
  use std::sync::OnceLock;
  use std::time::{Duration, Instant};

  use tauri::AppHandle;
  pub use vocorum_photos::away::{early, go, hold, rest, send, stop, Do, Early};
  use vocorum_photos::away::{self, News};

  static APP: OnceLock<AppHandle> = OnceLock::new();

  pub fn watch(app: &AppHandle) {
    let app = APP.get_or_init(|| app.clone());
    away::watch(move |news| match news {
      News::Leaves => super::leaves(),
      News::Gone => {
        super::gone();
        seen(app);
      }
      News::Ends => super::ends(),
      News::Front => {
        let away = super::away_for();
        super::front();
        seen(app);
        for home in crate::homes::shell(app).all().into_iter().filter(|_| away >= super::RESTS) {
          home.bundles.back(away);
          tauri::async_runtime::spawn(async move {
            // The hub's greeting asks for a newer page (events.rs). Where the line still stands, since iOS woke the app a moment
            // ago, none comes.
            let Some(hub) = home.hub() else { return };
            if tokio::time::timeout(Duration::from_secs(2), hub.line.heard.greeted_since(Instant::now())).await.is_err() {
              crate::bundles::check_now(home);
            }
          });
        }
      }
      News::Back => {
        super::back();
        seen(app);
      }
      News::Earlier(which, key) => super::earlier(&which, &key),
      News::Began(which) => super::began(&which),
      News::Over(which, status, sent, waited, line) => {
        // Before it is over, for then it may stand here no more.
        let line = super::told(&which, line);
        super::over(&which, status, sent, waited);
        super::tell(&which, &line);
      }
      News::Early(which, news) => super::early(&which, news),
      News::Line(which, line) => super::tell(&which, &line),
    });
  }

  /// Each hub hears whether he has the app before him.
  fn seen(app: &AppHandle) {
    for home in crate::homes::shell(app).all() {
      tauri::async_runtime::spawn(async move { home.events.put_away().await });
    }
  }

  pub fn tell(which: &str, line: String) {
    let Some(home) = APP.get().and_then(|app| crate::homes::shell(app).of(super::hub(which))) else { return };
    tauri::async_runtime::spawn(async move { crate::reports::event(&home, "sent-on", line).await });
  }
}
#[cfg(target_os = "ios")]
pub use system::watch;
use system::{Do, Early as News};

#[cfg(not(target_os = "ios"))]
mod system {
  #[derive(Clone, Copy, Debug)]
  pub enum Do {
    Go,
    Keep,
    Stop,
  }

  #[allow(dead_code)]
  pub enum Early {
    Asks,
    Sent(u64),
    Over(u16, String),
    Waits(u64),
  }

  pub fn early(which: &str, what: Do) {
    note(format!("early {what:?} {which}"));
  }

  /// What a test asks after.
  #[cfg(test)]
  pub static SAID: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

  fn note(_said: String) {
    #[cfg(test)]
    SAID.lock().unwrap().push(_said);
  }

  pub fn send(job: &serde_json::Value) -> bool {
    if job["early"] == true {
      note(format!("send early {}", job["name"].as_str().unwrap_or_default()));
      return true;
    }
    note(format!("send {}{}", job["name"].as_str().unwrap_or_default(), job["later"].as_u64().map(|s| format!(" later {s}")).unwrap_or_default()));
    note(format!("begins {}", job["begins"]));
    note(job["nth"].as_str().unwrap_or_default().into());
    true
  }
  pub fn go(which: &str) {
    note(format!("go {which}").trim().into());
  }
  pub fn stop(which: &str, done: impl FnOnce() + Send + 'static) {
    note(format!("stop {which}"));
    done();
  }
  pub fn hold() {
    note("hold".into());
  }
  pub fn rest() {
    note("rest".into());
  }
  pub fn tell(_which: &str, line: String) {
    note(format!("tell {line}"));
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::parts::End;

  /// What the test that is alone puts on the disk: in one folder, which goes with it.
  fn on_disk(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("vocorum-away-tests-{}", std::process::id())).join(name)
  }

  struct Alone {
    _one: tokio::sync::MutexGuard<'static, ()>,
  }

  impl Drop for Alone {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(on_disk(""));
    }
  }

  /// He leaves and comes back for the whole app: one test at a time.
  async fn alone() -> Alone {
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let one = ONE.lock().await;
    back();
    within(4, || !AWAKE.load(Ordering::SeqCst)).await;
    ups().clear();
    *LAST.lock().unwrap() = None;
    paces().clear();
    system::SAID.lock().unwrap().clear();
    Alone { _one: one }
  }

  fn over(which: &str, status: u16) {
    super::over(which, status, 0, 0);
  }

  fn said() -> Vec<String> {
    system::SAID.lock().unwrap().clone()
  }

  fn has(what: &str) -> bool {
    said().iter().any(|said| said == what)
  }

  async fn within(seconds: u64, is: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(seconds);
    while !is() {
      assert!(Instant::now() < until, "not within {seconds} s: {:?}", said());
      tokio::time::sleep(Duration::from_millis(5)).await;
    }
  }

  async fn done<T>(runs: tokio::task::JoinHandle<T>) -> T {
    tokio::time::timeout(Duration::from_secs(5), runs).await.unwrap_or_else(|_| panic!("it stands still: {:?}", said())).unwrap()
  }

  /// iOS has a request of it: what it may be done with, or keep.
  async fn with_ios(name: &str) {
    within(2, || has(&format!("send {name}"))).await;
  }

  /// An upload of ten bytes of which the hub has four.
  fn film(name: &str) -> Going {
    let folder = on_disk(&format!("leaves {name}"));
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("film"), b"0123456789").unwrap();
    let ask: Ask = Box::new({
      let name = name.to_string();
      move |_, _| {
        let name = name.clone();
        Box::pin(async move { Ok(json!({ "name": name })) })
      }
    });
    let up = Up::of(name.into(), &folder.join("film"), 0, 10, 4, ask, (folder, "u".into()), None);
    Going::stands(up)
  }

  /// A hub on a weak line that keeps the parts by the contract, and one photo for it.
  #[derive(Clone)]
  struct Weak(Arc<WeakHub>);

  struct WeakHub {
    name: String,
    /// What it names the upload.
    upload: String,
    whole: Vec<u8>,
    back: crate::taken_back::TakenBack,
    kept: Mutex<Vec<u8>>,
    /// The page lets iOS begin at once.
    early: AtomicBool,
    /// Nothing gets there.
    dead: AtomicBool,
    /// It does not know what it is to let go of.
    unknown: AtomicBool,
    /// That word stays on its way.
    hangs: AtomicBool,
    /// One does.
    hanging: AtomicBool,
    /// It has let go of it since it began.
    gone: AtomicBool,
    /// No more than so many bytes get there yet.
    most: AtomicUsize,
    /// How long it takes to begin an upload, in milliseconds.
    slow: AtomicU64,
    arrived: AtomicU64,
    begun: AtomicUsize,
    beginning: AtomicUsize,
    at_once: AtomicUsize,
    /// The last request of the upload: it ends the one before (src/upload-parts.ts), and goes on once that is over.
    last: AtomicUsize,
    alone: tokio::sync::Mutex<()>,
    /// What it heard of the upload as such, in order.
    heard: Mutex<Vec<&'static str>>,
  }

  impl Weak {
    fn new(name: &str) -> Weak {
      Weak::with(name, "u")
    }

    /// One of several files for the same hub.
    fn with(name: &str, upload: &str) -> Weak {
      let dir = on_disk(&format!("weak {name} {upload}"));
      let _ = std::fs::remove_dir_all(&dir);
      std::fs::create_dir_all(&dir).unwrap();
      let whole: Vec<u8> = (0..3_000_000u32).map(|i| (i * 31 % 251) as u8).collect();
      std::fs::write(dir.join("photo"), &whole).unwrap();
      Weak(Arc::new(WeakHub {
        name: name.into(), upload: upload.into(), whole, back: crate::taken_back::TakenBack::new(&dir), kept: Default::default(), early: false.into(), dead: false.into(), unknown: false.into(), hangs: false.into(), hanging: false.into(), gone: false.into(), most: usize::MAX.into(), slow: 3.into(), arrived: 0.into(),
        begun: 0.into(), beginning: 0.into(), at_once: 0.into(), last: 0.into(), alone: Default::default(), heard: Default::default(),
      }))
    }

    fn dir(&self) -> PathBuf {
      on_disk(&format!("weak {} {}", self.0.name, self.0.upload))
    }

    fn kept(&self) -> usize {
      self.0.kept.lock().unwrap().len()
    }

    fn heard(&self) -> Vec<&'static str> {
      self.0.heard.lock().unwrap().clone()
    }

    fn up(&self) -> String {
      format!("{} {}", self.0.name, self.0.upload)
    }

    /// As the page asks for it, with a token of its own each time.
    fn try_it(&self, token: &str) -> tokio::task::JoinHandle<Result<Value, crate::photos::UploadFailure>> {
      let (way, token, photo) = (self.clone(), format!("{} {token}", self.0.name), self.dir().join("photo"));
      let (hash, key) = (crate::parts::hash(&photo).unwrap(), format!("box:{}-{}", self.0.name, self.0.upload));
      tokio::spawn(async move {
        let place = place(&way.0.name);
        crate::parts::tries(&way, &token, Some(&key), |stop| {
          let (way, photo, key, place) = (&way, &photo, &key, &place);
          async move {
            let _busy = busy();
            let file = crate::parts::File { path: photo, size: way.0.whole.len() as u64, content_type: "image/jpeg", name: "a.jpg", key, hash: Some(hash), begins: Some(begins()), place, early: way.0.early.load(Ordering::SeqCst) };
            crate::parts::send(way, file, |_, _| (), &stop).await
          }
        })
        .await
      })
    }

    fn end(&self, token: &str, keep: bool) {
      self.ends(token, if keep { End::GoesOn } else { End::Unwanted });
    }

    fn ends(&self, token: &str, how: End) {
      crate::parts::end(self, &format!("{} {token}", self.0.name), how);
    }

    async fn has_more_than(&self, bytes: usize) {
      within(5, || self.kept() > bytes).await;
    }
  }

  impl crate::parts::Way for Weak {
    fn label(&self) -> &str {
      &self.0.name
    }

    fn back(&self) -> &crate::taken_back::TakenBack {
      &self.0.back
    }

    fn say(&self) {
      let way = self.clone();
      tokio::spawn(async move {
        way.0.back.say(|_| async {
          if way.0.hangs.load(Ordering::SeqCst) {
            way.0.hanging.store(true, Ordering::SeqCst);
            std::future::pending::<()>().await;
          }
          forget_left(&way.up());
          let _ = stopped(&way.up()).await;
          if way.0.dead.load(Ordering::SeqCst) {
            return Err(crate::photos::UploadFailure { status: Some(0), message: String::new() });
          }
          way.0.heard.lock().unwrap().push("let go");
          if way.0.unknown.load(Ordering::SeqCst) {
            return Err(crate::photos::UploadFailure { status: Some(404), message: String::new() });
          }
          way.0.kept.lock().unwrap().clear();
          Ok(Value::Null)
        })
        .await
      });
    }

    fn going(&self, upload: &str, file: &crate::parts::File, have: u64) -> Going {
      let name = format!("{} {upload}", self.0.name);
      let ask: Ask = Box::new({
        let name = name.clone();
        move |_, _| {
          let name = name.clone();
          Box::pin(async move { Ok(json!({ "name": name })) })
        }
      });
      let mut up = Up::of(name, file.path, 0, file.size, have, ask, (self.dir().join("away"), upload.into()), None);
      Arc::get_mut(&mut up).unwrap().may_early = file.early;
      up.place.store(file.place.0, Ordering::SeqCst);
      Going::stands(up)
    }

    async fn ask(&self, method: reqwest::Method, path: String, _: reqwest::header::HeaderMap, body: bytes::Bytes) -> Result<Value, crate::photos::UploadFailure> {
      let hub = &self.0;
      if path == "/client/uploads/parts" {
        let now = Counted::here(&hub.beginning);
        hub.at_once.fetch_max(now.0.load(Ordering::SeqCst), Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(hub.slow.load(Ordering::SeqCst))).await;
        hub.last.fetch_add(1, Ordering::SeqCst);
        let _alone = hub.alone.lock().await;
        hub.gone.store(false, Ordering::SeqCst);
        hub.begun.fetch_add(1, Ordering::SeqCst);
        hub.heard.lock().unwrap().push("begun");
        return Ok(json!({ "id": hub.upload, "have": self.kept() }));
      }
      if method == reqwest::Method::POST {
        assert_eq!(path, format!("/client/uploads/parts/{}/done", hub.upload));
        return Ok(json!({ "size": self.kept() }));
      }
      let mine = hub.last.fetch_add(1, Ordering::SeqCst) + 1;
      let _alone = hub.alone.lock().await;
      let elsewhere = || Err(crate::photos::UploadFailure { status: Some(409), message: json!({ "have": self.kept() }).to_string() });
      if hub.gone.load(Ordering::SeqCst) {
        return Err(crate::photos::UploadFailure { status: Some(404), message: String::new() });
      }
      if path != format!("/client/uploads/parts/{}?at={}", hub.upload, self.kept()) {
        return elsewhere();
      }
      // What arrived of a part that is cut stays.
      for piece in body.chunks(10_000) {
        tokio::time::sleep(Duration::from_millis(1)).await;
        while hub.last.load(Ordering::SeqCst) == mine && self.kept() >= hub.most.load(Ordering::SeqCst) {
          tokio::time::sleep(Duration::from_millis(1)).await;
        }
        if hub.last.load(Ordering::SeqCst) != mine {
          return elsewhere();
        }
        hub.arrived.fetch_add(piece.len() as u64, Ordering::SeqCst);
        hub.kept.lock().unwrap().extend(piece);
      }
      Ok(json!({ "have": self.kept() }))
    }
  }

  struct Here<'a>(&'a AtomicUsize);

  impl Counted {
    fn here(of: &AtomicUsize) -> Here<'_> {
      of.fetch_add(1, Ordering::SeqCst);
      Here(of)
    }
  }

  impl Drop for Here<'_> {
    fn drop(&mut self) {
      self.0.fetch_sub(1, Ordering::SeqCst);
    }
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn a_photo_in_the_box_ended_fifty_times_goes_up_once_and_its_last_try_stands_here() {
    let _one = alone().await;
    let hub = Weak::new("fifty");
    let mut tries = vec![];
    for n in 0..50 {
      // Before the hub has named it, as it does, and in the middle of a part.
      hub.0.slow.store([0, 3, 12][n % 3], Ordering::SeqCst);
      hub.0.most.store((n + 1) * 40_000, Ordering::SeqCst);
      tries.push(hub.try_it(&format!("t{n}")));
      tokio::time::sleep(Duration::from_millis([0, 2, 5, 9][n % 4])).await;
      hub.end(&format!("t{n}"), true);
    }
    // The hub is slow to name it, and the next try is there before that.
    hub.0.slow.store(300, Ordering::SeqCst);
    tries.push(hub.try_it("slow"));
    tokio::time::sleep(Duration::from_millis(100)).await;
    hub.end("slow", true);
    hub.0.slow.store(3, Ordering::SeqCst);
    let last = hub.try_it("last");
    tokio::time::sleep(Duration::from_millis(500)).await;
    for one in tries {
      assert_eq!(done(one).await.unwrap_err().message, crate::photos::CANCELLED);
    }
    hub.has_more_than(1_900_000).await;
    looks_away().await;
    assert!(has(&format!("send {}", hub.up())), "{:?}", said());
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    done(last).await.unwrap();
    assert!(*hub.0.kept.lock().unwrap() == hub.0.whole);
    assert_eq!((hub.0.arrived.load(Ordering::SeqCst), hub.0.at_once.load(Ordering::SeqCst)), (hub.0.whole.len() as u64, 1));
    assert!(ups().is_empty() && !hub.heard().contains(&"let go"));
    assert_eq!((BUSY.load(Ordering::SeqCst), BEGINS.load(Ordering::SeqCst)), (0, 0));
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn he_leaves_between_two_tries_of_a_photo() {
    let _one = alone().await;
    let hub = Weak::new("between");
    let sends = || said().iter().filter(|said| said.starts_with("send")).count();
    // Ended in front: nothing of it stands with iOS until the page asks for it again, which it may do as he is away.
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    hub.end("1", true);
    done(first).await.unwrap_err();
    leaves();
    gone();
    assert_eq!((ups().len(), sends()), (0, 0));
    let second = hub.try_it("2");
    with_ios(&hub.up()).await;
    // Ended as he is away: iOS keeps it, and the next try takes it over as it is.
    hub.end("2", true);
    done(second).await.unwrap_err();
    assert!(ups().contains_key(&hub.up()) && !has(&format!("stop {}", hub.up())));
    let third = hub.try_it("3");
    let had = hub.kept();
    hub.has_more_than(had + 50_000).await;
    assert_eq!(sends(), 1);
    // Ended again, and he is back: nothing stands here, and the next one goes on from what the hub has.
    hub.end("3", true);
    done(third).await.unwrap_err();
    back();
    over(&hub.up(), 0);
    assert!(ups().is_empty());
    done(hub.try_it("4")).await.unwrap();
    assert!(*hub.0.kept.lock().unwrap() == hub.0.whole);
    assert_eq!((hub.0.arrived.load(Ordering::SeqCst), hub.0.at_once.load(Ordering::SeqCst), sends()), (hub.0.whole.len() as u64, 1, 1));
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn what_rests_ios_lets_go_of_and_it_goes_on_as_the_page_begins_it_again() {
    let _one = alone().await;
    let hub = Weak::new("rests");
    // As the page does it: he has left, iOS was given it at once, and only then the page's word is here.
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    leaves();
    with_ios(&hub.up()).await;
    hub.ends("1", End::Rests);
    done(first).await.unwrap_err();
    assert!(ups().is_empty() && has(&format!("stop {}", hub.up())), "{:?}", said());
    over(&hub.up(), 0);
    gone();
    ends();
    let had = hub.kept();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!((said().iter().filter(|said| said.starts_with("send")).count(), hub.kept()), (1, had));
    back();
    // Another try, which was over before the page let it rest.
    hub.0.most.store(had + 200_000, Ordering::SeqCst);
    let second = hub.try_it("2");
    hub.has_more_than(had + 50_000).await;
    looks_away().await;
    hub.end("2", true);
    done(second).await.unwrap_err();
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    assert!(ups().contains_key(&hub.up()));
    hub.ends("2", End::Rests);
    assert!(ups().is_empty());
    assert_eq!(said().iter().filter(|said| **said == format!("stop {}", hub.up())).count(), 2);
    back();
    done(hub.try_it("3")).await.unwrap();
    assert!(*hub.0.kept.lock().unwrap() == hub.0.whole);
    assert_eq!((hub.0.arrived.load(Ordering::SeqCst), hub.heard()), (hub.0.whole.len() as u64, vec!["begun"; 3]));
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn ios_sends_the_rest_between_two_tries_and_the_next_one_waits_for_it() {
    let _one = alone().await;
    let hub = Weak::new("rest");
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    leaves();
    gone();
    with_ios(&hub.up()).await;
    hub.end("1", true);
    done(first).await.unwrap_err();
    ends();
    let next = hub.try_it("2");
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(hub.0.begun.load(Ordering::SeqCst), 1, "it would end what iOS sends");
    *hub.0.kept.lock().unwrap() = hub.0.whole.clone();
    over(&hub.up(), 200);
    within(2, || hub.0.begun.load(Ordering::SeqCst) == 2).await;
    back();
    done(next).await.unwrap();
    assert!(ups().is_empty() && hub.0.arrived.load(Ordering::SeqCst) < hub.0.whole.len() as u64);
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn a_photo_sent_again_does_not_wait_for_a_word_that_hangs_and_arrives_whole_when_that_gets_there() {
    let _one = alone().await;
    let hub = Weak::new("hangs");
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    hub.0.hangs.store(true, Ordering::SeqCst);
    hub.end("1", false);
    done(first).await.unwrap_err();
    // A next try that begins before that would take the word back, and none would hang.
    within(2, || hub.0.hanging.load(Ordering::SeqCst)).await;
    let next = hub.try_it("2");
    within(3, || hub.0.begun.load(Ordering::SeqCst) == 2).await;
    let had = hub.kept();
    hub.has_more_than(had + 100_000).await;
    hub.0.gone.store(true, Ordering::SeqCst);
    hub.0.last.fetch_add(1, Ordering::SeqCst);
    {
      let _alone = hub.0.alone.lock().await;
      hub.0.kept.lock().unwrap().clear();
    }
    done(next).await.unwrap();
    assert!(*hub.0.kept.lock().unwrap() == hub.0.whole);
    assert_eq!(hub.heard(), ["begun"; 3]);
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn a_second_cancel_and_the_pages_own_delete_do_no_harm() {
    let _one = alone().await;
    let hub = Weak::new("twice");
    hub.end("nobody", false);
    hub.end("nobody", true);
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    for keep in [true, true, false, false] {
      hub.end("1", keep);
    }
    done(first).await.unwrap_err();
    within(2, || hub.heard() == ["begun", "let go"]).await;
    // The page has told the hub already, which knows no such upload any more: that is as good.
    hub.0.unknown.store(true, Ordering::SeqCst);
    let second = hub.try_it("2");
    hub.has_more_than(100_000).await;
    hub.end("2", true);
    done(second).await.unwrap_err();
    hub.0.kept.lock().unwrap().clear();
    hub.end("2", false);
    within(2, || hub.heard().len() == 4 && !hub.dir().join("taken-back.json").exists()).await;
    // The photo is wanted again: a late word of the tries before does not end it, nor one after it is there.
    let third = hub.try_it("3");
    hub.has_more_than(100_000).await;
    for token in ["1", "2", "nobody"] {
      hub.end(token, false);
    }
    done(third).await.unwrap();
    hub.end("3", false);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(hub.heard(), ["begun", "let go", "begun", "let go", "begun"]);
    assert!(*hub.0.kept.lock().unwrap() == hub.0.whole);
  }

  /// The web view broke off the call, and the page sends it once more a moment later (calls.rs).
  #[tokio::test(flavor = "multi_thread")]
  async fn a_photo_he_took_back_does_not_go_up_by_the_call_that_is_sent_once_more() {
    let _one = alone().await;
    // Taken back in that moment, and after it, with both on their way.
    let hub = Weak::new("again 1");
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    hub.end("1", false);
    done(first).await.unwrap_err();
    within(2, || hub.heard() == ["begun", "let go"]).await;
    done(hub.try_it("1")).await.unwrap_err();
    let hub = Weak::new("again 2");
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    let second = hub.try_it("1");
    tokio::time::sleep(Duration::from_millis(50)).await;
    hub.end("1", false);
    done(first).await.unwrap_err();
    done(second).await.unwrap_err();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(hub.heard().last(), Some(&"let go"));
    // It was to go on later, and the next try is there: that one keeps its place, and can be taken back.
    let hub = Weak::new("again 3");
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    hub.end("1", true);
    done(first).await.unwrap_err();
    let next = hub.try_it("2");
    let had = hub.kept();
    hub.has_more_than(had + 100_000).await;
    done(hub.try_it("1")).await.unwrap_err();
    hub.end("2", false);
    done(next).await.unwrap_err();
    within(2, || hub.heard().last() == Some(&"let go")).await;
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn a_photo_he_takes_back_after_its_try_was_ended_is_let_go_at_the_hub() {
    let _one = alone().await;
    // The try is over.
    let hub = Weak::new("back 1");
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    hub.end("1", true);
    done(first).await.unwrap_err();
    hub.end("1", false);
    within(2, || hub.heard() == ["begun", "let go"]).await;
    // It is just ending.
    let hub = Weak::new("back 2");
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    hub.end("1", true);
    hub.end("1", false);
    done(first).await.unwrap_err();
    within(2, || hub.heard() == ["begun", "let go"]).await;
    // The hub has not named it yet, or it is begun once more just now: the word does not get there before that.
    let hub = Weak::new("back 3");
    for (token, all) in [("1", ["begun", "let go"].as_slice()), ("2", &["begun", "let go", "begun", "begun", "let go"])] {
      if all.len() > 2 {
        hub.0.slow.store(3, Ordering::SeqCst);
        let known = hub.try_it("known");
        hub.has_more_than(100_000).await;
        hub.end("known", true);
        done(known).await.unwrap_err();
      }
      hub.0.slow.store(200, Ordering::SeqCst);
      let first = hub.try_it(token);
      within(2, || hub.0.beginning.load(Ordering::SeqCst) == 1).await;
      hub.end(token, true);
      done(first).await.unwrap_err();
      hub.end(token, false);
      within(2, || hub.heard() == all).await;
    }
    // The end is here before the try.
    // Many times, each with time to get there: that it does not begin at the hub must not be by chance.
    let hub = Weak::new("back 7");
    for token in 0..20 {
      hub.end(&token.to_string(), false);
      done(hub.try_it(&token.to_string())).await.unwrap_err();
      tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert_eq!((hub.heard(), hub.0.arrived.load(Ordering::SeqCst)), (vec![], 0));
    // Asked for again since: the word is of the try before, and he wants the photo.
    let hub = Weak::new("back 4");
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    hub.end("1", true);
    let next = hub.try_it("2");
    within(2, || hub.0.begun.load(Ordering::SeqCst) == 2).await;
    hub.end("1", false);
    done(first).await.unwrap_err();
    done(next).await.unwrap();
    assert_eq!(hub.heard(), ["begun", "begun"]);
    // The hub is out of reach: it hears later.
    let hub = Weak::new("back 5");
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    hub.end("1", true);
    done(first).await.unwrap_err();
    hub.0.dead.store(true, Ordering::SeqCst);
    hub.end("1", false);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(hub.dir().join("taken-back.json").exists());
    hub.0.dead.store(false, Ordering::SeqCst);
    crate::parts::Way::say(&hub);
    within(2, || hub.heard() == ["begun", "let go"] && !hub.dir().join("taken-back.json").exists()).await;
    // iOS has it, for he is away: it is not asked again for what he took back.
    let hub = Weak::new("back 6");
    let first = hub.try_it("1");
    hub.has_more_than(100_000).await;
    leaves();
    with_ios(&hub.up()).await;
    hub.end("1", true);
    done(first).await.unwrap_err();
    hub.end("1", false);
    within(2, || hub.heard() == ["begun", "let go"]).await;
    assert!(ups().is_empty() && has(&format!("stop {}", hub.up())));
  }

  /// He left so long ago that iOS begins at once what it is given.
  fn long_ago() {
    *LEFT.lock().unwrap() = Instant::now().checked_sub(Duration::from_secs(AFTER_STOP + 1));
  }

  /// The app's own request for it, which answers once it is `done`; and how often it was made.
  fn sends(going: &Arc<Going>, done: &Arc<AtomicBool>, lost: bool) -> (tokio::task::JoinHandle<bool>, Arc<AtomicU64>) {
    let (made, going, done) = (Arc::new(AtomicU64::new(0)), going.clone(), done.clone());
    let count = made.clone();
    let runs = tokio::spawn(async move {
      let _busy = busy();
      going.here(|lost| *lost, || {
        let (n, done) = (count.fetch_add(1, Ordering::SeqCst), done.clone());
        async move {
          while !done.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(5)).await;
          }
          lost && n == 0
        }
      }).await
    });
    (runs, made)
  }

  #[tokio::test]
  async fn he_leaves_and_the_app_goes_on_until_ios_ends_it_and_then_ios_sends() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("a")), Arc::new(AtomicBool::new(false)));
    let (runs, made) = sends(&going, &there, false);
    within(2, || made.load(Ordering::SeqCst) == 1).await;
    leaves();
    // While the app is still in front.
    within(2, || has("send a")).await;
    gone();
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(!going.0.handed.load(Ordering::SeqCst) && !has("go") && !has("rest"), "{:?}", said());
    ends();
    assert!(going.0.handed.load(Ordering::SeqCst) && has("go"));
    within(2, || has("rest")).await;
    there.store(true, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!runs.is_finished(), "two send one file");
    front();
    back();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!runs.is_finished(), "iOS has not let go of it");
    over("a", 0);
    assert!(!done(runs).await);
    assert_eq!(made.load(Ordering::SeqCst), 2);
  }

  #[tokio::test]
  async fn a_return_does_not_take_from_ios_what_a_later_leaving_gave_it() {
    let _one = alone().await;
    let going = film("w");
    let mut returns = vec![];
    for n in 1..=2 {
      leaves();
      within(2, || counted("send w") == n && going.0.given.load(Ordering::SeqCst)).await;
      gone();
      ends();
      back();
      returns.push(LEAVINGS.load(Ordering::SeqCst));
    }
    // The time of the first return is over, some seconds after it.
    waited_enough(returns[0]);
    assert!(going.0.handed.load(Ordering::SeqCst), "iOS has not let go of it");
    waited_enough(returns[1]);
    assert!(!going.0.handed.load(Ordering::SeqCst), "the app waits for ever");
  }

  #[tokio::test]
  async fn ios_is_asked_before_the_word_that_he_leaves_is_done_with() {
    let _one = alone().await;
    // The side button: right after that word the app is in the background, and what is asked then iOS puts off.
    let _going = film("k");
    let leaves_with = |name: &str, most: u64| {
      let start = Instant::now();
      leaves();
      assert!(has(&format!("send {name}")) || start.elapsed() >= Duration::from_millis(most), "{:?}", said());
    };
    leaves_with("k", 150);
    back();
    // He pressed Send just before, and the hub is still to name the upload.
    let begins = begins();
    let soon = std::thread::spawn(move || {
      std::thread::sleep(Duration::from_millis(60));
      let going = film("m");
      drop(begins);
      going
    });
    leaves_with("m", 500);
    drop(soon.join().unwrap());
    // A hub that does not answer holds nothing up for long.
    back();
    let _begins = super::begins();
    let start = Instant::now();
    leaves();
    assert!(start.elapsed() < Duration::from_millis(1500));
  }

  #[tokio::test]
  async fn the_page_lets_a_try_go_while_the_app_sleeps_and_ios_goes_on_with_the_file() {
    let _one = alone().await;
    let asleep = Arc::new(AtomicBool::new(true));
    let first = film("p");
    gone();
    ends();
    with_ios("p").await;
    // iOS wakes the app, and the page's time for a try that stands still is over: it lets go of it and begins another.
    first.leave();
    drop(first);
    assert!(!has("stop p"), "what iOS sends is ended: {:?}", said());
    let second = Arc::new(film("p"));
    let (runs, made) = sends(&second, &asleep, false);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!((made.load(Ordering::SeqCst), said().iter().filter(|said| *said == "send p").count()), (0, 1));
    over("p", 200);
    done(runs).await;
    drop(second);
    // One he takes back is not wanted any more.
    back();
    let third = film("p");
    gone();
    within(2, || counted("send p") == 2).await;
    drop(third);
    assert!(has("stop p"));
  }

  /// Whether a new try of the upload with this key may begin at the hub, where it ends the request before it.
  async fn begins_now(key: &str) -> bool {
    tokio::time::timeout(Duration::from_millis(150), may_begin("own", key)).await.is_ok()
  }

  #[tokio::test]
  async fn a_new_try_does_not_begin_over_what_ios_sends() {
    let _one = alone().await;
    let going = film("own s");
    named("own", "key-s", "s");
    leaves();
    with_ios("own s").await;
    gone();
    assert!(begins_now("key-s").await, "the app sends it itself, and iOS stands by");
    ends();
    assert!(!begins_now("key-s").await && begins_now("key-other").await);
    // The try the page has given up is gone, and with it the file: iOS has the bytes all the same, also when it is asked again.
    going.leave();
    let file = going.0.file.clone();
    drop(going);
    std::fs::remove_file(file).unwrap();
    assert!(!begins_now("key-s").await);
    over("own s", 0);
    within(1, || has("send own s later 15")).await;
    assert!(!begins_now("key-s").await);
    let waits = tokio::spawn(may_begin("own", "key-s"));
    over("own s", 200);
    done(waits).await;
    assert!(ups().is_empty());
    // iOS has started the app anew, and says what it has.
    back();
    gone();
    earlier("own s", "key-s2");
    assert!(!begins_now("key-s2").await);
    back();
    assert!(begins_now("key-s2").await);
  }

  #[tokio::test]
  async fn what_a_try_leaves_to_ios_is_gone_once_he_is_back() {
    let _one = alone().await;
    let going = film("own v");
    leaves();
    with_ios("own v").await;
    gone();
    going.leave();
    drop(going);
    assert!(!has("stop own v") && ups().contains_key("own v"));
    back();
    assert!(ups().is_empty());
  }

  #[tokio::test]
  async fn what_begins_while_the_app_is_only_woken_goes_to_ios_at_once() {
    let _one = alone().await;
    gone();
    ends();
    let going = Arc::new(film("q"));
    let (runs, made) = sends(&going, &Arc::new(AtomicBool::new(true)), false);
    within(1, || has("send q") && has("go q")).await;
    assert_eq!(made.load(Ordering::SeqCst), 0, "the app began to send, and is about to sleep");
    runs.abort();
  }

  #[tokio::test]
  async fn a_late_part_of_the_app_ends_what_ios_began_and_ios_is_asked_again() {
    let _one = alone().await;
    let _going = film("r");
    leaves();
    with_ios("r").await;
    gone();
    ends();
    over("r", 409);
    within(1, || has("send r later 15")).await;
  }

  #[tokio::test]
  async fn ios_gives_up_over_a_broken_line_and_is_asked_again() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("t")), Arc::new(AtomicBool::new(false)));
    let (runs, _) = sends(&going, &there, false);
    let asked = || said().iter().filter(|said| said.starts_with("send t")).count();
    leaves();
    gone();
    within(2, || asked() == 1).await;
    over("t", 0);
    // Not at once, for iOS gives up at once too; but before the app sleeps, and then for some time later.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(asked(), 1);
    ends();
    within(1, || has("send t later 15")).await;
    // iOS wakes the app for a moment to say that it gave up again.
    over("t", 503);
    within(1, || asked() == 3).await;
    assert!(going.0.handed.load(Ordering::SeqCst), "the app began to send, and is about to sleep");
    // The hub will not have it: the same request says nothing new. And in front the app sends.
    over("t", 413);
    tokio::time::sleep(Duration::from_millis(300)).await;
    front();
    back();
    over("t", 0);
    there.store(true, Ordering::SeqCst);
    done(runs).await;
    assert_eq!(asked(), 3);
  }

  #[tokio::test]
  async fn a_hub_that_is_off_all_night_wakes_the_app_less_and_less() {
    let _one = alone().await;
    let later = || said().iter().rev().find_map(|said| said.strip_prefix("send w later ")?.parse::<u64>().ok());
    gone();
    ends();
    // Each request says how long it had waited: iOS may have ended the app in between, and what it knew is gone.
    let _going = film("w");
    // iOS has it from the start: what is over below is that request.
    with_ios("w").await;
    for (status, sent, waited, next) in [(0, 0, 0, 15), (0, 0, 15, 30), (503, 9, 30, 60), (0, 0, 480, 900), (0, 0, 900, 900), (0, 5, 900, 15), (0, 0, 15, 30)] {
      ups().get("w").unwrap().given.store(true, Ordering::SeqCst);
      system::SAID.lock().unwrap().clear();
      super::over("w", status, sent, waited);
      within(1, || later().is_some()).await;
      assert_eq!(later(), Some(next), "after {waited} s, {status}, {sent} bytes");
    }
    // Asked by an app that began anew and is awake, it still waits as long as before once that app sleeps.
    ups().get("w").unwrap().given.store(true, Ordering::SeqCst);
    system::SAID.lock().unwrap().clear();
    over("w", 0);
    within(1, || later() == Some(30)).await;
    // He was back.
    back();
    system::SAID.lock().unwrap().clear();
    gone();
    with_ios("w").await;
    ends();
    ups().get("w").unwrap().given.store(true, Ordering::SeqCst);
    system::SAID.lock().unwrap().clear();
    over("w", 0);
    within(1, || later() == Some(15)).await;
  }

  #[tokio::test]
  async fn ios_started_the_app_anew_from_behind_and_keeps_what_it_has() {
    let _one = alone().await;
    // iOS ended the app, and starts it to ask about the certificate of what it has. The page begins its films again.
    gone();
    earlier("e", "");
    let (kept, new, there) = (Arc::new(film("e")), Arc::new(film("n")), Arc::new(AtomicBool::new(true)));
    let ((runs, made), (others, _)) = (sends(&kept, &there, false), sends(&new, &there, false));
    done(others).await;
    within(2, || has("send n")).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(made.load(Ordering::SeqCst) == 0 && !has("send e"), "the app cuts off what iOS sends: {:?}", said());
    over("e", 200);
    done(runs).await;
    assert_eq!(made.load(Ordering::SeqCst), 1);
  }

  #[tokio::test]
  async fn what_ios_had_from_an_earlier_start_and_gave_up_as_the_app_sleeps_it_is_asked_for_again() {
    let _one = alone().await;
    gone();
    earlier("h", "");
    let (going, there) = (Arc::new(film("h")), Arc::new(AtomicBool::new(false)));
    let (runs, made) = sends(&going, &there, false);
    tokio::time::sleep(Duration::from_millis(300)).await;
    ends();
    // iOS wakes the app for a moment to say so.
    over("h", 0);
    within(1, || has("send h later 15")).await;
    assert_eq!(made.load(Ordering::SeqCst), 0, "the app began to send, and is about to sleep");
    runs.abort();
  }

  #[tokio::test]
  async fn in_front_the_app_goes_on_with_what_ios_had_from_an_earlier_start() {
    let _one = alone().await;
    gone();
    earlier("f", "");
    let (going, there) = (Arc::new(film("f")), Arc::new(AtomicBool::new(true)));
    let (runs, _) = sends(&going, &there, false);
    front();
    back();
    done(runs).await;
    // Of a leaving after that nothing is left over.
    let (runs, _) = sends(&going, &Arc::new(AtomicBool::new(false)), false);
    leaves();
    within(2, || has("send f")).await;
    runs.abort();
  }

  #[tokio::test]
  async fn what_the_app_brings_there_itself_ios_never_sends_and_nothing_keeps_the_app_awake() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("b")), Arc::new(AtomicBool::new(false)));
    let (runs, made) = sends(&going, &there, false);
    leaves();
    gone();
    within(2, || has("send b")).await;
    // Longer than the time in which something new may begin.
    tokio::time::sleep(Duration::from_millis(3300)).await;
    assert!(!has("rest"), "{:?}", said());
    there.store(true, Ordering::SeqCst);
    done(runs).await;
    drop(going);
    assert_eq!((made.load(Ordering::SeqCst), has("stop b")), (1, true));
    within(4, || has("go")).await;
    // The word gets out before the app may be stopped.
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert!(!has("rest"));
    within(2, || has("rest")).await;
    let said = said();
    assert!(said.iter().position(|s| s == "stop b") < said.iter().position(|s| s == "go"), "{said:?}");
    assert!(!sleeping(), "what the page begins in a call goes on");
  }

  #[tokio::test]
  async fn a_look_at_control_centre_cuts_nothing_and_he_may_leave_again_at_once() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("c")), Arc::new(AtomicBool::new(false)));
    let (runs, made) = sends(&going, &there, false);
    leaves();
    within(2, || has("send c")).await;
    back();
    leaves();
    gone();
    within(2, || said().iter().filter(|s| *s == "send c").count() == 2).await;
    there.store(true, Ordering::SeqCst);
    done(runs).await;
    assert_eq!(made.load(Ordering::SeqCst), 1);
  }

  #[tokio::test]
  async fn some_time_after_he_left_the_app_runs_only_because_ios_woke_it() {
    let _one = alone().await;
    assert!(!is_gone() && !long_gone());
    gone();
    // The half minute after he left is his: what is on its way goes on.
    assert!(is_gone() && !long_gone());
    *GONE_AT.lock().unwrap() = SystemTime::now().checked_sub(RESTS);
    assert!(long_gone());
    // iOS says so again at a wake: he has not left anew.
    gone();
    assert!(long_gone());
    back();
    assert!(!is_gone() && !long_gone());
  }

  #[tokio::test]
  async fn back_and_away_again_in_the_last_second_the_new_hold_stays() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("h")), Arc::new(AtomicBool::new(false)));
    let (runs, _) = sends(&going, &there, false);
    leaves();
    gone();
    within(2, || has("send h")).await;
    ends();
    tokio::time::sleep(Duration::from_millis(500)).await;
    back();
    over("h", 0);
    leaves();
    gone();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert!(!has("rest"), "{:?}", said());
    there.store(true, Ordering::SeqCst);
    done(runs).await;
  }

  #[tokio::test]
  async fn a_line_lost_in_front_is_told_and_not_left_to_ios() {
    let _one = alone().await;
    let going = Arc::new(film("i"));
    // iOS has not said yet that it let go of it.
    going.0.given.store(true, Ordering::SeqCst);
    let (runs, _) = sends(&going, &Arc::new(AtomicBool::new(true)), true);
    assert!(done(runs).await);
  }

  #[tokio::test]
  async fn a_line_that_is_gone_leaves_it_to_ios_and_no_two_send_it() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("d")), Arc::new(AtomicBool::new(false)));
    let (runs, made) = sends(&going, &there, true);
    leaves();
    gone();
    within(2, || has("send d")).await;
    long_ago();
    there.store(true, Ordering::SeqCst);
    within(2, || has("go d")).await;
    assert_eq!((made.load(Ordering::SeqCst), runs.is_finished()), (1, false));
    // iOS began another by itself.
    let other = film("e");
    began("e");
    assert!(other.0.handed.load(Ordering::SeqCst));
    over("d", 0);
    assert!(!done(runs).await);
  }

  #[tokio::test]
  async fn a_line_that_breaks_before_ios_begins_is_tried_again_by_the_app_and_ios_begins_when_the_app_has_stopped() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("j")), Arc::new(AtomicBool::new(true)));
    leaves();
    gone();
    with_ios("j").await;
    assert!(has("begins 20"), "{:?}", said());
    // The first request is lost, the second gets there.
    let (runs, made) = sends(&going, &there, true);
    assert!(!done(runs).await);
    assert_eq!((made.load(Ordering::SeqCst), has("go j")), (2, false));
    // Asked again while the app still runs it does not begin at once either.
    system::SAID.lock().unwrap().clear();
    *LEFT.lock().unwrap() = Instant::now().checked_sub(Duration::from_secs(12));
    going.0.given.store(false, Ordering::SeqCst);
    give(&going.0, LEAVINGS.load(Ordering::SeqCst), false).await;
    assert!(has("begins 8"), "{:?}", said());
  }

  /// Photos of the library, as `film`, in his order.
  fn photos(names: &[&str]) -> (Vec<Arc<Going>>, Vec<Place>) {
    names.iter().map(|name| {
      let (going, place) = (film(name), place(hub(name)));
      going.0.place.store(place.0, Ordering::SeqCst);
      (Arc::new(going), place)
    }).unzip()
  }

  #[test]
  fn a_file_keeps_its_number_until_all_of_them_are_over_with() {
    let mut places = Places::default();
    let (first, _, third) = (places.take(), places.take(), places.take());
    places.open -= 1;
    assert_eq!((places.nth(first), places.nth(third)), (Some("file 1 of 3".into()), Some("file 3 of 3".into())));
    places.open -= 2;
    let next = places.take();
    assert_eq!((places.nth(next), places.nth(third), places.nth(u64::MAX)), (Some("file 1 of 1".into()), None, None));
  }

  #[tokio::test]
  async fn a_file_the_page_brings_does_not_say_of_how_many() {
    let _one = alone().await;
    let mut going = film("brought");
    ups().remove("brought");
    Arc::get_mut(&mut going.0).unwrap().number = Some(place("brought"));
    assert!(going.0.nth().is_some_and(|nth| nth.starts_with("file ") && !nth.contains("of")), "{:?}", going.0.nth());
  }

  #[tokio::test]
  async fn all_photos_of_a_message_are_with_ios_as_he_leaves_and_two_at_a_time_go_in_his_order() {
    let _one = alone().await;
    let (all, _places) = photos(&["own 1", "own 2", "own 3", "own 4"]);
    let theirs: Vec<_> = all.iter().map(|_| Arc::new(AtomicBool::new(false))).collect();
    // The last one asks first.
    let mut runs: Vec<_> = all.iter().zip(&theirs).rev().map(|(going, there)| sends(going, there, false)).collect();
    runs.reverse();
    let made = || runs.iter().map(|(_, made)| made.load(Ordering::SeqCst)).collect::<Vec<_>>();
    within(2, || made() == [1, 1, 0, 0]).await;
    looks_away().await;
    assert_eq!((1..=4).filter(|n| has(&format!("send own {n}"))).count(), 4, "{:?}", said());
    assert!(all.iter().all(|going| going.0.nth.get().is_some_and(|nth| has(nth))), "{:?}", said());
    // The first is whole, also before the hub has put it in its place.
    all[0].has(10);
    within(2, || made() == [1, 1, 1, 0]).await;
    gone();
    ends();
    // iOS has them all. One it is done with takes no place any more, and none begins as the app sleeps.
    over("own 2", 200);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(made()[3], 0);
    back();
    all[1].has(10);
    over("own 3", 0);
    over("own 4", 0);
    within(2, || made()[2..] == [2, 1]).await;
    runs.iter().for_each(|(run, _)| run.abort());
  }

  #[tokio::test]
  async fn a_hub_that_takes_nothing_holds_up_no_file_for_another_and_hears_nothing_of_how_many_there_are() {
    let _one = alone().await;
    let (all, _places) = photos(&["hub-b 1", "hub-b 2", "hub-b 3", "own 1"]);
    let nobody = Arc::new(AtomicBool::new(false));
    let runs: Vec<_> = all.iter().map(|going| sends(going, &nobody, false)).collect();
    within(2, || runs.iter().map(|(_, made)| made.load(Ordering::SeqCst)).collect::<Vec<_>>() == [1, 1, 0, 1]).await;
    assert_eq!(all.iter().map(|going| going.0.nth().unwrap().as_str()).collect::<Vec<_>>(), ["file 1 of 3", "file 2 of 3", "file 3 of 3", "file 1 of 1"]);
    runs.iter().for_each(|(run, _)| run.abort());
  }

  #[tokio::test]
  async fn a_hub_he_leaves_has_nothing_with_ios_any_more_also_from_an_earlier_start_and_the_other_keeps_all() {
    let _one = alone().await;
    gone();
    for name in ["hub-b old", "own old", "hub-bc old"] {
      earlier(name, "sha256-left");
    }
    let _going = [film("hub-b new"), film("own new")];
    system::SAID.lock().unwrap().clear();
    forget_all("hub-b");
    let mut stops: Vec<_> = said().into_iter().filter(|said| said.starts_with("stop")).collect();
    stops.sort();
    assert_eq!(stops, ["stop hub-b left behind", "stop hub-b new", "stop hub-b old"]);
    assert!(!earlier_ones().contains("hub-b old") && earlier_ones().contains("own old") && earlier_ones().contains("hub-bc old"));
    assert!(!keys().contains_key("hub-b old") && keys().contains_key("own old"));
    keys().retain(|_, key| key != "sha256-left");
  }

  #[tokio::test]
  async fn the_app_still_sends_as_ios_begins_and_no_two_send_one_file() {
    let _one = alone().await;
    let (going, there) = (Arc::new(film("x")), Arc::new(AtomicBool::new(false)));
    let (runs, made) = sends(&going, &there, false);
    leaves();
    gone();
    with_ios("x").await;
    long_ago();
    tokio::time::sleep(Duration::from_millis(400)).await;
    // iOS has begun, and stands at the certificate for as long as the app has not said `go`.
    assert!(!said().iter().any(|said| said.starts_with("go")) && !runs.is_finished(), "{:?}", said());
    // Over a line it has already iOS does not ask: the app's own request is dropped there and then.
    began("x");
    there.store(true, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!((made.load(Ordering::SeqCst), runs.is_finished()), (1, false), "two send one file");
    over("x", 200);
    done(runs).await;
  }

  #[tokio::test]
  async fn only_a_photo_of_the_library_with_no_try_under_way_is_the_apps_to_end_at_the_hub() {
    let _one = alone().await;
    let (all, _places) = photos(&["own 8"]);
    named("own", "sha256-8", "8");
    named("own", "its-end:0a1b2c3", "9");
    assert_eq!((resting("own 8"), resting("own 9"), resting("own 10")), (None, None, None));
    drop(all);
    assert_eq!(resting("own 8").as_deref(), Some("sha256-8"));
    keys().clear();
  }

  #[tokio::test]
  async fn a_message_he_takes_back_ends_every_request_of_it_also_of_the_files_that_wait() {
    let _one = alone().await;
    let (all, _places) = photos(&["own 5", "own 6", "own 7"]);
    leaves();
    gone();
    for n in 5..=7 {
      with_ios(&format!("own {n}")).await;
    }
    ends();
    drop(all);
    assert_eq!((5..=7).filter(|n| has(&format!("stop own {n}"))).count(), 3, "{:?}", said());
    assert!(ups().is_empty());
    // One that ends now is not asked for again.
    system::SAID.lock().unwrap().clear();
    (5..=7).for_each(|n| over(&format!("own {n}"), 0));
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!said().iter().any(|said| said.starts_with("send")), "{:?}", said());
  }

  #[tokio::test]
  async fn away_and_back_at_once_nothing_is_given_to_ios_after_he_is_back() {
    let _one = alone().await;
    let going = film("y");
    leaves();
    let leaving = LEAVINGS.load(Ordering::SeqCst);
    back();
    system::SAID.lock().unwrap().clear();
    // What was still being written for iOS as he came back.
    give(&going.0, leaving, false).await;
    leaves();
    give(&going.0, leaving, false).await;
    let sent = || counted("send y");
    within(2, || sent() == 1).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(sent(), 1, "{:?}", said());
  }

  #[tokio::test]
  async fn why_ios_was_not_asked_is_said_in_words_the_hub_keeps_and_the_app_goes_on() {
    let _one = alone().await;
    let going = film("f");
    std::fs::remove_file(&going.0.file).unwrap();
    leaves();
    within(2, || said().iter().any(|s| s.starts_with("tell"))).await;
    let line = said().into_iter().find(|s| s.starts_with("tell")).unwrap();
    assert_eq!(line, "tell not made: not written: NotFound 2; 6 of 10 bytes left");
    assert!(line.chars().all(|c| c.is_ascii_alphanumeric() || " .,:;()-".contains(c)));
    assert!(!going.0.handed.load(Ordering::SeqCst) && !going.0.given.load(Ordering::SeqCst));
  }

  /// What the page left behind, of ten bytes: each request of the app's own for it is one of `answers` (0: none).
  async fn leave_behind(of: &str, version: u64, answers: &Arc<Mutex<Vec<u16>>>) -> Result<(), String> {
    let folder = on_disk(&format!("behind {of}"));
    let up = |file: &Path| {
      let (name, rest, answers) = (of.to_string(), (folder.clone(), BEHIND.to_string()), answers.clone());
      let (named, of_own) = (name.clone(), name.clone());
      let ask = move |_, _| {
        let name = named.clone();
        Box::pin(async move { Ok(json!({ "name": name })) }) as BoxFuture<'static, _>
      };
      let own = move || {
        let (name, answers) = (of_own.clone(), answers.clone());
        Box::pin(async move {
          system::SAID.lock().unwrap().push("own".into());
          let said = answers.lock().unwrap().pop();
          // A line that breaks does so after some time.
          if said == Some(0) {
            with_ios(&name).await;
          }
          match said {
            Some(said) => Some(said).filter(|s| *s > 0),
            None => std::future::pending().await,
          }
        }) as BoxFuture<'static, _>
      };
      Up::of(name, file, 0, 10, 0, Box::new(ask), rest, Some(Box::new(own)))
    };
    left_in(of, &folder, version, 0, 10, &[version as u8; 4], up).await?;
    left_in(of, &folder, version, 4, 10, &[version as u8; 6], up).await
  }

  fn behind_files(of: &str) -> Vec<Vec<u8>> {
    let folder = on_disk(&format!("behind {of}"));
    std::fs::read_dir(folder).into_iter().flatten().flatten().filter(|f| f.path().extension().is_some_and(|e| e == "kept")).map(|f| std::fs::read(f.path()).unwrap()).collect()
  }

  fn counted(what: &str) -> usize {
    said().iter().filter(|s| *s == what).count()
  }

  #[tokio::test]
  async fn what_he_left_behind_the_app_brings_at_once_and_the_later_one_counts() {
    let _one = alone().await;
    let answers = Arc::new(Mutex::new(vec![200, 503, 0]));
    leave_behind("l1", 1, &answers).await.unwrap();
    leave_behind("l1", 3, &answers).await.unwrap();
    assert!(leave_behind("l1", 2, &answers).await.is_err());
    assert_eq!((behind_files("l1"), counted("own")), (vec![vec![3; 10]], 0));
    leaves();
    long_ago();
    gone();
    // No answer: iOS has it beside the app, and tries. It gives up, and the app goes on; and one that passes: the same again.
    within(2, || has("go l1")).await;
    assert_eq!(counted("own"), 1);
    over("l1", 0);
    within(4, || counted("own") == 3).await;
    within(2, || has("tell status 200, sent by the app; 10 bytes")).await;
    assert!(behind_files("l1").is_empty() && ups().is_empty(), "{:?}", said());
    // A new one while he is away.
    answers.lock().unwrap().push(409);
    leave_behind("l1", 4, &answers).await.unwrap();
    within(2, || has("tell status 409, sent by the app; 10 bytes")).await;
    assert!(ups().is_empty());
    // Of what iOS gave up over and the app has brought nothing is left to wait for.
    within(1, || BUSY.load(Ordering::SeqCst) == 0).await;
  }

  #[tokio::test]
  async fn a_later_one_takes_its_files_from_the_one_that_lies_here() {
    let _one = alone().await;
    let answers = Arc::new(Mutex::new(vec![]));
    leave_behind("l5", 1, &answers).await.unwrap();
    let folder = ups().get("l5").unwrap().rest.0.clone();
    assert_eq!(had_in(&folder, 1, 3, 7).unwrap(), vec![1; 7]);
    // Past its end, and one that is not here: the page hands over the bytes.
    assert!(had_in(&folder, 1, 4, 7).is_err() && had_in(&folder, 2, 0, 1).is_err());
    leave_behind("l5", 2, &answers).await.unwrap();
    assert!(had_in(&folder, 1, 0, 1).is_err());
    // Never more than a piece at once.
    assert!(had_in(&folder, 2, 0, u64::MAX).is_err());
    left_in("l5", &folder, 3, 0, 0, &[], |_| unreachable!()).await.unwrap();
  }

  #[tokio::test]
  async fn a_look_at_control_centre_brings_nothing_he_may_still_take_back() {
    let _one = alone().await;
    let answers = Arc::new(Mutex::new(vec![200]));
    leave_behind("l4", 1, &answers).await.unwrap();
    leaves();
    leave_behind("l4", 2, &answers).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(counted("own"), 0);
    gone();
    within(2, || has("tell status 200, sent by the app; 10 bytes")).await;
  }

  #[tokio::test]
  async fn what_he_left_behind_goes_to_ios_when_the_app_sleeps_and_back_to_the_app_with_him() {
    let _one = alone().await;
    let answers = Arc::new(Mutex::new(vec![]));
    leave_behind("l2", 1, &answers).await.unwrap();
    leaves();
    gone();
    within(2, || has("send l2") && has("own")).await;
    ends();
    within(2, || has("rest")).await;
    // Cut on the way: it stays, and iOS is asked again.
    over("l2", 503);
    assert_eq!(behind_files("l2").len(), 1);
    within(2, || has("send l2 later 15")).await;
    // He is back, and iOS lets go of it: the app has it again for the next time.
    back();
    over("l2", 0);
    tokio::time::sleep(Duration::from_millis(1200)).await;
    assert_eq!((counted("own"), ups().get("l2").unwrap().brings.load(Ordering::SeqCst)), (1, false), "{:?}", said());
    leaves();
    gone();
    within(2, || counted("send l2") == 2 && counted("own") == 2).await;
    ends();
    over("l2", 200);
    assert!(ups().is_empty() && behind_files("l2").is_empty());
  }

  #[tokio::test]
  async fn nothing_left_behind_any_more_ends_it_everywhere() {
    let _one = alone().await;
    let answers = Arc::new(Mutex::new(vec![]));
    leave_behind("l3", 1, &answers).await.unwrap();
    leaves();
    gone();
    within(2, || has("send l3") && has("own")).await;
    let folder = ups().get("l3").unwrap().rest.0.clone();
    system::SAID.lock().unwrap().clear();
    left_in("l3", &folder, 2, 0, 0, &[], |_| unreachable!()).await.unwrap();
    assert!(has("stop l3") && ups().is_empty() && behind_files("l3").is_empty());
    assert!(leave_behind("l3", 1, &answers).await.is_err());
    assert!([200, 400, 404, 409, 413].into_iter().all(ends_it) && ![0, 401, 408, 429, 500, 503].into_iter().any(ends_it));
  }

  #[tokio::test]
  async fn a_line_for_the_hub_has_only_what_the_hub_keeps_of_it() {
    let _one = alone().await;
    tell("f x", &format!("status 200, no error_; {}", "let go 25 s; ".repeat(40)));
    let line = said().pop().unwrap();
    assert!(line.starts_with("tell status 200, no error; let go") && line.len() == 205, "{line}");
  }

  #[cfg(unix)]
  #[tokio::test]
  async fn ios_gets_a_name_for_what_lies_here_and_a_new_file_only_where_too_much_would_go_twice() {
    use std::os::unix::fs::MetadataExt;
    let _one = alone().await;
    let folder = std::env::temp_dir().join(format!("vocorum-rest-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let film: Vec<u8> = (0..100).collect();
    std::fs::write(folder.join("film"), &film).unwrap();
    let up = Up::of("r".into(), &folder.join("film"), 0, 100, 0, Box::new(|_, _| Box::pin(async { Err(String::new()) })), (folder.clone(), "u".into()), None);
    let of = |have| {
      let (at, rest) = rest_for(&up, have).unwrap();
      assert_eq!(std::fs::read(&rest).unwrap(), film[at as usize..]);
      let is = std::fs::metadata(&rest).unwrap().ino();
      std::fs::remove_file(rest).unwrap();
      (at, is)
    };
    let itself = std::fs::metadata(folder.join("film")).unwrap().ino();
    // A film of last month, given to iOS now.
    std::fs::File::options().write(true).open(folder.join("film")).unwrap().set_modified(std::time::SystemTime::now() - Duration::from_secs(30 * 24 * 3600)).unwrap();
    assert!(!is_old(&rest_for(&up, 0).unwrap().1) && is_old(Path::new("u-1000-0.rest")) && is_old(Path::new("other")));
    assert_eq!([of(0), of(5)], [(0, itself); 2]);
    let half = of(50);
    assert!(half.0 == 50 && half.1 != itself);
    // Control Centre, a little later.
    assert_eq!(of(52), half);
    assert_eq!(of(80).0, 80);
    // The page puts the file aside anew: what iOS has stays as it is.
    let (_, given) = rest_for(&up, 0).unwrap();
    add(&folder.join("film"), 0, b"other").unwrap();
    assert_eq!(std::fs::read(given).unwrap(), film);
    drop(up);
    assert!(!std::fs::read_dir(&folder).unwrap().flatten().any(|f| f.path().extension().is_some_and(|e| e == "kept")));
    std::fs::remove_dir_all(folder).unwrap();
  }

  #[tokio::test]
  async fn a_message_on_its_way_keeps_the_app_awake_and_is_ended_before_it_sleeps() {
    let _one = alone().await;
    let sent = tokio::spawn(async {
      let _busy = busy();
      before_sleep(tokio::time::sleep(Duration::from_millis(3500))).await
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    leaves();
    gone();
    tokio::time::sleep(Duration::from_millis(3200)).await;
    assert!(has("hold") && !has("rest"), "{:?}", said());
    assert_eq!(done(sent).await, Some(()));
    let stands = tokio::spawn(before_sleep(std::future::pending::<()>()));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!stands.is_finished());
    ends();
    assert_eq!(done(stands).await, None);
  }

  #[tokio::test]
  async fn another_try_of_an_upload_is_not_forgotten_with_the_one_before() {
    let _one = alone().await;
    let (first, second) = (film("g"), film("g"));
    drop(first);
    assert!(Arc::ptr_eq(ups().get("g").unwrap(), &second.0));
  }

  #[test]
  fn a_file_is_put_aside_piece_by_piece_and_only_its_end_is_handed_over() {
    let folder = std::env::temp_dir().join(format!("vocorum-away-{}", std::process::id()));
    let (kept, rest) = (folder.join("u.kept"), folder.join("u.rest"));
    assert_eq!(add(&kept, 0, b"abcd").unwrap(), 4);
    assert!(add(&kept, 5, b"f").is_err());
    assert_eq!(add(&kept, 4, b"efgh").unwrap(), 8);
    cut(&kept, 5, &rest).unwrap();
    assert_eq!(std::fs::read(&rest).unwrap(), b"fgh");
    // From the start again: a page that began anew.
    assert_eq!(add(&kept, 0, b"xy").unwrap(), 2);
    assert_eq!(std::fs::read(&kept).unwrap(), b"xy");
    std::fs::remove_dir_all(folder).unwrap();
  }

  #[test]
  fn what_ios_reads_is_never_written_over() {
    let folder = Path::new("away");
    let (one, two) = (rest_of(folder, "u"), rest_of(folder, "u"));
    assert_ne!(one, two);
    assert!([one, two].iter().all(|rest| rest.parent() == Some(folder) && rest.extension().is_some_and(|e| e == "rest")));
  }

  #[test]
  fn an_upload_is_named_by_the_hub_and_nothing_else_becomes_a_file() {
    assert!(is_id("a3F-_9") && !is_id("") && !is_id("../secret") && !is_id("a/b") && !is_id(&"a".repeat(81)));
  }

  /// `leaves` waits no longer than he would see. Under load what it gives to iOS takes longer than that.
  async fn puts_away() {
    looks_away().await;
    gone();
  }

  /// The same, and he may still be there.
  async fn looks_away() {
    leaves();
    within(5, || GIVES.load(Ordering::SeqCst) == 0).await;
  }

  /// He puts the phone away with one under way whose rest takes long: iOS has both requests of it, and is about to begin the one.
  async fn leaves_early(hub: &Weak) -> tokio::task::JoinHandle<Result<Value, crate::photos::UploadFailure>> {
    hub.0.early.store(true, Ordering::SeqCst);
    hub.0.most.store(700_000, Ordering::SeqCst);
    let runs = hub.try_it("one");
    hub.has_more_than(600_000).await;
    // As if the 3 MB went at 50 kB a second: set last, for what has just gone counts too.
    paces().entry(hub.0.name.clone()).or_default().last = Some((Instant::now(), 50_000.0));
    puts_away().await;
    assert!(has(&format!("send {}", hub.up())) && has(&format!("send early {}", hub.up())), "{:?}", said());
    runs
  }

  fn is_handed(hub: &Weak) -> bool {
    ups().get(&hub.up()).is_some_and(|up| up.handed.load(Ordering::SeqCst))
  }

  fn left_ago(seconds: u64) {
    *LEFT.lock().unwrap() = Instant::now().checked_sub(Duration::from_secs(seconds));
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn what_takes_long_ios_begins_at_once_and_it_takes_the_place_of_the_one_that_waits() {
    let _one = alone().await;
    let hub = Weak::new("early");
    let runs = leaves_early(&hub).await;
    assert!(!is_handed(&hub), "the app goes on until iOS begins");
    early(&hub.up(), News::Asks);
    assert!(is_handed(&hub) && has(&format!("early Go {}", hub.up())));
    for n in 1..5 {
      early(&hub.up(), News::Sent(n * 100_000));
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    left_ago(27);
    within(2, || has(&format!("early Keep {}", hub.up()))).await;
    assert!(is_handed(&hub) && said().iter().any(|said| said.starts_with("tell early keeps it; began after")), "{:?}", said());
    // iOS brought it, and the app is there.
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    let whole = hub.0.whole.clone();
    *hub.0.kept.lock().unwrap() = whole;
    let arrived = hub.0.arrived.load(Ordering::SeqCst);
    over(&hub.up(), 200);
    done(runs).await.unwrap();
    assert_eq!(hub.0.arrived.load(Ordering::SeqCst), arrived, "nothing of it goes a second time");
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn as_ios_asks_about_one_the_app_stops_with_those_it_will_not_ask_about() {
    let _one = alone().await;
    let (hub, other) = (Weak::with("early-asked", "u"), Weak::with("early-asked", "other"));
    other.0.early.store(true, Ordering::SeqCst);
    other.0.most.store(700_000, Ordering::SeqCst);
    let unasked = other.try_it("two");
    other.has_more_than(600_000).await;
    let asked = leaves_early(&hub).await;
    assert!(has(&format!("send early {}", other.up())), "{:?}", said());
    early(&hub.up(), News::Asks);
    assert!(is_handed(&hub) && is_handed(&other));
    // iOS does not come to the other: the app has it again.
    other.0.most.store(usize::MAX, Ordering::SeqCst);
    let mut sent = 0;
    let from = Instant::now();
    while !has(&format!("early Stop {}", other.up())) {
      assert!(from.elapsed() < Duration::from_secs(6), "{:?}", said());
      sent += 100_000;
      early(&hub.up(), News::Sent(sent));
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(is_handed(&hub), "the one that moves stays with iOS");
    early(&other.up(), News::Over(0, "status 0".into()));
    done(unasked).await.unwrap();
    assert_eq!(*other.0.kept.lock().unwrap(), other.0.whole);
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    back();
    early(&hub.up(), News::Over(0, "status 0".into()));
    over(&hub.up(), 0);
    done(asked).await.unwrap();
    assert_eq!(*hub.0.kept.lock().unwrap(), hub.0.whole);
  }

  /// Both requests of a file may be answered with 200: one that is there whole is answered with its size.
  #[tokio::test(flavor = "multi_thread")]
  async fn a_second_word_that_it_is_there_finds_nothing_to_do() {
    let _one = alone().await;
    for (name, asleep) in [("early-twice", false), ("early-twice-asleep", true)] {
      system::SAID.lock().unwrap().clear();
      let hub = Weak::new(name);
      let runs = leaves_early(&hub).await;
      early(&hub.up(), News::Asks);
      early(&hub.up(), News::Sent(100_000));
      // The app's own is ended.
      within(2, || hub.0.alone.try_lock().is_ok()).await;
      hub.0.most.store(usize::MAX, Ordering::SeqCst);
      let whole = hub.0.whole.clone();
      *hub.0.kept.lock().unwrap() = whole;
      let arrived = hub.0.arrived.load(Ordering::SeqCst);
      if asleep {
        ends();
      }
      let sends = || said().iter().filter(|said| said.starts_with("send ")).count();
      let sent = sends();
      // As Away.swift tells it: the early one is through, so the upload is over, and then the other one's own answer.
      early(&hub.up(), News::Over(200, "status 200".into()));
      over(&hub.up(), 200);
      over(&hub.up(), 200);
      if asleep {
        back();
      }
      done(runs).await.unwrap();
      let (heard, before) = (hub.heard(), said());
      // And once more, long after.
      over(&hub.up(), 200);
      tokio::time::sleep(Duration::from_millis(300)).await;
      assert_eq!((hub.0.arrived.load(Ordering::SeqCst), sends()), (arrived, sent), "{name}: {:?}", said());
      assert_eq!((hub.heard(), said()), (heard, before), "{name}");
      assert!(!ups().contains_key(&hub.up()) && !earlier_ones().contains(&hub.up()));
      back();
    }
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn an_early_one_that_stands_or_crawls_goes_back_to_the_app_within_seconds() {
    let _one = alone().await;
    for (name, moves) in [("early-stands", false), ("early-crawls", true)] {
      system::SAID.lock().unwrap().clear();
      let hub = Weak::new(name);
      let runs = leaves_early(&hub).await;
      hub.0.most.store(usize::MAX, Ordering::SeqCst);
      early(&hub.up(), News::Asks);
      let from = Instant::now();
      let mut sent = 0;
      while !has(&format!("early Stop {}", hub.up())) {
        assert!(from.elapsed() < Duration::from_secs(8), "{:?}", said());
        if moves {
          sent += 1000;
          early(&hub.up(), News::Sent(sent));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
      }
      assert!(from.elapsed() >= STANDS && is_handed(&hub), "not before iOS has let go");
      early(&hub.up(), News::Over(0, "status 0".into()));
      done(runs).await.unwrap();
      assert_eq!(hub.0.arrived.load(Ordering::SeqCst), hub.0.whole.len() as u64, "each byte once");
      assert_eq!(*hub.0.kept.lock().unwrap(), hub.0.whole);
      back();
    }
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn he_is_back_at_once_and_the_app_takes_over_without_a_byte_twice() {
    let _one = alone().await;
    let hub = Weak::new("early-back");
    let runs = leaves_early(&hub).await;
    early(&hub.up(), News::Asks);
    // The app's own is ended, and iOS brought some of it.
    within(2, || hub.0.alone.try_lock().is_ok()).await;
    let more = hub.0.whole[hub.kept()..900_000].to_vec();
    hub.0.kept.lock().unwrap().extend(more);
    let arrived = hub.0.arrived.load(Ordering::SeqCst);
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    back();
    early(&hub.up(), News::Over(0, "status 0".into()));
    over(&hub.up(), 0);
    done(runs).await.unwrap();
    assert_eq!(*hub.0.kept.lock().unwrap(), hub.0.whole);
    assert_eq!(hub.0.arrived.load(Ordering::SeqCst) - arrived, hub.0.whole.len() as u64 - 900_000);
  }

  /// Each hub is on a way of its own: how fast one takes files and how much waits for it says nothing of another.
  #[tokio::test(flavor = "multi_thread")]
  async fn what_goes_to_one_hub_says_nothing_of_whether_another_ones_file_takes_long() {
    let _one = alone().await;
    let (near, far) = (Weak::new("hub-near"), Weak::new("hub-far"));
    for hub in [&near, &far] {
      hub.0.early.store(true, Ordering::SeqCst);
      hub.0.most.store(700_000, Ordering::SeqCst);
    }
    let runs = [near.try_it("one"), far.try_it("one")];
    near.has_more_than(600_000).await;
    far.has_more_than(600_000).await;
    paces().entry("hub-near".into()).or_default().last = Some((Instant::now(), 5_000_000.0));
    paces().entry("hub-far".into()).or_default().last = Some((Instant::now(), 50_000.0));
    puts_away().await;
    assert!(has(&format!("send early {}", far.up())) && !has(&format!("send early {}", near.up())), "{:?}", said());
    early(&far.up(), News::Asks);
    assert!(is_handed(&far) && !is_handed(&near));
    for hub in [&near, &far] {
      hub.0.most.store(usize::MAX, Ordering::SeqCst);
    }
    back();
    early(&far.up(), News::Over(0, "status 0".into()));
    for hub in [&near, &far] {
      over(&hub.up(), 0);
    }
    for run in runs {
      done(run).await.unwrap();
    }
  }

  /// iOS may ask while the app is still on its way out. That was taken for a look at Control Centre, and he had none in that leaving.
  #[tokio::test(flavor = "multi_thread")]
  async fn ios_asks_before_the_app_is_gone_and_it_begins_as_he_is() {
    let _one = alone().await;
    let hub = Weak::new("early-soon");
    hub.0.early.store(true, Ordering::SeqCst);
    hub.0.most.store(700_000, Ordering::SeqCst);
    let runs = hub.try_it("one");
    hub.has_more_than(600_000).await;
    paces().entry(hub.0.name.clone()).or_default().last = Some((Instant::now(), 50_000.0));
    looks_away().await;
    early(&hub.up(), News::Asks);
    assert!(!is_handed(&hub) && !has(&format!("early Go {}", hub.up())), "he may still be there: {:?}", said());
    assert!(!has(&format!("early Stop {}", hub.up())), "{:?}", said());
    gone();
    assert!(is_handed(&hub) && has(&format!("early Go {}", hub.up())), "{:?}", said());
    early(&hub.up(), News::Sent(100_000));
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    back();
    early(&hub.up(), News::Over(0, String::new()));
    over(&hub.up(), 0);
    done(runs).await.unwrap();
    assert_eq!(*hub.0.kept.lock().unwrap(), hub.0.whole);
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn a_look_at_control_centre_gives_nothing_over_early() {
    let _one = alone().await;
    let hub = Weak::new("early-look");
    hub.0.early.store(true, Ordering::SeqCst);
    hub.0.most.store(700_000, Ordering::SeqCst);
    let runs = hub.try_it("one");
    hub.has_more_than(600_000).await;
    paces().entry(hub.0.name.clone()).or_default().last = Some((Instant::now(), 50_000.0));
    looks_away().await;
    early(&hub.up(), News::Asks);
    assert!(!is_handed(&hub) && !has(&format!("early Go {}", hub.up())), "he is still there");
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    back();
    early(&hub.up(), News::Over(0, String::new()));
    over(&hub.up(), 0);
    done(runs).await.unwrap();
    assert!(!has(&format!("early Go {}", hub.up())));
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn an_early_one_that_asks_as_the_app_is_about_to_stop_ends() {
    let _one = alone().await;
    let hub = Weak::new("early-late");
    let runs = leaves_early(&hub).await;
    ends();
    assert!(has(&format!("early Stop {}", hub.up())), "{:?}", said());
    early(&hub.up(), News::Asks);
    assert!(is_handed(&hub) && !has(&format!("early Go {}", hub.up())) && has("go"), "{:?}", said());
    early(&hub.up(), News::Over(0, String::new()));
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    back();
    over(&hub.up(), 0);
    done(runs).await.unwrap();
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn an_early_one_that_stands_as_the_app_stops_leaves_it_to_the_one_that_waits() {
    let _one = alone().await;
    let hub = Weak::new("early-ends");
    let runs = leaves_early(&hub).await;
    early(&hub.up(), News::Asks);
    if let Some(early) = &mut *ups().get(&hub.up()).unwrap().early() {
      early.began = Instant::now().checked_sub(STANDS);
    }
    ends();
    assert!(has(&format!("early Stop {}", hub.up())) && !has(&format!("early Keep {}", hub.up())) && has("go"));
    early(&hub.up(), News::Over(0, String::new()));
    assert!(is_handed(&hub), "the app begins nothing more");
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    back();
    over(&hub.up(), 0);
    done(runs).await.unwrap();
  }

  /// He puts the phone away with one that iOS gets to begin later only. As if the app sent so many bytes a second.
  async fn leaves_slow(hub: &Weak, rate: f64) -> tokio::task::JoinHandle<Result<Value, crate::photos::UploadFailure>> {
    hub.0.most.store(700_000, Ordering::SeqCst);
    let runs = hub.try_it("one");
    hub.has_more_than(600_000).await;
    goes_at(hub, rate);
    puts_away().await;
    assert!(has(&format!("send {}", hub.up())) && !has(&format!("send early {}", hub.up())), "{:?}", said());
    runs
  }

  fn goes_at(hub: &Weak, rate: f64) {
    paces().entry(hub.0.name.clone()).or_default().last = Some((Instant::now(), rate));
  }

  /// iOS asks for the one that waited: the app has so many more seconds.
  fn asks_after(hub: &Weak, ago: u64, left: u64) {
    left_ago(ago);
    early(&hub.up(), News::Waits(left * 1000));
  }

  fn let_go(hub: &Weak) -> bool {
    is_handed(hub) && has(&format!("go {}", hub.up()))
  }

  /// As iOS brings the rest of it; the app has sent nothing since `arrived`.
  async fn ios_brings(hub: &Weak, runs: tokio::task::JoinHandle<Result<Value, crate::photos::UploadFailure>>) {
    within(2, || hub.0.alone.try_lock().is_ok()).await;
    let arrived = hub.0.arrived.load(Ordering::SeqCst);
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let whole = hub.0.whole.clone();
    *hub.0.kept.lock().unwrap() = whole;
    over(&hub.up(), 200);
    done(runs).await.unwrap();
    assert_eq!(hub.0.arrived.load(Ordering::SeqCst), arrived, "the app sent on beside iOS");
    assert_eq!(hub.heard(), ["begun"]);
  }

  /// One of 3 MB is under way, a part of it is there, and the line stands still.
  async fn under_way_with(hub: &Weak) -> tokio::task::JoinHandle<Result<Value, crate::photos::UploadFailure>> {
    hub.0.most.store(700_000, Ordering::SeqCst);
    let runs = hub.try_it(&hub.0.upload);
    hub.has_more_than(600_000).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    runs
  }

  /// As if the last `window` of it went so fast that all that is missing at this hub takes `seconds`.
  fn takes(hub: &Weak, seconds: f64, window: u64) {
    let rest: u64 = ups().values().filter(|up| self::hub(&up.name) == hub.0.name).map(|up| up.size - up.have.load(Ordering::SeqCst)).sum();
    let now = Instant::now();
    paces().insert(hub.0.name.clone(), Pace { went: [(now - Duration::from_secs(window), 0), (now, 1)].into(), last: Some((now, rest as f64 / seconds)) });
  }

  /// When iOS may begin those that it was given.
  fn begin() -> Vec<u64> {
    said().iter().filter_map(|said| said.strip_prefix("begins ")?.parse().ok()).collect()
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn what_will_be_up_before_the_app_is_stopped_ios_may_begin_only_after_that() {
    let _one = alone().await;
    // Up in time; not quite; a send that has just begun; one that has stood for some seconds; no speed known.
    for (name, seconds, window, stood, late) in [("soon", 22.0, 5, 0, true), ("not-soon", 24.5, 5, 0, false), ("just-begun", 22.0, 1, 0, false), ("stood", 16.0, 5, 6, false), ("unknown", 0.0, 0, 0, false)] {
      system::SAID.lock().unwrap().clear();
      let hub = Weak::new(name);
      let runs = under_way_with(&hub).await;
      if seconds > 0.0 {
        takes(&hub, seconds, window);
      } else {
        paces().clear();
      }
      if let Some(pace) = paces().get_mut(name) {
        let ago = Duration::from_secs(stood);
        pace.went.iter_mut().for_each(|(at, _)| *at -= ago);
        pace.last.as_mut().unwrap().0 -= ago;
      }
      puts_away().await;
      assert!(begin().len() == 1 && (begin()[0] > 25) == late, "{name}: {:?}", said());
      hub.0.most.store(usize::MAX, Ordering::SeqCst);
      done(runs).await.unwrap();
      assert_eq!((hub.0.arrived.load(Ordering::SeqCst), hub.heard()), (hub.0.whole.len() as u64, vec!["begun"]), "{name}");
      assert!(has(&format!("stop {}", hub.up())) && !has(&format!("go {}", hub.up())), "{name}: {:?}", said());
      back();
    }
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn of_several_files_counts_what_all_of_them_need_on_their_line() {
    let _one = alone().await;
    // Both are up in time; each would be, but not both; both, but there is one more that nobody knows the size of yet.
    for (name, seconds, more, late) in [("sum-soon", 22.0, false, true), ("sum-long", 36.0, false, false), ("sum-more", 16.0, true, false)] {
      system::SAID.lock().unwrap().clear();
      let (a, b, far) = (Weak::with(name, "a"), Weak::with(name, "b"), Weak::new(&format!("{name}-far")));
      let (first, second, third) = (under_way_with(&a).await, under_way_with(&b).await, under_way_with(&far).await);
      let next = more.then(|| place(name));
      takes(&a, seconds, 5);
      // Another hub is on a line of its own.
      takes(&far, 10.0, 5);
      puts_away().await;
      let mut begins = begin();
      begins.sort();
      let is: Vec<_> = begins.iter().map(|at| *at > 25).collect();
      assert_eq!(is, [late, late, true], "{name}: {:?}", said());
      drop(next);
      for (hub, runs) in [(a, first), (b, second), (far, third)] {
        hub.0.most.store(usize::MAX, Ordering::SeqCst);
        done(runs).await.unwrap();
        assert_eq!(hub.0.arrived.load(Ordering::SeqCst), hub.0.whole.len() as u64, "{name}");
      }
      back();
    }
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn another_try_in_the_same_leaving_knows_when_ios_may_begin() {
    let _one = alone().await;
    // The line is another one as the next try begins, but iOS has what it was given with the first.
    for (name, first, then, begins) in [("again-late", 22.0, 60.0, AFTER_STOP), ("again-soon", 60.0, 22.0, FROM_IOS)] {
      system::SAID.lock().unwrap().clear();
      let hub = Weak::new(name);
      let runs = under_way_with(&hub).await;
      takes(&hub, first, 5);
      puts_away().await;
      let one = ups().get(&hub.up()).cloned().unwrap();
      hub.end("u", true);
      done(runs).await.unwrap_err();
      takes(&hub, then, 5);
      let runs = hub.try_it("next");
      within(3, || ups().get(&hub.up()).is_some_and(|now| !Arc::ptr_eq(now, &one))).await;
      tokio::time::sleep(Duration::from_millis(200)).await;
      let next = ups().get(&hub.up()).cloned().unwrap();
      assert_eq!((next.begins.load(Ordering::SeqCst), begin().len()), (begins, 1), "{name}: {:?}", said());
      hub.0.most.store(usize::MAX, Ordering::SeqCst);
      done(runs).await.unwrap();
      back();
    }
  }

  /// The hub was just naming the next try as iOS asked for the one before.
  #[tokio::test]
  async fn another_try_knows_that_ios_was_let_go_and_what_was_left_then() {
    let _one = alone().await;
    let first = film("again u");
    leaves();
    gone();
    first.0.given.store(true, Ordering::SeqCst);
    first.0.lets_go();
    let line = told("again u", "status 0".into());
    assert!(line.contains("left at the stop"), "{line}");
    let next = film("again u");
    assert_eq!(told("again u", "status 0".into()), line);
    // The end of an early one does not bring it back to the app beside iOS.
    early("again u", News::Over(0, String::new()));
    assert!(next.0.handed.load(Ordering::SeqCst), "{:?}", said());
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn one_that_ios_may_begin_later_stays_with_the_app_as_another_goes() {
    let _one = alone().await;
    let (a, b) = (Weak::with("mixed", "a"), Weak::with("mixed", "b"));
    let (first, second) = (under_way_with(&a).await, under_way_with(&b).await);
    takes(&a, 60.0, 5);
    puts_away().await;
    let later = ups().get(&b.up()).cloned().unwrap();
    later.begins.store(AFTER_STOP, Ordering::SeqCst);
    asks_after(&a, 21, 4);
    assert!(let_go(&a) && !is_handed(&b), "nobody would send it for some seconds: {:?}", said());
    b.0.most.store(usize::MAX, Ordering::SeqCst);
    done(second).await.unwrap();
    assert!(!has(&format!("go {}", b.up())), "{:?}", said());
    ios_brings(&a, first).await;
  }

  #[tokio::test]
  async fn a_file_the_page_sends_is_not_up_by_itself() {
    let _one = alone().await;
    let (mut going, hub) = (film("page's u"), Weak::new("page's"));
    ups().get("page's u").unwrap();
    takes(&hub, 10.0, 5);
    let soon = |going: &Going| {
      reckon(std::slice::from_ref(&going.0));
      going.0.begins.load(Ordering::SeqCst) == AFTER_STOP
    };
    assert!(soon(&going));
    ups().remove("page's u");
    Arc::get_mut(&mut going.0).unwrap().number = Some(place("page's"));
    ups().insert("page's u".into(), going.0.clone());
    assert!(!soon(&going), "nobody sends it while he is away");
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn the_line_gets_slow_after_he_left_and_ios_brings_what_the_app_did_not() {
    let _one = alone().await;
    let hub = Weak::new("slower");
    let runs = under_way_with(&hub).await;
    takes(&hub, 22.0, 5);
    puts_away().await;
    assert!(begin()[0] > 25, "{:?}", said());
    // Nobody sends it if the app lets go before iOS may begin.
    let up = ups().get(&hub.up()).cloned().unwrap();
    left_ago(22);
    assert!(up.give_way() && !is_handed(&hub), "{:?}", said());
    hub.0.most.store(1_000_000, Ordering::SeqCst);
    hub.has_more_than(900_000).await;
    left_ago(25);
    ends();
    assert!(is_handed(&hub) && has("go"), "{:?}", said());
    ios_brings(&hub, runs).await;
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn the_log_says_how_much_was_left_as_the_app_stopped() {
    let _one = alone().await;
    let hub = Weak::new("left-then");
    let runs = under_way_with(&hub).await;
    let up = ups().get(&hub.up()).cloned().unwrap();
    puts_away().await;
    let words = "status 0, NSURLErrorDomain -999";
    assert_eq!(told(&hub.up(), words.into()), words, "it has not stopped");
    let left = (up.size - up.have.load(Ordering::SeqCst)) / 1000;
    asks_after(&hub, 21, 4);
    assert!(let_go(&hub), "{:?}", said());
    // What iOS brings after that is not of it, nor that the app is stopped then.
    up.have.fetch_add(500_000, Ordering::SeqCst);
    ends();
    assert_eq!(told(&hub.up(), words.into()), format!("{left} kB left at the stop; {words}"));
    assert_eq!(told(&hub.up(), String::new()), "", "nothing to say is nothing");
    up.have.fetch_sub(500_000, Ordering::SeqCst);
    // He is back: it is told then. Of the leaving after that it says nothing.
    back();
    assert_eq!(told(&hub.up(), words.into()), format!("{left} kB left at the stop; {words}"));
    over(&hub.up(), 0);
    leaves();
    assert_eq!(told(&hub.up(), words.into()), words);
    back();
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    done(runs).await.unwrap();
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn as_ios_asks_for_the_one_that_waited_the_app_stops_and_lets_it_go_at_once() {
    let _one = alone().await;
    let hub = Weak::new("waited");
    let runs = leaves_slow(&hub, 50_000.0).await;
    assert!(has("begins 20") && !is_handed(&hub), "{:?}", said());
    asks_after(&hub, 21, 4);
    assert!(let_go(&hub), "{:?}", said());
    ios_brings(&hub, runs).await;
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn ios_gives_it_up_again_and_the_app_goes_on_while_it_still_runs() {
    let _one = alone().await;
    let hub = Weak::new("waited-lost");
    let runs = leaves_slow(&hub, 50_000.0).await;
    asks_after(&hub, 21, 4);
    assert!(let_go(&hub), "{:?}", said());
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    over(&hub.up(), 0);
    done(runs).await.unwrap();
    assert_eq!(*hub.0.kept.lock().unwrap(), hub.0.whole);
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn ios_comes_late_or_not_at_all_and_the_app_sends_until_it_is_stopped() {
    let _one = alone().await;
    let hub = Weak::new("waited-late");
    let runs = leaves_slow(&hub, 50_000.0).await;
    left_ago(24);
    hub.0.most.store(1_000_000, Ordering::SeqCst);
    hub.has_more_than(900_000).await;
    assert!(!is_handed(&hub) && !has(&format!("go {}", hub.up())), "{:?}", said());
    ends();
    assert!(is_handed(&hub) && has("go"), "{:?}", said());
    // It asks after that: Away.swift answers by itself, and nothing here changes.
    early(&hub.up(), News::Waits(0));
    assert!(is_handed(&hub));
    ios_brings(&hub, runs).await;
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn what_will_be_up_before_the_app_is_stopped_is_not_let_go() {
    let _one = alone().await;
    let hub = Weak::new("waited-soon");
    let runs = leaves_slow(&hub, 1_000_000.0).await;
    // However long the handing over took, that is none of the line's speed.
    paces().remove(&hub.0.name);
    goes_at(&hub, 1_000_000.0);
    asks_after(&hub, 20, 5);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!is_handed(&hub) && !has(&format!("go {}", hub.up())), "{:?}", said());
    hub.0.most.store(usize::MAX, Ordering::SeqCst);
    done(runs).await.unwrap();
    assert_eq!((hub.0.arrived.load(Ordering::SeqCst), hub.heard()), (hub.0.whole.len() as u64, vec!["begun"]));
    assert!(has(&format!("stop {}", hub.up())) && !has(&format!("go {}", hub.up())), "{:?}", said());
    back();

    // It was to be, and the line stands: let go as soon as there is not enough time any more, not only as the app is stopped.
    let hub = Weak::new("waited-stalls");
    let runs = leaves_slow(&hub, 1_000_000.0).await;
    asks_after(&hub, 20, 5);
    assert!(!is_handed(&hub), "{:?}", said());
    within(3, || let_go(&hub)).await;
    assert!(!sleeping());
    ios_brings(&hub, runs).await;
  }

  /// The app has only the last word to say, and the hub to answer it.
  #[tokio::test]
  async fn what_the_hub_has_all_of_is_not_let_go() {
    let _one = alone().await;
    let (whole, long) = (film("whole u"), film("whole long"));
    leaves();
    gone();
    within(2, || GIVES.load(Ordering::SeqCst) == 0 && has("send whole u") && has("send whole long")).await;
    whole.has(10);
    paces().entry("whole".into()).or_default().last = Some((Instant::now(), 0.1));
    left_ago(21);
    early("whole u", News::Waits(4000));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!whole.0.handed.load(Ordering::SeqCst) && !long.0.handed.load(Ordering::SeqCst), "{:?}", said());
    // The other one, as soon as that is over.
    drop(whole);
    early("whole long", News::Waits(3500));
    assert!(long.0.handed.load(Ordering::SeqCst) && !has("go whole u"), "{:?}", said());
    back();

    // Its answer does not come: iOS gets it before the app is stopped.
    let whole = film("whole again");
    leaves();
    gone();
    within(2, || GIVES.load(Ordering::SeqCst) == 0 && has("send whole again")).await;
    whole.has(10);
    left_ago(21);
    early("whole again", News::Waits(2000));
    assert!(!whole.0.handed.load(Ordering::SeqCst), "{:?}", said());
    within(2, || whole.0.handed.load(Ordering::SeqCst)).await;
    assert!(!sleeping() && has("go whole again"), "{:?}", said());
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn of_two_at_once_the_one_that_is_soon_up_ends_here_and_then_the_other_goes() {
    let _one = alone().await;
    let (soon, long, far) = (Weak::with("two", "soon"), Weak::with("two", "long"), Weak::new("two-elsewhere"));
    soon.0.most.store(2_900_000, Ordering::SeqCst);
    long.0.most.store(700_000, Ordering::SeqCst);
    far.0.most.store(700_000, Ordering::SeqCst);
    let (first, second, third) = (soon.try_it("one"), long.try_it("two"), far.try_it("one"));
    soon.has_more_than(2_800_000).await;
    long.has_more_than(600_000).await;
    far.has_more_than(600_000).await;
    goes_at(&soon, 1_000_000.0);
    goes_at(&far, 50_000.0);
    puts_away().await;
    asks_after(&long, 20, 5);
    assert!(!is_handed(&soon) && !is_handed(&long), "{:?}", said());
    soon.0.most.store(usize::MAX, Ordering::SeqCst);
    done(first).await.unwrap();
    assert_eq!((soon.0.arrived.load(Ordering::SeqCst), soon.heard()), (soon.0.whole.len() as u64, vec!["begun"]));
    goes_at(&long, 50_000.0);
    within(2, || let_go(&long)).await;
    assert!(!has(&format!("go {}", soon.up())) && !is_handed(&far), "{:?}", said());
    ios_brings(&long, second).await;
    back();
    far.0.most.store(usize::MAX, Ordering::SeqCst);
    done(third).await.unwrap();
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn two_that_both_take_long_go_together_for_ios_asks_once_for_both() {
    let _one = alone().await;
    let (a, b) = (Weak::with("pair", "a"), Weak::with("pair", "b"));
    for hub in [&a, &b] {
      hub.0.most.store(700_000, Ordering::SeqCst);
    }
    let (first, second) = (a.try_it("one"), b.try_it("two"));
    a.has_more_than(600_000).await;
    b.has_more_than(600_000).await;
    goes_at(&a, 100_000.0);
    puts_away().await;
    asks_after(&b, 21, 4);
    assert!(let_go(&a) && let_go(&b), "{:?}", said());
    ios_brings(&a, first).await;
    ios_brings(&b, second).await;
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn taken_back_in_those_seconds_nothing_of_it_arrives() {
    let _one = alone().await;
    // While iOS waits for its answer, as iOS sends, and once he is back from that.
    for (name, rate, comes_back) in [("waited-taken", 1_000_000.0, false), ("waited-gone", 50_000.0, false), ("waited-back", 50_000.0, true)] {
      system::SAID.lock().unwrap().clear();
      let hub = Weak::new(name);
      let runs = leaves_slow(&hub, rate).await;
      asks_after(&hub, 20, 5);
      assert_eq!(let_go(&hub), rate < 100_000.0, "{name}: {:?}", said());
      if comes_back {
        back();
      }
      hub.end("one", false);
      over(&hub.up(), 0);
      done(runs).await.unwrap_err();
      within(2, || hub.heard() == ["begun", "let go"]).await;
      let (goes, sends) = (has(&format!("go {}", hub.up())), said().iter().filter(|said| said.starts_with("send ")).count());
      hub.0.most.store(usize::MAX, Ordering::SeqCst);
      // Past the time at which it would have been let go.
      tokio::time::sleep(Duration::from_secs(3)).await;
      assert!(hub.0.kept.lock().unwrap().is_empty() && !ups().contains_key(&hub.up()) && has(&format!("stop {}", hub.up())), "{name}: {:?}", said());
      assert_eq!((has(&format!("go {}", hub.up())), said().iter().filter(|said| said.starts_with("send ")).count()), (goes, sends), "{name}: {:?}", said());
      back();
    }
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn the_one_that_waited_and_the_early_one_never_both_go() {
    let _one = alone().await;
    // iOS has not begun the early one by then: that one ends, and the app does not take the file back as it has.
    let hub = Weak::new("waited-early");
    let runs = leaves_early(&hub).await;
    asks_after(&hub, 21, 4);
    assert!(let_go(&hub) && has(&format!("early Stop {}", hub.up())), "{:?}", said());
    early(&hub.up(), News::Asks);
    early(&hub.up(), News::Over(0, String::new()));
    tokio::time::sleep(Duration::from_millis(2300)).await;
    assert!(is_handed(&hub) && !has(&format!("early Go {}", hub.up())), "{:?}", said());
    ios_brings(&hub, runs).await;
    back();

    // It goes: they share a line, and iOS would begin the other without asking. So the choice is made before that.
    let hub = Weak::new("waited-early-goes");
    let runs = leaves_early(&hub).await;
    early(&hub.up(), News::Asks);
    early(&hub.up(), News::Sent(100_000));
    left_ago(17);
    within(1, || has(&format!("early Keep {}", hub.up()))).await;
    ios_brings(&hub, runs).await;
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn asked_under_control_centre_it_is_let_go_only_once_he_is_gone() {
    let _one = alone().await;
    let hub = Weak::new("waited-look");
    hub.0.most.store(700_000, Ordering::SeqCst);
    let runs = hub.try_it("one");
    hub.has_more_than(600_000).await;
    goes_at(&hub, 50_000.0);
    looks_away().await;
    asks_after(&hub, 21, 3600);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!is_handed(&hub) && !has(&format!("go {}", hub.up())), "{:?}", said());
    gone();
    // Away.swift asks again then, with the time there is.
    early(&hub.up(), News::Waits(25_000));
    assert!(let_go(&hub), "{:?}", said());
    ios_brings(&hub, runs).await;
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn what_is_soon_up_or_not_allowed_by_the_page_goes_as_ever() {
    let _one = alone().await;
    for (name, allowed, rate) in [("soon", true, Some(1_000_000.0)), ("unknown", true, None), ("not-allowed", false, Some(50_000.0))] {
      system::SAID.lock().unwrap().clear();
      let hub = Weak::new(name);
      hub.0.early.store(allowed, Ordering::SeqCst);
      hub.0.most.store(700_000, Ordering::SeqCst);
      let runs = hub.try_it("one");
      hub.has_more_than(600_000).await;
      paces().entry(hub.0.name.clone()).or_default().last = rate.map(|rate| (Instant::now(), rate));
      puts_away().await;
      assert!(has(&format!("send {}", hub.up())) && !has(&format!("send early {}", hub.up())), "{name}: {:?}", said());
      hub.0.most.store(usize::MAX, Ordering::SeqCst);
      done(runs).await.unwrap();
      back();
    }
  }

  #[test]
  fn the_pace_is_that_of_the_last_seconds_and_is_forgotten() {
    let mut pace = Pace::default();
    pace.went(5_000_000);
    assert_eq!(pace.known(), None);
    pace.went[0].0 -= Duration::from_secs(2);
    pace.went(1_000_000);
    assert!(pace.known().is_some_and(|rate| (450_000.0..=500_000.0).contains(&rate)));
    pace.last = pace.last.map(|(at, rate)| (at - Duration::from_secs(301), rate));
    assert_eq!(pace.known(), None);
  }
}
