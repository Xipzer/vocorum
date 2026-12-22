//! One dock's MLS group on one device (`dock-protocol.md` sections 3, 6 and 11).
//!
//! openmls does the cryptography. This file decides only what a device accepts: the allow-list of 3.1, the hub's
//! confirmation of 3.2, the pinned devices and tombstones, the four answers to a message that will not decrypt,
//! and message numbers inside the encryption. It makes no cryptographic construction of its own.

use std::collections::{BTreeMap, BTreeSet};

use base64::engine::general_purpose::{STANDARD_NO_PAD as B64, URL_SAFE_NO_PAD as B64URL};
use base64::Engine;
use openmls::prelude::tls_codec::{Deserialize as _, Serialize as _};
use openmls_traits::crypto::OpenMlsCrypto as _;
use openmls_traits::signatures::Signer as _;
use openmls_traits::types::SignatureScheme;
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_traits::OpenMlsProvider;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use vodozemac::{Ed25519PublicKey, Ed25519Signature};

use crate::sas::{fields, Verified};
use crate::store::{DockProvider, StoreError, StoredMessage};

mod copy;
pub use copy::{copied, copies_due, copy_part, copy_wanted, expire_copies, late_sent, seal_copy, take_part, Due, Late, Manifest, Progress, Wanted, COPY_MAX, PART, SEALED_PART};

mod told;
pub use told::{Kind, Told};

pub const CIPHERSUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;
const MAX_PAST_EPOCHS: usize = 5;
/// How far a repair may skip ahead: nobody can use up the numbers.
const REPAIR_AHEAD: u64 = 1000;
const OTHER_PERSON: DockError = DockError::Refused("a device of another person");
const STOPPED: DockError = DockError::Refused("stopped: compare the safety code again");
const CONFIRM_LABEL: &str = "vocorum-dock-confirm-v1";
const CONTEST_LABEL: &str = "vocorum-dock-contest-v1";
const BODY_MIN: usize = 256;
pub const BODY_MAX: usize = 64 * 1024;

pub type DeviceId = String;

/// A dock id that begins so is the self group of one person (3.3); no other dock may (Reviewer, 22 Dec).
pub const OWN_PREFIX: &str = "self-";

pub fn is_own(dock: &str) -> bool {
    dock.starts_with(OWN_PREFIX)
}

/// What my other device tells a new one of a dock it is not in yet (3.3, step 4): one whole entry, never merged. A
/// later entry for the same dock replaces it; for a dock the device is in, it changes nothing (Reviewer, 22 Dec).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub dock: String,
    pub repair: u64,
    pub epoch: u64,
    pub hub_keys: BTreeMap<String, String>,
    pub pins: BTreeMap<DeviceId, Pin>,
    pub tombstones: BTreeSet<DeviceId>,
    /// The names and types its devices told there, and whether the other person's told at all (`DockGroup::may_write`).
    #[serde(default)]
    pub told: BTreeMap<DeviceId, Told>,
    #[serde(default)]
    pub heard: bool,
    pub label: String,
}

/// An entry as kept until its Welcome comes, with the device that sent it: only that device may add me to the dock.
#[derive(Serialize, Deserialize)]
struct Held {
    from: DeviceId,
    entry: Entry,
}

fn entry_key(dock: &str) -> String {
    format!("entry:{dock}")
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DockError {
    #[error("not allowed: {0}")]
    Refused(&'static str),
    #[error("malformed")]
    Malformed,
    #[error("too long")]
    TooLong,
    #[error("openmls: {0}")]
    Mls(String),
    #[error("store: {0}")]
    Store(String),
}

impl From<StoreError> for DockError {
    fn from(e: StoreError) -> Self {
        DockError::Store(e.to_string())
    }
}

impl From<rusqlite::Error> for DockError {
    fn from(e: rusqlite::Error) -> Self {
        DockError::Store(e.to_string())
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn mls<E: std::fmt::Debug>(e: E) -> DockError {
    DockError::Mls(format!("{e:?}"))
}

/// A device id is the hash of its signature key: nothing a hub gives out, nothing a credential claims (rule 8).
pub fn device_id(signature_key: &[u8]) -> DeviceId {
    B64URL.encode(Sha256::digest(signature_key))
}

pub fn hash_b64url(bytes: &[u8]) -> String {
    B64URL.encode(Sha256::digest(bytes))
}

/// This device: its signature key, and a credential that holds only its id (rule 9: no name in a key package).
pub struct Identity {
    pub(crate) provider: DockProvider,
    pub(crate) signer: SignatureKeyPair,
    credential: CredentialWithKey,
    id: DeviceId,
}

impl Identity {
    /// This device's identity in its store: made once, at the first open, then read back.
    pub fn open(provider: DockProvider) -> Result<Self, DockError> {
        let signer = match provider.meta("signature_key")? {
            Some(public) => SignatureKeyPair::read(provider.storage(), &public, CIPHERSUITE.signature_algorithm()).ok_or(DockError::Store("signature key missing".into()))?,
            None => {
                let signer = SignatureKeyPair::new(CIPHERSUITE.signature_algorithm()).map_err(mls)?;
                provider.atomic(|| -> Result<(), DockError> {
                    signer.store(provider.storage()).map_err(mls)?;
                    provider.set_meta("signature_key", signer.public())?;
                    Ok(())
                })?;
                signer
            }
        };
        let id = device_id(signer.public());
        let credential = CredentialWithKey { credential: BasicCredential::new(id.clone().into_bytes()).into(), signature_key: signer.public().into() };
        let me = Self { provider, signer, credential, id };
        expire_copies(&me)?;
        Ok(me)
    }

    /// A device in an in-memory store, for tests.
    #[cfg(test)]
    pub fn new() -> Self {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).expect("random");
        Self::open(DockProvider::open(None, &key).expect("store")).expect("identity")
    }

    pub fn store(&self) -> &DockProvider {
        &self.provider
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn signature_key(&self) -> &[u8] {
        self.signer.public()
    }

    /// What the app keeps beside the docks, sealed like all else in here: where it is in the mail, a change on its way.
    pub fn note(&self, key: &str) -> Result<Option<Vec<u8>>, DockError> {
        Ok(self.provider.meta(&format!("app:{key}"))?)
    }

    pub fn set_note(&self, key: &str, value: Option<&[u8]>) -> Result<(), DockError> {
        let key = format!("app:{key}");
        Ok(match value {
            Some(value) => self.provider.set_meta(&key, value)?,
            None => self.provider.delete_meta(&key)?,
        })
    }

    /// What follows `prefix` in the keys of the notes there are.
    pub fn notes(&self, prefix: &str) -> Result<Vec<String>, DockError> {
        let prefix = format!("app:{prefix}");
        let keys = self.provider.meta_keys()?;
        Ok(keys.into_iter().filter_map(|k| k.strip_prefix(&prefix).map(str::to_owned)).collect())
    }

    /// The other device of a dock, proven by its safety code, kept until its group is there: the Welcome can come after
    /// the app was shut.
    pub fn keep_verified(&self, verified: &Verified) -> Result<(), DockError> {
        let peer = serde_json::to_vec(&verified.peer).map_err(|_| DockError::Malformed)?;
        Ok(self.provider.set_meta(&format!("verified:{}", verified.dock), &peer)?)
    }

    pub fn kept_verified(&self, dock: &str) -> Result<Option<Verified>, DockError> {
        let Some(peer) = self.provider.meta(&format!("verified:{dock}"))? else { return Ok(None) };
        Ok(Some(Verified { dock: dock.into(), peer: serde_json::from_slice(&peer).map_err(|_| DockError::Malformed)? }))
    }

    pub fn drop_verified(&self, dock: &str) -> Result<(), DockError> {
        Ok(self.provider.delete_meta(&format!("verified:{dock}"))?)
    }

    /// An ordinary, single-use key package, never a last-resort one (6.4).
    pub fn key_package(&self) -> Vec<u8> {
        let bundle = KeyPackage::builder().build(CIPHERSUITE, &self.provider, &self.signer, self.credential.clone()).expect("key package");
        MlsMessageOut::from(bundle.key_package().clone()).to_bytes().expect("serialise")
    }
}

/// What this device trusts: devices pinned by the safety code or added by their own person, the devices that were
/// removed, each person's hub dock key, and the highest repair number seen.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Trust {
    pub pins: BTreeMap<DeviceId, Pin>,
    pub tombstones: BTreeSet<DeviceId>,
    pub hub_keys: BTreeMap<String, String>,
    pub highest_repair: BTreeMap<String, u64>,
    /// Who removed each removed device: a contest must name its remover (6.3).
    pub removed_by: BTreeMap<DeviceId, DeviceId>,
    /// Docks stopped by a contest, until a new safety code (6.3).
    pub stopped: BTreeSet<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pin {
    pub person: String,
    pub signature_key: Vec<u8>,
}

impl Trust {
    pub fn load(me: &Identity) -> Result<Self, DockError> {
        Ok(match me.provider.meta("trust")? {
            Some(bytes) => serde_json::from_slice(&bytes).map_err(|_| DockError::Malformed)?,
            None => Self::default(),
        })
    }

    pub fn save(&self, me: &Identity) -> Result<(), DockError> {
        me.provider.set_meta("trust", &serde_json::to_vec(self).map_err(|_| DockError::Malformed)?)?;
        Ok(())
    }

    /// A pinned device never changes its person: its person's hub confirms its changes in every dock, so whoever could
    /// take it over could also remove it, and cut off the dock it really belongs to.
    pub fn pin(&mut self, person: &str, signature_key: &[u8]) -> Result<DeviceId, DockError> {
        let id = device_id(signature_key);
        if self.pins.get(&id).is_some_and(|p| p.person != person) {
            return Err(OTHER_PERSON);
        }
        self.pins.insert(id.clone(), Pin { person: person.to_owned(), signature_key: signature_key.to_vec() });
        Ok(id)
    }

    /// Pins the other device of a dock after the safety code. Its person is its hub's dock key. That key is only what
    /// the other device says of itself, so one that names my own hub's is refused: it would count as mine.
    pub fn pin_verified(&mut self, me: &Identity, verified: &Verified) -> Result<DeviceId, DockError> {
        if is_own(&verified.dock) {
            return Err(DockError::Refused("a safety code for my own devices"));
        }
        let mine = self.pins.get(me.id()).and_then(|p| self.hub_keys.get(&p.person)).and_then(|k| Ed25519PublicKey::from_base64(k).ok()).ok_or(DockError::Refused("this device is not pinned"))?;
        let theirs = Ed25519PublicKey::from_base64(&verified.peer.hub_key).map_err(|_| DockError::Malformed)?;
        if theirs == mine {
            return Err(DockError::Refused("names my own hub"));
        }
        let key = B64.decode(&verified.peer.mls_key).map_err(|_| DockError::Malformed)?;
        let person = theirs.to_base64();
        let id = self.pin(&person, &key)?;
        self.hub_keys.insert(person.clone(), person);
        Ok(id)
    }

    /// Pins a device of my own after the safety code for my own devices (3.3): it must name my own hub's key.
    pub fn pin_own_verified(&mut self, me: &Identity, verified: &Verified) -> Result<DeviceId, DockError> {
        let key = self.own_key(me, verified)?;
        self.pin(&self.mine(me)?, &key)
    }

    /// The key a safety code for my own devices covered, if the device names my own hub's key.
    fn own_key(&self, me: &Identity, verified: &Verified) -> Result<Vec<u8>, DockError> {
        if !is_own(&verified.dock) {
            return Err(DockError::Refused("not a safety code for my own devices"));
        }
        let mine = self.hub_keys.get(&self.mine(me)?).and_then(|k| Ed25519PublicKey::from_base64(k).ok()).ok_or(DockError::Refused("no hub key of mine"))?;
        if Ed25519PublicKey::from_base64(&verified.peer.hub_key).ok() != Some(mine) {
            return Err(DockError::Refused("names another hub"));
        }
        B64.decode(&verified.peer.mls_key).map_err(|_| DockError::Malformed)
    }

    fn mine(&self, me: &Identity) -> Result<String, DockError> {
        self.pins.get(me.id()).map(|p| p.person.clone()).ok_or(DockError::Refused("this device is not pinned"))
    }

    fn live(&self, id: &str, signature_key: &[u8]) -> Option<&Pin> {
        if self.tombstones.contains(id) || device_id(signature_key) != id {
            return None;
        }
        self.pins.get(id).filter(|p| p.signature_key == signature_key)
    }
}

/// The hub's signed statement that its person confirmed this change with a passkey (3.2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Confirmation {
    pub dock: String,
    pub repair: u64,
    pub epoch: u64,
    pub commit_hash: String,
    pub action: String,
    pub devices: Vec<DeviceId>,
    pub signature: String,
}

impl Confirmation {
    pub fn statement(dock: &str, repair: u64, epoch: u64, commit_hash: &str, action: &str, devices: &[DeviceId]) -> String {
        let mut sorted: Vec<&str> = devices.iter().map(String::as_str).collect();
        sorted.sort_unstable();
        let (repair, epoch) = (repair.to_string(), epoch.to_string());
        let mut parts = vec![dock, repair.as_str(), epoch.as_str(), commit_hash, action];
        parts.extend(sorted);
        fields(CONFIRM_LABEL, &parts)
    }

    fn check(&self, hub_key: &str, dock: &str, repair: u64, epoch: u64, commit_hash: &str, action: &str, devices: &BTreeSet<DeviceId>) -> bool {
        let listed: BTreeSet<DeviceId> = self.devices.iter().cloned().collect();
        if self.dock != dock || self.repair != repair || self.epoch != epoch || self.commit_hash != commit_hash || self.action != action || &listed != devices || listed.len() != self.devices.len() {
            return false;
        }
        self.signed_by(hub_key)
    }

    fn signed_by(&self, hub_key: &str) -> bool {
        let (Ok(key), Ok(signature)) = (Ed25519PublicKey::from_base64(hub_key), Ed25519Signature::from_base64(&self.signature)) else { return false };
        key.verify(Self::statement(&self.dock, self.repair, self.epoch, &self.commit_hash, &self.action, &self.devices).as_bytes(), &signature).is_ok()
    }
}

/// A device that was removed by a device it had itself removed, with its own hub's confirmation, says so (6.3).
/// Signed with its pinned device key under its own label (section 11, rule 10). Checked by the friend's devices and
/// by its own person's other devices; if it holds, the dock stops for both people until a new safety code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Contest {
    pub dock: String,
    pub device: DeviceId,
    pub removal: Confirmation,
    pub signature: String,
}

impl Contest {
    fn content(dock: &str, device: &str, removal: &Confirmation) -> Vec<u8> {
        let removal = serde_json::to_string(removal).expect("serialise");
        fields(CONTEST_LABEL, &[dock, device, &removal]).into_bytes()
    }

    fn sign_content(content: Vec<u8>) -> Vec<u8> {
        SignContent::new(CONTEST_LABEL, content.into()).tls_serialize_detached().expect("serialise")
    }

    /// Made by the removed device from its own confirmed removal of the device that removed it.
    pub fn make(me: &Identity, removal: Confirmation) -> Self {
        let content = Self::sign_content(Self::content(&removal.dock, me.id(), &removal));
        let signature = me.signer.sign(&content).expect("sign");
        Self { dock: removal.dock.clone(), device: me.id().into(), removal, signature: B64.encode(signature) }
    }

    /// Checks the contest; if it holds, this dock stops on this device. Returns whether it held.
    pub fn apply(&self, me: &Identity, trust: &mut Trust) -> Result<bool, DockError> {
        if !self.holds(me, trust) {
            return Ok(false);
        }
        trust.stopped.insert(self.dock.clone());
        trust.save(me)?;
        Ok(true)
    }

    fn holds(&self, me: &Identity, trust: &Trust) -> bool {
        let Some(pin) = trust.pins.get(&self.device) else { return false };
        if device_id(&pin.signature_key) != self.device || self.removal.dock != self.dock || self.removal.action != "remove" {
            return false;
        }
        let Ok(signature) = B64.decode(&self.signature) else { return false };
        let content = Self::sign_content(Self::content(&self.dock, &self.device, &self.removal));
        if me.provider.crypto().verify_signature(SignatureScheme::ED25519, &content, &pin.signature_key, &signature).is_err() {
            return false;
        }
        let Some(hub_key) = trust.hub_keys.get(&pin.person) else { return false };
        if !self.removal.signed_by(hub_key) {
            return false;
        }
        // The removal names the device that removed this one, and that device is of the same person.
        let Some(remover) = trust.removed_by.get(&self.device) else { return false };
        if !self.removal.devices.contains(remover) || trust.pins.get(remover).map(|p| &p.person) != Some(&pin.person) {
            return false;
        }
        true
    }
}

/// How a device comes into a dock's group.
pub enum JoinAs<'a> {
    /// The first group, after the safety code: the inviting device and this one (rule 7). Only with the other
    /// device's codes matched and its MAC checked: the Welcome's maker and the only other member must be that very
    /// key, because a hub can make up a Welcome (Reviewer, 22 Dec).
    First { verified: &'a Verified },
    /// Into my self group, after the safety code for my own devices (3.3, step 3): the Welcome's maker must be the key
    /// that code covered. The other members are pinned as mine in the same step, unless one is removed or another's.
    OwnFirst { verified: &'a Verified },
    /// A new device of its own person, added with 3.3. All members are pinned through the self group.
    Added,
    /// A repair (6.4): this device was in the dock and its last group is `previous`.
    Repair { previous: &'a DockGroup, confirmation: &'a Confirmation },
}

/// What a device makes for the hub: the commit, the statement its own hub signs after the passkey, and a Welcome
/// when devices were added.
#[derive(Debug, Clone)]
pub struct Outgoing {
    pub commit: Vec<u8>,
    pub commit_hash: String,
    pub statement: String,
    pub action: &'static str,
    pub devices: Vec<DeviceId>,
    pub welcome: Option<Vec<u8>>,
}

/// What came in, after the rules.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Message { from: DeviceId, n: u64, id: String, text: String, missing_before: u64 },
    Commit { by: DeviceId, added: Vec<DeviceId>, removed: Vec<DeviceId> },
    /// A receipt for messages. It counts as "delivered" only from a device of the other person (6.4).
    Receipt { from: DeviceId, n: u64, ids: Vec<String>, from_other_person: bool, missing_before: u64 },
    /// An entry from another device of mine, in the self group: `kept` when it is for a dock this device is not in.
    Entry { from: DeviceId, dock: String, kept: bool },
    /// About a history copy, from another device of mine, in the self group (3.5): `what` says what came of it.
    Copy { from: DeviceId, dock: String, what: &'static str },
    /// A device told its name and type: see `DockGroup::told`. Neither shown in the chat nor alerted.
    Told { from: DeviceId, missing_before: u64 },
    /// These numbers of mine did not come: `DockGroup::answer` each.
    Asked { from: DeviceId, numbers: Vec<u64> },
    /// Nothing for this device: a number that held nothing to show, or a question to another device.
    Nothing { from: DeviceId },
    /// A message this device has already, sealed anew: its sender has no receipt for it. Nothing shown.
    Again { from: DeviceId, id: String },
    /// The same message twice: dropped, nothing shown.
    Duplicate,
    /// From an epoch that is not here yet: keep it until its commit is (rule 5).
    Ahead,
    /// Too old to read: ask the sender for it again (rule 5).
    TooOld,
    /// From a removed device, after its removal: not shown, only counted.
    FromRemoved,
    /// Right epoch, wrong key, or a commit the rules refuse: the dock is out of step. Names the sender if known.
    OutOfStep { sender: Option<DeviceId>, reason: &'static str },
}

#[derive(Default, Serialize, Deserialize)]
struct Payload {
    n: u64,
    /// The sender's last number before the newest device came in (`DockGroup::before`).
    #[serde(default)]
    b: u64,
    id: String,
    t: String,
    /// A receipt: the ids of messages this device has taken. Numbered like messages, so a left-out receipt shows too.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    r: Vec<String>,
    /// An entry (3.3, step 4): only in the self group.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    s: Option<Entry>,
    /// About a history copy (3.5): only in the self group.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    c: Option<copy::Wire>,
    /// The sender's own name and type.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    d: Option<told::Tell>,
    /// Numbers asked for again (rule 6).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    q: Option<told::Ask>,
    p: String,
}

fn is_message_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128
}

fn seal_payload(n: u64, b: u64, id: &str, text: &str, receipt: &[String], entry: Option<&Entry>) -> Result<Vec<u8>, DockError> {
    seal_with(&Payload { n, b, id: id.into(), t: text.into(), r: receipt.to_vec(), s: entry.cloned(), ..Default::default() })
}

/// Plain text inside the encryption, padded to a size bucket so the ciphertext tells only the bucket.
fn seal_with(payload: &Payload) -> Result<Vec<u8>, DockError> {
    let bare = serde_json::to_vec(payload).map_err(|_| DockError::Malformed)?;
    let mut bucket = (bare.len().max(BODY_MIN / 2)).next_power_of_two();
    // A late message is one that fitted, with its sender around it: it gets the room up to a whole body.
    if payload.c.is_some() && bucket > BODY_MAX / 2 {
        bucket = BODY_MAX - 1024;
    } else if bucket > BODY_MAX / 2 {
        return Err(DockError::TooLong);
    }
    let pad = "0".repeat(bucket.checked_sub(bare.len()).ok_or(DockError::TooLong)?);
    // The padding is the last field and was empty: it goes between its quotes.
    let mut out = bare;
    let end = out.len() - 2;
    out.splice(end..end, pad.into_bytes());
    Ok(out)
}

/// The envelope body: the MLS message's length, the message, zeros up to the next power of two (at least 256).
pub fn frame(mls: &[u8]) -> Result<Vec<u8>, DockError> {
    let size = (mls.len() + 4).max(BODY_MIN).next_power_of_two();
    if size > BODY_MAX {
        return Err(DockError::TooLong);
    }
    let mut out = Vec::with_capacity(size);
    out.extend((mls.len() as u32).to_be_bytes());
    out.extend(mls);
    out.resize(size, 0);
    Ok(out)
}

pub fn unframe(body: &[u8]) -> Result<&[u8], DockError> {
    if body.len() < 4 {
        return Err(DockError::Malformed);
    }
    let len = u32::from_be_bytes(body[..4].try_into().unwrap()) as usize;
    body.get(4..4 + len).ok_or(DockError::Malformed)
}

/// The group id: the dock id, then the repair number (rule 1).
pub fn group_id(dock: &str, repair: u64) -> GroupId {
    let mut id = dock.as_bytes().to_vec();
    id.push(b'/');
    id.extend(repair.to_be_bytes());
    GroupId::from_slice(&id)
}

fn parse_group_id(id: &GroupId) -> Option<(String, u64)> {
    let bytes = id.as_slice();
    let split = bytes.len().checked_sub(9)?;
    if bytes.get(split) != Some(&b'/') {
        return None;
    }
    let dock = String::from_utf8(bytes[..split].to_vec()).ok()?;
    Some((dock, u64::from_be_bytes(bytes[split + 1..].try_into().ok()?)))
}

fn create_config() -> MlsGroupCreateConfig {
    MlsGroupCreateConfig::builder()
        .ciphersuite(CIPHERSUITE)
        .wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
        .max_past_epochs(MAX_PAST_EPOCHS)
        .use_ratchet_tree_extension(true)
        .build()
}

fn join_config() -> MlsGroupJoinConfig {
    MlsGroupJoinConfig::builder()
        .wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
        .max_past_epochs(MAX_PAST_EPOCHS)
        .use_ratchet_tree_extension(true)
        .build()
}

fn member_id(credential: &Credential, signature_key: &[u8]) -> Option<DeviceId> {
    let claimed = String::from_utf8(credential.serialized_content().to_vec()).ok()?;
    (claimed == device_id(signature_key)).then_some(claimed)
}

pub struct DockGroup {
    group: MlsGroup,
    dock: String,
    repair: u64,
    sent: u64,
    received: BTreeMap<DeviceId, u64>,
    /// Numbers of each sender that were skipped and have not come yet: asked for again, cleared when they come.
    missing: BTreeMap<DeviceId, BTreeSet<u64>>,
    /// This device's last number before the newest device came in: that one cannot read up to there, nor miss it.
    before: u64,
    /// Added to a group that was already talking: what each sender wrote before is not missing here.
    late: bool,
    pending: Option<(String, Vec<DeviceId>)>,
    pending_hash: Option<String>,
    history: Vec<Taken>,
    /// The highest epoch mail named that this device is not in yet: until it is, it sends nothing (6.2).
    behind: u64,
    /// What the devices told of themselves, whether the other person's ever did, the numbers I told mine under, and my
    /// last number when I had to tell it (again).
    told: BTreeMap<DeviceId, Told>,
    heard: bool,
    tells: BTreeSet<u64>,
    tell_after: Option<u64>,
    /// My last number when each device came in later: it is not answered for what was before (`asked`).
    came: BTreeMap<DeviceId, u64>,
    /// A repair this device made that its ordering hub has not taken yet.
    candidate: bool,
}

/// What the store keeps of a group beside openmls's own state.
#[derive(Serialize, Deserialize)]
struct GroupState {
    repair: u64,
    sent: u64,
    received: BTreeMap<DeviceId, u64>,
    #[serde(default)]
    missing: BTreeMap<DeviceId, BTreeSet<u64>>,
    #[serde(default)]
    before: u64,
    #[serde(default)]
    late: bool,
    pending: Option<(String, Vec<DeviceId>)>,
    #[serde(default)]
    pending_hash: Option<String>,
    #[serde(default)]
    history: Vec<Taken>,
    #[serde(default)]
    behind: u64,
    #[serde(default)]
    told: BTreeMap<DeviceId, Told>,
    #[serde(default)]
    heard: bool,
    #[serde(default)]
    tells: BTreeSet<u64>,
    #[serde(default)]
    tell_after: Option<u64>,
    #[serde(default)]
    came: BTreeMap<DeviceId, u64>,
}

/// A change the ordering hub took, as this device merged it: `(repair, epoch, hash)`, with epoch -1 for a repair's
/// Welcome. A device reports its last one when it fetches mail, so a hub restored from a backup sees that it is
/// behind (section 11), and can catch up from the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Taken {
    pub repair: u64,
    pub epoch: i64,
    pub hash: String,
}

const HISTORY_KEPT: usize = 256;
const MISSING_KEPT: usize = 1024;

impl DockGroup {
    /// A new group with this device alone in it.
    fn create_inner(me: &Identity, dock: &str, repair: u64) -> Result<Self, DockError> {
        let group = MlsGroup::new_with_group_id(&me.provider, &me.signer, &create_config(), group_id(dock, repair), me.credential.clone()).map_err(mls)?;
        Ok(Self { group, dock: dock.into(), repair, sent: 0, received: BTreeMap::new(), missing: BTreeMap::new(), before: 0, late: false, pending: None, pending_hash: None, history: vec![], behind: 0, told: BTreeMap::new(), heard: false, tells: BTreeSet::new(), tell_after: Some(0), came: BTreeMap::new(), candidate: false })
    }

    fn key(&self) -> String {
        if self.candidate { format!("{}#repair", self.dock) } else { self.dock.clone() }
    }

    fn save(&self, me: &Identity) -> Result<(), DockError> {
        let state = GroupState { repair: self.repair, sent: self.sent, received: self.received.clone(), missing: self.missing.clone(), before: self.before, late: self.late, pending: self.pending.clone(), pending_hash: self.pending_hash.clone(), history: self.history.clone(), behind: self.behind, told: self.told.clone(), heard: self.heard, tells: self.tells.clone(), tell_after: self.tell_after, came: self.came.clone() };
        me.provider.set_group_state(&self.key(), &serde_json::to_string(&state).map_err(|_| DockError::Malformed)?)?;
        Ok(())
    }

    /// The dock's group as the store has it. A pending change of mine is still pending (6.6): before reading or
    /// sending, ask the hub whether its hash was taken, then `merge_pending` or `drop_pending`.
    pub fn load(me: &Identity, dock: &str) -> Result<Option<Self>, DockError> {
        Self::load_key(me, dock, dock, false)
    }

    /// A repair this device made, waiting for the ordering hub's answer.
    pub fn load_candidate(me: &Identity, dock: &str) -> Result<Option<Self>, DockError> {
        Self::load_key(me, dock, &format!("{dock}#repair"), true)
    }

    fn load_key(me: &Identity, dock: &str, key: &str, candidate: bool) -> Result<Option<Self>, DockError> {
        let Some(state) = me.provider.group_state(key)? else { return Ok(None) };
        let state: GroupState = serde_json::from_str(&state).map_err(|_| DockError::Malformed)?;
        let group = MlsGroup::load(me.provider.storage(), &group_id(dock, state.repair)).map_err(mls)?.ok_or(DockError::Store("group state missing".into()))?;
        Ok(Some(Self { group, dock: dock.into(), repair: state.repair, sent: state.sent, received: state.received, missing: state.missing, before: state.before, late: state.late, pending: state.pending, pending_hash: state.pending_hash, history: state.history, behind: state.behind, told: state.told, heard: state.heard, tells: state.tells, tell_after: state.tell_after, came: state.came, candidate }))
    }

    /// The numbers still missing from each sender, to ask for again (rule 6).
    pub fn missing(&self) -> &BTreeMap<DeviceId, BTreeSet<u64>> {
        &self.missing
    }

    pub fn has_pending(&self) -> bool {
        self.pending.is_some()
    }

    /// The hash of my change that waits for the ordering hub (a commit, or a repair's Welcome).
    pub fn pending_hash(&self) -> Option<&str> {
        self.pending_hash.as_deref()
    }

    /// The changes this device merged, oldest first; the last one is what it reports to its hub.
    pub fn history(&self) -> &[Taken] {
        &self.history
    }

    fn record(&mut self, epoch: i64, hash: String) {
        self.history.push(Taken { repair: self.repair, epoch, hash });
        if self.history.len() > HISTORY_KEPT {
            self.history.remove(0);
        }
    }

    pub fn dock(&self) -> &str {
        &self.dock
    }

    pub fn repair(&self) -> u64 {
        self.repair
    }

    pub fn epoch(&self) -> u64 {
        self.group.epoch().as_u64()
    }

    pub fn members(&self) -> Vec<DeviceId> {
        self.group.members().filter_map(|m| member_id(&m.credential, &m.signature_key)).collect()
    }

    fn parse_key_package(me: &Identity, bytes: &[u8]) -> Result<KeyPackage, DockError> {
        let MlsMessageBodyIn::KeyPackage(kp) = MlsMessageIn::tls_deserialize_exact(bytes).map_err(|_| DockError::Malformed)?.extract() else {
            return Err(DockError::Malformed);
        };
        let kp = kp.validate(me.provider.crypto(), ProtocolVersion::Mls10).map_err(mls)?;
        if kp.last_resort() {
            return Err(DockError::Refused("last-resort key package"));
        }
        Ok(kp)
    }

    fn outgoing(&mut self, commit: MlsMessageOut, welcome: Option<MlsMessageOut>, action: &'static str, devices: Vec<DeviceId>, epoch: u64) -> Result<Outgoing, DockError> {
        let commit = commit.to_bytes().map_err(mls)?;
        let commit_hash = hash_b64url(&commit);
        self.pending_hash = Some(commit_hash.clone());
        let statement = Confirmation::statement(&self.dock, self.repair, epoch, &commit_hash, action, &devices);
        let welcome = welcome.map(|w| w.to_bytes()).transpose().map_err(mls)?;
        Ok(Outgoing { commit, commit_hash, statement, action, devices, welcome })
    }

    /// Rule 7: in a group this device has just made, alone, it adds the other person's first device, whose key
    /// was pinned by the safety code. Everyone else is added by their own person.
    fn add_first_peer_inner(&mut self, me: &Identity, trust: &Trust, verified: &Verified, key_package: &[u8]) -> Result<Outgoing, DockError> {
        if self.group.members().count() != 1 || self.epoch() != 0 {
            return Err(DockError::Refused("only the first step of a new group"));
        }
        if is_own(&self.dock) {
            return Err(DockError::Refused("my own devices come in with add_own_device"));
        }
        if verified.dock != self.dock {
            return Err(DockError::Refused("the safety code was for another dock"));
        }
        let kp = Self::parse_key_package(me, key_package)?;
        let leaf = kp.leaf_node();
        // The key package comes as one more safety-code step; only the key the MAC covered is taken (Reviewer, 22 Dec).
        if B64.decode(&verified.peer.mls_key).ok().as_deref() != Some(leaf.signature_key().as_slice()) {
            return Err(DockError::Refused("not the device the safety code covered"));
        }
        let id = member_id(leaf.credential(), leaf.signature_key().as_slice()).ok_or(DockError::Refused("credential does not name its key"))?;
        trust.live(&id, leaf.signature_key().as_slice()).ok_or(DockError::Refused("not pinned by the safety code"))?;
        let epoch = self.epoch();
        let (commit, welcome, _) = self.group.add_members(&me.provider, &me.signer, &[kp]).map_err(mls)?;
        self.pending = Some(("add".into(), vec![id.clone()]));
        let out = self.outgoing(commit, Some(welcome), "add", vec![id], epoch)?;
        // The commit goes to nobody: what the hubs take for this step is the Welcome, by its own hash.
        self.pending_hash = out.welcome.as_deref().map(hash_b64url);
        Ok(out)
    }

    /// Add devices of my own person (3.3). The hub must sign the statement after the passkey before others accept it.
    fn add_own_devices_inner(&mut self, me: &Identity, trust: &Trust, key_packages: &[Vec<u8>]) -> Result<Outgoing, DockError> {
        if is_own(&self.dock) {
            return Err(DockError::Refused("into my own devices only by the safety code"));
        }
        let me_person = &trust.pins.get(me.id()).ok_or(DockError::Refused("this device is not pinned"))?.person;
        let mut kps = vec![];
        let mut ids = vec![];
        for bytes in key_packages {
            let kp = Self::parse_key_package(me, bytes)?;
            let leaf = kp.leaf_node();
            let id = member_id(leaf.credential(), leaf.signature_key().as_slice()).ok_or(DockError::Refused("credential does not name its key"))?;
            let pin = trust.live(&id, leaf.signature_key().as_slice()).ok_or(DockError::Refused("not approved on one of my devices"))?;
            if &pin.person != me_person {
                return Err(DockError::Refused("a device of another person"));
            }
            ids.push(id);
            kps.push(kp);
        }
        let epoch = self.epoch();
        let (commit, welcome, _) = self.group.add_members(&me.provider, &me.signer, &kps).map_err(mls)?;
        self.pending = Some(("add".into(), ids.clone()));
        self.outgoing(commit, Some(welcome), "add", ids, epoch)
    }

    /// Remove devices of my own person.
    fn remove_own_devices_inner(&mut self, me: &Identity, trust: &Trust, devices: &[DeviceId]) -> Result<Outgoing, DockError> {
        // The self group first, then the docks: cut off half-way, the removed device gets no more entries. Made there
        // is enough, and a device that is out of that group itself, or whose group a contest stopped, still removes
        // here: without such a removal it could not contest in the dock (6.3).
        if !is_own(&self.dock) {
            if let Some(own) = own_group(me)? {
                let leaving = own.pending.iter().filter(|(action, _)| action == "remove").flat_map(|(_, ids)| ids);
                let staying: BTreeSet<DeviceId> = own.members().into_iter().filter(|id| !leaving.clone().any(|l| l == id)).collect();
                if !trust.stopped.contains(&own.dock) && devices.iter().any(|id| staying.contains(id)) {
                    return Err(DockError::Refused("remove it from my own devices first"));
                }
            }
        }
        let me_person = &trust.pins.get(me.id()).ok_or(DockError::Refused("this device is not pinned"))?.person;
        let mut leaves = vec![];
        for member in self.group.members() {
            let Some(id) = member_id(&member.credential, &member.signature_key) else { continue };
            if devices.contains(&id) {
                if trust.pins.get(&id).map(|p| &p.person) != Some(me_person) {
                    return Err(DockError::Refused("a device of another person"));
                }
                leaves.push(member.index);
            }
        }
        if leaves.len() != devices.len() {
            return Err(DockError::Refused("not a member"));
        }
        let epoch = self.epoch();
        let (commit, welcome, _) = self.group.remove_members(&me.provider, &me.signer, &leaves).map_err(mls)?;
        self.pending = Some(("remove".into(), devices.to_vec()));
        self.outgoing(commit, welcome, "remove", devices.to_vec(), epoch)
    }

    /// A refresh: new encryption keys, nothing else.
    fn refresh_inner(&mut self, me: &Identity) -> Result<Outgoing, DockError> {
        let epoch = self.epoch();
        let bundle = self.group.self_update(&me.provider, &me.signer, LeafNodeParameters::default()).map_err(mls)?;
        self.pending = Some(("refresh".into(), vec![]));
        let (commit, welcome, _) = bundle.into_messages();
        self.outgoing(commit, welcome, "refresh", vec![], epoch)
    }

    /// The ordering hub took my commit by its hash: merge it, and apply it to what this device trusts.
    fn merge_pending_inner(&mut self, me: &Identity, trust: &mut Trust) -> Result<(), DockError> {
        let first = self.epoch() == 0 && self.repair == 0 && !is_own(&self.dock);
        let epoch = if first { -1 } else { self.epoch() as i64 };
        self.group.merge_pending_commit(&me.provider).map_err(mls)?;
        if let Some(hash) = self.pending_hash.take() {
            self.record(epoch, hash);
        }
        trust.highest_repair.entry(self.dock.clone()).or_insert(self.repair);
        if let Some((action, devices)) = self.pending.take() {
            if action == "add" {
                self.before = self.sent;
                self.tell_after = Some(self.sent);
                self.came.extend(devices.iter().map(|id| (id.clone(), self.sent)));
                copy::owe(me, trust, &self.dock, self.repair, epoch as u64, &devices)?;
            }
            if action == "remove" {
                for id in devices {
                    trust.removed_by.insert(id.clone(), me.id().into());
                    trust.tombstones.insert(id);
                }
            }
        }
        Ok(())
    }

    /// The ordering hub took another commit for this epoch: drop mine, take theirs, and try again after.
    fn drop_pending_inner(&mut self, me: &Identity) -> Result<(), DockError> {
        self.pending = None;
        self.pending_hash = None;
        self.group.clear_pending_commit(me.provider.storage()).map_err(mls)
    }

    /// Join from a Welcome. Its members must all be pinned and none tombstoned; the group id names this dock and a
    /// repair number above any seen before (6.4, rule 1). A device that was already in this dock accepts only a
    /// repair.
    fn join_inner(me: &Identity, trust: &mut Trust, dock: &str, welcome_bytes: &[u8], how: JoinAs<'_>) -> Result<Self, DockError> {
        if trust.stopped.contains(dock) {
            return Err(STOPPED);
        }
        // Checked before openmls opens the Welcome: opening it uses up this device's key package.
        let was_in = trust.highest_repair.contains_key(dock);
        match &how {
            JoinAs::First { .. } | JoinAs::Added | JoinAs::OwnFirst { .. } if was_in => return Err(DockError::Refused("already in this dock: only a repair")),
            JoinAs::First { .. } | JoinAs::Added if is_own(dock) => return Err(DockError::Refused("into my own devices only by the safety code")),
            JoinAs::OwnFirst { .. } if !is_own(dock) => return Err(DockError::Refused("not a group of my own devices")),
            JoinAs::First { verified } | JoinAs::OwnFirst { verified } if verified.dock != dock => return Err(DockError::Refused("the safety code was for another dock")),
            JoinAs::OwnFirst { .. } if own_group(me)?.is_some() => return Err(DockError::Refused("already with my own devices")),
            JoinAs::Repair { previous, confirmation } => {
                let hash = hash_b64url(welcome_bytes);
                let signed = trust.hub_keys.values().any(|key| confirmation.signed_by(key));
                let highest = trust.highest_repair.get(dock).copied().unwrap_or(previous.repair);
                if confirmation.repair <= highest {
                    return Err(DockError::Refused("repair number not higher"));
                }
                if confirmation.repair - highest > REPAIR_AHEAD {
                    return Err(DockError::Refused("repair number too far ahead"));
                }
                if previous.dock != dock || confirmation.dock != dock || confirmation.action != "repair" || confirmation.commit_hash != hash || !signed {
                    return Err(DockError::Refused("confirmation does not match"));
                }
            }
            _ => {}
        }
        let MlsMessageBodyIn::Welcome(welcome) = MlsMessageIn::tls_deserialize_exact(welcome_bytes).map_err(|_| DockError::Malformed)?.extract() else {
            return Err(DockError::Malformed);
        };
        let staged = StagedWelcome::new_from_welcome(&me.provider, &join_config(), welcome, None).map_err(mls)?;
        let (gid_dock, repair) = parse_group_id(staged.group_context().group_id()).ok_or(DockError::Refused("not a dock group"))?;
        if gid_dock != dock {
            return Err(DockError::Refused("another dock"));
        }
        if let Some(highest) = trust.highest_repair.get(dock) {
            if repair <= *highest {
                return Err(DockError::Refused("repair number not higher"));
            }
        }
        let mine = trust.mine(me)?;
        // Added: the members are those of the entry my other device sent, plus devices of mine (3.3, step 5).
        let held: Option<Held> = match how {
            JoinAs::Added => {
                let bytes = me.provider.meta(&entry_key(dock))?.ok_or(DockError::Refused("no entry for this dock: ask my other device for it again"))?;
                Some(serde_json::from_slice(&bytes).map_err(|_| DockError::Malformed)?)
            }
            _ => None,
        };
        let mut members = BTreeSet::new();
        let mut pin_now: Vec<(String, Vec<u8>)> = vec![];
        for member in staged.members() {
            let id = member_id(&member.credential, &member.signature_key).ok_or(DockError::Refused("credential does not name its key"))?;
            if id != me.id() {
                let removed = trust.tombstones.contains(&id) || held.as_ref().is_some_and(|h| h.entry.tombstones.contains(&id));
                let mine_now = trust.live(&id, &member.signature_key).is_some_and(|p| p.person == mine);
                let ok = match &how {
                    JoinAs::OwnFirst { .. } => {
                        if trust.pins.get(&id).is_some_and(|p| p.person != mine) {
                            return Err(OTHER_PERSON);
                        }
                        pin_now.push((mine.clone(), member.signature_key.clone()));
                        !removed
                    }
                    JoinAs::Added => {
                        let entry = &held.as_ref().expect("held").entry;
                        let in_entry = entry.pins.get(&id).is_some_and(|p| p.signature_key == member.signature_key);
                        if let Some(p) = entry.pins.get(&id) {
                            pin_now.push((p.person.clone(), p.signature_key.clone()));
                        }
                        !removed && (in_entry || mine_now)
                    }
                    _ => trust.live(&id, &member.signature_key).is_some(),
                };
                if !ok {
                    return Err(DockError::Refused("a device that is not pinned, or was removed"));
                }
            }
            members.insert(id);
        }
        let sender = staged.welcome_sender().map_err(mls)?;
        let maker = member_id(sender.credential(), sender.signature_key().as_slice()).ok_or(DockError::Refused("credential does not name its key"))?;
        let maker_person = match how {
            JoinAs::OwnFirst { .. } => mine.clone(),
            _ => trust.pins.get(&maker).map(|p| p.person.clone()).ok_or(DockError::Refused("a device that is not pinned, or was removed"))?,
        };
        // A pin already held for another person, or a hub key that differs from the one known, is refused here, before
        // anything changes.
        for (person, key) in &pin_now {
            if trust.pins.get(&device_id(key)).is_some_and(|p| &p.person != person) {
                return Err(OTHER_PERSON);
            }
        }
        if let Some(h) = &held {
            if h.entry.hub_keys.iter().any(|(person, key)| trust.hub_keys.get(person).is_some_and(|known| known != key)) {
                return Err(DockError::Refused("a hub key that differs from the one known"));
            }
        }
        let mut left_out: Vec<DeviceId> = vec![];
        let mut replaced: Option<&DockGroup> = None;
        match how {
            JoinAs::OwnFirst { verified } => {
                if sender.signature_key().as_slice() != trust.own_key(me, verified)?.as_slice() {
                    return Err(DockError::Refused("not the device the safety code covered"));
                }
            }
            JoinAs::First { verified } => {
                if repair != 0 || members.len() != 2 || staged.group_context().epoch().as_u64() != 1 {
                    return Err(DockError::Refused("not the first step of a new group"));
                }
                let key = B64.decode(&verified.peer.mls_key).map_err(|_| DockError::Refused("not the device the safety code covered"))?;
                let other = staged.members().find(|m| member_id(&m.credential, &m.signature_key).as_deref() != Some(me.id()));
                if other.map(|m| m.signature_key) != Some(key.clone()) || sender.signature_key().as_slice() != key.as_slice() {
                    return Err(DockError::Refused("not the device the safety code covered"));
                }
            }
            JoinAs::Added => {
                if mine != maker_person {
                    return Err(DockError::Refused("added by a device of another person"));
                }
                // The same maker, repair and next epoch as the entry, and the entry's devices all still in.
                let h = held.as_ref().expect("held");
                if h.from != maker || h.entry.repair != repair || staged.group_context().epoch().as_u64() != h.entry.epoch + 1 || h.entry.pins.keys().any(|id| !members.contains(id)) {
                    return Err(DockError::Refused("not the dock my other device told of: ask it for the entry again"));
                }
            }
            JoinAs::Repair { previous, confirmation } => {
                replaced = Some(previous);
                if staged.group_context().epoch().as_u64() != 1 {
                    return Err(DockError::Refused("a repair is one step: all members at once"));
                }
                // Nobody comes in with a repair (6.4, 2): only the people who were in this dock, also when a device of a
                // third one is pinned here for another dock.
                let people: BTreeSet<&String> = previous.members().iter().filter_map(|id| trust.pins.get(id)).map(|p| &p.person).collect();
                if members.iter().any(|id| !trust.pins.get(id).is_some_and(|p| people.contains(&p.person))) {
                    return Err(DockError::Refused("brings in a person who is not in this dock"));
                }
                // It leaves out devices only of its maker's person (6.4, 2). A device of mine it never heard of is
                // left out too: then one of my devices repairs instead (section 11, rule 4).
                for left in previous.members().into_iter().filter(|id| !members.contains(id)) {
                    let person = trust.pins.get(&left).map(|p| &p.person);
                    if !trust.tombstones.contains(&left) && person != Some(&maker_person) {
                        return Err(DockError::Refused("leaves out a device of another person"));
                    }
                }
                let hub_key = trust.hub_keys.get(&maker_person).ok_or(DockError::Refused("no hub key for that person"))?;
                if !confirmation.check(hub_key, dock, repair, 0, &hash_b64url(welcome_bytes), "repair", &members) {
                    return Err(DockError::Refused("confirmation does not match"));
                }
                // In my own devices, a device a repair leaves out is removed (Reviewer, 22 Dec).
                if is_own(dock) {
                    left_out = previous.members().into_iter().filter(|id| !members.contains(id)).collect();
                }
            }
        }
        let is_repair = matches!(how, JoinAs::Repair { .. });
        let was_added = matches!(how, JoinAs::Added);
        let first = matches!(how, JoinAs::First { .. });
        let late = matches!(how, JoinAs::Added | JoinAs::OwnFirst { .. });
        let group = staged.into_group(&me.provider).map_err(mls)?;
        for (person, key) in &pin_now {
            trust.pin(person, key)?;
        }
        let from_entry = held.as_ref().map(|h| (h.entry.told.iter().filter(|(id, _)| members.contains(*id)).map(|(id, t)| (id.clone(), t.carried())).collect(), h.entry.heard));
        if let Some(h) = held {
            for (person, key) in h.entry.hub_keys {
                trust.hub_keys.entry(person).or_insert(key);
            }
            trust.tombstones.extend(h.entry.tombstones);
            me.provider.delete_meta(&entry_key(dock))?;
        }
        for id in left_out {
            trust.removed_by.insert(id.clone(), maker.clone());
            trust.tombstones.insert(id);
        }
        trust.highest_repair.insert(dock.into(), repair);
        let mut joined = Self { group, dock: dock.into(), repair, sent: 0, received: BTreeMap::new(), missing: BTreeMap::new(), before: 0, late, pending: None, pending_hash: None, history: vec![], behind: 0, told: BTreeMap::new(), heard: false, tells: BTreeSet::new(), tell_after: Some(0), came: BTreeMap::new(), candidate: false };
        if let Some((told, heard)) = from_entry {
            (joined.told, joined.heard) = (told, heard);
        }
        if let Some(previous) = replaced {
            joined.carry_told(previous);
        }
        if is_repair || first {
            joined.record(-1, hash_b64url(welcome_bytes));
        }
        if was_added {
            let people = copy::people_of(trust, &joined.members());
            copy::expect(me, trust, dock, repair, joined.epoch() - 1, &maker, &people)?;
        }
        Ok(joined)
    }

    /// A repair (6.4): a new group with the next number, all members at once, made from fresh key packages of the
    /// devices that stay. It may leave out only devices of my own person. The Welcome's hash goes to the ordering
    /// hub (section 11, rule 2) and into my hub's confirmation; the group counts only once the hub took it.
    fn make_repair_inner(me: &Identity, trust: &Trust, previous: &DockGroup, key_packages: &[Vec<u8>]) -> Result<(Self, Outgoing), DockError> {
        if trust.stopped.contains(&previous.dock) {
            return Err(STOPPED);
        }
        if me.provider.group_state(&format!("{}#repair", previous.dock))?.is_some() {
            return Err(DockError::Refused("a repair of mine waits: ask the hub, then drop it"));
        }
        let me_person = trust.pins.get(me.id()).map(|p| p.person.clone()).ok_or(DockError::Refused("this device is not pinned"))?;
        let number = trust.highest_repair.get(&previous.dock).copied().unwrap_or(previous.repair).max(previous.repair).checked_add(1).ok_or(DockError::Refused("no repair number left"))?;
        let mut kps = vec![];
        let mut members: BTreeSet<DeviceId> = [me.id().to_string()].into();
        for bytes in key_packages {
            let kp = Self::parse_key_package(me, bytes)?;
            let leaf = kp.leaf_node();
            let id = member_id(leaf.credential(), leaf.signature_key().as_slice()).ok_or(DockError::Refused("credential does not name its key"))?;
            trust.live(&id, leaf.signature_key().as_slice()).ok_or(DockError::Refused("a device that is not pinned, or was removed"))?;
            members.insert(id);
            kps.push(kp);
        }
        for left in previous.members().into_iter().filter(|id| !members.contains(id)) {
            if !trust.tombstones.contains(&left) && trust.pins.get(&left).map(|p| &p.person) != Some(&me_person) {
                return Err(DockError::Refused("leaves out a device of another person: that person repairs"));
            }
        }
        let mut next = Self::create_inner(me, &previous.dock, number)?;
        next.candidate = true;
        let (_, welcome, _) = next.group.add_members(&me.provider, &me.signer, &kps).map_err(mls)?;
        next.group.merge_pending_commit(&me.provider).map_err(mls)?;
        let welcome = MlsMessageOut::from(welcome).to_bytes().map_err(mls)?;
        let devices: Vec<DeviceId> = members.into_iter().collect();
        let welcome_hash = hash_b64url(&welcome);
        next.pending_hash = Some(welcome_hash.clone());
        let statement = Confirmation::statement(&previous.dock, number, 0, &welcome_hash, "repair", &devices);
        Ok((next, Outgoing { commit: vec![], commit_hash: welcome_hash, statement, action: "repair", devices, welcome: Some(welcome) }))
    }

    /// My repair was not taken, or its person did not confirm it: it goes, and another can be made. Ask the ordering hub
    /// first: one that it took is the dock's group.
    pub fn drop_repair(me: &Identity, dock: &str) -> Result<(), DockError> {
        me.provider.atomic(|| {
            let Some(mut waiting) = Self::load_candidate(me, dock)? else { return Ok(()) };
            waiting.group.delete(me.provider.storage()).map_err(mls)?;
            Ok(me.provider.delete_group_state(&waiting.key())?)
        })
    }

    /// The ordering hub took my repair: it is now the dock's group on this device.
    pub fn repair_taken(&mut self, me: &Identity, trust: &mut Trust) -> Result<(), DockError> {
        me.provider.atomic(|| {
            me.provider.delete_group_state(&self.key())?;
            self.candidate = false;
            let previous = Self::load(me, &self.dock)?;
            if let Some(previous) = &previous {
                self.carry_told(previous);
            }
            // In my own devices, whom my repair left out is removed, as on the devices that join it.
            if is_own(&self.dock) {
                let members = self.members();
                for id in previous.map(|g| g.members()).unwrap_or_default().into_iter().filter(|id| !members.contains(id)) {
                    trust.removed_by.insert(id.clone(), me.id().into());
                    trust.tombstones.insert(id);
                }
            }
            if let Some(hash) = self.pending_hash.take() {
                self.record(-1, hash);
            }
            trust.highest_repair.insert(self.dock.clone(), self.repair);
            copy::end_removed(me, trust)?;
            self.save(me)?;
            trust.save(me)
        })?;
        copy::sweep(me)
    }

    /// A text message, numbered inside the encryption, framed for the envelope.
    fn send_inner(&mut self, me: &Identity, id: &str, text: &str) -> Result<Vec<u8>, DockError> {
        if self.pending.is_some() {
            return Err(DockError::Refused("a change of mine waits for the ordering hub"));
        }
        if !is_message_id(id) {
            return Err(DockError::Refused("not an id for a message"));
        }
        self.sent += 1;
        let payload = seal_payload(self.sent, self.before, id, text, &[], None)?;
        let message = self.group.create_message(&me.provider, &me.signer, &payload).map_err(mls)?;
        frame(&message.to_bytes().map_err(mls)?)
    }

    /// Anything that came for this group: a message or a commit, with the hub's confirmation if it changes devices.
    fn receive_inner(&mut self, me: &Identity, trust: &mut Trust, body: &[u8], confirmation: Option<&Confirmation>) -> Result<Event, DockError> {
        if trust.stopped.contains(&self.dock) {
            return Ok(Event::OutOfStep { sender: None, reason: "stopped: compare the safety code again" });
        }
        let bytes = unframe(body)?;
        let message = MlsMessageIn::tls_deserialize_exact(bytes).map_err(|_| DockError::Malformed)?;
        let protocol = message.try_into_protocol_message().map_err(|_| DockError::Malformed)?;
        if protocol.group_id() != self.group.group_id() {
            return Err(DockError::Refused("another group"));
        }
        // Rule 1 of 3.1: a commit from outside the group is refused by its sender type, before openmls sees it.
        if !matches!(protocol, ProtocolMessage::PrivateMessage(_)) {
            return Ok(Event::OutOfStep { sender: None, reason: "not sealed" });
        }
        // A change this device merged already, its own too: the hub gives a commit to every device, its maker included.
        let hash = hash_b64url(bytes);
        if self.history.iter().any(|t| t.hash == hash) {
            return Ok(Event::Duplicate);
        }
        let their_epoch = protocol.epoch().as_u64();
        let processed = match self.group.process_message(&me.provider, protocol) {
            Ok(p) => p,
            Err(e) => {
                let event = classify(e, their_epoch, self.epoch());
                if event == Event::Ahead {
                    self.behind = self.behind.max(their_epoch);
                }
                return Ok(event);
            }
        };
        let Sender::Member(leaf) = *processed.sender() else {
            return Ok(Event::OutOfStep { sender: None, reason: "sender is not a member" });
        };
        // A message from a past epoch was signed by a leaf of that epoch's tree: the same leaf index may now hold
        // another device, or none. Every credential was bound to its key when its leaf came in (join, adds and
        // refreshes are checked), so the credential names the sender; in the current epoch it is checked again.
        let Ok(claimed) = String::from_utf8(processed.credential().serialized_content().to_vec()) else {
            return Ok(Event::OutOfStep { sender: None, reason: "credential does not name its key" });
        };
        let signature_key = if processed.epoch() == self.group.epoch() {
            let key = self.group.member_at(leaf).map(|m| m.signature_key);
            if key.as_deref().and_then(|k| member_id(processed.credential(), k)).as_deref() != Some(claimed.as_str()) {
                return Ok(Event::OutOfStep { sender: None, reason: "credential does not name its key" });
            }
            key
        } else {
            trust.pins.get(&claimed).map(|p| p.signature_key.clone())
        };
        if trust.tombstones.contains(&claimed) {
            return Ok(Event::FromRemoved);
        }
        match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(app) => {
                if trust.live(&claimed, signature_key.as_deref().unwrap_or_default()).is_none() {
                    return Ok(Event::OutOfStep { sender: Some(claimed), reason: "unknown sender" });
                }
                let payload: Payload = serde_json::from_slice(&app.into_bytes()).map_err(|_| DockError::Malformed)?;
                // A lower number is a message that was missing and comes after all. The same one twice openmls refuses
                // by its key, and one sealed anew is known by its id (`receive`).
                // Heard first in an answer to another device, `b` can be above `n`: what lies between is not missing here.
                let last = self.received.get(&claimed).copied().unwrap_or(if self.late { payload.b } else { 0 });
                let missing_before = payload.n.saturating_sub(last.saturating_add(1));
                self.received.insert(claimed.clone(), last.max(payload.n));
                let gaps = self.missing.entry(claimed.clone()).or_default();
                if payload.n > last {
                    // Kept bounded, over all its gaps: a sender that skips thousands is out of step, not missing a few.
                    gaps.extend((last + 1..payload.n).take(MISSING_KEPT.saturating_sub(gaps.len())));
                } else {
                    gaps.remove(&payload.n);
                }
                if gaps.is_empty() {
                    self.missing.remove(&claimed);
                }
                if let Some(entry) = payload.s {
                    if !is_own(&self.dock) {
                        return Ok(Event::OutOfStep { sender: Some(claimed), reason: "an entry outside my own devices" });
                    }
                    let kept = !is_own(&entry.dock) && me.provider.group_state(&entry.dock)?.is_none();
                    if kept {
                        let held = Held { from: claimed.clone(), entry: entry.clone() };
                        me.provider.set_meta(&entry_key(&entry.dock), &serde_json::to_vec(&held).map_err(|_| DockError::Malformed)?)?;
                    }
                    return Ok(Event::Entry { from: claimed, dock: entry.dock, kept });
                }
                if let Some(wire) = payload.c {
                    if !is_own(&self.dock) {
                        return Ok(Event::OutOfStep { sender: Some(claimed), reason: "a copy outside my own devices" });
                    }
                    let dock = wire.dock().to_string();
                    let what = copy::take_wire(me, trust, &claimed, wire, None)?;
                    return Ok(Event::Copy { from: claimed, dock, what });
                }
                if let Some(tell) = payload.d {
                    self.take_told(trust, me, &claimed, &tell, payload.n);
                    return Ok(Event::Told { from: claimed, missing_before });
                }
                if let Some(ask) = payload.q {
                    return Ok(self.asked(me, claimed, ask));
                }
                if payload.r.is_empty() && payload.id.is_empty() && payload.t.is_empty() {
                    return Ok(Event::Nothing { from: claimed });
                }
                if !payload.r.is_empty() {
                    let mine = trust.pins.get(me.id()).map(|p| &p.person);
                    let from_other_person = trust.pins.get(&claimed).map(|p| &p.person) != mine;
                    return Ok(Event::Receipt { from: claimed, n: payload.n, ids: payload.r, from_other_person, missing_before });
                }
                // What `send` would not make. Kept, one such line would later spoil the whole history copy, or stand
                // before every late message for good.
                if !is_message_id(&payload.id) || payload.n > i64::MAX as u64 || seal_payload(payload.n, payload.b, &payload.id, &payload.t, &[], None).is_err() {
                    return Ok(Event::OutOfStep { sender: Some(claimed), reason: "no message of this version" });
                }
                Ok(Event::Message { from: claimed, n: payload.n, id: payload.id, text: payload.t, missing_before })
            }
            ProcessedMessageContent::StagedCommitMessage(staged) => {
                if is_own(&self.dock) && trust.pins.get(&claimed).map(|p| &p.person) != trust.pins.get(me.id()).map(|p| &p.person) {
                    return Ok(Event::OutOfStep { sender: Some(claimed), reason: "not a device of mine" });
                }
                let epoch = self.epoch();
                match self.check_commit(trust, &staged, &claimed, signature_key.as_deref(), bytes, epoch, confirmation) {
                    Ok((added, removed)) => {
                        let person = trust.pins[&claimed].person.clone();
                        let new_leaves: Vec<(DeviceId, Vec<u8>)> = staged
                            .add_proposals()
                            .filter_map(|a| {
                                let leaf = a.add_proposal().key_package().leaf_node();
                                member_id(leaf.credential(), leaf.signature_key().as_slice()).map(|id| (id, leaf.signature_key().as_slice().to_vec()))
                            })
                            .collect();
                        self.group.merge_staged_commit(&me.provider, *staged).map_err(mls)?;
                        self.record(epoch as i64, hash_b64url(bytes));
                        if !added.is_empty() {
                            self.before = self.sent;
                            self.tell_after = Some(self.sent);
                            self.came.extend(added.iter().map(|id| (id.clone(), self.sent)));
                        }
                        for (_, key) in &new_leaves {
                            trust.pin(&person, key)?;
                        }
                        trust.tombstones.extend(removed.iter().cloned());
                        for id in &removed {
                            trust.removed_by.insert(id.clone(), claimed.clone());
                        }
                        Ok(Event::Commit { by: claimed, added, removed })
                    }
                    Err(reason) => Ok(Event::OutOfStep { sender: Some(claimed), reason }),
                }
            }
            // This device's own message or commit, sent back to it by its hub: already known here.
            ProcessedMessageContent::OwnPrivateMessage | ProcessedMessageContent::OwnPendingCommit => Ok(Event::Duplicate),
            ProcessedMessageContent::ProposalMessage(_) | ProcessedMessageContent::ExternalJoinProposalMessage(_) => {
                Ok(Event::OutOfStep { sender: Some(claimed), reason: "proposals on their own are not allowed" })
            }
        }
    }

    /// The allow-list of 3.1 and the confirmation of 3.2. Returns the devices added and removed.
    #[allow(clippy::too_many_arguments)]
    fn check_commit(&self, trust: &Trust, staged: &StagedCommit, committer: &str, committer_key: Option<&[u8]>, wire: &[u8], epoch: u64, confirmation: Option<&Confirmation>) -> Result<(Vec<DeviceId>, Vec<DeviceId>), &'static str> {
        let committer_key = committer_key.ok_or("committer not in the group")?;
        let pin = trust.live(committer, committer_key).ok_or("committer not pinned")?;
        let mut added = vec![];
        let mut removed = vec![];
        for queued in staged.queued_proposals() {
            if queued.proposal_or_ref_type() != ProposalOrRefType::Proposal {
                return Err("proposal by reference");
            }
            match queued.sender() {
                Sender::Member(_) => {}
                _ => return Err("proposal from outside"),
            }
            match queued.proposal() {
                Proposal::Add(add) => {
                    let leaf = add.key_package().leaf_node();
                    let id = member_id(leaf.credential(), leaf.signature_key().as_slice()).ok_or("credential does not name its key")?;
                    if trust.tombstones.contains(&id) {
                        return Err("adds a removed device");
                    }
                    if trust.pins.get(&id).is_some_and(|p| p.person != pin.person) {
                        return Err("adds a device of another person");
                    }
                    if add.key_package().last_resort() {
                        return Err("last-resort key package");
                    }
                    added.push(id);
                }
                Proposal::Remove(remove) => {
                    let member = self.group.member_at(remove.removed()).ok_or("removes nobody")?;
                    let id = member_id(&member.credential, &member.signature_key).ok_or("credential does not name its key")?;
                    if trust.pins.get(&id).map(|p| &p.person) != Some(&pin.person) {
                        return Err("removes a device of another person");
                    }
                    removed.push(id);
                }
                _ => return Err("only adds and removes"),
            }
        }
        // Every proposal must be the committer's own, written into the commit: compare with the commit's sender.
        if staged.queued_proposals().any(|q| matches!(q.sender(), Sender::Member(l) if self.group.member_at(*l).map(|m| m.signature_key != committer_key).unwrap_or(true))) {
            return Err("a proposal by another device");
        }
        if let Some(leaf) = staged.update_path_leaf_node() {
            if leaf.signature_key().as_slice() != committer_key || member_id(leaf.credential(), leaf.signature_key().as_slice()).as_deref() != Some(committer) {
                return Err("changes a signature key or credential");
            }
        }
        if added.is_empty() && removed.is_empty() {
            return Ok((added, removed));
        }
        if !added.is_empty() && !removed.is_empty() {
            return Err("adds and removes in one commit");
        }
        let (action, devices) = if added.is_empty() { ("remove", &removed) } else { ("add", &added) };
        let hub_key = trust.hub_keys.get(&pin.person).ok_or("no hub key for that person")?;
        let confirmation = confirmation.ok_or("no confirmation from the committer's hub")?;
        let set: BTreeSet<DeviceId> = devices.iter().cloned().collect();
        if !confirmation.check(hub_key, &self.dock, self.repair, epoch, &hash_b64url(wire), action, &set) {
            return Err("confirmation does not match");
        }
        Ok((added, removed))
    }
}

/// Each change is one transaction in the store: openmls's state, ours and what this device trusts land together.
impl DockGroup {
    /// After a contest that held, nothing goes out either until the safety code was compared again (6.3).
    fn not_stopped(&self, me: &Identity) -> Result<(), DockError> {
        if Trust::load(me)?.stopped.contains(&self.dock) { Err(STOPPED) } else { Ok(()) }
    }

    /// Nothing goes out while a device that was removed from my own devices is still in this dock: it could read it
    /// until the dock's own removal is taken (6.1, 6.2).
    fn may_send(&self, me: &Identity) -> Result<(), DockError> {
        self.not_stopped(me)?;
        let removed = Trust::load(me)?.tombstones;
        if self.members().iter().any(|id| removed.contains(id)) {
            return Err(DockError::Refused("a device of mine that was removed is still in this dock"));
        }
        // What was sealed now a device removed in the change that is still to come could read. Only a hub's word names
        // that epoch: a false one stops this device like mail held back does, and a repair ends it.
        if self.behind > self.epoch() {
            return Err(DockError::Refused("a change is still to come: nothing goes out before it"));
        }
        Ok(())
    }

    /// A new group with this device alone in it.
    pub fn create(me: &Identity, dock: &str, repair: u64) -> Result<Self, DockError> {
        me.provider.atomic(|| {
            let group = Self::create_inner(me, dock, repair)?;
            group.save(me)?;
            Ok(group)
        })
    }

    /// Rule 7: in a group this device has just made, alone, it adds the other person's first device, whose key
    /// was pinned by the safety code. Everyone else is added by their own person.
    pub fn add_first_peer(&mut self, me: &Identity, trust: &Trust, verified: &Verified, key_package: &[u8]) -> Result<Outgoing, DockError> {
        me.provider.atomic(|| {
            self.not_stopped(me)?;
            me.provider.bump_turn()?;
            let out = self.add_first_peer_inner(me, trust, verified, key_package)?;
            self.save(me)?;
            Ok(out)
        })
    }

    /// Into my self group, a device of mine whose safety code just matched (3.3, step 3): exactly that key, pinned as
    /// mine with `Trust::pin_own_verified` first.
    pub fn add_own_device(&mut self, me: &Identity, trust: &Trust, verified: &Verified, key_package: &[u8]) -> Result<Outgoing, DockError> {
        me.provider.atomic(|| {
            self.not_stopped(me)?;
            me.provider.bump_turn()?;
            if !is_own(&self.dock) || verified.dock != self.dock {
                return Err(DockError::Refused("not the group of my own devices this code was for"));
            }
            let kp = Self::parse_key_package(me, key_package)?;
            let leaf = kp.leaf_node();
            if B64.decode(&verified.peer.mls_key).ok().as_deref() != Some(leaf.signature_key().as_slice()) {
                return Err(DockError::Refused("not the device the safety code covered"));
            }
            let id = member_id(leaf.credential(), leaf.signature_key().as_slice()).ok_or(DockError::Refused("credential does not name its key"))?;
            if trust.live(&id, leaf.signature_key().as_slice()).map(|p| &p.person) != Some(&trust.mine(me)?) {
                return Err(DockError::Refused("not pinned as mine"));
            }
            let epoch = self.epoch();
            let (commit, welcome, _) = self.group.add_members(&me.provider, &me.signer, &[kp]).map_err(mls)?;
            self.pending = Some(("add".into(), vec![id.clone()]));
            let out = self.outgoing(commit, Some(welcome), "add", vec![id], epoch)?;
            self.save(me)?;
            Ok(out)
        })
    }

    /// This dock as one entry for a new device of mine (3.3, step 4): its repair and epoch, its devices with their
    /// people's hub keys, the tombstones of those people, and its label.
    pub fn entry(&self, trust: &Trust, label: &str) -> Entry {
        let pins: BTreeMap<DeviceId, Pin> = self.members().into_iter().filter_map(|id| trust.pins.get(&id).map(|p| (id, p.clone()))).collect();
        let people: BTreeSet<&String> = pins.values().map(|p| &p.person).collect();
        let hub_keys = trust.hub_keys.iter().filter(|(person, _)| people.contains(person)).map(|(a, b)| (a.clone(), b.clone())).collect();
        let tombstones = trust.tombstones.iter().filter(|id| trust.pins.get(*id).is_some_and(|p| people.contains(&p.person))).cloned().collect();
        let told = self.told.iter().filter(|(id, _)| pins.contains_key(*id)).map(|(id, t)| (id.clone(), t.clone())).collect();
        Entry { dock: self.dock.clone(), repair: self.repair, epoch: self.epoch(), hub_keys, pins, tombstones, told, heard: self.heard, label: label.into() }
    }

    /// An entry, sealed in my self group only.
    pub fn send_entry(&mut self, me: &Identity, entry: &Entry) -> Result<Vec<u8>, DockError> {
        if !is_own(&self.dock) || self.pending.is_some() {
            return Err(DockError::Refused("entries go in my own group, with no change of mine waiting"));
        }
        me.provider.atomic(|| {
            self.may_send(me)?;
            me.provider.bump_turn()?;
            self.sent += 1;
            let payload = seal_payload(self.sent, self.before, "", "", &[], Some(entry))?;
            let message = self.group.create_message(&me.provider, &me.signer, &payload).map_err(mls)?;
            self.save(me)?;
            frame(&message.to_bytes().map_err(mls)?)
        })
    }

    /// Add devices of my own person (3.3). Their hub must sign the statement after the passkey before others accept it.
    pub fn add_own_devices(&mut self, me: &Identity, trust: &Trust, key_packages: &[Vec<u8>]) -> Result<Outgoing, DockError> {
        me.provider.atomic(|| {
            self.not_stopped(me)?;
            me.provider.bump_turn()?;
            let out = self.add_own_devices_inner(me, trust, key_packages)?;
            self.save(me)?;
            Ok(out)
        })
    }

    /// Remove devices of my own person.
    pub fn remove_own_devices(&mut self, me: &Identity, trust: &Trust, devices: &[DeviceId]) -> Result<Outgoing, DockError> {
        me.provider.atomic(|| {
            self.not_stopped(me)?;
            me.provider.bump_turn()?;
            let out = self.remove_own_devices_inner(me, trust, devices)?;
            self.save(me)?;
            Ok(out)
        })
    }

    /// A refresh: new encryption keys, nothing else.
    pub fn refresh(&mut self, me: &Identity) -> Result<Outgoing, DockError> {
        me.provider.atomic(|| {
            self.not_stopped(me)?;
            me.provider.bump_turn()?;
            let out = self.refresh_inner(me)?;
            self.save(me)?;
            Ok(out)
        })
    }

    /// The ordering hub took my commit by its hash: merge it, and apply it to what this device trusts.
    pub fn merge_pending(&mut self, me: &Identity, trust: &mut Trust) -> Result<(), DockError> {
        me.provider.atomic(|| {
            self.merge_pending_inner(me, trust)?;
            copy::end_removed(me, trust)?;
            self.save(me)?;
            trust.save(me)
        })?;
        copy::sweep(me)
    }

    /// The ordering hub took another commit for this epoch: drop mine, take theirs, and try again after.
    pub fn drop_pending(&mut self, me: &Identity) -> Result<(), DockError> {
        me.provider.atomic(|| {
            self.drop_pending_inner(me)?;
            self.save(me)
        })
    }

    /// Join from a Welcome (see `JoinAs`).
    pub fn join(me: &Identity, trust: &mut Trust, dock: &str, welcome: &[u8], how: JoinAs<'_>) -> Result<Self, DockError> {
        let group = me.provider.atomic(|| {
            let group = Self::join_inner(me, trust, dock, welcome, how)?;
            copy::end_removed(me, trust)?;
            group.save(me)?;
            trust.save(me)?;
            Ok::<_, DockError>(group)
        })?;
        copy::sweep(me)?;
        Ok(group)
    }

    /// A repair (6.4): see `repair_taken` for when it counts.
    pub fn make_repair(me: &Identity, trust: &Trust, previous: &DockGroup, key_packages: &[Vec<u8>]) -> Result<(Self, Outgoing), DockError> {
        me.provider.atomic(|| {
            me.provider.bump_turn()?;
            let (group, out) = Self::make_repair_inner(me, trust, previous, key_packages)?;
            group.save(me)?;
            Ok((group, out))
        })
    }

    /// A text message: numbered inside the encryption, kept in the store with its id, and in the outbox until a
    /// receipt from the other person comes back (rule 6).
    pub fn send(&mut self, me: &Identity, id: &str, text: &str) -> Result<Vec<u8>, DockError> {
        if me.provider.has_message(&self.dock, id)? {
            return Err(DockError::Refused("this id was sent already: send it again from the outbox"));
        }
        me.provider.atomic(|| {
            self.may_send(me)?;
            self.may_write()?;
            me.provider.bump_turn()?;
            let body = self.send_inner(me, id, text)?;
            let person = Trust::load(me)?.pins.get(me.id()).map(|p| p.person.clone()).unwrap_or_default();
            me.provider.save_message(&self.dock, &StoredMessage { id: id.into(), sender: me.id().into(), person, n: self.sent, text: text.into(), at: now_ms(), repair: self.repair, epoch: self.epoch(), copied_from: None })?;
            me.provider.queue(&self.dock, id, self.repair, self.epoch(), &body)?;
            self.save(me)?;
            Ok(body)
        })
    }

    /// A message that waits for its receipt, sealed anew: after a repair nobody can open it as it was. It keeps its id,
    /// so who has it already shows it once.
    pub fn resend(&mut self, me: &Identity, id: &str) -> Result<Vec<u8>, DockError> {
        me.provider.atomic(|| {
            self.may_send(me)?;
            self.may_write()?;
            let text = me.provider.waiting_text(&self.dock, id, me.id())?.ok_or(DockError::Refused("nothing waits under this id"))?;
            me.provider.bump_turn()?;
            let body = self.send_inner(me, id, &text)?;
            me.provider.requeue(&self.dock, id, self.sent, self.repair, self.epoch(), &body)?;
            self.save(me)?;
            Ok(body)
        })
    }

    /// A receipt for messages this device has taken, sealed like a message.
    pub fn send_receipt(&mut self, me: &Identity, ids: &[String]) -> Result<Vec<u8>, DockError> {
        if ids.is_empty() || self.pending.is_some() {
            return Err(DockError::Refused("nothing to confirm, or a change of mine waits"));
        }
        me.provider.atomic(|| {
            self.may_send(me)?;
            me.provider.bump_turn()?;
            self.sent += 1;
            let payload = seal_payload(self.sent, self.before, "", "", ids, None)?;
            let message = self.group.create_message(&me.provider, &me.signer, &payload).map_err(mls)?;
            self.save(me)?;
            frame(&message.to_bytes().map_err(mls)?)
        })
    }

    /// Anything that came for this group. A message whose id is already in the store (sent again after a repair
    /// or a restored hub) shows once.
    pub fn receive(&mut self, me: &Identity, trust: &mut Trust, body: &[u8], confirmation: Option<&Confirmation>) -> Result<Event, DockError> {
        let event = me.provider.atomic(|| {
            let mut event = self.receive_inner(me, trust, body, confirmation)?;
            if let Event::Receipt { ids, from_other_person: true, .. } = &event {
                me.provider.delivered(&self.dock, ids)?;
            }
            if let Event::Message { from, n, id, text, .. } = &event {
                let person = trust.pins.get(from).map(|p| p.person.clone()).unwrap_or_default();
                let message = StoredMessage { id: id.clone(), sender: from.clone(), person, n: *n, text: text.clone(), at: now_ms(), repair: self.repair, epoch: sealed_epoch(body)?, copied_from: None };
                if !copy::save_new(me, &self.dock, &message)? {
                    event = Event::Again { from: from.clone(), id: id.clone() };
                }
            }
            if matches!(event, Event::Commit { .. }) {
                copy::end_removed(me, trust)?;
            }
            self.save(me)?;
            trust.save(me)?;
            Ok::<_, DockError>(event)
        })?;
        if matches!(event, Event::Commit { .. } | Event::Copy { .. }) {
            copy::sweep(me)?;
        }
        Ok(event)
    }
}

/// The epoch a message was sealed in, which openmls has checked when it opened it.
fn sealed_epoch(body: &[u8]) -> Result<u64, DockError> {
    let message = MlsMessageIn::tls_deserialize_exact(unframe(body)?).map_err(|_| DockError::Malformed)?;
    Ok(message.try_into_protocol_message().map_err(|_| DockError::Malformed)?.epoch().as_u64())
}

/// Rule 5: the four answers to a message that will not decrypt.
fn classify<E>(error: ProcessMessageError<E>, theirs: u64, ours: u64) -> Event {
    use openmls::framing::errors::{MessageDecryptionError as D, SecretTreeError as S};
    match error {
        ProcessMessageError::ValidationError(ValidationError::WrongEpoch) if theirs > ours => Event::Ahead,
        ProcessMessageError::ValidationError(ValidationError::WrongEpoch) => Event::TooOld,
        ProcessMessageError::ValidationError(ValidationError::UnableToDecrypt(D::SecretTreeError(S::SecretReuseError))) => Event::Duplicate,
        ProcessMessageError::ValidationError(ValidationError::UnableToDecrypt(D::SecretTreeError(S::TooDistantInThePast))) => Event::TooOld,
        ProcessMessageError::ValidationError(ValidationError::UnableToDecrypt(D::AeadError)) => Event::OutOfStep { sender: None, reason: "right epoch, wrong key" },
        _ => Event::OutOfStep { sender: None, reason: "refused by openmls" },
    }
}

/// What my other device calls a dock this one is about to join, from its entry.
pub fn entry_label(me: &Identity, dock: &str) -> Result<Option<String>, DockError> {
    let held = me.provider.meta(&entry_key(dock))?.and_then(|b| serde_json::from_slice::<Held>(&b).ok());
    Ok(held.map(|h| h.entry.label).filter(|l| !l.is_empty()))
}

/// My self group, if this device is in one.
fn own_group(me: &Identity) -> Result<Option<DockGroup>, DockError> {
    for key in me.provider.group_keys()?.into_iter().filter(|k| is_own(k) && !k.ends_with("#repair")) {
        if let Some(g) = DockGroup::load(me, &key)?.filter(|g| g.group.is_active()) {
            return Ok(Some(g));
        }
    }
    Ok(None)
}

/// The devices in my self group, if this device is in one.
pub fn own_members(me: &Identity) -> Result<BTreeSet<DeviceId>, DockError> {
    Ok(own_group(me)?.map(|g| g.members().into_iter().collect()).unwrap_or_default())
}

/// Undocking on this device: the group (and a repair of it) and its outbox go. What was already read stays until this
/// person deletes it (`delete_history`): the friend can undock too. The pins and the hub key of
/// people who are in no other dock go too, so docking again with a friend's new hub is not refused as "a device of
/// another person" (Reviewer, 22 Dec). By person, not by device: a contest needs the pin of a device that was removed,
/// and an entry its tombstone. Tombstones stay, and so do my own person's pins.
pub fn undock(me: &Identity, trust: &mut Trust, dock: &str) -> Result<(), DockError> {
    me.provider.atomic(|| {
        for (key, candidate) in [(dock.to_string(), false), (format!("{dock}#repair"), true)] {
            if let Some(group) = DockGroup::load_key(me, dock, &key, candidate)? {
                let mut group = group.group;
                group.delete(me.provider.storage()).map_err(mls)?;
            }
        }
        me.provider.forget_dock(dock)?;
        let mut people = BTreeSet::from([trust.mine(me)?]);
        for key in me.provider.group_keys()? {
            let (other, candidate) = match key.strip_suffix("#repair") {
                Some(d) => (d.to_string(), true),
                None => (key.clone(), false),
            };
            if let Some(g) = DockGroup::load_key(me, &other, &key, candidate)? {
                people.extend(g.members().iter().filter_map(|id| trust.pins.get(id)).map(|p| p.person.clone()));
            }
        }
        trust.pins.retain(|_, pin| people.contains(&pin.person));
        trust.hub_keys.retain(|person, _| people.contains(person));
        trust.stopped.remove(dock);
        trust.save(me)
    })?;
    copy::sweep(me)
}

/// "Delete our history on my devices", a choice of its own beside undocking.
pub fn delete_history(me: &Identity, dock: &str) -> Result<(), DockError> {
    me.provider.atomic(|| Ok::<_, DockError>(me.provider.forget_history(dock)?))?;
    copy::sweep(me)
}

pub fn b64(bytes: &[u8]) -> String {
    B64.encode(bytes)
}

#[cfg(test)]
#[path = "group_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "attack_tests.rs"]
mod attack_tests;

#[cfg(test)]
#[path = "group/told_tests.rs"]
mod told_tests;
