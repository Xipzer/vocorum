//! One device, driven by JSON lines on stdin, for the two-hub test (`tests/dock-two-hubs.test.ts`). Not shipped:
//! the apps call the crate through their own commands. Each line is `{"cmd": ..., ...}`; each answer one line,
//! `{"ok": ...}` or `{"error": "..."}`. Bytes travel as base64 without padding, as on the hub.

use std::collections::HashMap;
use std::io::{BufRead, Write};

use base64::engine::general_purpose::STANDARD_NO_PAD as B64;
use base64::Engine;
use serde_json::{json, Value};
use vocorum_dock::group::{frame, is_own, undock, unframe, Confirmation, DockGroup, Entry, Event, Identity, JoinAs, Outgoing, Trust};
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

    fn info(&self, v: &Value) -> Result<DeviceInfo, String> {
        let me = self.me()?;
        Ok(DeviceInfo { id: me.id().into(), name: s(v, "name")?.into(), kind: s(v, "kind")?.into(), mls_key: B64.encode(me.signature_key()), hub_key: self.hub_key.clone() })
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
                let answer = json!({"id": me.id(), "mlsKey": B64.encode(me.signature_key())});
                self.me = Some(me);
                Ok(answer)
            }
            "keyPackage" => Ok(json!({"keyPackage": B64.encode(self.me()?.key_package())})),
            // The safety code (section 2): each step's message is what goes in a `sas` envelope.
            "sasStart" => {
                let dock = s(v, "dock")?.to_string();
                let (run, start) = Starter::new(&dock, self.info(v)?);
                self.runs.insert(dock, Run::Starter(run));
                Ok(json!({"start": start}))
            }
            "sasOnStart" => {
                let start: Start = parse(v, "start")?;
                let dock = start.dock.clone();
                let (run, accept) = Accepter::on_start(start, self.info(v)?, v["own"].as_bool().unwrap_or(false)).map_err(err)?;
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
                Ok(json!({"epoch": g.epoch(), "repair": g.repair(), "members": g.members()}))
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
