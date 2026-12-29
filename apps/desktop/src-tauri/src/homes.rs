//! The hubs this app is signed in to (R158, two-hubs-contract.md). A `Home` is one of them with everything the app holds
//! for it: its folder, its connection, its event stream, its interface bundles, its page. What belongs to the app itself
//! is in `Shell`. A function that is about a hub takes a `&Home`, never the app and "the hub", so what one page asks
//! cannot reach another's: a command's `Home` is the one whose web view called it.

use std::ops::Deref;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;

use tauri::ipc::{CommandArg, CommandItem, InvokeError};
use tauri::{AppHandle, Manager, WebviewWindow, Wry};

use crate::device_key::Why;
use crate::hub::{Hub, HubConfig};
use crate::hubs::Stays;
use crate::{elsewhere, secrets, State, MAIN};

/// What belongs to the app and not to one hub.
pub struct Shell {
  pub dir: PathBuf,
  homes: RwLock<Vec<Home>>,
  // Left ones, until the app ends. A page's window holds its hub: the last hold would let go of the page's channels in the
  // middle of the window's end, on the main thread, where Tauri cannot be asked (it panics).
  gone: Mutex<Vec<Home>>,
  // The label of the page that shows.
  front: Mutex<String>,
  /// The last alert: its hub's page, its chat and message, and when.
  pub last_alert: Mutex<Option<(String, String, Option<String>, std::time::Instant)>>,
  #[cfg(desktop)]
  pub update: Mutex<Option<tauri_plugin_updater::Update>>,
  #[cfg(desktop)]
  pub resume: Mutex<Option<crate::updates::Resume>>,
  pub show_update_check: std::sync::atomic::AtomicBool,
}

fn at_hub(act: &str, hub: Option<&str>) -> String {
  hub.map_or(act.to_string(), |hub| format!("{act} at {hub}"))
}

impl Shell {
  pub fn new(app: &AppHandle, dir: PathBuf) -> Shell {
    Shell {
      homes: RwLock::new(vec![Home::new(app, MAIN, dir.clone())]),
      gone: Default::default(),
      front: Mutex::new(MAIN.into()),
      last_alert: Mutex::new(None),
      #[cfg(desktop)]
      update: Mutex::new(None),
      #[cfg(desktop)]
      resume: Mutex::new(crate::updates::Resume::take(&dir)),
      show_update_check: Default::default(),
      dir,
    }
  }

  /// His own hub: the one the app was first paired with. It is always there, also while it is not paired, and only it
  /// says what is about the app itself: its updates, a link with no hub in it, reports about the app.
  pub fn own(&self) -> Home {
    self.homes.read().unwrap_or_else(|e| e.into_inner())[0].clone()
  }

  /// The hub whose page shows.
  pub fn front(&self) -> Home {
    let label = self.front.lock().unwrap_or_else(|e| e.into_inner()).clone();
    self.of(&label).unwrap_or_else(|| self.own())
  }

  pub fn set_front(&self, home: &Home) {
    *self.front.lock().unwrap_or_else(|e| e.into_inner()) = home.label.clone();
  }

  /// One more, behind the others.
  pub fn add(&self, home: Home) {
    self.homes.write().unwrap_or_else(|e| e.into_inner()).push(home);
  }

  /// Never his own.
  pub fn drop_home(&self, home: &Home) {
    self.gone.lock().unwrap_or_else(|e| e.into_inner()).push(home.clone());
    self.homes.write().unwrap_or_else(|e| e.into_inner()).retain(|h| h.is_own() || h.label != home.label);
  }

  pub fn all(&self) -> Vec<Home> {
    self.homes.read().unwrap_or_else(|e| e.into_inner()).clone()
  }

  /// The hub whose page has this label. None: a window that belongs to no hub (the lock's cover).
  pub fn of(&self, label: &str) -> Option<Home> {
    self.homes.read().unwrap_or_else(|e| e.into_inner()).iter().find(|h| h.label == label).cloned()
  }
}

pub fn shell(app: &AppHandle) -> tauri::State<'_, Shell> {
  app.state::<Shell>()
}

/// His own hub (`Shell::own`).
pub fn own(app: &AppHandle) -> Home {
  shell(app).own()
}

pub const FILMS: &str = "films";
const PAGES: &str = "pages";
const FACES: &str = "faces";
/// What the app keeps of a hub's files in its cache.
pub const CACHES: [&str; 3] = [FILMS, PAGES, FACES];

/// Each hub's lie by themselves: two hubs may have the same id for two.
pub fn cache_folder(app: &AppHandle, what: &str, page: &str) -> Option<PathBuf> {
  let cache = crate::data_dir().or_else(|| app.path().app_cache_dir().ok())?;
  Some(cache.join(if page == MAIN { what.into() } else { format!("{what}-{page}") }))
}

#[derive(Clone)]
pub struct Home(Arc<State>);

impl Deref for Home {
  type Target = State;
  fn deref(&self) -> &State {
    &self.0
  }
}

impl<'de> CommandArg<'de, Wry> for Home {
  fn from_command(command: CommandItem<'de, Wry>) -> Result<Self, InvokeError> {
    let page = command.message.webview_ref();
    page.state::<Shell>().of(page.label()).ok_or_else(|| InvokeError::from("not-from-here"))
  }
}

impl Home {
  pub fn new(app: &AppHandle, label: &str, dir: PathBuf) -> Home {
    let home = Home(Arc::new(State {
      app: app.clone(),
      label: label.to_string(),
      hub: RwLock::new(None),
      events: Default::default(),
      pending_link: Mutex::new(None),
      connect: Default::default(),
      handed: Default::default(),
      place: Default::default(),
      bundles: crate::bundles::Bundles::new(&dir, Box::new(app.clone()), &app.package_info().version.to_string()),
      page: Default::default(),
      hangs: Default::default(),
      #[cfg(target_os = "ios")]
      stay: crate::stay::Stay::new(&dir),
      reports: Default::default(),
      uploads: Default::default(),
      taken_back: crate::taken_back::TakenBack::new(&dir),
      pieces: Default::default(),
      kept: crate::kept::Kept::new(cache_folder(app, PAGES, label)),
      #[cfg(desktop)]
      pictures: crate::alert_picture::Pictures::new(cache_folder(app, FACES, label)),
      #[cfg(desktop)]
      stands: crate::stands::Stands::new(&dir),
      voice: Default::default(),
      sockets: Default::default(),
      workspace: Default::default(),
      refreshed: Mutex::new(None),
      name: Mutex::new(None),
      title: Mutex::new(None),
      unread: Default::default(),
      told: Mutex::new(None),
      #[cfg(target_os = "ios")]
      counted: Default::default(),
      #[cfg(target_os = "ios")]
      order: Mutex::new(None),
      says_stays: Mutex::new(None),
      left_at: Mutex::new(None),
      #[cfg(desktop)]
      sends: Default::default(),
      #[cfg(desktop)]
      kept_all: Default::default(),
      #[cfg(desktop)]
      silent: Default::default(),
      other_cert: Default::default(),
      dir,
    }));
    crate::away::tidy(&home);
    home
  }

  pub fn is_own(&self) -> bool {
    self.label == MAIN
  }

  pub fn is_front(&self) -> bool {
    shell(&self.app).front().label == self.label
  }

  /// The id the app made for a further hub; "own" for his own.
  pub fn id(&self) -> &str {
    self.label.strip_prefix("hub-").unwrap_or("own")
  }

  /// The name he confirmed.
  pub fn name(&self) -> Option<String> {
    self.name.lock().ok().and_then(|n| n.clone())
  }

  pub fn set_name(&self, name: Option<String>) {
    if let Ok(mut now) = self.name.lock() {
      *now = name;
    }
  }

  /// What it is called: the name he confirmed, else the short host name it was paired with.
  pub fn called(&self) -> String {
    let host = || self.hub().map(|hub| hub.config.name.split('.').next().unwrap_or_default().to_string());
    self.name().or_else(host).unwrap_or_else(|| "New".into())
  }

  /// What the system asks him to confirm for this hub ("Vocorum is trying to <act>"). With more than one hub it says at
  /// which: he must not confirm for a friend's and take it for his own.
  pub fn asks(&self, act: &str) -> String {
    at_hub(act, crate::hubs::several(&self.app).then(|| self.called()).as_deref())
  }

  /// He is asked, and what he confirms is signed with this device's approval key. The one way to that key, so no question
  /// leaves out the hub. If the key is gone the hub hears it, and no longer counts this device among those he can approve on.
  pub async fn sign(&self, act: &str, tag: &str, message: String) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let (reason, tag) = (self.asks(act), tag.to_string());
    let signed = tokio::task::spawn_blocking(move || crate::approval::sign(&tag, message.as_bytes(), &reason)).await.map_err(|e| e.to_string())?;
    match signed {
      Ok(signed) => Ok(signed),
      Err(crate::approval::No::Said(why)) => Err(why),
      Err(crate::approval::No::Gone) => {
        if let Some(hub) = self.hub() {
          // An older hub does not know the request (404).
          let _ = hub.send(reqwest::Method::DELETE, "/client/devices/current/approval-key", Default::default(), Vec::new()).await;
        }
        Err("This device's approval key is gone. Confirm on another of your devices, or pair this app again.".into())
      }
    }
  }

  /// The window's title while this page shows: as the page last said it.
  pub fn title(&self) -> String {
    self.title.lock().ok().and_then(|t| t.clone()).unwrap_or_else(|| crate::app_name(&self.app))
  }

  pub fn set_title(&self, title: String) {
    if let Ok(mut now) = self.title.lock() {
      *now = Some(title);
    }
  }

  /// What keeps this page: a call (the shell knows it itself), or what the page says.
  pub fn stays(&self) -> Option<Stays> {
    if self.voice.busy() { Some(Stays::Runs) } else { self.says_stays.lock().ok().and_then(|s| *s) }
  }

  /// True when that is news.
  pub fn says_stays(&self, stays: Option<Stays>) -> bool {
    self.says_stays.lock().is_ok_and(|mut now| std::mem::replace(&mut *now, stays) != stays)
  }

  pub fn left_now(&self) -> Instant {
    let now = Instant::now();
    if let Ok(mut at) = self.left_at.lock() {
      *at = Some(now);
    }
    now
  }

  pub fn left_at(&self) -> Option<Instant> {
    self.left_at.lock().ok().and_then(|at| *at)
  }

  /// The page is gone, or begins anew: its call, its terminals and a sign-in it waits for go with it. The hub would have him
  /// in the call, unheard, and would keep a shell for somebody who seems to watch it.
  pub async fn hang_up(&self) {
    crate::sign_in::gone(self);
    self.voice.close().await;
    self.sockets.close_all().await;
  }

  /// The window he sees this page in.
  pub fn frame(&self) -> Option<WebviewWindow> {
    if cfg!(desktop) { self.app.get_webview_window(MAIN) } else { self.window() }
  }

  /// This hub's page, while there is one.
  pub fn window(&self) -> Option<WebviewWindow> {
    self.app.get_webview_window(&self.label)
  }

  /// Runs `script` in this hub's page; nothing when there is none.
  pub fn eval(&self, script: impl Into<String>) {
    if let Some(window) = self.window() {
      let _ = window.eval(script.into());
    }
  }

  /// A window event with its detail for this hub's page.
  pub fn event(&self, name: &str, detail: impl Into<serde_json::Value>) {
    self.eval(format!("window.dispatchEvent(new CustomEvent({}, {{ detail: {} }}))", serde_json::Value::from(name), detail.into()));
  }

  /// Whether this hub's page is on screen (a phone's one window is, while the app is in front: iOS calls it visible behind too).
  pub fn on_screen(&self) -> bool {
    !crate::away::is_gone() && self.is_front() && self.window().is_some() && self.frame().is_some_and(|w| {
      #[cfg(desktop)]
      let minimized = w.is_minimized().unwrap_or(false);
      #[cfg(not(desktop))]
      let minimized = false;
      w.is_visible().unwrap_or(true) && !minimized
    })
  }

  /// After a network change (iOS path monitor, the page's online and return-to-front signals), a launch request
  /// that did not answer in time, or a press of Retry: a line to the hub that still answers, or still brings something, stays as it is. Any other
  /// is dropped, with every kept connection, and the event stream starts again at once; a request already on its way
  /// finishes on the old ones. True: nothing comes over the line, so what stands on it is better asked anew. That goes over new
  /// connections, which this makes only while the events are not lost: line.rs takes them then. The hub, and what waits at it, stays.
  /// `him`: he came back, pressed Retry or changed the network, and the tries for the stream are quick again for a while.
  pub async fn refresh(&self, him: bool) -> Result<bool, String> {
    if him {
      self.events.wanted().await;
    }
    // Over Tailscale most connections outlive a change of Wi-Fi and mobile data. On a phone that moves, each change
    // used to end them all, and what was loading began again (seven streams in 34 s on an iPhone).
    let (look, limit) = (std::time::Instant::now(), std::time::Duration::from_secs(3));
    // Without the stream there is nothing to ask and nothing to wait for. What the line brought last says whether it is dead.
    if !self.events.connected().await {
      let Some(hub) = self.hub() else { return Ok(false) };
      let brings = hub.line.in_use() && hub.line.heard.silent() < limit;
      // While the stream is lost a silent connection is not asked again anyway (line.rs), and the tries for it go on.
      let renews = !brings && (him || !hub.line.heard.lost());
      if renews {
        self.renew().await?;
      }
      // Not where the renewal has just begun a try of its own.
      if him && self.hub().is_some_and(|now| Arc::ptr_eq(&now, &hub)) {
        self.events.hurry().await;
      }
      return Ok(!brings);
    }
    if self.events.answers(limit).await {
      return Ok(false);
    }
    // Behind a long answer on a weak line the hub's word needs longer than that. A line that brings something is not dead.
    if let Some(hub) = self.hub().filter(|hub| hub.line.in_use()) {
      tokio::time::sleep(limit.saturating_sub(look.elapsed())).await;
      if hub.line.heard.since(look) {
        self.events.hurry().await;
        return Ok(false);
      }
    }
    self.renew().await
  }

  /// The device was unlocked or woken, or he came to the app: a hub whose key could not be read is signed in to at once, and
  /// its page asks again. Where he sees the page, the system may ask him for the key.
  pub fn key_may_be_there(app: &AppHandle) {
    for home in shell(app).all() {
      tauri::async_runtime::spawn(async move {
        // Again a little later: the system says that it is open as its key store begins to be.
        for wait in [0, 2, 8] {
          tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
          let Some(hub) = home.signed_in().filter(|hub| hub.key_missing()) else { return };
          if hub.signing_key(if home.before_him() { Why::Here } else { Why::Open }).await.is_ok() {
            home.events.hurry().await;
            return home.eval("window.dispatchEvent(new Event('vocorum:hub-fresh'))");
          }
        }
      });
    }
  }

  /// Whether he is at this hub's page: it is in front, on a screen that is not locked.
  fn before_him(&self) -> bool {
    #[cfg(desktop)]
    if !crate::screen::open(&self.app) || !self.frame().is_some_and(|w| w.is_focused().unwrap_or(false)) {
      return false;
    }
    self.on_screen()
  }

  /// `renew`, for the event stream on `old` itself, which that ends. `dead`: nothing came over the line any more, so what is
  /// still on its way there ends too and can be asked again. Never on the connections in use now: nothing would end that.
  pub fn renew_soon(self, old: Arc<Hub>, dead: bool) {
    tauri::async_runtime::spawn(async move {
      match self.renew().await {
        Ok(true) if dead && !self.hub().is_some_and(|now| Arc::ptr_eq(&now, &old)) => old.over(),
        Ok(_) => {}
        Err(error) => eprintln!("[vocorum] connections not renewed: {error}"),
      }
    });
  }

  /// The same without asking: whoever calls knows that the line is dead.
  pub async fn renew(&self) -> Result<bool, String> {
    {
      let mut last = self.refreshed.lock().map_err(|e| e.to_string())?;
      if last.is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(2)) {
        return Ok(true);
      }
      *last = Some(std::time::Instant::now());
    }
    let Some(old) = self.hub() else { return Ok(false) };
    if old.config.signed_out {
      return Ok(false);
    }
    let hub = old.fresh()?;
    // It went to another computer, or was signed out, meanwhile: that stands.
    if self.replace(&old, hub.clone(), || Ok(()))? {
      old.pass();
      self.events.go_on(self.clone(), hub).await;
    }
    Ok(true)
  }

  pub async fn install(&self, config: HubConfig) -> Result<(), String> {
    let hub = Hub::new(config, &self.dir)?;
    *self.hub.write().map_err(|e| e.to_string())? = Some(hub.clone());
    self.other_cert.store(false, std::sync::atomic::Ordering::Relaxed);
    if hub.config.signed_out {
      self.events.stop(self).await;
    } else {
      self.events.start(self.clone(), hub).await;
    }
    Ok(())
  }

  /// Goes to the hub on another computer (elsewhere.rs). `known` last: without it the app is there and learns it again.
  pub fn move_to<'a>(&'a self, from: &'a Arc<Hub>, config: HubConfig, known: elsewhere::Known) -> futures_util::future::BoxFuture<'a, ()> {
    // Boxed: the event stream that asks for this is started again by it.
    Box::pin(async move {
      let Ok(hub) = Hub::new(config, &self.dir) else { return };
      // Signed out or removed since it was asked: then it goes nowhere.
      match self.replace(from, hub.clone(), || hub.config.save(&self.dir)) {
        Ok(true) => {
          known.save(&self.dir);
          self.events.start(self.clone(), hub).await;
        }
        Ok(false) => {}
        // It could not be written down: asked again as before.
        Err(_) => self.events.start(self.clone(), from.clone()).await,
      }
    })
  }

  pub async fn set_signed_out(&self, signed_out: bool) {
    let Some(hub) = self.hub() else { return };
    let config = HubConfig { signed_out, ..hub.config.clone() };
    let _ = config.save(&self.dir);
    let _ = self.install(config).await;
  }

  /// This device leaves this hub (Log Out, Forget this hub): the hub revokes it, the keys and the saved
  /// hub go, and the app is unpaired; the first screen pairs it again with a code. A device that has
  /// logged out has nothing left that could sign it back in.
  pub async fn leave(&self) -> Result<(), String> {
    #[cfg(feature = "dock")]
    if self.is_own() {
      crate::dock::shut(&self.app);
    }
    if let Some(hub) = self.hub() {
      self.let_go(&hub).await;
    }
    // First: an app on its way to its hub's other computer (move_to) then writes nothing down again.
    *self.hub.write().map_err(|e| e.to_string())? = None;
    HubConfig::remove(&self.dir);
    self.events.stop(self).await;
    self.hang_up().await;
    // Also when the hub could not be told: Apple brings nothing more from it.
    #[cfg(target_os = "ios")]
    if self.is_own() {
      crate::photos::alert_address(&self.app, false).await;
    }
    crate::hubs::left(self);
    Ok(())
  }

  /// The one way the app lets go of a pairing (paired again, Log Out, Forget this hub): the hub revokes
  /// the old device first, while its key still exists, then the keys go. Log Out once kept the key for
  /// a one-click sign-in, and pairing again then left the old device listed and active beside the new.
  pub async fn let_go(&self, hub: &Hub) {
    crate::mic::left_hub(self).await;
    if let Err(error) = hub.retire().await {
      eprintln!("[vocorum] the hub kept the old device {}: {}", hub.config.device_id, error.message());
    }
    drop_keys(&self.dir, &hub.config);
    self.kept.leave(&hub.config.pairing());
    #[cfg(desktop)]
    {
      self.pictures.leave(&hub.config.pairing());
      self.stands.forget();
    }
    crate::waits::heard(self, crate::waits::Said::Left);
    self.empty();
  }

  /// What the hub's files left in this app goes.
  pub fn empty(&self) {
    #[cfg(desktop)]
    {
      crate::films::forget(self);
      self.pictures.empty();
    }
    crate::away::empty(self);
    self.bundles.forget_begun();
    self.taken_back.empty();
    #[cfg(target_os = "ios")]
    crate::photos::ready(self, Vec::new(), Default::default());
    self.pieces.forget();
    self.kept.empty();
  }
}

impl State {
  /// `new` in place of `old`, with what `keep` writes; false, and nothing is done, if another one is there by now.
  fn replace(&self, old: &Arc<Hub>, new: Arc<Hub>, keep: impl FnOnce() -> Result<(), String>) -> Result<bool, String> {
    let mut hub = self.hub.write().map_err(|e| e.to_string())?;
    if !hub.as_ref().is_some_and(|now| Arc::ptr_eq(now, old)) {
      return Ok(false);
    }
    keep()?;
    *hub = Some(new);
    self.pieces.renewed();
    Ok(true)
  }

  pub fn hub(&self) -> Option<Arc<Hub>> {
    self.hub.read().ok().and_then(|h| h.clone())
  }

  /// The hub, when this device is signed in to it.
  pub fn signed_in(&self) -> Option<Arc<Hub>> {
    self.hub().filter(|h| !h.config.signed_out)
  }

  pub fn workspace_port(&self) -> Option<u16> {
    self.workspace.lock().ok().and_then(|p| *p)
  }
}

/// The device key and the approval key of a pairing.
pub fn drop_keys(dir: &std::path::Path, config: &HubConfig) {
  secrets::delete(dir, config.key_entry());
  if let Some(tag) = &config.approval_tag {
    crate::approval::delete(tag);
  }
}

#[cfg(test)]
mod tests {
  use super::at_hub;

  #[test]
  fn the_systems_question_names_the_hub_when_there_is_more_than_one() {
    assert_eq!(at_hub("show the secret api-key", None), "show the secret api-key");
    assert_eq!(at_hub("show the secret api-key", Some("Bob")), "show the secret api-key at Bob");
  }

  #[test]
  fn there_is_one_way_to_the_approval_key() {
    fn signs(dir: &std::path::Path) -> Vec<String> {
      std::fs::read_dir(dir).unwrap().flat_map(|e| {
        let path = e.unwrap().path();
        if path.is_dir() {
          return signs(&path);
        }
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        vec![name; std::fs::read_to_string(&path).unwrap().matches(concat!("approval::", "sign(")).count()]
      }).collect()
    }
    assert_eq!(signs(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")), ["homes.rs"]);
  }

  /// Asking the app for a state nobody has given it ends the app, and it compiles all the same. 0.2.100 ended at each start
  /// on Windows that way: one place still asked for `State`, which is one hub's and in no app any more.
  #[test]
  fn nobody_asks_the_app_for_what_it_was_never_given() {
    const GIVEN: [&str; 8] = ["Shell", "Lock", "Docks", "Badge", "UpdateMenu", "Photos", "Screen", "DeepLink"];
    fn asked(dir: &std::path::Path) -> Vec<(String, String)> {
      std::fs::read_dir(dir).unwrap().flat_map(|e| {
        let path = e.unwrap().path();
        if path.is_dir() {
          return asked(&path);
        }
        let (name, text) = (path.display().to_string(), std::fs::read_to_string(&path).unwrap_or_default());
        let types = text.split(concat!("state", "::<")).skip(1).map(|rest| {
          let whole = rest.split(['>', '<']).next().unwrap_or_default();
          whole.rsplit("::").next().unwrap_or_default().to_string()
        });
        types.map(|t| (name.clone(), t)).collect()
      }).collect()
    }
    let asked = asked(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"));
    assert!(asked.len() > 3);
    let wrong: Vec<_> = asked.iter().filter(|(_, t)| !GIVEN.contains(&t.as_str())).collect();
    assert!(wrong.is_empty(), "{wrong:?}");
  }
}
