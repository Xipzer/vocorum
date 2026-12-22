//! One device, driven by JSON lines on stdin, for the two-hub test (`tests/dock-two-hubs.test.ts`). Not shipped:
//! the apps call the crate through their own commands. Each line is `{"cmd": ..., ...}`; each answer one line,
//! `{"ok": ...}` or `{"error": "..."}`. Bytes travel as base64 without padding, as on the hub.

use std::collections::HashMap;
use std::io::{BufRead, Write};

use base64::engine::general_purpose::STANDARD_NO_PAD as B64;
use base64::Engine;
use serde_json::{json, Value};
use vocorum_dock::group::{copy_part, copy_wanted, frame, is_own, seal_copy, take_part, undock, unframe, Confirmation, Contest, DockGroup, Entry, Event, Identity, JoinAs, Kind, Outgoing, Progress, Trust};
use vocorum_dock::sas::{Accept, Accepter, Confirmed, DeviceInfo, Established, Key, MacMsg, Start, Starter, StarterWaiting, Verified};
use vocorum_dock::store::DockProvider;

enum Run {
    Starter(Starter),
    Waiting(StarterWaiting),
    Accepter(Accepter),
    Established(Established),
    Confirmed(Confirmed),
}

#[derive(Default)]
struct Device {
    me: Option<Identity>,
    trust: Trust,
    person: String,
    hub_key: String,
    groups: HashMap<String, DockGroup>,
    runs: HashMap<String, Run>,
    verified: HashMap<String, Verified>,
}

type Answer = Result<Value, String>;

fn s<'a>(v: &'a Value, k: &str) -> Result<&'a str, String> {
    v[k].as_str().ok_or_else(|| format!("{k} is required"))
}
fn bytes(v: &Value, k: &str) -> Result<Vec<u8>, String> {
    B64.decode(s(v, k)?.trim_end_matches('=')).map_err(|_| format!("{k} is not base64"))
}
fn parse<T: serde::de::DeserializeOwned>(v: &Value, k: &str) -> Result<T, String> {
    serde_json::from_value(v[k].clone()).map_err(|e| format!("{k}: {e}"))
}
fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn group<'a>(groups: &'a mut HashMap<String, DockGroup>, me: &Identity, v: &Value) -> Result<&'a mut DockGroup, String> {
    let dock = s(v, "dock")?.to_string();
    if !groups.contains_key(&dock) {
        let loaded = DockGroup::load(me, &dock).map_err(err)?.ok_or("no group for this dock")?;
        groups.insert(dock.clone(), loaded);
    }
    Ok(groups.get_mut(&dock).expect("loaded"))
}

fn outgoing(out: &Outgoing) -> Answer {
    Ok(json!({
        "commit": if out.commit.is_empty() { Value::Null } else { B64.encode(frame(&out.commit).map_err(err)?).into() },
        "hash": out.commit_hash,
        "statement": out.statement,
        "action": out.action,
        "devices": out.devices,
        "welcome": out.welcome.as_ref().map(|w| frame(w).map(|f| B64.encode(f))).transpose().map_err(err)?,
    }))
}

fn event(e: Event) -> Value {
    match e {
        Event::Message { from, n, id, text, missing_before } => json!({"kind": "message", "from": from, "n": n, "id": id, "text": text, "missingBefore": missing_before}),
        Event::Commit { by, added, removed } => json!({"kind": "commit", "by": by, "added": added, "removed": removed}),
        Event::Receipt { from, n, ids, from_other_person, missing_before } => json!({"kind": "receipt", "from": from, "n": n, "ids": ids, "fromOtherPerson": from_other_person, "missingBefore": missing_before}),
        Event::Entry { from, dock, kept } => json!({"kind": "entry", "from": from, "dock": dock, "kept": kept}),
        Event::Copy { from, dock, what } => json!({"kind": "copy", "from": from, "dock": dock, "what": what}),
        Event::Told { from, missing_before } => json!({"kind": "told", "from": from, "missingBefore": missing_before}),
        Event::Asked { from, numbers } => json!({"kind": "asked", "from": from, "numbers": numbers}),
        Event::Nothing { from } => json!({"kind": "nothing", "from": from}),
        Event::Again { from, id } => json!({"kind": "again", "from": from, "id": id}),
        Event::Duplicate => json!({"kind": "duplicate"}),
        Event::Ahead => json!({"kind": "ahead"}),
        Event::TooOld => json!({"kind": "too old"}),
        Event::FromRemoved => json!({"kind": "from removed"}),
        Event::OutOfStep { sender, reason } => json!({"kind": "out of step", "sender": sender, "reason": reason}),
    }
}

impl Device {
    fn me(&self) -> Result<&Identity, String> {
        self.me.as_ref().ok_or_else(|| "open first".to_string())
    }

    fn info(&self) -> Result<DeviceInfo, String> {
        let me = self.me()?;
        Ok(DeviceInfo { id: me.id().into(), mls_key: B64.encode(me.signature_key()), hub_key: self.hub_key.clone() })
    }

    fn handle(&mut self, v: &Value) -> Answer {
        match s(v, "cmd")? {
            // The device's own store (SQLCipher) under its key; its person and that person's hub dock key.
            "open" => {
                let key: [u8; 32] = bytes(v, "key")?.try_into().map_err(|_| "key is 32 bytes")?;
                let path = v["path"].as_str().map(std::path::PathBuf::from);
                let me = Identity::open(DockProvider::open(path.as_deref(), &key).map_err(err)?).map_err(err)?;
                self.trust = Trust::load(&me).map_err(err)?;
                self.person = s(v, "person")?.into();
                self.hub_key = s(v, "hubKey")?.into();
                self.trust.pin(&self.person, me.signature_key()).map_err(err)?;
                self.trust.hub_keys.insert(self.person.clone(), self.hub_key.clone());
                self.trust.save(&me).map_err(err)?;
                me.set_info(s(v, "name")?, parse::<Kind>(v, "kind")?).map_err(err)?;
                let answer = json!({"id": me.id(), "mlsKey": B64.encode(me.signature_key())});
                self.me = Some(me);
                Ok(answer)
            }
            "keyPackage" => Ok(json!({"keyPackage": B64.encode(self.me()?.key_package())})),
            // The safety code (section 2): each step's message is what goes in a `sas` envelope.
            "sasStart" => {
                let dock = s(v, "dock")?.to_string();
                let (run, start) = Starter::new(&dock, self.info()?);
                self.runs.insert(dock, Run::Starter(run));
                Ok(json!({"start": start}))
            }
            "sasOnStart" => {
                let start: Start = parse(v, "start")?;
                let dock = start.dock.clone();
                let (run, accept) = Accepter::on_start(start, self.info()?, v["own"].as_bool().unwrap_or(false)).map_err(err)?;
                self.runs.insert(dock, Run::Accepter(run));
                Ok(json!({"accept": accept}))
            }
            "sasOnAccept" => {
                let dock = s(v, "dock")?.to_string();
                let Some(Run::Starter(run)) = self.runs.remove(&dock) else { return Err("no run waiting for an accept".into()) };
                let (waiting, key) = run.on_accept(parse::<Accept>(v, "accept")?).map_err(err)?;
                self.runs.insert(dock, Run::Waiting(waiting));
                Ok(json!({"key": key}))
            }
            "sasOnKey" => {
                let dock = s(v, "dock")?.to_string();
                let key: Key = parse(v, "key")?;
                let (established, reply) = match self.runs.remove(&dock) {
                    Some(Run::Waiting(run)) => (run.on_key(key).map_err(err)?, None),
                    Some(Run::Accepter(run)) => {
                        let (e, k) = run.on_key(key).map_err(err)?;
                        (e, Some(k))
                    }
                    _ => return Err("no run waiting for a key".into()),
                };
                let codes = established.codes();
                let peer = established.peer().clone();
                self.runs.insert(dock, Run::Established(established));
                Ok(json!({"emoji": codes.emoji, "decimals": [codes.decimals.0, codes.decimals.1, codes.decimals.2], "peer": peer, "key": reply}))
            }
            "sasMatch" => {
                let dock = s(v, "dock")?.to_string();
                let Some(Run::Established(run)) = self.runs.remove(&dock) else { return Err("no codes shown".into()) };
                let (confirmed, mac) = run.confirm_match();
                self.runs.insert(dock, Run::Confirmed(confirmed));
                Ok(json!({"mac": mac}))
            }
            "sasMismatch" => {
                let dock = s(v, "dock")?.to_string();
                if let Some(Run::Established(run)) = self.runs.remove(&dock) {
                    run.mismatch();
                }
                Ok(json!({}))
            }
            // The other device's proof: only now are its keys pinned, under its hub's dock key as its person.
            "sasOnMac" => {
                let dock = s(v, "dock")?.to_string();
                let Some(Run::Confirmed(run)) = self.runs.remove(&dock) else { return Err("no run waiting for a proof".into()) };
                let verified = run.on_mac(parse::<MacMsg>(v, "mac")?).map_err(err)?;
                let me = self.me.as_ref().ok_or("open first")?;
                if is_own(&dock) { self.trust.pin_own_verified(me, &verified) } else { self.trust.pin_verified(me, &verified) }.map_err(err)?;
                self.trust.save(self.me()?).map_err(err)?;
                let peer = verified.peer.clone();
                self.verified.insert(dock, verified);
                Ok(json!({"peer": peer}))
            }
            // Rule 7: the inviting device makes the group and adds the other person's verified device.
            "addFirstPeer" => {
                let dock = s(v, "dock")?.to_string();
                let kp = bytes(v, "keyPackage")?;
                let verified = self.verified.get(&dock).ok_or("the safety code is not done")?.clone();
                let me = self.me.as_ref().ok_or("open first")?;
                let mut group = DockGroup::create(me, &dock, 0).map_err(err)?;
                let out = group.add_first_peer(me, &self.trust, &verified, &kp).map_err(err)?;
                self.groups.insert(dock, group);
                outgoing(&out)
            }
            "joinFirst" => {
                let dock = s(v, "dock")?.to_string();
                let welcome = bytes(v, "welcome")?;
                let verified = self.verified.get(&dock).ok_or("the safety code is not done")?.clone();
                let me = self.me.as_ref().ok_or("open first")?;
                let group = DockGroup::join(me, &mut self.trust, &dock, unframe(&welcome).map_err(err)?, JoinAs::First { verified: &verified }).map_err(err)?;
                let members = group.members();
                self.groups.insert(dock, group);
                Ok(json!({"members": members}))
            }
            // My own devices (3.3): the first device makes the self group; an approved one is added by its code.
            "createOwn" => {
                let dock = s(v, "dock")?.to_string();
                let me = self.me.as_ref().ok_or("open first")?;
                self.groups.insert(dock.clone(), DockGroup::create(me, &dock, 0).map_err(err)?);
                Ok(json!({}))
            }
            "addOwnDevice" => {
                let dock = s(v, "dock")?.to_string();
                let kp = bytes(v, "keyPackage")?;
                let verified = self.verified.get(&dock).ok_or("the safety code is not done")?.clone();
                let Device { me, groups, trust, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                outgoing(&group(groups, me, v)?.add_own_device(me, trust, &verified, &kp).map_err(err)?)
            }
            "joinOwn" => {
                let dock = s(v, "dock")?.to_string();
                let welcome = bytes(v, "welcome")?;
                let verified = self.verified.get(&dock).ok_or("the safety code is not done")?.clone();
                let me = self.me.as_ref().ok_or("open first")?;
                let group = DockGroup::join(me, &mut self.trust, &dock, unframe(&welcome).map_err(err)?, JoinAs::OwnFirst { verified: &verified }).map_err(err)?;
                let members = group.members();
                self.groups.insert(dock, group);
                Ok(json!({"members": members}))
            }
            "joinAdded" => {
                let dock = s(v, "dock")?.to_string();
                let welcome = bytes(v, "welcome")?;
                let me = self.me.as_ref().ok_or("open first")?;
                let group = DockGroup::join(me, &mut self.trust, &dock, unframe(&welcome).map_err(err)?, JoinAs::Added).map_err(err)?;
                let members = group.members();
                self.groups.insert(dock, group);
                Ok(json!({"members": members}))
            }
            // An entry for `of`, sealed in the self group `dock`.
            "sendEntry" => {
                let of = s(v, "of")?.to_string();
                let Device { me, groups, trust, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                let entry: Entry = group(groups, me, &json!({"dock": of}))?.entry(trust, s(v, "label").unwrap_or(""));
                Ok(json!({"body": B64.encode(group(groups, me, v)?.send_entry(me, &entry).map_err(err)?)}))
            }
            "addOwnDevices" => {
                let kps = v["keyPackages"].as_array().ok_or("keyPackages is required")?.iter().map(|k| k.as_str().and_then(|k| B64.decode(k).ok()).ok_or("bad key package")).collect::<Result<Vec<_>, _>>()?;
                let Device { me, groups, trust, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                outgoing(&group(groups, me, v)?.add_own_devices(me, trust, &kps).map_err(err)?)
            }
            "removeOwnDevices" => {
                let ids: Vec<String> = parse(v, "devices")?;
                let Device { me, groups, trust, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                outgoing(&group(groups, me, v)?.remove_own_devices(me, trust, &ids).map_err(err)?)
            }
            // A repair (6.4): made from fresh key packages, counted once the ordering hub took it, joined with its confirmation.
            "makeRepair" => {
                let kps = v["keyPackages"].as_array().ok_or("keyPackages is required")?.iter().map(|k| k.as_str().and_then(|k| B64.decode(k).ok()).ok_or("bad key package")).collect::<Result<Vec<_>, _>>()?;
                let Device { me, groups, trust, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                let (next, out) = DockGroup::make_repair(me, trust, group(groups, me, v)?, &kps).map_err(err)?;
                let mut answer = outgoing(&out)?;
                answer["repair"] = next.repair().into();
                Ok(answer)
            }
            "repairTaken" => {
                let dock = s(v, "dock")?.to_string();
                let me = self.me.as_ref().ok_or("open first")?;
                let mut next = DockGroup::load_candidate(me, &dock).map_err(err)?.ok_or("no repair waits")?;
                next.repair_taken(me, &mut self.trust).map_err(err)?;
                self.groups.insert(dock, next);
                Ok(json!({}))
            }
            "dropRepair" => {
                DockGroup::drop_repair(self.me()?, s(v, "dock")?).map_err(err)?;
                Ok(json!({}))
            }
            "joinRepair" => {
                let dock = s(v, "dock")?.to_string();
                let (welcome, confirmation) = (bytes(v, "welcome")?, parse::<Confirmation>(v, "confirm")?);
                let Device { me, groups, trust, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                let previous = group(groups, me, v)?;
                let next = DockGroup::join(me, trust, &dock, unframe(&welcome).map_err(err)?, JoinAs::Repair { previous, confirmation: &confirmation }).map_err(err)?;
                let members = next.members();
                groups.insert(dock, next);
                Ok(json!({"members": members}))
            }
            // My confirmed removal of the device that removed me (6.3), and the same as it came from another device.
            "contest" => Ok(json!({"contest": Contest::make(self.me()?, parse(v, "removal")?)})),
            "applyContest" => {
                let Device { me, trust, .. } = self;
                Ok(json!({"held": parse::<Contest>(v, "contest")?.apply(me.as_ref().ok_or("open first")?, trust).map_err(err)?}))
            }
            "outbox" => Ok(json!({"ids": self.me()?.store().outbox(s(v, "dock")?).map_err(err)?.iter().map(|q| q.id.clone()).collect::<Vec<_>>()})),
            "receipt" => {
                let ids: Vec<String> = parse(v, "ids")?;
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                Ok(json!({"body": B64.encode(group(groups, me, v)?.send_receipt(me, &ids).map_err(err)?)}))
            }
            "messages" => Ok(json!({"messages": self.me()?.store().messages(s(v, "dock")?).map_err(err)?.iter().map(|m| json!({"text": m.text, "copiedFrom": m.copied_from})).collect::<Vec<_>>()})),
            // The history copy (3.5): sealed for `device`, told in the self group `own`, taken part by part.
            "sealCopy" => {
                let manifest = seal_copy(self.me()?, &self.trust, s(v, "dock")?, s(v, "device")?).map_err(err)?;
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                let body = group(groups, me, &json!({"dock": s(v, "own")?}))?.send_copy(me, &manifest.id).map_err(err)?;
                Ok(json!({"id": manifest.id, "parts": manifest.parts, "body": B64.encode(body)}))
            }
            "copyPart" => Ok(json!({"part": B64.encode(copy_part(self.me()?, s(v, "id")?, v["n"].as_u64().ok_or("n is required")?).map_err(err)?)})),
            "copyWanted" => Ok(copy_wanted(self.me()?, s(v, "dock")?).map_err(err)?.map(|w| json!({"id": w.id, "from": w.from, "n": w.n, "parts": w.parts})).unwrap_or(Value::Null)),
            "takePart" => Ok(match take_part(self.me()?, &self.trust, s(v, "dock")?, v["n"].as_u64().ok_or("n is required")?, &bytes(v, "part")?).map_err(err)? {
                Progress::Want(n) => json!({"want": n}),
                Progress::Landed => json!({"landed": true}),
                Progress::Spoiled => json!({"spoiled": true}),
            }),
            "copyTaken" => {
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                Ok(json!({"body": B64.encode(group(groups, me, &json!({"dock": s(v, "own")?}))?.send_copy_taken(me, s(v, "dock")?).map_err(err)?)}))
            }
            "undock" => {
                let dock = s(v, "dock")?.to_string();
                self.groups.remove(&dock);
                let me = self.me.as_ref().ok_or("open first")?;
                undock(me, &mut self.trust, &dock).map_err(err)?;
                Ok(json!({}))
            }
            "trust" => Ok(json!({"pins": self.trust.pins.keys().collect::<Vec<_>>(), "tombstones": self.trust.tombstones})),
            "refresh" => {
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                outgoing(&group(groups, me, v)?.refresh(me).map_err(err)?)
            }
            "merge" => {
                let Device { me, groups, trust, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                group(groups, me, v)?.merge_pending(me, trust).map_err(err)?;
                Ok(json!({}))
            }
            "drop" => {
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                group(groups, me, v)?.drop_pending(me).map_err(err)?;
                Ok(json!({}))
            }
            "send" => {
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                Ok(json!({"body": B64.encode(group(groups, me, v)?.send(me, s(v, "id")?, s(v, "text")?).map_err(err)?)}))
            }
            // This device's name and type, sealed (6e): due until the hub has it.
            "tell" => {
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                let (n, body) = group(groups, me, v)?.tell(me).map_err(err)?;
                Ok(json!({"n": n, "body": B64.encode(body)}))
            }
            "tellSent" => {
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                group(groups, me, v)?.tell_sent(me, v["n"].as_u64().ok_or("n is required")?).map_err(err)?;
                Ok(json!({}))
            }
            // Numbers that did not come, asked of `of`, and the answer to one (rule 6).
            "askAgain" => {
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                Ok(json!({"body": B64.encode({ let g = group(groups, me, v)?; let of = s(v, "of")?; let n = g.askable(of, &Default::default()); g.ask_again(me, of, n) }.map_err(err)?)}))
            }
            "answer" => {
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                Ok(json!({"body": B64.encode(group(groups, me, v)?.answer(me, v["n"].as_u64().ok_or("n is required")?).map_err(err)?)}))
            }
            "receive" => {
                let body = bytes(v, "body")?;
                let confirmation: Option<Confirmation> = if v["confirm"].is_null() { None } else { Some(parse(v, "confirm")?) };
                let Device { me, groups, trust, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                Ok(json!({"event": event(group(groups, me, v)?.receive(me, trust, &body, confirmation.as_ref()).map_err(err)?)}))
            }
            "state" => {
                let Device { me, groups, .. } = self;
                let me = me.as_ref().ok_or("open first")?;
                let g = group(groups, me, v)?;
                Ok(json!({"epoch": g.epoch(), "repair": g.repair(), "members": g.members(), "pendingHash": g.pending_hash(), "tellDue": g.tell_due(), "told": g.told().iter().map(|(id, t)| (id.clone(), json!({"name": t.name, "kind": t.kind}))).collect::<serde_json::Map<_, _>>()}))
            }
            other => Err(format!("unknown command {other}")),
        }
    }
}

fn main() {
    let mut device = Device::default();
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let answer = match serde_json::from_str::<Value>(&line) {
            Ok(v) => device.handle(&v),
            Err(_) => Err("not JSON".into()),
        };
        let text = match answer {
            Ok(ok) => json!({"ok": ok}),
            Err(e) => json!({"error": e}),
        };
        if writeln!(out, "{text}").and_then(|_| out.flush()).is_err() {
            break;
        }
    }
}
