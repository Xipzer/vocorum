//! The device rules of `dock-protocol.md` sections 3, 6 and 11, in memory: alice and bob, each with a hub key.

use super::*;
use vodozemac::Ed25519SecretKey;

const DOCK: &str = "dock-1";

struct Person {
    name: &'static str,
    hub: Ed25519SecretKey,
}

impl Person {
    fn new(name: &'static str) -> Self {
        Self { name, hub: Ed25519SecretKey::new() }
    }

    fn confirm(&self, out: &Outgoing, repair: u64, epoch: u64) -> Confirmation {
        Confirmation {
            dock: DOCK.into(),
            repair,
            epoch,
            commit_hash: out.commit_hash.clone(),
            action: out.action.into(),
            devices: out.devices.clone(),
            signature: self.hub.sign(out.statement.as_bytes()).to_base64(),
        }
    }
}

struct Device {
    me: Identity,
    trust: Trust,
    group: Option<DockGroup>,
}

impl Device {
    fn new(owner: &Person, alice: &Person, bob: &Person) -> Self {
        let me = Identity::new();
        let mut trust = Trust::default();
        trust.pin(owner.name, me.signature_key());
        trust.hub_keys.insert(alice.name.into(), alice.hub.public_key().to_base64());
        trust.hub_keys.insert(bob.name.into(), bob.hub.public_key().to_base64());
        Self { me, trust, group: None }
    }

    fn g(&mut self) -> &mut DockGroup {
        self.group.as_mut().expect("in the group")
    }

    fn send(&mut self, text: &str) -> Vec<u8> {
        let me = &self.me;
        self.group.as_mut().unwrap().send(me, &format!("id-{text}"), text).unwrap()
    }

    fn receive(&mut self, body: &[u8], confirmation: Option<&Confirmation>) -> Event {
        let (me, trust) = (&self.me, &mut self.trust);
        self.group.as_mut().unwrap().receive(me, trust, body, confirmation).unwrap()
    }

    fn merge(&mut self) {
        let (me, trust) = (&self.me, &mut self.trust);
        self.group.as_mut().unwrap().merge_pending(me, trust).unwrap();
    }

    fn knows(&mut self, person: &str, other: &Device) {
        self.trust.pin(person, other.me.signature_key());
    }
}

/// alice's laptop and bob's phone, docked after matching safety codes (rule 7).
fn docked() -> (Person, Person, Device, Device) {
    let (alice, bob) = (Person::new("alice"), Person::new("bob"));
    let mut a1 = Device::new(&alice, &alice, &bob);
    let mut b1 = Device::new(&bob, &alice, &bob);
    a1.knows("bob", &b1);
    b1.knows("alice", &a1);
    a1.group = Some(DockGroup::create(&a1.me, DOCK, 0).unwrap());
    let out = a1.group.as_mut().unwrap().add_first_peer(&a1.me, &a1.trust, &b1.me.key_package()).unwrap();
    a1.merge();
    b1.group = Some(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap()).unwrap());
    (alice, bob, a1, b1)
}

fn text(event: Event) -> (String, u64) {
    match event {
        Event::Message { text, missing_before, .. } => (text, missing_before),
        other => panic!("expected a message, got {other:?}"),
    }
}

fn out_of_step(event: &Event) -> &'static str {
    match event {
        Event::OutOfStep { reason, .. } => reason,
        other => panic!("expected out of step, got {other:?}"),
    }
}

#[test]
fn messages_travel_both_ways_numbered_inside_the_encryption() {
    let (_, _, mut a1, mut b1) = docked();
    let m = a1.send("hello");
    assert_eq!(text(b1.receive(&m, None)), ("hello".into(), 0));
    let m = b1.send("hi back");
    assert_eq!(text(a1.receive(&m, None)), ("hi back".into(), 0));
    assert_eq!(a1.g().members().len(), 2);
}

#[test]
fn bodies_are_padded_to_powers_of_two() {
    let (_, _, mut a1, _) = docked();
    for t in ["x", &"y".repeat(400), &"z".repeat(5000)] {
        let body = a1.send(t);
        assert!(body.len() >= 256 && body.len().is_power_of_two(), "{}", body.len());
    }
}

#[test]
fn rule_6_a_message_a_hub_leaves_out_is_noticed() {
    let (_, _, mut a1, mut b1) = docked();
    let (one, _two, three) = (a1.send("one"), a1.send("two"), a1.send("three"));
    assert_eq!(text(b1.receive(&one, None)), ("one".into(), 0));
    assert_eq!(text(b1.receive(&three, None)), ("three".into(), 1));
}

#[test]
fn rule_5_the_same_message_twice_is_dropped() {
    let (_, _, mut a1, mut b1) = docked();
    let m = a1.send("once");
    text(b1.receive(&m, None));
    assert_eq!(b1.receive(&m, None), Event::Duplicate);
}

#[test]
fn rule_5_a_message_from_an_epoch_ahead_is_kept() {
    let (_, _, mut a1, mut b1) = docked();
    let me = &a1.me;
    a1.group.as_mut().unwrap().refresh(me).unwrap();
    a1.merge();
    let m = a1.send("after the refresh");
    assert_eq!(b1.receive(&m, None), Event::Ahead);
}

#[test]
fn rule_5_a_message_older_than_the_kept_epochs_is_asked_again() {
    let (_, _, mut a1, mut b1) = docked();
    let old = a1.send("old");
    for _ in 0..=MAX_PAST_EPOCHS {
        let me = &a1.me;
        let out = a1.group.as_mut().unwrap().refresh(me).unwrap();
        a1.merge();
        assert!(matches!(b1.receive(&frame(&out.commit).unwrap(), None), Event::Commit { .. }));
    }
    assert_eq!(b1.receive(&old, None), Event::TooOld);
}

#[test]
fn rule_5_only_right_epoch_wrong_key_is_out_of_step() {
    let (_, _, mut a1, mut b1) = docked();
    let body = a1.send("bent");
    let len = unframe(&body).unwrap().len();
    let mut bent = body.clone();
    bent[4 + len - 1] ^= 1;
    assert_eq!(out_of_step(&b1.receive(&bent, None)), "right epoch, wrong key");
}

#[test]
fn an_own_device_is_added_only_with_the_hub_confirmation() {
    let (alice, bob, mut a1, mut b1) = docked();
    let a2 = Device::new(&alice, &alice, &bob);
    a1.knows("alice", &a2);
    let me = &a1.me;
    let out = a1.group.as_mut().unwrap().add_own_devices(me, &a1.trust, &[a2.me.key_package()]).unwrap();
    assert_eq!(out_of_step(&b1.receive(&frame(&out.commit).unwrap(), None)), "no confirmation from the committer's hub");

    let (alice, bob, mut a1, mut b1) = docked();
    let mut a2 = Device::new(&alice, &alice, &bob);
    a1.knows("alice", &a2);
    let me = &a1.me;
    let out = a1.group.as_mut().unwrap().add_own_devices(me, &a1.trust, &[a2.me.key_package()]).unwrap();
    let conf = alice.confirm(&out, 0, 1);
    match b1.receive(&frame(&out.commit).unwrap(), Some(&conf)) {
        Event::Commit { added, removed, .. } => {
            assert_eq!(added, vec![a2.me.id().to_string()]);
            assert!(removed.is_empty());
        }
        other => panic!("{other:?}"),
    }
    a1.merge();
    a2.knows("alice", &a1);
    a2.knows("bob", &b1);
    a2.group = Some(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &out.welcome.unwrap()).unwrap());
    let m = b1.send("to both");
    assert_eq!(text(a2.receive(&m, None)).0, "to both");
    assert_eq!(text(a1.receive(&m, None)).0, "to both");
    // bob's phone now trusts the new desktop as alice's.
    assert_eq!(b1.trust.pins[a2.me.id()].person, "alice");
}

#[test]
fn a_confirmation_for_other_devices_or_from_the_wrong_hub_is_refused() {
    for case in 0..3 {
        let (alice, bob, mut a1, mut b1) = docked();
        let a2 = Device::new(&alice, &alice, &bob);
        a1.knows("alice", &a2);
        let me = &a1.me;
        let out = a1.group.as_mut().unwrap().add_own_devices(me, &a1.trust, &[a2.me.key_package()]).unwrap();
        let mut conf = alice.confirm(&out, 0, 1);
        match case {
            0 => conf.signature = bob.hub.sign(out.statement.as_bytes()).to_base64(),
            1 => conf.devices = vec![device_id(b"someone else")],
            _ => conf.epoch = 7,
        }
        assert_eq!(out_of_step(&b1.receive(&frame(&out.commit).unwrap(), Some(&conf))), "confirmation does not match");
    }
}

/// Three devices: alice's laptop and desktop, bob's phone.
fn three() -> (Person, Person, Device, Device, Device) {
    let (alice, bob, mut a1, mut b1) = docked();
    let mut a2 = Device::new(&alice, &alice, &bob);
    a1.knows("alice", &a2);
    let me = &a1.me;
    let out = a1.group.as_mut().unwrap().add_own_devices(me, &a1.trust, &[a2.me.key_package()]).unwrap();
    let conf = alice.confirm(&out, 0, 1);
    assert!(matches!(b1.receive(&frame(&out.commit).unwrap(), Some(&conf)), Event::Commit { .. }));
    a1.merge();
    a2.knows("alice", &a1);
    a2.knows("bob", &b1);
    a2.group = Some(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &out.welcome.unwrap()).unwrap());
    (alice, bob, a1, a2, b1)
}

#[test]
fn nobody_removes_a_device_of_the_other_person() {
    let (_, bob, mut a1, a2, mut b1) = three();
    let me = &b1.me;
    let refused = b1.group.as_mut().unwrap().remove_own_devices(me, &b1.trust, &[a2.me.id().to_string()]);
    assert_eq!(refused.unwrap_err(), DockError::Refused("a device of another person"));

    // bob's phone made the commit anyway, and bob's hub signed it.
    let g = b1.group.as_mut().unwrap();
    let leaf = g.group.members().find(|m| member_id(&m.credential, &m.signature_key).as_deref() == Some(a2.me.id())).unwrap().index;
    let (commit, _, _) = g.group.remove_members(&b1.me.provider, &b1.me.signer, &[leaf]).unwrap();
    let out = g.outgoing(commit, None, "remove", vec![a2.me.id().to_string()], 2).unwrap();
    let conf = bob.confirm(&out, 0, 2);
    assert_eq!(out_of_step(&a1.receive(&frame(&out.commit).unwrap(), Some(&conf))), "removes a device of another person");
}

#[test]
fn nothing_from_a_removed_device_is_shown() {
    let (alice, _, mut a1, mut a2, mut b1) = three();
    let late = a2.send("sent before it knew");
    let me = &a1.me;
    let out = a1.group.as_mut().unwrap().remove_own_devices(me, &a1.trust, &[a2.me.id().to_string()]).unwrap();
    let conf = alice.confirm(&out, 0, 2);
    match b1.receive(&frame(&out.commit).unwrap(), Some(&conf)) {
        Event::Commit { removed, .. } => assert_eq!(removed, vec![a2.me.id().to_string()]),
        other => panic!("{other:?}"),
    }
    a1.merge();
    assert!(b1.trust.tombstones.contains(a2.me.id()));
    assert_eq!(b1.receive(&late, None), Event::FromRemoved);
    assert_eq!(b1.g().members().len(), 2);
}

#[test]
fn a_removed_device_cannot_be_added_again() {
    let (alice, bob, mut a1, a2, mut b1) = three();
    let me = &a1.me;
    let out = a1.group.as_mut().unwrap().remove_own_devices(me, &a1.trust, &[a2.me.id().to_string()]).unwrap();
    let conf = alice.confirm(&out, 0, 2);
    b1.receive(&frame(&out.commit).unwrap(), Some(&conf));
    a1.merge();
    let refused = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]);
    assert_eq!(refused.unwrap_err(), DockError::Refused("not approved on one of my devices"));
    let _ = bob;
}

#[test]
fn rule_7_only_the_first_step_of_a_new_group_adds_the_other_person() {
    let (alice, bob, mut a1, _) = docked();
    let stranger = Device::new(&bob, &alice, &bob);
    a1.knows("bob", &stranger);
    let me = &a1.me;
    let refused = a1.group.as_mut().unwrap().add_first_peer(me, &a1.trust, &stranger.me.key_package());
    assert_eq!(refused.unwrap_err(), DockError::Refused("only the first step of a new group"));
    let refused = a1.group.as_mut().unwrap().add_own_devices(me, &a1.trust, &[stranger.me.key_package()]);
    assert_eq!(refused.unwrap_err(), DockError::Refused("a device of another person"));

    let mut fresh = DockGroup::create(&a1.me, "dock-2", 0).unwrap();
    let unpinned = Device::new(&bob, &alice, &bob);
    let refused = fresh.add_first_peer(&a1.me, &a1.trust, &unpinned.me.key_package());
    assert_eq!(refused.unwrap_err(), DockError::Refused("not pinned by the safety code"));
}

#[test]
fn rule_1_a_repair_number_must_grow_and_lives_in_the_group_id() {
    let (alice, bob) = (Person::new("alice"), Person::new("bob"));
    let mut a1 = Device::new(&alice, &alice, &bob);
    let mut b1 = Device::new(&bob, &alice, &bob);
    a1.knows("bob", &b1);
    b1.knows("alice", &a1);
    b1.trust.highest_repair.insert(DOCK.into(), 1);
    for (repair, ok) in [(1, false), (2, true)] {
        let mut g = DockGroup::create(&a1.me, DOCK, repair).unwrap();
        let out = g.add_first_peer(&a1.me, &a1.trust, &b1.me.key_package()).unwrap();
        let joined = DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap());
        match joined {
            Ok(g) => {
                assert!(ok);
                assert_eq!((g.repair(), g.dock()), (2, DOCK));
            }
            Err(e) => {
                assert!(!ok);
                assert_eq!(e, DockError::Refused("repair number not higher"));
            }
        }
    }
    assert_eq!(parse_group_id(&group_id("a/b", 7)), Some(("a/b".into(), 7)));
    let mut other = DockGroup::create(&a1.me, "dock-9", 3).unwrap();
    let out = other.add_first_peer(&a1.me, &a1.trust, &b1.me.key_package()).unwrap();
    assert_eq!(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap()).err(), Some(DockError::Refused("another dock")));
}

#[test]
fn rule_8_a_credential_that_names_another_key_is_refused() {
    let (alice, bob, mut a1, _) = docked();
    let mut liar = Identity::new();
    liar.credential.credential = BasicCredential::new(a1.me.id().as_bytes().to_vec()).into();
    a1.trust.pin("alice", liar.signature_key());
    let refused = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[liar.key_package()]);
    assert_eq!(refused.unwrap_err(), DockError::Refused("credential does not name its key"));
    let _ = (alice, bob);
}

#[test]
fn rule_9_a_key_package_carries_only_the_device_id() {
    let me = Identity::new();
    let bytes = me.key_package();
    let MlsMessageBodyIn::KeyPackage(kp) = MlsMessageIn::tls_deserialize_exact(&bytes).unwrap().extract() else { panic!() };
    let kp = kp.validate(me.provider.crypto(), ProtocolVersion::Mls10).unwrap();
    assert_eq!(kp.leaf_node().credential().serialized_content(), me.id().as_bytes());
    assert_eq!(me.id(), device_id(me.signature_key()));
    assert_eq!(me.id().len(), 43);
    assert!(!kp.last_resort());
}

#[test]
fn a_message_from_a_kept_past_epoch_names_its_sender_even_if_its_leaf_moved() {
    let (alice, _, mut a1, mut a2, mut b1) = three();
    let earlier = a2.send("before the removal");
    let from_a1 = a1.send("from the laptop, old epoch");
    let me = &a1.me;
    let out = a1.group.as_mut().unwrap().remove_own_devices(me, &a1.trust, &[a2.me.id().to_string()]).unwrap();
    let conf = alice.confirm(&out, 0, 2);
    b1.receive(&frame(&out.commit).unwrap(), Some(&conf));
    match b1.receive(&from_a1, None) {
        Event::Message { from, .. } => assert_eq!(from, a1.me.id()),
        other => panic!("{other:?}"),
    }
    assert_eq!(b1.receive(&earlier, None), Event::FromRemoved);
}
