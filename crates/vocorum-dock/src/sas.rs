//! The safety code: Matrix SAS verification (`m.sas.v1` with `hkdf-hmac-sha256.v2`), commit then compare.
//!
//! Source: Matrix client-server spec, "Short Authentication String (SAS) verification". The commitment follows
//! RFC 6189 (ZRTP) section 4.4.1, as Matrix does. The exchange, the code and the MACs come from `vodozemac`
//! (audited, used by Element). This file only carries the messages in Matrix's order and fixes the inputs
//! (`dock-protocol.md` section 2, Reviewer addition 3):
//!
//! 1. starter -> Start  {dock, run, starter's device}
//! 2. accepter -> Accept {its device, commitment = SHA-256(its ephemeral key || canonical JSON of Start)}
//! 3. starter -> Key    {starter's ephemeral key}
//! 4. accepter -> Key   {accepter's ephemeral key}; the starter checks it against the commitment
//! 5. both show the same 7 emoji or 3 numbers; each person presses "they match" or "they differ"
//! 6. each -> Mac       {MAC of its MLS signature key and its hub's dock key}; verified only when both have
//!    pressed "they match" and both MACs check (addition 1)
//!
//! The accepter's ephemeral key is fixed by the commitment before it sees the starter's, so someone in the middle
//! gets one guess per run (about 1 in 2^42), and cannot search offline.

use base64::engine::general_purpose::STANDARD_NO_PAD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use vodozemac::sas::{EstablishedSas, Mac, Sas};
use vodozemac::Curve25519PublicKey;

const SAS_INFO: &str = "VOCORUM_DOCK_SAS_V1";
const MAC_INFO: &str = "VOCORUM_DOCK_SAS_MAC_V1";
const VERSION: u8 = 1;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SasError {
    #[error("this message belongs to another verification run")]
    WrongRun,
    #[error("the other device's key does not match what it committed to")]
    CommitmentMismatch,
    #[error("the other device sent an unusable key")]
    BadKey,
    #[error("the other device's proof does not check")]
    MacMismatch,
    #[error("malformed message")]
    Malformed,
    #[error("unsupported version")]
    Version,
    #[error("a safety code of the other kind: for my own devices or for a friend's")]
    Kind,
}

/// A device as the safety code binds it: the keys that are pinned once the codes match. No name and no system type:
/// both hubs keep these messages. A device tells them sealed in the group (`DockGroup::tell`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceInfo {
    pub id: String,
    /// The device's MLS signature public key, base64 without padding.
    pub mls_key: String,
    /// Its own hub's dock signing key, base64 without padding.
    pub hub_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Start {
    pub v: u8,
    pub dock: String,
    pub run: String,
    pub from: DeviceInfo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Accept {
    pub run: String,
    pub from: DeviceInfo,
    pub commitment: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Key {
    pub run: String,
    pub key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MacMsg {
    pub run: String,
    pub mac: String,
}

/// What both screens show. The same on both sides only if nobody is in the middle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Codes {
    pub emoji: [u8; 7],
    pub decimals: (u16, u16, u16),
}

/// Canonical JSON as Matrix defines it for these messages: keys sorted, no spaces. Our messages hold only
/// strings and small integers, so no float rules apply.
fn canonical(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let body: Vec<String> = keys.iter().map(|k| format!("{}:{}", serde_json::Value::String((*k).clone()), canonical(&map[*k]))).collect();
            format!("{{{}}}", body.join(","))
        }
        serde_json::Value::Array(items) => format!("[{}]", items.iter().map(canonical).collect::<Vec<_>>().join(",")),
        other => other.to_string(),
    }
}

fn canonical_of<T: Serialize>(value: &T) -> String {
    canonical(&serde_json::to_value(value).expect("plain data"))
}

/// Each field as `<length>:<value>`, so no choice of values can make two different inputs read the same.
pub(crate) fn fields(label: &str, parts: &[&str]) -> String {
    let mut out = String::from(label);
    for part in parts {
        out.push('|');
        out.push_str(&part.len().to_string());
        out.push(':');
        out.push_str(part);
    }
    out
}

fn commitment(key: &Curve25519PublicKey, start: &Start) -> String {
    let mut hash = Sha256::new();
    hash.update(key.to_base64().as_bytes());
    hash.update(canonical_of(start).as_bytes());
    B64.encode(hash.finalize())
}

fn random_run() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("system randomness");
    B64.encode(bytes)
}

fn device_fields(d: &DeviceInfo) -> [&str; 3] {
    [&d.id, &d.mls_key, &d.hub_key]
}

/// The run's HKDF info: dock, run, who started, both devices with their keys, both ephemeral keys, in that order.
fn sas_info(start: &Start, accepter: &DeviceInfo, starter_key: &str, accepter_key: &str) -> String {
    let mut parts: Vec<&str> = vec![&start.dock, &start.run, &start.from.id];
    parts.extend(device_fields(&start.from));
    parts.push(starter_key);
    parts.extend(device_fields(accepter));
    parts.push(accepter_key);
    fields(SAS_INFO, &parts)
}

fn mac_info(dock: &str, run: &str, sender: &DeviceInfo, receiver: &DeviceInfo) -> String {
    fields(MAC_INFO, &[dock, run, &sender.id, &receiver.id])
}

fn mac_input(device: &DeviceInfo) -> String {
    fields("keys", &[&device.id, &device.mls_key, &device.hub_key])
}

fn parse_key(key: &str) -> Result<Curve25519PublicKey, SasError> {
    Curve25519PublicKey::from_base64(key).map_err(|_| SasError::BadKey)
}

/// The device that starts a run.
pub struct Starter {
    sas: Sas,
    start: Start,
}

impl Starter {
    pub fn new(dock: &str, own: DeviceInfo) -> (Self, Start) {
        let start = Start { v: VERSION, dock: dock.to_owned(), run: random_run(), from: own };
        (Self { sas: Sas::new(), start: start.clone() }, start)
    }

    /// Step 3: only after the commitment has arrived does the starter reveal its key.
    pub fn on_accept(self, accept: Accept) -> Result<(StarterWaiting, Key), SasError> {
        if accept.run != self.start.run {
            return Err(SasError::WrongRun);
        }
        let key = Key { run: self.start.run.clone(), key: self.sas.public_key().to_base64() };
        Ok((StarterWaiting { sas: self.sas, start: self.start, accept }, key))
    }
}

pub struct StarterWaiting {
    sas: Sas,
    start: Start,
    accept: Accept,
}

impl StarterWaiting {
    /// Step 4: the accepter's key must be the one it committed to.
    pub fn on_key(self, key: Key) -> Result<Established, SasError> {
        if key.run != self.start.run {
            return Err(SasError::WrongRun);
        }
        let theirs = parse_key(&key.key)?;
        if commitment(&theirs, &self.start) != self.accept.commitment {
            return Err(SasError::CommitmentMismatch);
        }
        let own_key = self.sas.public_key().to_base64();
        let info = sas_info(&self.start, &self.accept.from, &own_key, &key.key);
        let sas = self.sas.diffie_hellman(theirs).map_err(|_| SasError::BadKey)?;
        Ok(Established { sas, info, dock: self.start.dock, run: self.start.run, own: self.start.from, peer: self.accept.from })
    }
}

/// The device that answers a run.
pub struct Accepter {
    sas: Sas,
    start: Start,
    own: DeviceInfo,
}

impl Accepter {
    /// Step 2: commit to an ephemeral key before seeing the starter's. `own_devices`: what this person started, adding
    /// a device of their own or docking with a friend; a run of the other kind is refused (Reviewer, 22 Dec).
    pub fn on_start(start: Start, own: DeviceInfo, own_devices: bool) -> Result<(Self, Accept), SasError> {
        if start.v != VERSION {
            return Err(SasError::Version);
        }
        if crate::group::is_own(&start.dock) != own_devices {
            return Err(SasError::Kind);
        }
        if start.run.is_empty() || start.dock.is_empty() {
            return Err(SasError::Malformed);
        }
        let sas = Sas::new();
        let accept = Accept { run: start.run.clone(), from: own.clone(), commitment: commitment(&sas.public_key(), &start) };
        Ok((Self { sas, start, own }, accept))
    }

    /// Step 4: reveal the committed key, and establish.
    pub fn on_key(self, key: Key) -> Result<(Established, Key), SasError> {
        if key.run != self.start.run {
            return Err(SasError::WrongRun);
        }
        let theirs = parse_key(&key.key)?;
        let own_key = self.sas.public_key().to_base64();
        let info = sas_info(&self.start, &self.own, &key.key, &own_key);
        let sas = self.sas.diffie_hellman(theirs).map_err(|_| SasError::BadKey)?;
        let reply = Key { run: self.start.run.clone(), key: own_key };
        Ok((Established { sas, info, dock: self.start.dock, run: self.start.run, own: self.own, peer: self.start.from }, reply))
    }
}

/// Both keys are exchanged: show the codes and wait for the person.
pub struct Established {
    sas: EstablishedSas,
    info: String,
    dock: String,
    run: String,
    own: DeviceInfo,
    peer: DeviceInfo,
}

impl Established {
    pub fn codes(&self) -> Codes {
        let bytes = self.sas.bytes(&self.info);
        Codes { emoji: bytes.emoji_indices(), decimals: bytes.decimals() }
    }

    /// The other device as it presented itself: shown with the codes, trusted only after `Confirmed::on_mac`.
    pub fn peer(&self) -> &DeviceInfo {
        &self.peer
    }

    /// The person pressed "they match": only now does this device prove its keys.
    pub fn confirm_match(self) -> (Confirmed, MacMsg) {
        let mac = self.sas.calculate_mac(&mac_input(&self.own), &mac_info(&self.dock, &self.run, &self.own, &self.peer));
        let msg = MacMsg { run: self.run.clone(), mac: mac.to_base64() };
        (Confirmed { sas: self.sas, dock: self.dock, run: self.run, own: self.own, peer: self.peer }, msg)
    }

    /// The person pressed "they differ", or the run stopped: a failed run (the caller records it).
    pub fn mismatch(self) {}
}

pub struct Confirmed {
    sas: EstablishedSas,
    dock: String,
    run: String,
    own: DeviceInfo,
    peer: DeviceInfo,
}

/// The other device's keys, to pin. Reached only when this person pressed "they match" and the other device's
/// proof checks; that proof is sent only after the other person pressed "they match" too.
/// Made only here, by `on_mac`: holding one proves the codes matched and the MAC checked.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Verified {
    pub dock: String,
    pub peer: DeviceInfo,
}

impl Confirmed {
    pub fn on_mac(self, msg: MacMsg) -> Result<Verified, SasError> {
        if msg.run != self.run {
            return Err(SasError::WrongRun);
        }
        let tag = Mac::from_base64(&msg.mac).map_err(|_| SasError::Malformed)?;
        self.sas
            .verify_mac(&mac_input(&self.peer), &mac_info(&self.dock, &self.run, &self.peer, &self.own), &tag)
            .map_err(|_| SasError::MacMismatch)?;
        Ok(Verified { dock: self.dock, peer: self.peer })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(id: &str) -> DeviceInfo {
        DeviceInfo { id: id.into(), mls_key: B64.encode(format!("mls-{id}")), hub_key: B64.encode(format!("hub-{id}")) }
    }

    struct Run {
        a: Established,
        b: Established,
    }

    fn honest(a_dev: DeviceInfo, b_dev: DeviceInfo) -> Run {
        let (starter, start) = Starter::new("dock-1", a_dev);
        let (accepter, accept) = Accepter::on_start(start, b_dev, false).unwrap();
        let (waiting, a_key) = starter.on_accept(accept).unwrap();
        let (b, b_key) = accepter.on_key(a_key).unwrap();
        let a = waiting.on_key(b_key).unwrap();
        Run { a, b }
    }

    #[test]
    fn honest_run_shows_the_same_codes_and_verifies_both_ways() {
        let (alice, bob) = (device("x1"), device("s1"));
        let Run { a, b } = honest(alice.clone(), bob.clone());
        assert_eq!(a.codes(), b.codes());
        assert_eq!(a.peer(), &bob);
        let (a, a_mac) = a.confirm_match();
        let (b, b_mac) = b.confirm_match();
        assert_eq!(a.on_mac(b_mac).unwrap(), Verified { dock: "dock-1".into(), peer: bob });
        assert_eq!(b.on_mac(a_mac).unwrap(), Verified { dock: "dock-1".into(), peer: alice });
    }

    #[test]
    fn someone_in_the_middle_gets_different_codes_on_the_two_sides() {
        let (alice, bob, mallory) = (device("x1"), device("s1"), device("m1"));
        // Mallory answers Alice as if she were Bob, and starts her own run with Bob as if she were Alice.
        let (x_starter, x_start) = Starter::new("dock-1", alice.clone());
        let (m_accepter, m_accept) = Accepter::on_start(x_start, mallory.clone(), false).unwrap();
        let (x_waiting, x_key) = x_starter.on_accept(m_accept).unwrap();
        let (m_with_x, m_key_to_x) = m_accepter.on_key(x_key).unwrap();
        let x = x_waiting.on_key(m_key_to_x).unwrap();

        let (m_starter, m_start) = Starter::new("dock-1", mallory);
        let (s_accepter, s_accept) = Accepter::on_start(m_start, bob, false).unwrap();
        let (m_waiting, m_key) = m_starter.on_accept(s_accept).unwrap();
        let (s, s_key) = s_accepter.on_key(m_key).unwrap();
        let m_with_s = m_waiting.on_key(s_key).unwrap();

        // Each leg agrees with Mallory, but Alice and Bob compare their own screens with each other.
        assert_eq!(x.codes(), m_with_x.codes());
        assert_eq!(s.codes(), m_with_s.codes());
        assert_ne!(x.codes(), s.codes());
    }

    #[test]
    fn an_accepter_that_changes_its_key_after_committing_is_caught() {
        let (starter, start) = Starter::new("dock-1", device("x1"));
        let (accepter, accept) = Accepter::on_start(start.clone(), device("s1"), false).unwrap();
        let (waiting, a_key) = starter.on_accept(accept).unwrap();
        // A second accepter object stands for a different key than the one committed to.
        let (other, _) = Accepter::on_start(start, device("s1"), false).unwrap();
        let (_, swapped_key) = other.on_key(a_key.clone()).unwrap();
        let _ = accepter;
        assert_eq!(waiting.on_key(swapped_key).err(), Some(SasError::CommitmentMismatch));
    }

    #[test]
    fn a_swapped_long_term_key_changes_the_codes() {
        let (alice, bob) = (device("x1"), device("s1"));
        let (starter, start) = Starter::new("dock-1", alice);
        let (accepter, mut accept) = Accepter::on_start(start, bob, false).unwrap();
        // The hub in between replaces Bob's hub key in the Accept on its way to Alice.
        accept.from.hub_key = B64.encode("hub-mallory");
        let (waiting, a_key) = starter.on_accept(accept).unwrap();
        let (b, b_key) = accepter.on_key(a_key).unwrap();
        let a = waiting.on_key(b_key).unwrap();
        assert_ne!(a.codes(), b.codes());
    }

    #[test]
    fn a_proof_for_other_keys_or_another_run_is_refused() {
        let Run { a, b } = honest(device("x1"), device("s1"));
        let (a, _) = a.confirm_match();
        let (_, b_mac) = b.confirm_match();
        let mut forged = b_mac.clone();
        forged.mac = B64.encode([7u8; 32]);
        let Run { a: a2, .. } = honest(device("x1"), device("s1"));
        let (a2, _) = a2.confirm_match();
        assert_eq!(a2.on_mac(b_mac.clone()).err(), Some(SasError::WrongRun));
        assert_eq!(a.on_mac(forged).err(), Some(SasError::MacMismatch));
    }

    #[test]
    fn an_all_zero_key_is_refused() {
        let (starter, start) = Starter::new("dock-1", device("x1"));
        let (_, accept) = Accepter::on_start(start.clone(), device("s1"), false).unwrap();
        let (waiting, _) = starter.on_accept(accept.clone()).unwrap();
        let zero = Key { run: start.run.clone(), key: B64.encode([0u8; 32]) };
        // The commitment check runs first; a zero key with a matching commitment is refused by the exchange.
        assert!(waiting.on_key(zero.clone()).is_err());
        let (accepter, _) = Accepter::on_start(start, device("s1"), false).unwrap();
        assert_eq!(accepter.on_key(zero).err(), Some(SasError::BadKey));
    }

    #[test]
    fn start_and_accept_hold_no_name_and_no_type() {
        let (_, start) = Starter::new("dock-1", device("x1"));
        let (_, accept) = Accepter::on_start(start.clone(), device("s1"), false).unwrap();
        let keys = |v: &serde_json::Value| v.as_object().unwrap().keys().cloned().collect::<std::collections::BTreeSet<_>>();
        let (start, accept) = (serde_json::to_value(start).unwrap(), serde_json::to_value(accept).unwrap());
        assert_eq!(keys(&start), ["v", "dock", "run", "from"].map(String::from).into());
        assert_eq!(keys(&accept), ["run", "from", "commitment"].map(String::from).into());
        for from in [&start["from"], &accept["from"]] {
            assert_eq!(keys(from), ["id", "mls_key", "hub_key"].map(String::from).into());
        }
    }

    #[test]
    fn inputs_are_length_prefixed() {
        assert_ne!(fields("L", &["a|1:b", "c"]), fields("L", &["a", "b|1:c"]));
        assert_eq!(fields("L", &["ab", ""]), "L|2:ab|0:");
    }

    #[test]
    fn canonical_json_sorts_keys_at_every_level() {
        let value = serde_json::json!({"b": 1, "a": {"d": "x", "c": [2, {"f": 1, "e": 0}]}});
        assert_eq!(canonical(&value), r#"{"a":{"c":[2,{"e":0,"f":1}],"d":"x"},"b":1}"#);
    }
}
