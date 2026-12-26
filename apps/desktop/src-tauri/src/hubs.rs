//! More than one hub in the app (R158): the list of them, which one shows, and what a page may ask about it
//! (two-hubs-seam.md). Built with the feature "two-hubs"; without it there is his own hub and nothing here answers.
//!
//! His own hub is the page the app opens with, and nothing here waits for another hub or touches his. Another hub's page
//! is loaded when he opens it, and let go some time after he left it (`REST`), unless something in it would be lost.
//! Its alerts come all the same: the line to a hub is the app's, not the page's.

use std::sync::atomic::Ordering;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::homes::{shell, Home, Shell};
use crate::hub::{self, HubConfig};
use crate::stage;

const FILE: &str = "hubs.json";
/// A page he left is kept this long.
const REST: Duration = Duration::from_secs(10 * 60);

/// Whether this app may hold a second hub. Before macOS 14 and iOS 17 every page of an app shares one store, whatever it
/// asks for: two people's data would lie together.
pub fn can() -> bool {
  #[cfg(any(target_os = "macos", target_os = "ios"))]
  {
    use objc2_foundation::{NSOperatingSystemVersion, NSProcessInfo};
    let least = if cfg!(target_os = "ios") { 17 } else { 14 };
    cfg!(feature = "two-hubs") && NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(NSOperatingSystemVersion { majorVersion: least, minorVersion: 0, patchVersion: 0 })
  }
  #[cfg(not(any(target_os = "macos", target_os = "ios")))]
  {
    cfg!(feature = "two-hubs")
  }
}

/// The list as it is on the disk. Beside his own hub's record, which stays as it was, so an older app finds it.
#[derive(Default, Serialize, Deserialize)]
pub struct Listed {
  #[serde(default)]
  own_name: Option<String>,
  #[serde(default)]
  more: Vec<One>,
}

#[derive(Clone, Serialize, Deserialize)]
struct One {
  id: String,
  #[serde(default)]
  name: Option<String>,
  /// He left it: what is still here of it goes at the next start.
  #[serde(default)]
  left: bool,
}

/// What keeps a page that does not show.
#[derive(Clone, Copy, PartialEq, PartialOrd, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stays {
  /// Something unsent stands in it: it may rest, but it is not let go.
  Kept,
  /// A call, a recording or an upload: it goes on as if seen.
  Runs,
}

fn good_id(id: &str) -> bool {
  id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A name as he types it: one line, 1 to 32 characters.
fn clean(name: &str) -> Option<String> {
  let name: String = name.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
  let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
  let name = name.chars().take(32).collect::<String>().trim_end().to_string();
  (!name.is_empty()).then_some(name)
}

fn read(shell: &Shell) -> Listed {
  std::fs::read(shell.dir.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write(shell: &Shell, listed: &Listed) -> Result<(), String> {
  crate::secrets::write_private(&shell.dir.join(FILE), &serde_json::to_vec_pretty(listed).map_err(|e| e.to_string())?)
}

fn folder(shell: &Shell, id: &str) -> std::path::PathBuf {
  shell.dir.join("hubs").join(id)
}

fn save(app: &AppHandle) -> Result<(), String> {
  let shell = shell(app);
  let before = read(&shell);
  let mut listed = Listed::default();
  for home in shell.all() {
    if home.is_own() {
      listed.own_name = home.name();
    } else {
      listed.more.push(One { id: home.id().into(), name: home.name(), left: false });
    }
  }
  // Those that go, and one whose record could not be read at this start: what is there of it stays.
  let here: Vec<String> = listed.more.iter().map(|one| one.id.clone()).collect();
  listed.more.extend(before.more.into_iter().filter(|one| !here.contains(&one.id)));
  write(&shell, &listed)
}

/// What becomes of a hub of the list at the start.
enum Fate {
  Stays(Box<HubConfig>),
  /// He left it, or it was never paired.
  Goes,
  /// Its record is there and cannot be read: as with his own hub's, nothing of it is deleted.
  Unread,
}

fn fate(one: &One, dir: &std::path::Path) -> Fate {
  match HubConfig::load(dir) {
    _ if one.left => Fate::Goes,
    Some(config) => Fate::Stays(Box::new(config)),
    None if HubConfig::written(dir) => Fate::Unread,
    None => Fate::Goes,
  }
}

/// At the start: the hubs he added. One he left, or never paired, goes now, when none of its page runs any more.
pub fn start(app: &AppHandle) {
  let shell = shell(app);
  if !can() {
    return;
  }
  let listed = read(&shell);
  shell.own().set_name(listed.own_name.clone());
  let (mut stay, mut go) = (Vec::new(), Vec::new());
  for one in listed.more.into_iter().filter(|one| good_id(&one.id)) {
    let dir = folder(&shell, &one.id);
    match fate(&one, &dir) {
      Fate::Stays(config) => stay.push((one, dir, *config)),
      Fate::Goes => go.push(One { left: true, ..one }),
      Fate::Unread => eprintln!("[vocorum] a further hub's record cannot be read; it stays on the disk"),
    }
  }
  for (at, (one, dir, config)) in stay.into_iter().enumerate() {
    let first = at == 0;
    let home = Home::new(app, &format!("hub-{}", one.id), dir);
    home.set_name(one.name);
    shell.add(home.clone());
    // Never before his own: nothing here is waited for.
    tauri::async_runtime::spawn(async move {
      home.events.set_away(true).await;
      if let Err(error) = home.install(config).await {
        eprintln!("[vocorum] a further hub could not be loaded: {error}");
      }
      // Of his own hub nothing is left: the app opens with the first of the others.
      let shell = crate::homes::shell(&home.app);
      if first && HubConfig::load(&shell.dir).is_none() && shell.front().is_own() && shell.own().window().is_some() {
        let _ = show(&home);
      }
      crate::bundles::start(home);
    });
  }
  if !go.is_empty() {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { clear(&app, go).await });
  }
}

/// What is left of a hub he left: its keys were deleted when he did (`Home::let_go`), here go its folder and its page's
/// store. What cannot be deleted now is asked for again at the next start.
async fn clear(app: &AppHandle, gone: Vec<One>) {
  let shell = shell(app);
  let mut left = Vec::new();
  let asked: Vec<String> = gone.iter().map(|one| one.id.clone()).collect();
  for one in gone {
    let dir = folder(&shell, &one.id);
    // Ended in the middle of leaving it: the keys are still there.
    if let Some(config) = HubConfig::load(&dir) {
      crate::homes::drop_keys(&dir, &config);
    }
    let mut done = !dir.exists() || std::fs::remove_dir_all(&dir).is_ok();
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    if let Some(id) = store(&one.id) {
      if let Err(error) = app.remove_data_store(id).await {
        eprintln!("[vocorum] a left hub's web store is still there: {error}");
        done = false;
      }
    }
    for kept in crate::homes::CACHES.iter().filter_map(|what| crate::homes::cache_folder(app, what, &format!("hub-{}", one.id))) {
      done &= !kept.exists() || std::fs::remove_dir_all(kept).is_ok();
    }
    if !done {
      left.push(one);
    }
  }
  let mut listed = read(&shell);
  // By name: one he left meanwhile is not cleared yet.
  listed.more.retain(|one| !asked.contains(&one.id));
  listed.more.extend(left);
  if let Err(error) = write(&shell, &listed) {
    eprintln!("[vocorum] the list of hubs was not written: {error}");
  }
}

/// The web store of a further hub's page, by the id the app made for the hub. Only Apple's web views ask for one; the
/// others keep theirs in the hub's folder.
#[cfg(any(target_os = "macos", target_os = "ios", test))]
pub fn store(id: &str) -> Option<[u8; 16]> {
  let mut out = [0u8; 16];
  if !good_id(id) {
    return None;
  }
  for (at, byte) in out.iter_mut().enumerate() {
    *byte = u8::from_str_radix(&id[at * 2..at * 2 + 2], 16).ok()?;
  }
  Some(out)
}

/// The list or something in it changed: every page asks again.
pub fn changed(app: &AppHandle) {
  if can() {
    for home in shell(app).all() {
      home.eval("window.dispatchEvent(new Event('vocorum-hubs'))");
    }
  }
}

/// Shows `home`'s page: loads it if it has none, and lets the others rest or run behind it.
pub fn show(home: &Home) -> Result<(), String> {
  let app = &home.app;
  let shell = shell(app);
  let Some(main) = shell.own().window() else {
    // The app is in its tray: it opens on this one.
    shell.set_front(home);
    crate::show_main(app);
    return Ok(());
  };
  let made = home.window().is_none();
  if made {
    crate::build_page(home).map_err(|e| e.to_string())?;
  }
  shell.set_front(home);
  home.bundles.shown();
  // Its process may have ended for good while it was out of sight.
  crate::page::again(home);
  for other in shell.all().into_iter().filter(|h| h.label != home.label) {
    let resting = other.clone();
    tauri::async_runtime::spawn(async move { resting.events.set_away(true).await });
    rest(&other);
  }
  // WebKitGTK's process for a page ends (a null pointer) when its view is moved before the page is there: until then
  // the page he comes from stays, and `loaded` goes on.
  if !(made && cfg!(target_os = "linux")) {
    arrange(home);
  }
  let _ = main.set_title(&home.title());
  let seen = home.clone();
  tauri::async_runtime::spawn(async move {
    looks(&seen).await;
    // A line that is waiting out a retry is tried now, as when the app itself comes to the front.
    if seen.signed_in().is_some() && !seen.events.connected().await {
      let _ = seen.refresh(true).await;
    }
  });
  changed(app);
  Ok(())
}

/// Puts `home`'s page in front in the app's window, with those that run behind it, and takes the others out.
fn arrange(home: &Home) {
  let (Some(main), Some(front)) = (shell(&home.app).own().window(), home.window()) else { return };
  let (mut under, mut out) = (Vec::new(), Vec::new());
  for other in shell(&home.app).all().into_iter().filter(|h| h.label != home.label) {
    if let Some(window) = other.window() {
      if other.stays() == Some(Stays::Runs) { under.push(window) } else { out.push(window) }
    }
  }
  stage::arrange(&home.app, main, front, under, out);
  #[cfg(any(target_os = "macos", windows))]
  crate::lock::arranged(&home.app);
}

/// The hub of the page in front hears whether he sees it: not below the lock's cover. The cover can come or go while that
/// is told, and what was told last must be how it is.
pub async fn looks(front: &Home) {
  loop {
    let below = covered(&front.app);
    front.events.set_away(below).await;
    if covered(&front.app) == below {
      return;
    }
  }
}

/// The lock's cover stands in the place of the app's window.
fn covered(_app: &AppHandle) -> bool {
  #[cfg(any(target_os = "macos", windows))]
  return crate::lock::covers(_app);
  #[cfg(target_os = "ios")]
  return vocorum_photos::lock::covered();
  #[cfg(not(any(target_os = "macos", target_os = "ios", windows)))]
  false
}

/// A further page has loaded (`show`).
#[cfg(target_os = "linux")]
pub fn loaded(home: &Home) {
  if home.is_front() {
    arrange(home);
  }
}

/// What keeps a page changed (`hub_stays`, a call ended): one that does not show is put where it belongs now.
pub fn settle(home: &Home) {
  let shell = shell(&home.app);
  let front = shell.front();
  if front.label != home.label {
    let _ = show(&front);
  }
}

/// A page that does not show is let go after `REST`, unless it is his own hub's or something would be lost with it.
fn rest(home: &Home) {
  if home.is_own() || home.window().is_none() {
    return;
  }
  let since = home.left_now();
  let home = home.clone();
  tauri::async_runtime::spawn(async move {
    loop {
      tokio::time::sleep(REST).await;
      if home.left_at() != Some(since) {
        return;
      }
      if let_page_go(&home) {
        return;
      }
    }
  });
}

fn let_page_go(home: &Home) -> bool {
  if home.is_own() || home.stays().is_some() || shell(&home.app).front().label == home.label {
    return false;
  }
  let Some(window) = home.window() else { return true };
  home.place.unloaded();
  stage::forget(&window);
  let home = home.clone();
  tauri::async_runtime::spawn(async move {
    home.hang_up().await;
    home.events.unsubscribe().await
  });
  true
}

/// The system is short of memory: every page that only rests goes now.
#[cfg_attr(not(any(target_os = "ios", debug_assertions)), allow(dead_code))]
pub fn give_back(app: &AppHandle) {
  for home in shell(app).all() {
    let_page_go(&home);
  }
}

/// The app's window closes to the tray: the further pages go with it, each out of that window first.
#[cfg(desktop)]
pub fn close_pages(app: &AppHandle) {
  let shell = shell(app);
  for home in shell.all().into_iter().filter(|h| !h.is_own()) {
    if let Some(window) = home.window() {
      stage::forget(&window);
    }
  }
  // Only when there was another page in it: with one hub nothing of this file is called.
  if let Some(main) = shell.own().window().filter(|_| shell.all().len() > 1) {
    stage::closes(app, main);
  }
  shell.set_front(&shell.own());
}

/// The hub this link leads to, if the app has it.
fn having(app: &AppHandle, fingerprint: &str) -> Option<Home> {
  shell(app).all().into_iter().find(|h| h.hub().is_some_and(|hub| hub.config.ca_sha256.eq_ignore_ascii_case(fingerprint)))
}

/// The hub a link names by the first 16 characters of its fingerprint.
pub fn by_short(app: &AppHandle, short: &str) -> Option<Home> {
  shell(app).all().into_iter().find(|h| h.hub().is_some_and(|hub| hub.config.ca_sha256.to_ascii_lowercase().starts_with(short)))
}

/// Whether `home` may be paired with the hub of this certificate. One that another page has already would sign this device
/// in twice. And a page that had a hub takes only that one back, else a wrong code would drop it: a new certificate only
/// when the app itself met one there.
pub fn may_pair(home: &Home, fingerprint: &str) -> Result<(), String> {
  if can() && home.hub().is_some_and(|hub| !hub.config.ca_sha256.eq_ignore_ascii_case(fingerprint)) && !home.other_cert.load(Ordering::Relaxed) {
    return Err(format!("OTHER_HUB: {}", home.called()));
  }
  match having(&home.app, fingerprint).filter(|h| h.label != home.label) {
    Some(there) => Err(format!("ALREADY: {}", there.called())),
    None => Ok(()),
  }
}

fn free(app: &AppHandle, but: Option<&Home>, name: &str) -> Result<(), String> {
  let taken = shell(app).all().iter().any(|h| but.is_none_or(|b| b.label != h.label) && h.hub().is_some() && h.called().eq_ignore_ascii_case(name));
  if taken { Err("NAME_TAKEN".into()) } else { Ok(()) }
}

/// A hub was left (Log Out, Forget). Another hub's place goes with it; with his own left, the next one shows. He may
/// have gone on to another page meanwhile, or closed the window: then he stays where he is.
pub fn left(home: &Home) {
  if !can() {
    return;
  }
  let shell = shell(&home.app);
  if home.is_own() {
    match shell.all().into_iter().find(|h| h.hub().is_some()) {
      Some(next) if home.is_front() => instead(&next),
      _ => changed(&home.app),
    }
    return;
  }
  remove(home);
}

/// `next` in the place of a page that goes; in the tray it only is the one the window opens on.
fn instead(next: &Home) {
  let shell = shell(&next.app);
  if shell.own().window().is_some() {
    let _ = show(next);
  } else {
    shell.set_front(next);
    changed(&next.app);
  }
}

fn remove(home: &Home) {
  let (app, shell) = (&home.app, shell(&home.app));
  let shown = home.is_front();
  shell.drop_home(home);
  let mut listed = read(&shell);
  for one in listed.more.iter_mut().filter(|one| one.id == home.id()) {
    one.left = true;
  }
  if let Err(error) = write(&shell, &listed) {
    eprintln!("[vocorum] the list of hubs was not written: {error}");
  }
  if shown {
    instead(&shell.all().into_iter().find(|h| h.hub().is_some()).unwrap_or_else(|| shell.own()));
  }
  if let Some(window) = home.window() {
    stage::forget(&window);
  }
  changed(app);
}

/// More than one hub is there.
pub fn several(app: &AppHandle) -> bool {
  shell(app).all().iter().filter(|h| h.hub().is_some()).count() > 1
}

/// An alert came with no page to count it: until its page says the number again (waits.rs), one more waits there. A page out
/// of a computer's window goes on counting, one out of a phone's may stand still.
pub fn alerted(home: &Home) {
  if home.window().is_none() || (cfg!(mobile) && !home.is_front()) {
    home.unread.fetch_add(1, Ordering::Relaxed);
    changed(&home.app);
  }
}

/// One call at a time, over all hubs: with another running it fails, or ends that one first.
pub async fn one_call(home: &Home, leave_other: bool) -> Result<(), String> {
  for other in shell(&home.app).all().into_iter().filter(|h| h.label != home.label && h.voice.busy()) {
    if !leave_other {
      return Err(format!("OTHER_CALL: {}", other.called()));
    }
    other.voice.give_way("You joined a call at another hub.").await;
  }
  Ok(())
}

/// A call began or ended.
pub fn call_changed(home: &Home) {
  if can() {
    settle(home);
    changed(&home.app);
  }
}

/// Its own place, for the page that asks (/app/info).
pub fn info(home: &Home) -> Option<Value> {
  can().then(|| json!({ "id": home.id(), "name": home.called(), "named": home.name().is_some(), "others": shell(&home.app).all().iter().filter(|h| h.label != home.label && h.hub().is_some()).count(), "new": home.hub().is_none() }))
}

fn on() -> Result<(), String> {
  if can() { Ok(()) } else { Err("NOT_HERE: this app holds one hub.".into()) }
}

// --- What a page asks

#[tauri::command]
pub async fn hubs(home: Home) -> Result<Vec<Value>, String> {
  on()?;
  let shell = shell(&home.app);
  let front = shell.front().label.clone();
  let mut out = Vec::new();
  for h in shell.all().into_iter().filter(|h| h.hub().is_some() || h.label == home.label) {
    out.push(json!({ "id": h.id(), "name": h.called(), "own": h.is_own(), "here": h.label == home.label, "front": h.label == front, "unread": h.unread.load(Ordering::Relaxed), "call": h.voice.busy() }));
  }
  Ok(out)
}

#[tauri::command]
pub async fn hub_show(home: Home, id: String) -> Result<(), String> {
  on()?;
  // A page that does not show cannot put itself or another in front.
  if !home.is_front() {
    return Err("NOT_IN_FRONT".into());
  }
  let there = shell(&home.app).all().into_iter().find(|h| h.id() == id).ok_or("GONE")?;
  show(&there)
}

#[tauri::command]
pub async fn hub_add(home: Home, link: Option<String>, name: Option<String>) -> Result<(), String> {
  on()?;
  if !home.is_front() {
    return Err("NOT_IN_FRONT".into());
  }
  let app = &home.app;
  let parsed = link.as_deref().map(hub::parse_link).transpose()?;
  if let Some(there) = parsed.as_ref().and_then(|l| having(app, &l.fingerprint)) {
    return Err(format!("ALREADY: {}", there.called()));
  }
  let name = name.as_deref().and_then(clean);
  if let Some(name) = &name {
    free(app, None, name)?;
  }
  let shell = shell(app);
  // One that was begun and not paired is taken up again.
  let new = match shell.all().into_iter().find(|h| !h.is_own() && h.hub().is_none()) {
    Some(begun) => begun,
    None => {
      let mut id = [0u8; 16];
      getrandom::fill(&mut id).map_err(|e| e.to_string())?;
      let id: String = id.iter().map(|b| format!("{b:02x}")).collect();
      let dir = folder(&shell, &id);
      std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
      let new = Home::new(app, &format!("hub-{id}"), dir);
      shell.add(new.clone());
      crate::bundles::start(new.clone());
      new
    }
  };
  new.set_name(name);
  if let Ok(mut pending) = new.pending_link.lock() {
    *pending = link;
  }
  save(app)?;
  if new.window().is_some() {
    new.eval("window.dispatchEvent(new Event('vocorum-pair-link'))");
  }
  show(&new)
}

#[tauri::command]
pub async fn hub_add_cancel(home: Home) -> Result<(), String> {
  on()?;
  if home.is_own() || home.hub().is_some() {
    return Err("PAIRED".into());
  }
  remove(&home);
  Ok(())
}

/// The hub a pairing link leads to, among those the app has: by its certificate, else by its address with another one.
#[tauri::command]
pub async fn hub_known(home: Home, link: String) -> Result<Option<Value>, String> {
  on()?;
  let link = hub::parse_link(&link)?;
  let word = |h: &Home, changed: bool| json!({ "id": h.id(), "name": h.called(), "changed": changed });
  if let Some(there) = having(&home.app, &link.fingerprint) {
    return Ok(Some(word(&there, false)));
  }
  let same = |c: &HubConfig| c.port == link.port && (c.name.eq_ignore_ascii_case(&link.name) || c.address == link.address);
  Ok(shell(&home.app).all().iter().find(|h| h.hub().is_some_and(|hub| same(&hub.config))).map(|h| word(h, true)))
}

#[tauri::command]
pub async fn hub_name(home: Home, name: String) -> Result<(), String> {
  on()?;
  let name = clean(&name).ok_or("EMPTY")?;
  free(&home.app, Some(&home), &name)?;
  home.set_name(Some(name));
  save(&home.app)?;
  changed(&home.app);
  Ok(())
}

#[tauri::command]
pub async fn hub_stays(home: Home, r#as: Option<Stays>) -> Result<(), String> {
  on()?;
  if home.says_stays(r#as) {
    settle(&home);
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn an_id_is_the_app_s_own_and_makes_a_store() {
    let id = "00112233445566778899aabbccddeeff";
    assert_eq!(store(id).unwrap()[..3], [0, 0x11, 0x22]);
    for bad in ["", "../../x", "00112233445566778899aabbccddeef", "g0112233445566778899aabbccddeeff"] {
      assert_eq!(store(bad), None, "{bad}");
    }
  }

  #[test]
  fn a_name_is_one_short_line() {
    assert_eq!(clean("  Ann\n and   Bob \u{7}").as_deref(), Some("Ann and Bob"));
    assert_eq!(clean(" \n ").as_deref(), None);
    assert_eq!(clean(&"x".repeat(50)).unwrap().len(), 32);
  }

  #[test]
  fn a_list_from_a_newer_or_damaged_app_is_read_as_far_as_it_goes() {
    let listed: Listed = serde_json::from_str(r#"{"more":[{"id":"a","colour":3}],"later":1}"#).unwrap();
    assert!(listed.own_name.is_none() && !listed.more[0].left);
  }

  // The release build's own tests run this: no link, page or file on the disk can switch a second hub on.
  #[cfg(not(feature = "two-hubs"))]
  #[test]
  fn without_the_feature_there_is_one_hub_whoever_asks() {
    assert!(!can() && on().is_err());
    let (code, _) = include_str!("hubs.rs").split_once("\nmod tests {").unwrap();
    // The two places that add one: the list at the start, and the command.
    assert_eq!(code.matches("shell.add(").count(), 2);
    assert!(code.split_once("shell.add(").unwrap().0.contains("  if !can() {\n    return"));
    for command in code.split("#[tauri::command]").skip(1) {
      let (_, body) = command.split_once("{\n").unwrap();
      assert!(body.starts_with("  on()?;\n"), "{}", command.lines().nth(1).unwrap_or_default());
    }
    for other in [include_str!("lib.rs"), include_str!("homes.rs"), include_str!("e2e.rs"), include_str!("place.rs")] {
      assert!(!other.contains("shell.add(") && !other.contains(").add("));
    }
    let manifest = include_str!("../Cargo.toml");
    assert!(!manifest.contains("\ndefault = "), "a default feature could bring it in");
  }

  #[test]
  fn only_a_hub_he_left_or_never_paired_is_cleared() {
    let dir = std::env::temp_dir().join(format!("vocorum-hubs-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let one = |left| One { id: "00112233445566778899aabbccddeeff".into(), name: None, left };
    assert!(matches!(fate(&one(false), &dir), Fate::Goes), "never paired");
    std::fs::write(dir.join("hub.json"), "{\"name\":").unwrap();
    assert!(matches!(fate(&one(false), &dir), Fate::Unread), "a damaged record deletes nothing");
    assert!(matches!(fate(&one(true), &dir), Fate::Goes), "he left it");
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn a_run_is_more_than_a_draft() {
    assert!(Some(Stays::Runs) > Some(Stays::Kept) && Some(Stays::Kept) > None);
  }
}
