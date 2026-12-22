// My own devices in the docks (dock-protocol.md 3.3 to 3.5, 6.4): a new one comes in after its safety code, one is
// removed, a dock out of step is made anew, and a new device gets the history. Each is one press for all docks it
// touches, then one change after the other; where it was cut off, it goes on.

use std::sync::atomic::Ordering;

use base64::{engine::general_purpose::STANDARD_NO_PAD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use vocorum_dock::group::{self as docks, frame, is_own, Confirmation, Contest, DockGroup, Outgoing, Progress};

use super::desk::{envelope, here, note, now, random, say, set, Change, Desk, DAY};
use super::press::Line;
use super::shelf::Shelf;
use super::verify::Run;

const FAILS: u64 = 3;
/// A copy above this is asked about first.
const LARGE: u64 = 200 << 20;
const PARTS_AHEAD: u64 = 8;
const KEYS: usize = 8;
const TRIES: u32 = 6;

/// The safety code with another device of mine: `id` is the hub's name for this run, `peer` the hub's for the device.
pub struct OwnRun {
  id: String,
  peer: String,
  dock: String,
  seen: Option<u64>,
  run: Run,
}

/// One act of his, on its way through the docks.
#[derive(Clone, Serialize, Deserialize)]
struct Job {
  action: String,
  /// What his press names.
  docks: Vec<String>,
  devices: Vec<String>,
  left: Vec<String>,
  /// His press is needed, or needed again.
  waits: bool,
  /// The new device at the hub, and its key package for my own group (add).
  hub: Option<String>,
  key_package: Option<String>,
  /// The last entry told: dock, repair, epoch.
  entry: Option<(String, u64, u64)>,
  /// The repair number the dock had when a repair was begun.
  was: u64,
  /// How often this dock's change was made: another one can come first a few times, not for ever.
  #[serde(default)]
  tries: u32,
  why: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Giving {
  id: String,
  dock: String,
  device: String,
  parts: u64,
}

enum Next {
  /// Nothing more to do now.
  Rest,
  /// This dock is done, or not mine to change any more: the next.
  Done,
  Post(Vec<(String, Value, u64)>),
  /// What the new device has to know of a dock: told once it is out, and not before.
  Tell(String, Value, u64, (String, u64, u64)),
  Confirm(Box<(Outgoing, String, u64, u64)>),
}

fn warned(peer: &str) -> String {
  format!("own:{peer}")
}

impl Shelf {
  fn job(&self) -> Result<Option<Job>, String> {
    note(&self.me, "job")
  }

  fn own(&self) -> Result<String, String> {
    for dock in self.me.notes("state:").map_err(say)?.into_iter().filter(|d| is_own(d)) {
      if DockGroup::load(&self.me, &dock).map_err(say)?.is_some() {
        return Ok(dock);
      }
    }
    Err("not-in-own".into())
  }

  pub fn own_shown(&self) -> Result<Value, String> {
    let job = self.job()?.map(|j| json!({ "action": j.action, "devices": j.devices, "left": j.left, "waits": j.waits, "why": j.why.as_deref().map(super::codes::told) }));
    let large: Vec<Value> = docks::copies_due(&self.me).map_err(say)?.into_iter().filter(|d| d.bytes > LARGE).map(|d| json!({ "dock": d.dock, "device": d.device, "bytes": d.bytes })).collect();
    Ok(json!({ "compare": self.own_run.as_ref().map(|r| { let mut v = r.run.shown(); v["device"] = r.peer.clone().into(); v["starts"] = r.run.starts.into(); v }), "job": job, "large": large, "devices": self.own_devices()?, "absent": self.absent()?.into_iter().map(|(device, docks)| json!({ "device": device, "docks": docks })).collect::<Vec<_>>() }))
  }

  // My signed-in devices, as the hub names them. `dockId`: what this one has proven by a code, else what the device
  // told the hub of itself, which is its word only.
  fn own_devices(&self) -> Result<Vec<Value>, String> {
    let mut known = std::collections::HashMap::new();
    for id in self.me.notes("hub:").map_err(say)? {
      if let Some(hub) = note::<String>(&self.me, &format!("hub:{id}"))? {
        known.insert(hub, id);
      }
    }
    Ok(self.devices.as_array().into_iter().flatten().map(|d| {
      let id = d["id"].as_str().and_then(|h| known.get(h).cloned()).map_or_else(|| d["dock_id"].clone(), Value::from);
      json!({ "device": d["id"], "name": d["name"], "kind": d["kind"], "signedIn": d["signed_in"], "in": d["in"], "me": id == self.me.id(), "dockId": id })
    }).collect())
  }

  fn own_failed(&mut self, why: &str) -> Result<(), String> {
    if let Some(run) = self.own_run.take() {
      self.failed(&warned(&run.peer), why)?;
    }
    Ok(())
  }

  // The next step of a run between my own devices; what goes back on that line.
  fn own_step(&mut self, own: &str, run: &str, n: u64, from: &str, said: &Value) -> Result<Vec<Value>, String> {
    let ours = self.own_run.as_ref().is_some_and(|r| r.id == run);
    if ours && self.own_run.as_ref().is_some_and(|r| r.seen >= Some(n)) {
      return Ok(vec![]);
    }
    let key = warned(from);
    let result = if ours {
      let r = self.own_run.as_mut().expect("just seen");
      r.seen = Some(n);
      r.run.take(said).map(|reply| reply.into_iter().collect())
    } else {
      // Only a device in my group starts.
      if said.get("start").is_none() || self.own().is_ok() {
        return Ok(vec![]);
      }
      // Each run is answered once, also after the app was shut in the middle. The hub gives its steps again: the other
      // device hears how it ended here, should that word have been lost.
      if note::<String>(&self.me, "own-begun")?.as_deref() == Some(run) {
        let kept = self.me.kept_verified(own).map_err(say)?.is_some();
        return Ok(vec![if kept { json!({ "kept": true }) } else { json!({ "stop": true }) }]);
      }
      self.own_failed("begun-again")?;
      set(&self.me, "own-begun", Some(&run))?;
      // The other device begins anew when it lost the run before: its code counts, not the last one's.
      self.me.drop_verified(own).map_err(say)?;
      if self.count(&key)? > FAILS {
        self.failed(&key, "too-many-codes")?;
        return Ok(vec![json!({ "stop": true })]);
      }
      Run::answer(own, self.info()?, true, said).map(|(answered, reply)| {
        self.own_run = Some(OwnRun { id: run.into(), peer: from.into(), dock: own.into(), seen: Some(n), run: answered });
        vec![reply]
      })
    };
    match result {
      Ok(mut out) => {
        out.extend(self.own_finish()?);
        Ok(out)
      }
      Err(why) => {
        self.own_failed(&why)?;
        Ok(vec![json!({ "stop": true })])
      }
    }
  }

  // The other device is mine for certain: the new one waits for the Welcome, the old one has his press asked.
  fn own_finish(&mut self) -> Result<Option<Value>, String> {
    let Some(r) = &self.own_run else { return Ok(None) };
    let Some(verified) = r.run.done().cloned() else { return Ok(None) };
    if r.run.starts && !r.run.kept {
      return Ok(None);
    }
    let (starts, peer, own, key_package) = (r.run.starts, r.peer.clone(), r.dock.clone(), r.run.key_package().map(|k| B64.encode(k)));
    if starts && key_package.is_none() {
      self.own_failed("broken-step: no key")?;
      return Ok(None);
    }
    let id = self.trust.pin_own_verified(&self.me, &verified).map_err(say)?;
    self.trust.save(&self.me).map_err(say)?;
    self.me.keep_verified(&verified).map_err(say)?;
    set(&self.me, &format!("hub:{id}"), Some(&peer))?;
    self.own_run = None;
    self.passed(&warned(&peer))?;
    if !starts {
      set(&self.me, "approver", Some(&id))?;
      return Ok(Some(json!({ "kept": true })));
    }
    let docks = self.mine(&own)?;
    set(&self.me, "job", Some(&Job { action: "add".into(), left: docks.clone(), docks, devices: vec![id], waits: true, hub: Some(peer), key_package, entry: None, was: 0, tries: 0, why: None }))?;
    Ok(None)
  }

  // My own group, then every dock this device is in.
  fn mine(&self, own: &str) -> Result<Vec<String>, String> {
    let mut docks = vec![];
    // Out of my own group, this device still changes a dock it is in: a thief may have thrown it out there first.
    if note::<String>(&self.me, &format!("out:{own}"))?.is_none() {
      docks.push(own.to_owned());
    }
    for dock in self.me.notes("state:").map_err(say)? {
      if !is_own(&dock) && note::<String>(&self.me, &format!("out:{dock}"))?.is_none() && DockGroup::load(&self.me, &dock).map_err(say)?.is_some_and(|g| g.members().iter().any(|m| m == self.me.id())) {
        docks.push(dock);
      }
    }
    Ok(docks)
  }

  // Fresh keys for a change of a group, asked for and given on the line of the safety code: unsealed, and naming no more
  // than the device's id. Who uses one checks that its device made it (the crate).
  pub fn take_keys(&mut self, dock: &str, said: &Value) -> Result<Option<Value>, String> {
    if said["ask"] == "keys" {
      let me = said["of"].as_array().is_some_and(|of| of.iter().any(|id| id == self.me.id()));
      let asked = (dock.to_owned(), "keys given".to_owned());
      if !me || self.asked.get(&asked).is_some_and(|at| at.elapsed().as_secs() < KEYS_APART) {
        return Ok(None);
      }
      self.asked.insert(asked, std::time::Instant::now());
      let n = said["n"].as_u64().unwrap_or(1).clamp(1, KEYS as u64);
      let keys: Vec<String> = (0..n).map(|_| B64.encode(self.me.key_package())).collect();
      return Ok(Some(json!({ "keys": keys, "of": self.me.id() })));
    }
    let (Some(keys), Some(of)) = (said["keys"].as_array(), said["of"].as_str()) else { return Ok(None) };
    // Only while an act of his needs them.
    let wanted = self.job()?.is_some_and(|j| match j.action.as_str() {
      "add" => is_own(dock) && j.devices.iter().any(|d| d == of),
      _ => j.action == "repair" && j.left.iter().any(|d| d == dock),
    });
    if wanted {
      let keys: Vec<&str> = keys.iter().filter_map(Value::as_str).take(KEYS).collect();
      set(&self.me, &format!("keys:{of}"), Some(&keys))?;
    }
    Ok(None)
  }

  fn ask_keys(&mut self, on: &str, of: Vec<String>, n: usize) -> Result<Next, String> {
    let asked = (on.to_owned(), "keys".to_owned());
    if self.asked.get(&asked).is_some_and(|at| at.elapsed().as_secs() < KEYS_APART) {
      return Ok(Next::Rest);
    }
    self.asked.insert(asked, std::time::Instant::now());
    let (envelope, turn) = self.sas(on, &json!({ "ask": "keys", "of": of, "n": n.clamp(1, KEYS), "r": random() }))?;
    Ok(Next::Post(vec![(on.into(), envelope, turn)]))
  }

  fn next(&mut self, job: &mut Job) -> Result<Next, String> {
    let Some(dock) = job.left.first().cloned() else { return Ok(Next::Done) };
    if note::<Change>(&self.me, &format!("change:{dock}"))?.is_some() {
      return Ok(Next::Rest);
    }
    let out: Option<String> = note(&self.me, &format!("out:{dock}"))?;
    let Some(mut group) = DockGroup::load(&self.me, &dock).map_err(say)?.filter(|_| out.is_none()) else { return Ok(Next::Done) };
    if job.tries >= TRIES {
      return Err("not-taken".into());
    }
    let (repair, epoch, members) = (group.repair(), group.epoch(), group.members());
    let missing: Vec<String> = job.devices.iter().filter(|d| !members.contains(d)).cloned().collect();
    let out = match job.action.as_str() {
      "add" if missing.is_empty() => return Ok(Next::Done),
      "add" if is_own(&dock) => {
        let verified = self.me.kept_verified(&dock).map_err(say)?.ok_or("compare-again")?;
        let key_package = B64.decode(job.key_package.as_deref().unwrap_or_default()).map_err(say)?;
        group.add_own_device(&self.me, &self.trust, &verified, &key_package)
      }
      "add" => {
        let own = self.own()?;
        // What the new device has to know of this dock, as it is right now.
        let entry = (dock.clone(), repair, epoch);
        if job.entry.as_ref() != Some(&entry) {
          let label: String = note(&self.me, &format!("label:{dock}"))?.unwrap_or_default();
          let told = group.entry(&self.trust, &label);
          let mut mine = here(&self.me, &own)?;
          let body = match mine.send_entry(&self.me, &told) {
            Ok(body) => body,
            Err(_) => return Ok(Next::Rest), // My own group has a change to come first.
          };
          let sent = envelope(&own, "app", mine.repair(), mine.epoch() as i64, &body);
          return Ok(Next::Tell(own, sent, self.turn()?, entry));
        }
        let key = format!("keys:{}", job.devices[0]);
        let mut keys: Vec<String> = note(&self.me, &key)?.unwrap_or_default();
        let Some(key_package) = keys.pop() else { return self.ask_keys(&own, job.devices.clone(), job.left.len()) };
        set(&self.me, &key, Some(&keys))?;
        group.add_own_devices(&self.me, &self.trust, &[B64.decode(key_package).map_err(say)?])
      }
      "remove" => {
        let there: Vec<String> = job.devices.iter().filter(|d| members.contains(d)).cloned().collect();
        if there.is_empty() {
          return Ok(Next::Done);
        }
        group.remove_own_devices(&self.me, &self.trust, &there)
      }
      _ => {
        if repair > job.was {
          return Ok(Next::Done);
        }
        let mut found = vec![];
        let mut without = vec![];
        for id in job.devices.iter().filter(|d| *d != self.me.id()) {
          match note::<Vec<String>>(&self.me, &format!("keys:{id}"))?.and_then(|mut k| k.pop()) {
            Some(key) => found.push(B64.decode(key).map_err(say)?),
            None => without.push(id.clone()),
          }
        }
        if !without.is_empty() {
          return self.ask_keys(&dock, without, 1);
        }
        for id in &job.devices {
          self.me.set_note(&format!("keys:{id}"), None).map_err(say)?;
        }
        let made = DockGroup::make_repair(&self.me, &self.trust, &group, &found).map_err(say)?;
        return Ok(Next::Confirm(Box::new((made.1, dock, made.0.repair(), 0))));
      }
    };
    Ok(Next::Confirm(Box::new((out.map_err(say)?, dock, repair, epoch))))
  }

  // The hub signed: from here on the change goes out, also after the app was ended.
  fn signed(&mut self, job: &Job, out: &Outgoing, dock: &str, confirmation: &Confirmation) -> Result<(), String> {
    let confirm = serde_json::to_string(confirmation).map_err(say)?;
    let repairs = out.action == "repair";
    let welcome = out.welcome.as_deref().map(frame).transpose().map_err(say)?;
    let body = if repairs { welcome.clone().ok_or("broken-step: no Welcome was made")? } else { frame(&out.commit).map_err(say)? };
    let mut envelope = envelope(dock, if repairs { "welcome" } else { "commit" }, confirmation.repair, if repairs { -1 } else { confirmation.epoch as i64 }, &body);
    envelope["confirm"] = confirm.into();
    let welcome = match (&welcome, &job.hub) {
      (Some(body), Some(hub)) if !repairs => Some(json!({ "device": hub, "nonce": random(), "body": base64::engine::general_purpose::STANDARD.encode(body) })),
      _ => None,
    };
    if out.action == "remove" {
      // Should the device I remove have removed me, this says who was first (6.3).
      set(&self.me, &format!("removal:{dock}"), Some(confirmation))?;
    }
    set(&self.me, &format!("change:{dock}"), Some(&Change { envelope, welcome }))
  }

  /// This device was taken out of a dock, or can no longer tell (`by` is None). By one it had itself removed: it says
  /// so, and the dock stops for all. Who gets it checks that it was so.
  pub fn removed(&mut self, dock: &str, by: Option<&str>) -> Result<(), String> {
    if let Some(by) = by {
      set(&self.me, &format!("out:{dock}"), Some(&by))?;
    }
    let Some(removal) = note::<Confirmation>(&self.me, &format!("removal:{dock}"))?.filter(|r| by.is_none_or(|by| r.devices.iter().any(|d| d == by))) else { return Ok(()) };
    if by.is_none() {
      set(&self.me, &format!("out:{dock}"), Some(&removal.devices.first()))?;
    }
    let contest = Contest::make(&self.me, removal);
    let body = frame(&serde_json::to_vec(&contest).map_err(say)?).map_err(say)?;
    // Here as well: he can still end it from this device.
    self.trust.stopped.insert(dock.to_owned());
    self.trust.save(&self.me).map_err(say)?;
    set(&self.me, &format!("contest:{dock}"), Some(&envelope(dock, "contest", 0, 0, &body)))
  }

  // A number of mine did not come in my own group. An entry that got lost is answered with nothing, so it is told anew.
  pub fn tell_again(&mut self) -> Result<(), String> {
    let Some(mut job) = self.job()?.filter(|j| j.entry.is_some()) else { return Ok(()) };
    job.entry = None;
    set(&self.me, "job", Some(&job))
  }

  // My devices in my own group that a dock of this one lacks: it was made after they came.
  fn absent(&self) -> Result<Vec<(String, Vec<String>)>, String> {
    let Ok(own) = self.own() else { return Ok(vec![]) };
    let mut absent = vec![];
    let docks: Vec<String> = self.mine(&own)?.into_iter().filter(|d| !is_own(d) && !self.trust.stopped.contains(d)).collect();
    for device in here(&self.me, &own)?.members().into_iter().filter(|d| d != self.me.id() && !self.trust.tombstones.contains(d)) {
      let mut lacks = vec![];
      for dock in &docks {
        let group = here(&self.me, dock)?;
        // Not one that has only begun: the other person is not in it yet.
        if group.members().len() > 1 && !group.members().contains(&device) {
          lacks.push(dock.clone());
        }
      }
      if !lacks.is_empty() {
        absent.push((device, lacks));
      }
    }
    Ok(absent)
  }

  // Which device at the hub that is: proven by the code, or else its own word there. A wrong one gets a Welcome it
  // cannot open.
  fn at_hub(&self, id: &str) -> Result<Option<String>, String> {
    if let Some(hub) = note::<String>(&self.me, &format!("hub:{id}"))? {
      return Ok(Some(hub));
    }
    Ok(self.devices.as_array().into_iter().flatten().find(|d| d["dock_id"] == id).and_then(|d| d["id"].as_str().map(str::to_owned)))
  }

  pub fn copy_ended(&mut self, dock: &str, device: &str) -> Result<(), String> {
    let giving: Vec<Giving> = note(&self.me, "giving")?.unwrap_or_default();
    set(&self.me, "giving", Some(&giving.into_iter().filter(|g| g.dock != dock || g.device != device).collect::<Vec<_>>()))
  }
}

const KEYS_APART: u64 = if cfg!(test) { 1 } else { 30 };

impl<L: Line + 'static> Desk<L> {
  // --- the safety code with another device of mine

  async fn own_tell(&self, to: &str, run: &str, said: &Value) -> Result<(), String> {
    self.ask("POST", "/client/docks/own/sas".into(), json!({ "to": to, "run": run, "body": said.to_string() })).await.map(|_| ())
  }

  pub(super) async fn own_steps(&self) -> Result<(), String> {
    let (status, answer) = self.line.call("GET", "/client/docks/own/sas".into(), Value::Null).await?;
    if status != 200 {
      return Ok(());
    }
    let Some(own) = self.own_dock().await? else { return Ok(()) };
    let steps: Vec<(&Value, Value)> = answer["steps"].as_array().into_iter().flatten().map(|step| (step, step["body"].as_str().and_then(|b| serde_json::from_str(b).ok()).unwrap_or_default())).collect();
    for (step, said) in &steps {
      let (Some(run), Some(n), Some(from)) = (step["run"].as_str(), step["n"].as_u64(), step["from"].as_str()) else { continue };
      // Begun and left there before this one looked: not answered, so no try here either, and nothing to warn of.
      if said.get("start").is_some() && steps.iter().any(|(s, said)| s["run"] == run && s["from"] == from && said.get("stop").is_some()) {
        continue;
      }
      let said = said.clone();
      let (r, f, own) = (run.to_owned(), from.to_owned(), own.clone());
      for reply in self.shelves.run(move |s| s.own_step(&own, &r, n, &f, &said)).await? {
        self.own_tell(from, run, &reply).await?;
      }
    }
    self.shelves.run(|s| if s.own_run.as_ref().is_some_and(|r| r.run.over()) { s.own_failed("no-answer") } else { Ok(()) }).await
  }

  // My group's name, as the hub says it: a new device has it from nowhere else, and the code is bound to it.
  async fn own_dock(&self) -> Result<Option<String>, String> {
    self.shelves.run(|s| {
      if let Ok(own) = s.own() {
        return Ok(Some(own));
      }
      for dock in s.me.notes("state:").map_err(say)?.into_iter().filter(|d| is_own(d)) {
        if note::<String>(&s.me, &format!("state:{dock}"))?.as_deref() != Some("undocked") {
          return Ok(Some(dock));
        }
      }
      Ok(None)
    }).await
  }

  /// This device is in my group and begins the code with `device` (its id at the hub), a new one of mine.
  pub async fn approve(&self, device: String) -> Result<(), String> {
    self.sync().await?;
    let peer = device.clone();
    let (run, start) = {
      let _one = self.one.lock().await;
      self.shelves.run(move |s| {
        let own = s.own()?;
        if s.job()?.is_some() {
          return Err("busy".into());
        }
        // One without docked chats, or that never set them up, would never answer.
        if !s.devices.as_array().is_some_and(|all| all.iter().any(|d| d["id"] == peer.as_str() && d["dock_id"].is_string())) {
          return Err("not-set-up".into());
        }
        s.own_failed("begun-again")?;
        let key = warned(&peer);
        if s.count(&key)? > FAILS {
          s.failed(&key, "too-many-codes")?;
          return Err("too-many-codes".into());
        }
        let (run, start) = Run::start(&own, s.info()?);
        let id = random();
        s.own_run = Some(OwnRun { id: id.clone(), peer, dock: own, seen: None, run });
        Ok((id, start))
      }).await?
    };
    self.own_tell(&device, &run, &start).await?;
    self.soon.store(true, Ordering::SeqCst);
    (self.news)(json!({ "kind": "changed" }));
    Ok(())
  }

  /// He leaves the code between his devices. Left before the other device said a word, it does not count as a try:
  /// nothing was given away.
  pub async fn own_stop(&self) -> Result<(), String> {
    let left = {
      let _one = self.one.lock().await;
      self.shelves.run(|s| {
        let Some(r) = s.own_run.take() else { return Ok(None) };
        if r.run.starts && r.seen.is_none() {
          s.uncount(&warned(&r.peer))?;
        }
        Ok(Some((r.peer, r.id)))
      }).await?
    };
    if let Some((peer, run)) = left {
      // Not told, the other one gives up by itself.
      let _ = self.own_tell(&peer, &run, &json!({ "stop": true })).await;
    }
    (self.news)(json!({ "kind": "changed" }));
    Ok(())
  }

  /// His answer to the codes, on either of my two devices.
  pub async fn own_matched(&self, yes: bool) -> Result<(), String> {
    let (peer, run, out) = {
      let _one = self.one.lock().await;
      self.shelves.run(move |s| {
        let r = s.own_run.as_mut().ok_or("no-codes")?;
        let (peer, id) = (r.peer.clone(), r.id.clone());
        let key_package = (!r.run.starts && yes).then(|| s.me.key_package());
        let said = if yes { r.run.matched(key_package) } else { Err("no-match".into()) };
        Ok(match said {
          Ok(said) => {
            let mut out = vec![said];
            out.extend(s.own_finish()?);
            (peer, id, out)
          }
          Err(why) => {
            s.own_failed(&why)?;
            (peer, id, vec![json!({ "stop": true })])
          }
        })
      }).await?
    };
    for said in out {
      self.own_tell(&peer, &run, &said).await?;
    }
    self.sync().await
  }

  // --- one press, then every dock

  /// A device already in my own group comes into the docks made since.
  pub async fn bring(&self, device: String) -> Result<(), String> {
    self.sync().await?;
    self.begin(move |s| {
      let docks = s.absent()?.into_iter().find(|(id, _)| *id == device).ok_or("nothing-waits")?.1;
      let hub = s.at_hub(&device)?.ok_or("not-in-own")?;
      Ok(Job { action: "add".into(), left: docks.clone(), docks, devices: vec![device], waits: true, hub: Some(hub), key_package: None, entry: None, was: 0, tries: 0, why: None })
    }).await
  }

  /// The devices `devices` of mine go out of my group and every dock.
  pub async fn remove(&self, devices: Vec<String>) -> Result<(), String> {
    self.begin(move |s| {
      if devices.is_empty() || devices.iter().any(|d| d == s.me.id()) {
        return Err("not-itself".into());
      }
      let own = s.own()?;
      let mut docks = vec![];
      for dock in s.mine(&own)? {
        if here(&s.me, &dock)?.members().iter().any(|m| devices.contains(m)) {
          docks.push(dock);
        }
      }
      Ok(Job { action: "remove".into(), left: docks.clone(), docks, devices, waits: true, hub: None, key_package: None, entry: None, was: 0, tries: 0, why: None })
    }).await
  }

  /// A dock out of step is made anew, with every device in it but `without` (mine only).
  pub async fn repair(&self, dock: String, without: Vec<String>) -> Result<(), String> {
    self.begin(move |s| {
      let group = here(&s.me, &dock)?;
      let devices: Vec<String> = group.members().into_iter().filter(|d| !without.contains(d) && !s.trust.tombstones.contains(d)).collect();
      if devices.len() < 2 {
        return Err("nobody-left".into());
      }
      Ok(Job { action: "repair".into(), docks: vec![dock.clone()], left: vec![dock], devices, waits: true, hub: None, key_package: None, entry: None, was: group.repair(), tries: 0, why: None })
    }).await
  }

  async fn begin(&self, make: impl FnOnce(&mut Shelf) -> Result<Job, String> + Send + 'static) -> Result<(), String> {
    {
      let _one = self.one.lock().await;
      self.shelves.run(move |s| {
        if s.job()?.is_some() {
          return Err("busy".into());
        }
        let job = make(s)?;
        set(&s.me, "job", Some(&job))
      }).await?;
    }
    self.go_on().await
  }

  /// His press for the act that waits, and on with it.
  pub async fn go_on(&self) -> Result<(), String> {
    let job = self.shelves.run(|s| s.job()?.ok_or_else(|| "nothing-waits".into())).await?;
    let reason = match job.action.as_str() {
      "add" => "add a device of yours to your docked chats, with their history",
      "remove" => "remove a device of yours from your docked chats",
      _ => "make a docked chat anew",
    };
    let act = json!({ "docks": job.docks, "action": job.action, "devices": job.devices });
    let mut what = act.clone();
    what["for"] = "act".into();
    let mut fields = self.pressed(what, None, reason).await?;
    fields.extend(act.as_object().cloned().unwrap_or_default());
    self.ask("POST", "/client/docks/act".into(), fields.into()).await?;
    self.shelves.run(|s| {
      let mut job = s.job()?.ok_or("nothing-waits")?;
      (job.waits, job.why, job.tries) = (false, None, 0);
      set(&s.me, "job", Some(&job))
    }).await?;
    self.sync().await
  }

  /// He does not want it any more. What the hubs took already stays.
  pub async fn give_up(&self) -> Result<(), String> {
    let _one = self.one.lock().await;
    self.shelves.run(|s| set::<Job>(&s.me, "job", None)).await?;
    (self.news)(json!({ "kind": "changed" }));
    Ok(())
  }

  pub(super) async fn work(&self) -> Result<(), String> {
    loop {
      let step = self.shelves.run(|s| {
        let Some(mut job) = s.job()?.filter(|j| !j.waits) else { return Ok(None) };
        let next = match s.next(&mut job) {
          Ok(next) => next,
          Err(why) => {
            (job.waits, job.why) = (true, Some(why));
            Next::Rest
          }
        };
        if matches!(next, Next::Done) {
          job.left = job.left.split_off(1.min(job.left.len()));
          job.tries = 0;
        }
        if matches!(next, Next::Confirm(_)) {
          job.tries += 1;
        }
        let over = job.left.is_empty();
        set(&s.me, "job", (!over).then_some(&job))?;
        if over {
          for id in &job.devices {
            s.me.set_note(&format!("keys:{id}"), None).map_err(say)?;
          }
        }
        Ok((!over).then_some((job, next)))
      }).await?;
      let Some((job, next)) = step else { return Ok(()) };
      match next {
        Next::Done => {}
        Next::Rest => {
          self.soon.store(!job.waits, Ordering::SeqCst);
          return Ok(());
        }
        Next::Post(all) => {
          for (dock, envelope, turn) in all {
            self.posted(&dock, envelope, turn).await?;
          }
        }
        Next::Tell(own, envelope, turn, entry) => {
          self.posted(&own, envelope, turn).await?;
          self.shelves.run(move |s| {
            let Some(mut job) = s.job()? else { return Ok(()) };
            job.entry = Some(entry);
            set(&s.me, "job", Some(&job))
          }).await?;
        }
        Next::Confirm(made) => {
          let (out, dock, repair, epoch) = *made;
          let said = json!({ "dock": dock, "repair": repair, "epoch": epoch, "commit_hash": out.commit_hash, "action": out.action, "devices": out.devices });
          let (status, answer) = self.line.call("POST", "/client/docks/confirm".into(), said.clone()).await?;
          let mut full = said;
          full["signature"] = answer["signature"].clone();
          let confirmation = (status == 200).then(|| serde_json::from_value::<Confirmation>(full).ok()).flatten();
          let id = dock.clone();
          let signed = self.shelves.run(move |s| {
            let Some(confirmation) = confirmation else {
              // The five minutes are over: his press again. What was made is dropped (`change`).
              let mut job = job;
              (job.waits, job.entry) = (true, None);
              set(&s.me, "job", Some(&job))?;
              return Ok(false);
            };
            s.signed(&job, &out, &id, &confirmation).map(|_| true)
          }).await?;
          self.change(&dock).await?;
          if !signed {
            return Ok(());
          }
          // What came first, if this one did not.
          self.mail(&dock).await?;
        }
      }
    }
  }

  // --- the history for a new device of mine

  pub(super) async fn copies(&self) -> Result<(), String> {
    self.shelves.run(|s| {
      if note::<i64>(&s.me, "swept")?.is_some_and(|at| now() - at < DAY) {
        return Ok(());
      }
      docks::expire_copies(&s.me).map_err(say)?;
      set(&s.me, "swept", Some(&now()))
    }).await?;
    let Ok(own) = self.shelves.run(|s| s.own()).await else { return Ok(()) };
    let mine = own.clone();
    let out = self.shelves.run(move |s| {
      let mut out = vec![];
      let mut group = here(&s.me, &mine)?;
      if group.has_pending() {
        return Ok(out);
      }
      let mut giving: Vec<Giving> = note(&s.me, "giving")?.unwrap_or_default();
      let large: Vec<(String, String)> = note(&s.me, "large")?.unwrap_or_default();
      for due in docks::copies_due(&s.me).map_err(say)? {
        if due.bytes > LARGE && !large.contains(&(due.dock.clone(), due.device.clone())) {
          continue;
        }
        let Ok(manifest) = docks::seal_copy(&s.me, &s.trust, &due.dock, &due.device) else { continue };
        giving.push(Giving { id: manifest.id.clone(), dock: due.dock, device: due.device, parts: manifest.parts });
        set(&s.me, "giving", Some(&giving))?;
        set(&s.me, &format!("told:{}", manifest.id), Some(&false))?;
      }
      for g in &giving {
        if note::<bool>(&s.me, &format!("told:{}", g.id))? == Some(false) {
          let body = group.send_copy(&s.me, &g.id).map_err(say)?;
          out.push((g.id.clone(), envelope(&mine, "app", group.repair(), group.epoch() as i64, &body), s.turn()?));
        }
      }
      Ok(out)
    }).await?;
    for (id, envelope, turn) in out {
      self.posted(&own, envelope, turn).await?;
      self.shelves.run(move |s| s.me.set_note(&format!("told:{id}"), None).map_err(say)).await?;
    }
    self.give().await?;
    self.fetch(&own).await?;
    self.late(&own).await
  }

  async fn give(&self) -> Result<(), String> {
    let first = self.shelves.run(|s| {
      let giving: Vec<Giving> = note(&s.me, "giving")?.unwrap_or_default();
      // One after the other: the hub holds one copy for a device at a time. One of no parts is told, and that is all.
      for g in giving.into_iter().filter(|g| g.parts > 0) {
        if docks::copy_part(&s.me, &g.id, 0).is_err() {
          s.copy_ended(&g.dock, &g.device)?; // Closed: taken, removed or too old.
          continue;
        }
        let hub: Option<String> = note(&s.me, &format!("hub:{}", g.device))?;
        return Ok(hub.map(|hub| (g, hub)));
      }
      Ok(None)
    }).await?;
    let Some((g, hub)) = first else { return Ok(()) };
    self.soon.store(true, Ordering::SeqCst);
    let (status, now) = self.line.call("GET", format!("/client/docks/own/copy/{}", g.id), Value::Null).await?;
    let now = if status == 200 { now } else { Value::Null };
    let (want, held) = (now["want"].as_u64().unwrap_or(0), now["held"].as_array().cloned().unwrap_or_default());
    for n in (want..g.parts.min(want + PARTS_AHEAD)).filter(|n| !held.contains(&json!(n))) {
      let id = g.id.clone();
      let part = self.shelves.run(move |s| docks::copy_part(&s.me, &id, n).map_err(say)).await?;
      if self.line.part("PUT", format!("/client/docks/own/copy/{hub}/{}/{n}", g.id), part).await?.0 != 200 {
        break;
      }
      self.moved.store(true, Ordering::SeqCst);
    }
    Ok(())
  }

  async fn fetch(&self, own: &str) -> Result<(), String> {
    let docks = self.shelves.run(|s| s.me.notes("state:").map_err(say)).await?;
    for dock in docks {
      loop {
        let id = dock.clone();
        let Some(wanted) = self.shelves.run(move |s| docks::copy_wanted(&s.me, &id).map_err(say)).await? else { break };
        let part = if wanted.n < wanted.parts {
          let (status, part) = self.line.part("GET", format!("/client/docks/own/copy/{}/{}", wanted.id, wanted.n), vec![]).await?;
          if status != 200 {
            self.soon.store(true, Ordering::SeqCst);
            break;
          }
          self.moved.store(true, Ordering::SeqCst);
          part
        } else {
          vec![]
        };
        let id = dock.clone();
        match self.shelves.run(move |s| docks::take_part(&s.me, &s.trust, &id, wanted.n, &part).map_err(say)).await? {
          Progress::Want(n) if n == wanted.n => break, // Damaged on the way: asked for again at the next look.
          Progress::Want(_) => {}
          Progress::Spoiled => break,
          Progress::Landed => {
            let (id, mine) = (dock.clone(), own.to_owned());
            let told = self.shelves.run(move |s| {
              let mut group = here(&s.me, &mine)?;
              let Ok(body) = group.send_copy_taken(&s.me, &id) else { return Ok(None) };
              Ok(Some((envelope(&mine, "app", group.repair(), group.epoch() as i64, &body), s.turn()?)))
            }).await?;
            if let Some((envelope, turn)) = told {
              self.posted(own, envelope, turn).await?;
            }
          }
        }
      }
    }
    Ok(())
  }

  // Messages only this device can still open, for the new one.
  async fn late(&self, own: &str) -> Result<(), String> {
    loop {
      let mine = own.to_owned();
      let late = self.shelves.run(move |s| {
        let mut group = here(&s.me, &mine)?;
        let Ok(Some(late)) = group.next_late(&s.me) else { return Ok(None) };
        Ok(Some((envelope(&mine, "app", group.repair(), group.epoch() as i64, &late.body), s.turn()?, late)))
      }).await?;
      let Some((envelope, turn, late)) = late else { return Ok(()) };
      self.posted(own, envelope, turn).await?;
      self.shelves.run(move |s| docks::late_sent(&s.me, &late).map_err(say)).await?;
    }
  }

  /// A history of more than 200 MB goes only after his word.
  pub async fn copy_large(&self, dock: String, device: String) -> Result<(), String> {
    self.shelves.run(move |s| {
      let mut large: Vec<(String, String)> = note(&s.me, "large")?.unwrap_or_default();
      large.push((dock, device));
      set(&s.me, "large", Some(&large))
    }).await?;
    self.sync().await
  }
}
