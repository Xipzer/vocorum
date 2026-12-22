// The docked chats at work: takes what the hub holds for this device, sends what waits here, and brings a change of
// a group to its end. One thing at a time, in the hub's order. What must outlast the app is in the store before it is
// sent; what the hub was told twice it answers the same way twice.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use base64::{engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE_NO_PAD}, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use vocorum_dock::group::{copied, delete_history, entry_label, frame, is_own, undock, unframe, Confirmation, Contest, DockGroup, Event, Identity, JoinAs, Kind, Taken, Told, Trust};
use vocorum_dock::sas::DeviceInfo;

use super::codes;
use super::press::{digits_shown, press, said, Digits, Line, No};
use super::shelf::{Shelf, Shelves};
use super::verify::Run;

const FAILS: u64 = 3;
const AHEAD_KEPT: usize = 500;
const ASK_TIMES: u32 = 3;
const ASK_APART: u64 = if cfg!(test) { 1 } else { 600 };
const LINES_KEPT: usize = 500;
const LABEL: usize = 80;
/// What a row of the list shows of the last message.
const GLIMPSE: usize = 200;
/// What the crate takes as one message, as it is written in there, with room for its own fields.
const LONGEST: usize = 30 * 1024;
pub(super) const DAY: i64 = 24 * 3600 * 1000;
/// Before the reason of mail that may be taken a little later.
const LATER: &str = "later: ";

pub struct Desk<L: Line> {
  pub shelves: Arc<Shelves>,
  pub line: Arc<L>,
  pub name: String,
  /// Told that something the page shows is new.
  pub news: Arc<dyn Fn(Value) + Send + Sync>,
  pub(super) one: tokio::sync::Mutex<()>,
  /// Something is going on that no news of the hub's will tell of: look again soon.
  pub(super) soon: std::sync::atomic::AtomicBool,
  /// A part of a history went or came: there is more to do at once.
  pub(super) moved: std::sync::atomic::AtomicBool,
  /// He no longer wants to confirm on his other device.
  pub stop: tokio::sync::Notify,
}

/// A line between the messages: the dock was made, a device came or went, it was made anew, it ended.
#[derive(Serialize, Deserialize)]
struct Mark {
  at: i64,
  line: String,
  device: Option<String>,
  /// Its name then: one that is gone has none here any more.
  name: Option<String>,
  mine: bool,
  by: Option<String>,
}

/// Since when a device is in a dock, and which one of its person let it in.
#[derive(Clone, Serialize, Deserialize)]
struct Since {
  at: Option<i64>,
  by: Option<String>,
}

#[derive(Deserialize)]
struct Item {
  seq: u64,
  kind: String,
  repair: u64,
  epoch: i64,
  body: String,
  #[serde(default)]
  confirm: Option<String>,
}

/// A change of a group on its way to the hub that orders them, kept until it is known what became of it.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Change {
  pub envelope: Value,
  #[serde(default)]
  pub welcome: Option<Value>,
}

#[derive(Serialize, Deserialize)]
struct Ahead {
  body: String,
  #[serde(default)]
  change: bool,
  confirm: Option<String>,
}

/// What he wrote while the group could not take it.
#[derive(Serialize, Deserialize)]
struct Unsent {
  id: String,
  text: String,
  at: i64,
}

/// What has to go out after an item was taken.
#[derive(Default)]
pub(super) struct After {
  pub post: Vec<(Value, u64)>,
  kill: bool,
}

pub(super) fn say<E: std::fmt::Display>(e: E) -> String {
  e.to_string()
}

pub(super) fn decode(text: &str) -> Result<Vec<u8>, String> {
  STANDARD_NO_PAD.decode(text.trim_end_matches('=')).map_err(|_| "broken-step: mail".into())
}

pub(super) fn note<T: serde::de::DeserializeOwned>(me: &Identity, key: &str) -> Result<Option<T>, String> {
  Ok(me.note(key).map_err(say)?.and_then(|b| serde_json::from_slice(&b).ok()))
}

pub(super) fn set<T: Serialize>(me: &Identity, key: &str, value: Option<&T>) -> Result<(), String> {
  let bytes = value.map(serde_json::to_vec).transpose().map_err(say)?;
  me.set_note(key, bytes.as_deref()).map_err(say)
}

pub(super) fn now() -> i64 {
  std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

pub fn random() -> String {
  let mut bytes = [0u8; 16];
  getrandom::fill(&mut bytes).expect("system randomness");
  URL_SAFE_NO_PAD.encode(bytes)
}

pub(super) fn envelope(dock: &str, kind: &str, repair: u64, epoch: i64, body: &[u8]) -> Value {
  // The same bytes again are the same mail: the hub keeps one of each nonce.
  let nonce = &URL_SAFE_NO_PAD.encode(Sha256::digest(body))[..22];
  json!({ "v": 1, "dock": dock, "kind": kind, "repair": repair, "epoch": epoch, "to": "group", "nonce": nonce, "alert": false, "body": STANDARD.encode(body) })
}

pub(super) fn here(me: &Identity, dock: &str) -> Result<DockGroup, String> {
  DockGroup::load(me, dock).map_err(say)?.ok_or_else(|| "not-in-dock".into())
}

// This device's own is known before it told it: in a group of one there is nobody to tell.
fn told(me: &Identity, group: &DockGroup) -> BTreeMap<String, Told> {
  let mut told = group.told().clone();
  if let Ok(mine) = me.tells() {
    told.entry(me.id().to_owned()).or_insert(mine);
  }
  told
}

fn names(me: &Identity, group: &DockGroup) -> HashMap<String, String> {
  told(me, group).into_iter().filter_map(|(id, t)| Some((id, t.name?))).collect()
}

/// The kind of this computer, as the friend is told it.
fn kind() -> Kind {
  match std::env::consts::OS {
    "macos" => Kind::Mac,
    "windows" => Kind::Windows,
    "linux" => Kind::Linux,
    _ => Kind::Unknown,
  }
}

impl Shelf {
  pub(super) fn info(&self) -> Result<DeviceInfo, String> {
    let person = self.trust.pins.get(self.me.id()).ok_or("not-in-dock: not set up")?.person.clone();
    Ok(DeviceInfo { id: self.me.id().into(), mls_key: STANDARD_NO_PAD.encode(self.me.signature_key()), hub_key: person })
  }

  /// This device and its person, whom the hub's dock key names.
  fn meet(&mut self, hub_key: &str, name: &str) -> Result<(), String> {
    match self.trust.pins.get(self.me.id()) {
      Some(pin) if pin.person != hub_key => return Err("other-hub-key".into()),
      Some(_) => {}
      None => {
        self.trust.pin(hub_key, self.me.signature_key()).map_err(say)?;
        self.trust.hub_keys.insert(hub_key.into(), hub_key.into());
        self.trust.save(&self.me).map_err(say)?;
      }
    }
    self.me.set_info(name, kind()).or_else(|_| self.me.set_info("Computer", kind())).map_err(say)
  }

  pub(super) fn turn(&self) -> Result<u64, String> {
    self.me.store().turn().map_err(say)
  }

  pub(super) fn sas(&self, dock: &str, said: &Value) -> Result<(Value, u64), String> {
    Ok((envelope(dock, "sas", 0, 0, &frame(said.to_string().as_bytes()).map_err(say)?), self.turn()?))
  }

  pub(super) fn count(&self, dock: &str) -> Result<u64, String> {
    let runs = note::<u64>(&self.me, &format!("runs:{dock}"))?.unwrap_or(0) + 1;
    set(&self.me, &format!("runs:{dock}"), Some(&runs))?;
    Ok(runs)
  }

  pub(super) fn uncount(&self, dock: &str) -> Result<(), String> {
    let runs = note::<u64>(&self.me, &format!("runs:{dock}"))?.unwrap_or(0).saturating_sub(1);
    set(&self.me, &format!("runs:{dock}"), Some(&runs).filter(|n| **n > 0))
  }

  // A run ended badly. The warning stays, also after the link is dead, until he takes it away himself.
  pub(super) fn failed(&mut self, dock: &str, why: &str) -> Result<bool, String> {
    self.runs.remove(dock);
    let runs = note::<u64>(&self.me, &format!("runs:{dock}"))?.unwrap_or(0);
    let dead = runs >= FAILS;
    let mut warnings: serde_json::Map<String, Value> = note(&self.me, "warnings")?.unwrap_or_default();
    warnings.insert(dock.into(), json!({ "why": codes::code(why), "runs": runs, "dead": dead }));
    set(&self.me, "warnings", Some(&warnings))?;
    Ok(dead)
  }

  fn take_sas(&mut self, dock: &str, body: &[u8], after: &mut After) -> Result<(), String> {
    let Some(said) = unframe(body).ok().and_then(|b| serde_json::from_slice::<Value>(b).ok()) else { return Ok(()) };
    // Docked already: a new code is not begun by the other side alone.
    if DockGroup::load(&self.me, dock).map_err(say)?.is_some() {
      if let Some(reply) = self.take_keys(dock, &said)? {
        after.post.push(self.sas(dock, &reply)?);
      }
      return Ok(());
    }
    let result = if said.get("start").is_some() {
      if self.runs.get(dock).is_some_and(|r| r.starts) {
        return Ok(()); // Only the inviting device starts.
      }
      if self.count(dock)? > FAILS {
        after.kill = self.failed(dock, "too-many-codes")?;
        return Ok(());
      }
      Run::answer(dock, self.info()?, false, &said).map(|(run, reply)| {
        self.runs.insert(dock.into(), run);
        Some(reply)
      })
    } else {
      let Some(run) = self.runs.get_mut(dock) else { return Ok(()) };
      run.take(&said)
    };
    match result {
      Ok(reply) => {
        if let Some(reply) = reply {
          after.post.push(self.sas(dock, &reply)?);
        }
        if let Some(kept) = self.finish(dock)? {
          after.post.push(self.sas(dock, &kept)?);
        }
        Ok(())
      }
      Err(why) => {
        after.kill = self.failed(dock, &why)?;
        after.post.push(self.sas(dock, &json!({ "stop": true }))?);
        Ok(())
      }
    }
  }

  // Both proofs checked: the other device is pinned. The answering device says so, and only then the inviting one makes
  // the group: an app that ends in between leaves no half dock, only a code to compare again.
  fn finish(&mut self, dock: &str) -> Result<Option<Value>, String> {
    let Some(run) = self.runs.get(dock) else { return Ok(None) };
    let Some(verified) = run.done().cloned() else { return Ok(None) };
    if run.starts && run.key_package().is_none() {
      self.failed(dock, "broken-step: no key")?;
      return Ok(None);
    }
    if run.starts && !run.kept {
      return Ok(None);
    }
    self.trust.pin_verified(&self.me, &verified).map_err(say)?;
    self.trust.save(&self.me).map_err(say)?;
    let kept = (!run.starts).then(|| json!({ "kept": true }));
    if !run.starts {
      self.me.keep_verified(&verified).map_err(say)?;
    } else {
      let key_package = run.key_package().unwrap_or_default().to_vec();
      let mut group = DockGroup::create(&self.me, dock, 0).map_err(say)?;
      let out = group.add_first_peer(&self.me, &self.trust, &verified, &key_package).map_err(say)?;
      let welcome = frame(&out.welcome.ok_or("broken-step: no Welcome was made")?).map_err(say)?;
      set(&self.me, &format!("change:{dock}"), Some(&Change { envelope: envelope(dock, "welcome", 0, -1, &welcome), welcome: None }))?;
    }
    self.runs.remove(dock);
    self.passed(dock)?;
    Ok(kept)
  }

  // A dock whose first Welcome never went out, or was refused: the code can be compared again.
  fn unbegun(&mut self, dock: &str) -> Result<(), String> {
    if is_own(dock) || DockGroup::load(&self.me, dock).map_err(say)?.is_none_or(|g| (g.repair(), g.epoch()) != (0, 0)) {
      return Ok(());
    }
    undock(&self.me, &mut self.trust, dock).map_err(say)
  }

  // How often each number of `from` that is still missing was asked for. A dock made anew counts anew.
  fn gaps(&self, dock: &str, group: &DockGroup, from: &str) -> Result<HashMap<u64, u32>, String> {
    let kept: Option<(u64, HashMap<u64, u32>)> = note(&self.me, &format!("gaps:{dock}:{from}"))?;
    let mut gaps = kept.filter(|(repair, _)| *repair == group.repair()).map(|(_, gaps)| gaps).unwrap_or_default();
    gaps.retain(|n, _| group.missing().get(from).is_some_and(|m| m.contains(n)));
    Ok(gaps)
  }

  // This device's keys for a dock and all that was on its way there. What was said stays (`forget`).
  fn left(&mut self, dock: &str) -> Result<(), String> {
    for key in ["change", "ahead", "owed", "posted", "at", "fault", "runs", "fresh", "removal", "contest", "who", "hidden", "starts"] {
      self.me.set_note(&format!("{key}:{dock}"), None).map_err(say)?;
    }
    for from in self.me.notes(&format!("gaps:{dock}:")).map_err(say)? {
      self.me.set_note(&format!("gaps:{dock}:{from}"), None).map_err(say)?;
    }
    self.me.drop_verified(dock).map_err(say)?;
    undock(&self.me, &mut self.trust, dock).map_err(say)
  }

  // Taken out of a dock and deleted here. The hub still names it to this person's devices, and one that was taken out
  // never comes back under its id.
  fn forgotten(&self, dock: &str) -> Result<bool, String> {
    Ok(note::<String>(&self.me, &format!("out:{dock}"))?.is_some() && DockGroup::load(&self.me, dock).map_err(say)?.is_none() && note::<Value>(&self.me, &format!("lines:{dock}"))?.is_none())
  }

  // The codes matched: no failed run counts any more.
  pub(super) fn passed(&self, key: &str) -> Result<(), String> {
    set::<u64>(&self.me, &format!("runs:{key}"), None)?;
    let mut warnings: serde_json::Map<String, Value> = note(&self.me, "warnings")?.unwrap_or_default();
    if warnings.remove(key).is_some() {
      set(&self.me, "warnings", Some(&warnings))?;
    }
    Ok(())
  }

  fn take_welcome(&mut self, dock: &str, item: &Item, body: &[u8]) -> Result<(), String> {
    let welcome = unframe(body).map_err(say)?;
    let mut previous = DockGroup::load(&self.me, dock).map_err(say)?;
    let Shelf { me, trust, .. } = self;
    let confirmation: Option<Confirmation> = item.confirm.as_deref().and_then(|c| serde_json::from_str(c).ok());
    let how = match (&previous, item.repair, item.epoch) {
      // Taken before the app was shut, and given again.
      (Some(g), repair, _) if repair <= g.repair() => return Ok(()),
      (Some(_), _, _) => {
        // A repair of mine that was not taken is in the way of this one.
        DockGroup::drop_repair(me, dock).map_err(say)?;
        let (Some(previous), Some(confirmation)) = (&previous, &confirmation) else { return Err("broken-step: a repair nobody confirmed".into()) };
        JoinAs::Repair { previous, confirmation }
      }
      (None, _, _) => match me.kept_verified(dock).map_err(say)? {
        Some(verified) => {
          let how = if is_own(dock) { JoinAs::OwnFirst { verified: &verified } } else { JoinAs::First { verified: &verified } };
          DockGroup::join(me, trust, dock, welcome, how).map_err(say)?;
          me.drop_verified(dock).map_err(say)?;
          return self.docked(dock);
        }
        None if is_own(dock) => return Err("broken-step: a group before the safety code".into()),
        // What my other device told of this dock comes in my own group: it may be on its way still.
        None => {
          let label = entry_label(me, dock).map_err(say)?;
          let group = DockGroup::join(me, trust, dock, welcome, JoinAs::Added).map_err(|e| format!("{LATER}{e}"))?;
          set(me, &format!("label:{dock}"), label.as_ref())?;
          let (id, by): (_, Option<String>) = (me.id().to_owned(), note(me, "approver")?);
          set(me, &format!("who:{dock}"), Some(&HashMap::from([(id.clone(), Since { at: Some(now()), by: by.clone() })])))?;
          // The code of this dock was compared on another device.
          let names = names(me, &group);
          return self.mark(dock, "added", Some(&id), &names, by.as_deref());
        }
      },
    };
    DockGroup::join(me, trust, dock, welcome, how).map_err(say)?;
    previous.take();
    set::<Vec<Ahead>>(me, &format!("ahead:{dock}"), None)?;
    set::<Value>(me, &format!("fault:{dock}"), None)?;
    self.mark(dock, "repaired", None, &HashMap::new(), None)
  }

  // A new dock: everyone in it is there since now.
  fn docked(&self, dock: &str) -> Result<(), String> {
    let group = here(&self.me, dock)?;
    let by = if is_own(dock) { note(&self.me, "approver")? } else { None };
    let who: HashMap<String, Since> = group.members().into_iter().map(|id| {
      // In my own group the others were there before this device.
      let new = !is_own(dock) || id == self.me.id();
      (id, Since { at: new.then(now), by: by.clone().filter(|_| new) })
    }).collect();
    set(&self.me, &format!("who:{dock}"), Some(&who))?;
    self.mark(dock, "docked", None, &HashMap::new(), None)
  }

  fn mark(&self, dock: &str, line: &str, device: Option<&str>, names: &HashMap<String, String>, by: Option<&str>) -> Result<(), String> {
    let key = format!("lines:{dock}");
    let mut lines: Vec<Mark> = note(&self.me, &key)?.unwrap_or_default();
    let person = |id: &str| self.trust.pins.get(id).map(|p| p.person.clone());
    let of = device.or(by);
    lines.push(Mark { at: now(), line: line.into(), device: device.map(str::to_owned), name: device.and_then(|d| names.get(d).cloned()), mine: of.is_some_and(|d| person(d) == person(self.me.id())), by: by.map(str::to_owned) });
    if lines.len() > LINES_KEPT {
      lines.remove(0);
    }
    set(&self.me, &key, Some(&lines))
  }

  // Devices came or went.
  fn moved(&self, dock: &str, added: &[String], removed: &[String], by: Option<&str>, names: &HashMap<String, String>) -> Result<(), String> {
    if added.is_empty() && removed.is_empty() {
      return Ok(());
    }
    let key = format!("who:{dock}");
    let mut who: HashMap<String, Since> = note(&self.me, &key)?.unwrap_or_default();
    for id in added {
      who.insert(id.clone(), Since { at: Some(now()), by: by.map(str::to_owned) });
      self.mark(dock, "added", Some(id), names, by)?;
    }
    for id in removed {
      who.remove(id);
      self.mark(dock, "removed", Some(id), names, by)?;
    }
    set(&self.me, &key, Some(&who))
  }

  fn take_sealed(&mut self, dock: &str, body: &[u8], sealed_change: bool, confirm: Option<&str>, after: &mut After) -> Result<bool, String> {
    let mut group = here(&self.me, dock)?;
    let confirmation: Option<Confirmation> = confirm.and_then(|c| serde_json::from_str(c).ok());
    let names = names(&self.me, &group);
    let event = group.receive(&self.me, &mut self.trust, body, confirmation.as_ref()).map_err(say)?;
    match event {
      Event::Message { from, id, .. } | Event::Again { from, id } => {
        let person = |id: &str| self.trust.pins.get(id).map(|p| p.person.clone());
        if person(&from) != person(self.me.id()) {
          let mut owed: Vec<String> = note(&self.me, &format!("owed:{dock}"))?.unwrap_or_default();
          if !owed.contains(&id) {
            owed.push(id);
          }
          set(&self.me, &format!("owed:{dock}"), Some(&owed))?;
        }
      }
      Event::Asked { numbers, .. } => {
        if is_own(dock) {
          self.tell_again()?;
        }
        for n in numbers {
          let sealed = group.answer(&self.me, n).map_err(say)?;
          after.post.push((envelope(dock, "app", group.repair(), group.epoch() as i64, &sealed), self.turn()?));
        }
      }
      Event::Ahead => {
        let mut kept: Vec<Ahead> = note(&self.me, &format!("ahead:{dock}"))?.unwrap_or_default();
        kept.push(Ahead { body: STANDARD.encode(body), change: sealed_change, confirm: confirm.map(str::to_owned) });
        if kept.len() > AHEAD_KEPT {
          kept.remove(0);
        }
        set(&self.me, &format!("ahead:{dock}"), Some(&kept))?;
      }
      Event::OutOfStep { sender, reason } => set(&self.me, &format!("fault:{dock}"), Some(&codes::fault(reason, sender.as_deref())))?,
      Event::Commit { by, added, removed } => {
        self.moved(dock, &added, &removed, Some(&by), &names)?;
        if removed.iter().any(|id| id == self.me.id()) {
          self.removed(dock, Some(&by))?;
        }
        return Ok(true);
      }
      // The hubs took a change by a device that this one had taken out: from here on this one cannot follow.
      Event::FromRemoved if sealed_change => {
        set(&self.me, &format!("fault:{dock}"), Some(&codes::fault("changed by a removed device", None)))?;
        self.removed(dock, None)?;
      }
      Event::FromRemoved => {
        let key = format!("hidden:{dock}");
        let n = note::<u64>(&self.me, &key)?.unwrap_or(0) + 1;
        set(&self.me, &key, Some(&n))?;
      }
      Event::Copy { what: "taken", dock: of, from } => self.copy_ended(&of, &from)?,
      _ => {}
    }
    Ok(false)
  }

  // One piece of mail, and where this device now is in it.
  // In one write: an app that ends in the middle reads it again as if it had never come.
  fn take(&mut self, dock: &str, run: &str, item: &Item) -> Result<After, String> {
    self.me.store().begin().map_err(say)?;
    let after = self.take_one(dock, run, item);
    let ended = self.me.store().end(after.is_ok()).map_err(say);
    if after.is_err() || ended.is_err() {
      self.trust = Trust::load(&self.me).map_err(say)?;
    }
    ended.and(after)
  }

  fn take_one(&mut self, dock: &str, run: &str, item: &Item) -> Result<After, String> {
    let mut after = After::default();
    let taken = decode(&item.body).and_then(|body| match item.kind.as_str() {
      "sas" => self.take_sas(dock, &body, &mut after),
      "welcome" => self.take_welcome(dock, item, &body),
      "contest" => {
        let contest = unframe(&body).ok().and_then(|b| serde_json::from_slice::<Contest>(b).ok());
        contest.map_or(Ok(()), |c| c.apply(&self.me, &mut self.trust).map(|_| ()).map_err(say))
      }
      "commit" | "app" | "receipt" => {
        let mut moved = self.take_sealed(dock, &body, item.kind == "commit", item.confirm.as_deref(), &mut after)?;
        // What waited for this change, in the order it came.
        while moved {
          moved = false;
          for kept in note::<Vec<Ahead>>(&self.me, &format!("ahead:{dock}"))?.unwrap_or_default() {
            moved |= self.again(dock, &kept, &mut after)?;
          }
        }
        Ok(())
      }
      _ => Ok(()),
    });
    if let Err(why) = taken {
      // The disk, or the store: this mail is read again. Anything else is the mail's own fault and stays behind.
      if why.starts_with("store") {
        return Err(why);
      }
      if why.starts_with(LATER) {
        let tries = self.tries.entry((dock.into(), item.seq)).or_default();
        *tries += 1;
        if *tries < 20 {
          return Err(why);
        }
      }
      if item.kind != "sas" && item.kind != "contest" {
        let mut fault = codes::fault("mail", None);
        fault["detail"] = why.into();
        set(&self.me, &format!("fault:{dock}"), Some(&fault))?;
      }
    }
    set(&self.me, &format!("at:{dock}"), Some(&(run, item.seq)))?;
    Ok(after)
  }

  fn again(&mut self, dock: &str, kept: &Ahead, after: &mut After) -> Result<bool, String> {
    let key = format!("ahead:{dock}");
    let rest: Vec<Ahead> = note::<Vec<Ahead>>(&self.me, &key)?.unwrap_or_default().into_iter().filter(|a| a.body != kept.body).collect();
    set(&self.me, &key, Some(&rest))?;
    self.take_sealed(dock, &decode(&kept.body)?, kept.change, kept.confirm.as_deref(), after)
  }
}

impl<L: Line + 'static> Desk<L> {
  pub fn new(shelves: Arc<Shelves>, line: Arc<L>, name: String, news: Arc<dyn Fn(Value) + Send + Sync>) -> Self {
    Self { shelves, line, name, news, one: Default::default(), soon: Default::default(), moved: Default::default(), stop: Default::default() }
  }

  pub(super) async fn ask(&self, method: &'static str, path: String, body: Value) -> Result<Value, String> {
    let (status, body) = self.line.call(method, path, body).await?;
    if status == 200 {
      return Ok(body);
    }
    Err(said(status, &body))
  }

  /// All docks once: what came, what waits here.
  pub async fn sync(&self) -> Result<(), String> {
    let _one = self.one.lock().await;
    let hub = self.ask("GET", "/client/docks".into(), Value::Null).await?;
    let (key, name) = (hub["key"].as_str().ok_or("docks-off")?.to_owned(), self.name.clone());
    let id = self.shelves.run(move |s| s.meet(&key, &name).map(|_| s.me.id().to_owned())).await?;
    // Two devices that say the same id name neither (6e): that is his to know.
    let (status, _) = self.line.call("POST", "/client/docks/me".into(), json!({ "id": id })).await?;
    self.shelves.run(move |s| set(&s.me, "same-id", (status == 409).then_some(&true))).await?;
    let (status, own) = self.line.call("GET", "/client/docks/own".into(), Value::Null).await?;
    let (invites, devices) = (hub["invites"].clone(), if status == 200 { own["devices"].clone() } else { json!([]) });
    self.shelves.run(move |s| Ok((s.invites, s.devices) = (invites, devices))).await?;
    let mut docks: Vec<(String, String)> = hub["docks"].as_array().into_iter().flatten().filter_map(|d| Some((d["id"].as_str()?.to_owned(), d["state"].as_str().unwrap_or_default().to_owned()))).collect();
    // My own group first: what it says of the others comes before them.
    docks.sort_by_key(|(dock, _)| !is_own(dock));
    // The hub no longer names a dock that was ended: asked for its mail, it says so.
    let named: Vec<String> = docks.iter().map(|(dock, _)| dock.clone()).collect();
    let gone = self.shelves.run(move |s| {
      let mut gone = vec![];
      for dock in s.me.notes("state:").map_err(say)?.into_iter().filter(|d| !named.contains(d)) {
        if note::<String>(&s.me, &format!("state:{dock}"))?.as_deref() != Some("undocked") {
          gone.push(dock);
        }
      }
      Ok(gone)
    }).await?;
    let mut first = None;
    if docks.iter().any(|(dock, _)| is_own(dock)) {
      self.own_steps().await?;
    }
    for dock in gone {
      if let Err(why) = self.mail(&dock).await {
        first.get_or_insert(why);
      }
    }
    for (dock, state) in docks {
      let known = (dock.clone(), json!(state));
      let forgotten = self.shelves.run(move |s| {
        if s.forgotten(&known.0)? {
          return Ok(true);
        }
        set(&s.me, &format!("state:{}", known.0), Some(&known.1)).map(|_| false)
      }).await?;
      if forgotten {
        continue;
      }
      // One dock that cannot go on holds up no other.
      if let Err(why) = self.dock(&dock).await {
        if !self.shelves.is_open() {
          return Err(why);
        }
        first.get_or_insert(why);
      }
    }
    for step in [self.work().await, self.copies().await] {
      if let Err(why) = step {
        first.get_or_insert(why);
      }
    }
    (self.news)(json!({ "kind": "changed" }));
    first.map_or(Ok(()), Err)
  }

  // A change of mine that the other hub refused for good never comes back by mail.
  async fn refused(&self, dock: &str, refused: &Value) -> Result<(), String> {
    let nonces: Vec<String> = refused.as_array().into_iter().flatten().filter_map(|r| r["nonce"].as_str().map(str::to_owned)).collect();
    if nonces.is_empty() {
      return Ok(());
    }
    let id = dock.to_owned();
    let mine = self.shelves.run(move |s| Ok(note::<Change>(&s.me, &format!("change:{id}"))?.is_some_and(|c| c.envelope["nonce"].as_str().is_some_and(|n| nonces.iter().any(|r| r == n))))).await?;
    if mine { self.ended(dock, false).await } else { Ok(()) }
  }

  // New encryption keys once a day, so that a copy of this device's keys is worth little later.
  async fn refresh(&self, dock: &str) -> Result<(), String> {
    let id = dock.to_owned();
    let made = self.shelves.run(move |s| {
      let key = format!("fresh:{id}");
      let Some(at) = note::<i64>(&s.me, &key)? else {
        set(&s.me, &key, Some(&now()))?;
        return Ok(false);
      };
      if now() - at < DAY || note::<Change>(&s.me, &format!("change:{id}"))?.is_some() {
        return Ok(false);
      }
      let Some(mut group) = DockGroup::load(&s.me, &id).map_err(say)?.filter(|g| !g.has_pending() && g.members().len() > 1) else { return Ok(false) };
      let (repair, epoch) = (group.repair(), group.epoch() as i64);
      let Ok(out) = group.refresh(&s.me) else { return Ok(false) };
      let body = frame(&out.commit).map_err(say)?;
      set(&s.me, &format!("change:{id}"), Some(&Change { envelope: envelope(&id, "commit", repair, epoch, &body), welcome: None }))?;
      Ok(true)
    }).await?;
    if made { self.change(dock).await } else { Ok(()) }
  }

  /// For the test between two hubs: as if the last refresh was yesterday.
  #[cfg(test)]
  pub async fn a_day_later(&self, dock: String) -> Result<(), String> {
    self.shelves.run(move |s| set(&s.me, &format!("fresh:{dock}"), Some(&(now() - DAY)))).await
  }

  async fn dock(&self, dock: &str) -> Result<(), String> {
    self.found_own(dock).await?;
    self.change(dock).await?;
    self.mail(dock).await?;
    self.change(dock).await?;
    self.tell(dock).await?;
    self.missing(dock).await?;
    self.receipts(dock).await?;
    self.flush(dock).await?;
    self.refresh(dock).await
  }

  // The group of my own devices was made at the hub with this device's press, and the app ended before it was here.
  async fn found_own(&self, dock: &str) -> Result<(), String> {
    if !is_own(dock) {
      return Ok(());
    }
    let dock = dock.to_owned();
    self.shelves.run(move |s| {
      if note::<String>(&s.me, "own")?.as_deref() == Some(&dock) && DockGroup::load(&s.me, &dock).map_err(say)?.is_none() {
        DockGroup::create(&s.me, &dock, 0).map_err(say)?;
      }
      Ok(())
    }).await
  }

  async fn post(&self, dock: &str, envelope: Value, turn: u64, welcome: Option<Value>) -> Result<(u16, Value), String> {
    let mut body = json!({ "envelope": envelope, "turn": turn });
    if let Some(welcome) = welcome {
      body["welcome"] = welcome;
    }
    let (status, answer) = self.line.call("POST", format!("/client/docks/{dock}/mail"), body).await?;
    if status == 410 {
      self.undocked(dock).await?;
    }
    Ok((status, answer))
  }

  pub(super) async fn posted(&self, dock: &str, envelope: Value, turn: u64) -> Result<(), String> {
    match self.post(dock, envelope, turn, None).await? {
      (200, _) => Ok(()),
      (status, body) => Err(said(status, &body)),
    }
  }

  // This device's word that it was there first, until the hub has it.
  async fn contest(&self, dock: &str) -> Result<(), String> {
    let id = dock.to_owned();
    let waits = self.shelves.run(move |s| note::<Value>(&s.me, &format!("contest:{id}"))?.map(|c| s.turn().map(|t| (c, t))).transpose()).await?;
    let Some((envelope, turn)) = waits else { return Ok(()) };
    let (status, answer) = self.post(dock, envelope, turn, None).await?;
    // Only an answer about this word itself ends it: a hub that is busy, or does not know him right now, gets it again.
    if !matches!(status, 200 | 400 | 404 | 410 | 413 | 422) {
      return Err(said(status, &answer));
    }
    let id = dock.to_owned();
    self.shelves.run(move |s| set::<Value>(&s.me, &format!("contest:{id}"), None)).await
  }

  // The other side undocked, or another device of mine did.
  async fn undocked(&self, dock: &str) -> Result<(), String> {
    self.over(dock, false).await
  }

  async fn over(&self, dock: &str, mine: bool) -> Result<(), String> {
    let dock = dock.to_owned();
    self.shelves.run(move |s| {
      let was = DockGroup::load(&s.me, &dock).map_err(say)?.is_some();
      if was {
        let me = s.me.id().to_owned();
        s.mark(&dock, "undocked", None, &HashMap::new(), mine.then_some(me.as_str()))?;
      }
      // A link that ended while codes were compared: the other device's last word went with its mail.
      if s.runs.contains_key(&dock) {
        s.failed(&dock, "stopped-there")?;
      }
      let mut warnings: serde_json::Map<String, Value> = note(&s.me, "warnings")?.unwrap_or_default();
      if let Some(warning) = warnings.get_mut(&dock) {
        warning["dead"] = true.into();
        set(&s.me, "warnings", Some(&warnings))?;
      }
      // What the friend never got stays in the chat, and says so.
      let mut lost: Vec<String> = note(&s.me, &format!("lost:{dock}"))?.unwrap_or_default();
      lost.extend(s.me.store().outbox(&dock).map_err(say)?.into_iter().map(|q| q.id));
      set(&s.me, &format!("lost:{dock}"), Some(&lost).filter(|l| !l.is_empty()))?;
      set(&s.me, &format!("state:{dock}"), Some(&"undocked"))?;
      s.left(&dock)
    }).await
  }

  // A change of mine that is on its way: told again until it is known what became of it (6.6).
  pub(super) async fn change(&self, dock: &str) -> Result<(), String> {
    let id = dock.to_owned();
    let waits = self.shelves.run(move |s| {
      let change: Option<Change> = note(&s.me, &format!("change:{id}"))?;
      if change.is_none() {
        // Made and never sent.
        DockGroup::drop_repair(&s.me, &id).map_err(say)?;
        if let Some(mut group) = DockGroup::load(&s.me, &id).map_err(say)?.filter(|g| g.has_pending()) {
          group.drop_pending(&s.me).map_err(say)?;
        }
        s.unbegun(&id)?;
      }
      Ok(change.map(|c| s.turn().map(|t| (c, t))).transpose()?)
    }).await?;
    let Some((change, turn)) = waits else { return Ok(()) };
    let first = change.envelope["kind"] == "welcome" && change.envelope["repair"] == 0;
    let (status, answer) = self.post(dock, change.envelope, turn, change.welcome).await?;
    let taken = match (status, answer["accepted"].as_bool()) {
      (200, Some(taken)) => taken,
      // The other hub orders: it comes back by mail, or another one in its place.
      (200, None) => return Ok(()),
      (410, _) => return Ok(()),
      // The first Welcome is made only once: a hub that cannot take it right now gets it again.
      (400..=499, _) if first && status != 422 => return Err(said(status, &answer)),
      (400..=499, _) => false,
      _ => return Err("hub-answer: a change".into()),
    };
    self.ended(dock, taken).await
  }

  async fn ended(&self, dock: &str, taken: bool) -> Result<(), String> {
    let id = dock.to_owned();
    self.shelves.run(move |s| {
      let before = DockGroup::load(&s.me, &id).map_err(say)?;
      let Shelf { me, trust, .. } = s;
      let mut repaired = false;
      if let Some(mut repair) = DockGroup::load_candidate(me, &id).map_err(say)? {
        if taken {
          repair.repair_taken(me, trust).map_err(say)?;
          repaired = true;
          set::<Vec<Ahead>>(me, &format!("ahead:{id}"), None)?;
          set::<Value>(me, &format!("fault:{id}"), None)?;
        } else { DockGroup::drop_repair(me, &id).map_err(say)? }
      } else if let Some(mut group) = DockGroup::load(me, &id).map_err(say)?.filter(|g| g.has_pending()) {
        if taken { group.merge_pending(me, trust).map_err(say)? } else { group.drop_pending(me).map_err(say)? }
      }
      if taken {
        me.drop_verified(&id).map_err(say)?;
        set(me, &format!("fresh:{id}"), Some(&now()))?;
      }
      me.set_note(&format!("change:{id}"), None).map_err(say)?;
      if !taken {
        s.unbegun(&id)?;
      }
      let (Some(before), true) = (before, taken) else { return Ok(()) };
      let (was, is, names, by) = (before.members(), here(&s.me, &id)?.members(), names(&s.me, &before), s.me.id().to_owned());
      if was.len() == 1 && !is_own(&id) {
        return s.docked(&id);
      }
      if repaired {
        s.mark(&id, "repaired", None, &names, Some(&by))?;
      }
      let (added, removed): (Vec<_>, Vec<_>) = (is.iter().filter(|d| !was.contains(d)).cloned().collect(), was.iter().filter(|d| !is.contains(d)).cloned().collect());
      s.moved(&id, &added, &removed, Some(&by), &names)
    }).await
  }

  pub(super) async fn mail(&self, dock: &str) -> Result<(), String> {
    loop {
      let id = dock.to_owned();
      let at: Option<(String, u64)> = self.shelves.run(move |s| note(&s.me, &format!("at:{id}"))).await?;
      let query = at.as_ref().map_or(String::new(), |(run, seq)| format!("?run={run}&after={seq}"));
      let (status, answer) = self.line.call("GET", format!("/client/docks/{dock}/mail{query}"), Value::Null).await?;
      match status {
        200 => {}
        410 => return self.undocked(dock).await,
        404 => return Ok(()), // Not in this dock (yet).
        _ => return Err(said(status, &answer)),
      }
      let (run, seen) = (answer["run"].as_str().ok_or("hub-answer")?.to_owned(), answer["seen"].as_u64().unwrap_or(0));
      self.refused(dock, &answer["refused"]).await?;
      let items: Vec<Item> = serde_json::from_value(answer["items"].clone()).map_err(|_| "hub-answer")?;
      let (id, now) = (dock.to_owned(), run.clone());
      let copied = self.shelves.run(move |s| {
        // A hub with another file has forgotten what it was given: all without a receipt goes again.
        if at.is_some_and(|(before, _)| before != now) {
          s.me.set_note(&format!("posted:{id}"), None).map_err(say)?;
        }
        s.me.store().restored(seen).map_err(say)
      }).await?;
      if copied {
        self.shelves.run(|s| set(&s.me, "copied", Some(&true))).await?;
        return Err("store-copied".into());
      }
      let Some(last) = items.last().map(|i| i.seq) else { break };
      for item in items {
        let (id, now, own) = (dock.to_owned(), run.clone(), item.kind == "commit" || item.kind == "welcome");
        if own {
          self.mine_or_theirs(dock, &item).await?;
        }
        let after = self.shelves.run(move |s| s.take(&id, &now, &item)).await?;
        for (envelope, turn) in after.post {
          self.posted(dock, envelope, turn).await?;
        }
        if after.kill {
          return self.kill(dock).await;
        }
      }
      let turn = self.shelves.run(|s| s.me.store().turn_for_ack().map_err(say)).await?;
      self.ask("POST", format!("/client/docks/{dock}/ack"), json!({ "run": run, "seq": last, "turn": turn })).await?;
      if answer["more"] != true {
        break;
      }
    }
    // At once, also in the middle of an act of his: the other device goes on meanwhile.
    self.contest(dock).await?;
    self.position(dock).await
  }

  // A change that comes while one of mine waits for the other hub: it is mine, or it took its place.
  async fn mine_or_theirs(&self, dock: &str, item: &Item) -> Result<(), String> {
    let hash = URL_SAFE_NO_PAD.encode(Sha256::digest(unframe(&decode(&item.body)?).map_err(say)?));
    let (id, repair, epoch) = (dock.to_owned(), item.repair, item.epoch);
    let mine = self.shelves.run(move |s| {
      let waiting = DockGroup::load_candidate(&s.me, &id).map_err(say)?.or(DockGroup::load(&s.me, &id).map_err(say)?.filter(|g| g.has_pending()));
      Ok(waiting.and_then(|g| {
        let same = g.pending_hash() == Some(&hash);
        // Mail from before this change says nothing of it.
        (same || (repair, epoch) >= (g.repair(), if repair == g.repair() && epoch >= 0 { g.epoch() as i64 } else { -1 })).then_some(same)
      }))
    }).await?;
    match mine {
      Some(taken) => self.ended(dock, taken).await,
      None => Ok(()),
    }
  }

  // The last change this device took: a hub from a backup sees that it is behind, and gets the list.
  async fn position(&self, dock: &str) -> Result<(), String> {
    let id = dock.to_owned();
    let list = self.shelves.run(move |s| Ok(DockGroup::load(&s.me, &id).map_err(say)?.map(|g| g.history().to_vec()).unwrap_or_default())).await?;
    if self.state(dock).await? == "restored" {
      // Also one that took nothing yet says so: a hub waits for the word of each device.
      return self.lists(dock, list).await;
    }
    let Some(last) = list.last().cloned() else { return Ok(()) };
    let (id, known) = (dock.to_owned(), last.clone());
    if self.shelves.run(move |s| Ok(s.told.get(&id) == Some(&known))).await? {
      return Ok(());
    }
    let answer = self.ask("POST", format!("/client/docks/{dock}/position"), json!({ "last": last })).await?;
    if answer["behind"] == true {
      self.lists(dock, list).await?;
    }
    let id = dock.to_owned();
    self.shelves.run(move |s| Ok(drop(s.told.insert(id, last)))).await
  }

  // Lists that differ are a fault of the dock, which the hub tells with it: no reason to stop here.
  async fn lists(&self, dock: &str, list: Vec<Taken>) -> Result<(), String> {
    match self.line.call("POST", format!("/client/docks/{dock}/list"), json!({ "list": list })).await? {
      (200 | 409, _) => Ok(()),
      (status, _) => Err(format!("hub-{status}")),
    }
  }

  async fn state(&self, dock: &str) -> Result<String, String> {
    let id = dock.to_owned();
    self.shelves.run(move |s| Ok(note(&s.me, &format!("state:{id}"))?.unwrap_or_default())).await
  }

  // This device's name and type, sealed, before any text (6e).
  async fn tell(&self, dock: &str) -> Result<(), String> {
    let id = dock.to_owned();
    let out = self.shelves.run(move |s| {
      let Some(mut group) = DockGroup::load(&s.me, &id).map_err(say)?.filter(|g| g.tell_due() && !g.has_pending() && g.members().len() > 1) else { return Ok(None) };
      // A change is still to come: it is told after that one.
      let Ok((n, body)) = group.tell(&s.me) else { return Ok(None) };
      Ok(Some((n, envelope(&id, "app", group.repair(), group.epoch() as i64, &body), s.turn()?)))
    }).await?;
    let Some((n, envelope, turn)) = out else { return Ok(()) };
    self.posted(dock, envelope, turn).await?;
    let id = dock.to_owned();
    self.shelves.run(move |s| here(&s.me, &id)?.tell_sent(&s.me, n).map_err(say)).await
  }

  // Numbers that did not come are asked for once, and again in ten minutes, three times at most (6.4).
  async fn missing(&self, dock: &str) -> Result<(), String> {
    let id = dock.to_owned();
    let out = self.shelves.run(move |s| {
      let Some(mut group) = DockGroup::load(&s.me, &id).map_err(say)?.filter(|g| !g.has_pending()) else { return Ok(vec![]) };
      let mut out = vec![];
      for from in group.missing().keys().cloned().collect::<Vec<_>>() {
        let key = (id.clone(), from.clone());
        if s.asked.get(&key).is_some_and(|at| at.elapsed().as_secs() < ASK_APART) {
          continue;
        }
        let gaps = s.gaps(&id, &group, &from)?;
        let numbers = group.askable(&from, &gaps.iter().filter(|(_, times)| **times >= ASK_TIMES).map(|(n, _)| *n).collect());
        if numbers.is_empty() {
          continue;
        }
        if let Ok(body) = group.ask_again(&s.me, &from, numbers.clone()) {
          s.asked.insert(key, std::time::Instant::now());
          out.push((from, numbers, envelope(&id, "app", group.repair(), group.epoch() as i64, &body), s.turn()?));
        }
      }
      Ok(out)
    }).await?;
    for (from, numbers, envelope, turn) in out {
      self.posted(dock, envelope, turn).await?;
      let id = dock.to_owned();
      // Only a question that is out counts.
      self.shelves.run(move |s| {
        let group = here(&s.me, &id)?;
        let mut gaps = s.gaps(&id, &group, &from)?;
        for n in numbers {
          *gaps.entry(n).or_default() += 1;
        }
        set(&s.me, &format!("gaps:{id}:{from}"), Some(&(group.repair(), gaps)))
      }).await?;
    }
    Ok(())
  }

  async fn receipts(&self, dock: &str) -> Result<(), String> {
    let id = dock.to_owned();
    let out = self.shelves.run(move |s| {
      let owed: Vec<String> = note(&s.me, &format!("owed:{id}"))?.unwrap_or_default();
      let ids: Vec<String> = owed.into_iter().take(100).collect();
      let Some(mut group) = DockGroup::load(&s.me, &id).map_err(say)?.filter(|_| !ids.is_empty()) else { return Ok(None) };
      // Held up by a change to come: they are owed until then.
      let Ok(body) = group.send_receipt(&s.me, &ids) else { return Ok(None) };
      Ok(Some((ids, envelope(&id, "receipt", group.repair(), group.epoch() as i64, &body), s.turn()?)))
    }).await?;
    let Some((ids, envelope, turn)) = out else { return Ok(()) };
    self.posted(dock, envelope, turn).await?;
    let id = dock.to_owned();
    self.shelves.run(move |s| {
      let owed: Vec<String> = note(&s.me, &format!("owed:{id}"))?.unwrap_or_default();
      set(&s.me, &format!("owed:{id}"), Some(&owed.into_iter().filter(|i| !ids.contains(i)).collect::<Vec<_>>()))
    }).await
  }

  // What he wrote and the hub does not have yet, in his order.
  async fn flush(&self, dock: &str) -> Result<(), String> {
    let id = dock.to_owned();
    let waiting = self.shelves.run(move |s| {
      let mut unsent: Vec<Unsent> = note(&s.me, &format!("unsent:{id}"))?.unwrap_or_default();
      if let Some(mut group) = DockGroup::load(&s.me, &id).map_err(say)?.filter(|_| !unsent.is_empty()) {
        while let Some(first) = unsent.first() {
          // Already in the outbox: the app ended before this list was written.
          let there = s.me.store().outbox(&id).map_err(say)?.iter().any(|q| q.id == first.id);
          if !there && group.send(&s.me, &first.id, &first.text).is_err() {
            break;
          }
          unsent.remove(0);
          set(&s.me, &format!("unsent:{id}"), Some(&unsent))?;
        }
      }
      let mut posted: Vec<String> = note(&s.me, &format!("posted:{id}"))?.unwrap_or_default();
      let mut outbox = s.me.store().outbox(&id).map_err(say)?;
      // From before a repair: nobody opens it as it was sealed.
      if let Some(mut group) = DockGroup::load(&s.me, &id).map_err(say)? {
        let old: Vec<String> = outbox.iter().filter(|q| q.repair < group.repair()).map(|q| q.id.clone()).collect();
        for (n, message) in old.iter().enumerate() {
          // A change is still to come, or the names are: after that.
          if group.resend(&s.me, message).is_err() {
            outbox.retain(|q| !old[n..].contains(&q.id));
            break;
          }
        }
        if !old.is_empty() {
          posted.retain(|p| !old.contains(p));
          let held: Vec<String> = old.iter().filter(|o| !outbox.iter().any(|q| &q.id == *o)).cloned().collect();
          outbox = s.me.store().outbox(&id).map_err(say)?.into_iter().filter(|q| !held.contains(&q.id)).collect();
        }
      }
      // Those with a receipt are not remembered any longer.
      let still: Vec<String> = posted.into_iter().filter(|p| outbox.iter().any(|q| &q.id == p)).collect();
      set(&s.me, &format!("posted:{id}"), Some(&still))?;
      let turn = s.turn()?;
      Ok(outbox.into_iter().filter(|q| !still.contains(&q.id)).map(|q| {
        let mut out = envelope(&id, "app", q.repair, q.epoch as i64, &q.body);
        out["alert"] = true.into();
        (q.id, out, turn)
      }).collect::<Vec<_>>())
    }).await?;
    for (message, envelope, turn) in waiting {
      self.posted(dock, envelope, turn).await?;
      let id = dock.to_owned();
      self.shelves.run(move |s| {
        let mut posted: Vec<String> = note(&s.me, &format!("posted:{id}"))?.unwrap_or_default();
        posted.push(message);
        set(&s.me, &format!("posted:{id}"), Some(&posted))
      }).await?;
    }
    Ok(())
  }

  // The link is dead after three codes that did not match.
  async fn kill(&self, dock: &str) -> Result<(), String> {
    self.ask("DELETE", format!("/client/docks/{dock}"), Value::Null).await?;
    self.over(dock, true).await
  }

  // --- what he does

  // The group of his own devices comes with the first dock, with the same press.
  async fn own_along(&self) -> Result<Option<String>, String> {
    let hub = self.ask("GET", "/client/docks".into(), Value::Null).await?;
    let there = hub["docks"].as_array().into_iter().flatten().any(|d| d["role"] == "self");
    if there {
      return Ok(None);
    }
    self.shelves.run(|s| {
      let own = note::<String>(&s.me, "own")?.unwrap_or_else(|| format!("self-{}", random()));
      set(&s.me, "own", Some(&own))?;
      Ok(Some(own))
    }).await
  }

  pub(super) async fn pressed(&self, mut what: Value, own: Option<String>, reason: &str) -> Result<serde_json::Map<String, Value>, String> {
    if let Some(own) = &own {
      what["own"] = own.clone().into();
    }
    let show = |digits: Digits| (self.news)(digits_shown(&digits));
    let answer = tokio::select! {
      answer = press(self.line.as_ref(), what, reason, &show) => answer,
      _ = self.stop.notified() => {
        show(None);
        Err(No::Refused)
      }
    };
    let mut fields = answer.map_err(|no| match no {
      No::Refused => "not-confirmed".to_string(),
      No::Failed(why) => why,
    })?;
    if let Some(own) = own {
      fields.insert("own".into(), own.into());
    }
    Ok(fields)
  }

  /// A link for one friend: `{dock, link, expires}`.
  pub async fn invite(&self) -> Result<Value, String> {
    self.sync().await?;
    let own = self.own_along().await?;
    let mut fields = self.pressed(json!({ "for": "invite" }), own, "invite someone to a docked chat").await?;
    fields.insert("attempt".into(), random().into());
    let made = self.ask("POST", "/client/docks".into(), fields.into()).await?;
    let dock = made["dock"].as_str().ok_or("hub-answer")?.to_owned();
    self.shelves.run(move |s| set(&s.me, &format!("starts:{dock}"), Some(&true))).await?;
    self.sync().await?;
    Ok(made)
  }

  pub async fn accept(&self, link: String) -> Result<Value, String> {
    self.sync().await?;
    let own = self.own_along().await?;
    let mut fields = self.pressed(json!({ "for": "accept", "link": link }), own, "dock with the hub in this link").await?;
    fields.insert("link".into(), link.into());
    let made = self.ask("POST", "/client/docks/accept".into(), fields.into()).await?;
    self.sync().await?;
    Ok(made)
  }

  /// The inviting device begins to compare. Each beginning counts.
  pub async fn compare(&self, dock: String) -> Result<(), String> {
    let id = dock.clone();
    let (dead, out) = {
      let _one = self.one.lock().await;
      self.shelves.run(move |s| {
        if DockGroup::load(&s.me, &id).map_err(say)?.is_some() {
          return Err("already-compared".into());
        }
        if note::<bool>(&s.me, &format!("starts:{id}"))? != Some(true) {
          return Err("other-side-starts".into());
        }
        if s.count(&id)? > FAILS {
          return Ok((s.failed(&id, "too-many-codes")?, None));
        }
        let (run, start) = Run::start(&id, s.info()?);
        s.runs.insert(id.clone(), run);
        Ok((false, Some(s.sas(&id, &start)?)))
      }).await?
    };
    if dead {
      return self.kill(&dock).await;
    }
    if let Some((envelope, turn)) = out {
      self.posted(&dock, envelope, turn).await?;
    }
    Ok((self.news)(json!({ "kind": "changed" })))
  }

  /// His answer to the codes on the screen.
  pub async fn matched(&self, dock: String, yes: bool) -> Result<(), String> {
    let id = dock.clone();
    let (dead, out) = {
      let _one = self.one.lock().await;
      self.shelves.run(move |s| {
        let run = s.runs.get_mut(&id).ok_or("no-codes")?;
        let said = if yes {
          let key_package = (!run.starts).then(|| s.me.key_package());
          let said = run.matched(key_package);
          if said.is_ok() || run.shown()["step"] == "begins" { said } else { Err("wrong-proof".into()) }
        } else {
          Err("no-match".into())
        };
        Ok(match said {
          Ok(said) => {
            let mut out = vec![s.sas(&id, &said)?];
            if let Some(kept) = s.finish(&id)? {
              out.push(s.sas(&id, &kept)?);
            }
            (false, out)
          }
          Err(why) => (s.failed(&id, &why)?, vec![s.sas(&id, &json!({ "stop": true }))?]),
        })
      }).await?
    };
    for (envelope, turn) in out {
      self.posted(&dock, envelope, turn).await?;
    }
    if dead {
      return self.kill(&dock).await;
    }
    self.sync().await
  }

  pub async fn send(&self, dock: String, text: String) -> Result<String, String> {
    let (id, message) = (dock.clone(), random());
    let sent = message.clone();
    self.shelves.run(move |s| {
      let mut group = here(&s.me, &id)?;
      if s.trust.stopped.contains(&id) || note::<String>(&s.me, &format!("out:{id}"))?.is_some() {
        return Err("ended".into());
      }
      if text.is_empty() || serde_json::to_string(&text).map_err(say)?.len() > LONGEST {
        return Err("bad-text".into());
      }
      let mut unsent: Vec<Unsent> = note(&s.me, &format!("unsent:{id}"))?.unwrap_or_default();
      if !unsent.is_empty() || group.send(&s.me, &message, &text).is_err() {
        // A change of the group is under way: his words wait for it, in their order.
        unsent.push(Unsent { id: message, text, at: now() });
        set(&s.me, &format!("unsent:{id}"), Some(&unsent))?;
      }
      set::<String>(&s.me, &format!("draft:{id}"), None)
    }).await?;
    // It is his from here on: a hub that is away gets it later, and a long look (a history on its way) does not hold
    // him up. Said before the lock is tried, so that the look going on now sees it at its end.
    self.soon.store(true, std::sync::atomic::Ordering::SeqCst);
    if let Ok(_one) = self.one.try_lock() {
      let _ = self.flush(&dock).await;
    }
    (self.news)(json!({ "kind": "changed" }));
    Ok(sent)
  }

  pub async fn undock(&self, dock: String) -> Result<(), String> {
    let _one = self.one.lock().await;
    if is_own(&dock) {
      return Err("own-stays".into());
    }
    self.kill(&dock).await?;
    Ok((self.news)(json!({ "kind": "changed" })))
  }

  /// He deletes one message on this device, for good.
  async fn delete(&self, dock: String, message: String) -> Result<(), String> {
    self.shelves.run(move |s| {
      let key = format!("unsent:{dock}");
      if let Some(unsent) = note::<Vec<Unsent>>(&s.me, &key)? {
        set(&s.me, &key, Some(&unsent.into_iter().filter(|u| u.id != message).collect::<Vec<_>>()))?;
      }
      s.me.store().delete_message(&dock, &message).map_err(say)
    }).await
  }

  /// A dock that ended, or that this device was taken out of, leaves his list, with what was said in it on this device.
  async fn forget(&self, dock: String) -> Result<(), String> {
    let _one = self.one.lock().await;
    // Its word against the removal goes first: after this it could not.
    self.contest(&dock).await?;
    self.shelves.run(move |s| {
      if DockGroup::load(&s.me, &dock).map_err(say)?.is_some() {
        // A dock that stopped for all is ended for all.
        if s.trust.stopped.contains(&dock) || note::<String>(&s.me, &format!("out:{dock}"))?.is_none() {
          return Err("undock-first".into());
        }
        s.left(&dock)?;
      }
      delete_history(&s.me, &dock).map_err(say)?;
      s.passed(&dock)?;
      for key in ["state", "label", "read", "lines", "unsent", "lost", "draft"] {
        s.me.set_note(&format!("{key}:{dock}"), None).map_err(say)?;
      }
      Ok(())
    }).await
  }

  async fn read(&self, dock: String) -> Result<(), String> {
    self.shelves.run(move |s| {
      let newest = s.me.store().newest(&dock).map_err(say)?;
      set(&s.me, &format!("read:{dock}"), Some(&newest))
    }).await
  }

  /// His own word for the other person, on this device; a device he adds later gets it along. Empty takes it away.
  async fn rename(&self, dock: String, label: String) -> Result<(), String> {
    let label = label.trim().to_owned();
    if label.chars().count() > LABEL || label.chars().any(char::is_control) {
      return Err("bad-label".into());
    }
    self.shelves.run(move |s| set(&s.me, &format!("label:{dock}"), Some(&label).filter(|l| !l.is_empty()))).await?;
    (self.news)(json!({ "kind": "changed" }));
    Ok(())
  }

  async fn draft(&self, dock: String, text: String) -> Result<(), String> {
    if text.len() > 4 * LONGEST {
      return Err("bad-text".into());
    }
    self.shelves.run(move |s| set(&s.me, &format!("draft:{dock}"), Some(&text).filter(|t| !t.is_empty()))).await
  }

  async fn end_invite(&self, dock: String) -> Result<(), String> {
    self.ask("DELETE", format!("/client/docks/invites/{dock}"), Value::Null).await?;
    self.sync().await
  }

  /// A warning, or a fault that a repair does not mend, stays until he takes it away. What was counted stays counted.
  async fn seen(&self, of: String) -> Result<(), String> {
    self.shelves.run(move |s| {
      let mut warnings: serde_json::Map<String, Value> = note(&s.me, "warnings")?.unwrap_or_default();
      warnings.remove(&of);
      let fault = format!("fault:{of}");
      if note::<Value>(&s.me, &fault)?.is_some_and(|f| f["repair"] == false) {
        set::<Value>(&s.me, &fault, None)?;
      }
      set(&s.me, "warnings", Some(&warnings))
    }).await
  }

  /// Everything the page can ask for, by name.
  pub async fn act(&self, what: &str, said: &Value) -> Result<Value, String> {
    let text = |k: &str| said[k].as_str().map(str::to_owned).ok_or_else(|| format!("unknown-act: {k} is missing"));
    let list = |k: &str| said[k].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_owned)).collect::<Vec<_>>();
    let yes = said["yes"] == true;
    let done = match what {
      "list" => return self.list().await,
      "messages" => return self.messages(text("dock")?, said["before"].as_str().map(str::to_owned), said["limit"].as_u64().unwrap_or(100).clamp(1, 500) as u32).await,
      "send" => return self.send(text("dock")?, text("text")?).await.map(Value::from),
      "invite" => return self.invite().await,
      "accept" => return self.accept(text("link")?).await,
      "sync" => self.sync().await,
      // "used" says he is there: he reads or writes, which the app cannot see.
      "used" => Ok(()),
      "idle" => {
        let minutes = said["minutes"].as_u64().filter(|m| *m > 0);
        self.shelves.run(move |s| set(&s.me, "idle", minutes.as_ref())).await
      }
      "compare" => self.compare(text("dock")?).await,
      "matched" => self.matched(text("dock")?, yes).await,
      "undock" => self.undock(text("dock")?).await,
      "delete" => self.delete(text("dock")?, text("message")?).await,
      "forget" => self.forget(text("dock")?).await,
      "read" => self.read(text("dock")?).await,
      "rename" => self.rename(text("dock")?, text("label")?).await,
      "draft" => self.draft(text("dock")?, text("text")?).await,
      "endInvite" => self.end_invite(text("dock")?).await,
      "stop" => {
        self.stop.notify_waiters();
        // The question on his other device goes too. When this does not arrive, it is over by itself in two minutes.
        let _ = self.line.call("DELETE", "/client/docks/ask".into(), Value::Null).await;
        Ok(())
      }
      "seen" => self.seen(text("of")?).await,
      "approve" => self.approve(text("device")?).await,
      "ownStop" => self.own_stop().await,
      "ownMatched" => self.own_matched(yes).await,
      "bring" => self.bring(text("device")?).await,
      "goOn" => self.go_on().await,
      "giveUp" => self.give_up().await,
      "remove" => self.remove(list("devices")).await,
      "repair" => self.repair(text("dock")?, list("without")).await,
      "copyLarge" => self.copy_large(text("dock")?, text("device")?).await,
      _ => Err("unknown-act".into()),
    };
    done.map(|_| Value::Null)
  }

  /// All the page shows beside the messages.
  pub async fn list(&self) -> Result<Value, String> {
    self.shelves.run(|s| {
      let keys: Vec<String> = s.me.notes("state:").map_err(say)?;
      let mut docks = vec![];
      for dock in keys {
        let state: String = note(&s.me, &format!("state:{dock}"))?.unwrap_or_default();
        let group = DockGroup::load(&s.me, &dock).map_err(say)?;
        if s.runs.get(&dock).is_some_and(|r| r.over()) {
          s.failed(&dock, "no-answer")?;
        }
        let mine = s.trust.pins.get(s.me.id()).map(|p| p.person.clone());
        let who: HashMap<String, Since> = note(&s.me, &format!("who:{dock}"))?.unwrap_or_default();
        let store = s.me.store();
        let mut last = store.messages_before(&dock, None, 1).map_err(say)?.pop().map(|m| (m.text, m.at, Some(&m.person) == mine.as_ref()));
        if let Some(u) = note::<Vec<Unsent>>(&s.me, &format!("unsent:{dock}"))?.and_then(|mut u| u.pop()) {
          last = Some((u.text, u.at, true));
        }
        let last = last.map(|(text, at, mine)| json!({ "text": text.chars().take(GLIMPSE).collect::<String>(), "at": at, "mine": mine }));
        let read: i64 = note(&s.me, &format!("read:{dock}"))?.unwrap_or(0);
        let told = group.as_ref().map(|g| told(&s.me, g)).unwrap_or_default();
        let devices: Vec<Value> = group.iter().flat_map(|g| g.members().into_iter().map(|id| {
          let told = told.get(&id);
          let person = s.trust.pins.get(&id).map(|p| p.person.clone());
          let since = who.get(&id);
          json!({ "id": id, "since": since.and_then(|w| w.at), "approvedBy": since.and_then(|w| w.by.clone()), "me": id == s.me.id(), "mine": person == mine, "name": told.and_then(|t| t.name.clone()), "kind": told.map(|t| t.kind), "missing": g.missing().get(&id).map_or(0, |m| m.len()) })
        }).collect::<Vec<_>>()).collect();
        docks.push(json!({
          "id": dock,
          "own": is_own(&dock),
          "label": note::<String>(&s.me, &format!("label:{dock}"))?,
          "last": last,
          "unread": store.unread(&dock, mine.as_deref().unwrap_or_default(), read).map_err(say)?,
          "draft": note::<String>(&s.me, &format!("draft:{dock}"))?,
          "hidden": note::<u64>(&s.me, &format!("hidden:{dock}"))?.unwrap_or(0),
          "state": state,
          "compare": s.runs.get(&dock).map(Run::shown),
          // The device that invited begins the code; the other one waits for it.
          "starts": note::<bool>(&s.me, &format!("starts:{dock}"))?.unwrap_or(false),
          // One that is over has neither left, and its lines still say that it was.
          "compared": group.is_some() || s.me.kept_verified(&dock).map_err(say)?.is_some() || note::<Value>(&s.me, &format!("lines:{dock}"))?.is_some(),
          "devices": devices,
          "undelivered": s.me.store().outbox(&dock).map_err(say)?.into_iter().map(|q| q.id).chain(note::<Vec<Unsent>>(&s.me, &format!("unsent:{dock}"))?.unwrap_or_default().into_iter().map(|u| u.id)).chain(note::<Vec<String>>(&s.me, &format!("lost:{dock}"))?.unwrap_or_default()).collect::<Vec<_>>(),
          "stopped": s.trust.stopped.contains(&dock),
          "behind": note::<Vec<Ahead>>(&s.me, &format!("ahead:{dock}"))?.is_some_and(|a| !a.is_empty()),
          "changing": group.as_ref().is_some_and(|g| g.has_pending()),
          "fault": note::<Value>(&s.me, &format!("fault:{dock}"))?,
          "removed": note::<String>(&s.me, &format!("out:{dock}"))?,
          "copied": copied(&s.me, &dock).map_err(say)?.map(|(from, at)| json!({ "from": from, "at": at })),
        }));
      }
      Ok(json!({ "me": s.me.id(), "own": s.own_shown()?, "invites": s.invites, "docks": docks, "warnings": note::<Value>(&s.me, "warnings")?, "sameId": note::<bool>(&s.me, "same-id")?.is_some(), "copied": note::<bool>(&s.me, "copied")?.is_some(), "idle": note::<u64>(&s.me, "idle")? }))
    }).await
  }

  /// The newest `limit` messages before the message `before`, with the lines that stand between them.
  pub async fn messages(&self, dock: String, before: Option<String>, limit: u32) -> Result<Value, String> {
    self.shelves.run(move |s| {
      let mine = s.trust.pins.get(s.me.id()).map(|p| p.person.clone());
      let unsent: Vec<Unsent> = note(&s.me, &format!("unsent:{dock}"))?.unwrap_or_default();
      let me = s.me.id().to_owned();
      let store = s.me.store();
      let mut page = store.messages_before(&dock, before.as_deref(), limit + 1).map_err(say)?;
      let more = page.len() > limit as usize;
      if more {
        page.remove(0);
      }
      // The lines of this page's time: from its first message, or from the beginning, up to where the last page began.
      let from = if more { page.first().map_or(0, |m| m.at) } else { 0 };
      let to = match &before {
        Some(before) => store.message_at(&dock, before).map_err(say)?.unwrap_or(0),
        None => i64::MAX,
      };
      let mut lines: Vec<Mark> = note(&s.me, &format!("lines:{dock}"))?.unwrap_or_default();
      // A device tells its name only once it is in: the line of its coming takes it from now, or from the line of its going.
      let mut known: HashMap<String, String> = lines.iter().filter_map(|l| Some((l.device.clone()?, l.name.clone()?))).collect();
      if let Some(group) = DockGroup::load(&s.me, &dock).map_err(say)? {
        known.extend(names(&s.me, &group));
      }
      lines.retain(|l| l.at >= from && l.at < to);
      for l in lines.iter_mut().filter(|l| l.name.is_none()) {
        l.name = l.device.as_ref().and_then(|d| known.get(d).cloned());
      }
      let mut out: Vec<Value> = page.into_iter().map(|m| json!({ "id": m.id, "device": m.sender, "mine": Some(&m.person) == mine.as_ref(), "text": m.text, "at": m.at, "copiedFrom": m.copied_from })).collect();
      out.extend(unsent.into_iter().filter(|_| before.is_none()).map(|u| json!({ "id": u.id, "device": me, "mine": true, "text": u.text, "at": u.at, "copiedFrom": null })));
      Ok(json!({ "messages": out, "lines": lines, "more": more }))
    }).await
  }
}
