//! The device rules of `dock-protocol.md` sections 3, 6 and 11, in memory: alice and bob, each with a hub key.

use super::*;
use crate::sas::DeviceInfo;
use vodozemac::Ed25519SecretKey;

pub(super) const DOCK: &str = "dock-1";

pub(super) struct Person {
    name: &'static str,
    hub: Ed25519SecretKey,
}

impl Person {
    pub(super) fn new(name: &'static str) -> Self {
        Self { name, hub: Ed25519SecretKey::new() }
    }

    pub(super) fn confirm(&self, out: &Outgoing, repair: u64, epoch: u64) -> Confirmation {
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

pub(super) struct Device {
    pub(super) me: Identity,
    pub(super) trust: Trust,
    pub(super) group: Option<DockGroup>,
}

impl Device {
    pub(super) fn new(owner: &Person, alice: &Person, bob: &Person) -> Self {
        let me = Identity::new();
        let mut trust = Trust::default();
        trust.pin(owner.name, me.signature_key()).unwrap();
        trust.hub_keys.insert(alice.name.into(), alice.hub.public_key().to_base64());
        trust.hub_keys.insert(bob.name.into(), bob.hub.public_key().to_base64());
        Self { me, trust, group: None }
    }

    pub(super) fn g(&mut self) -> &mut DockGroup {
        self.group.as_mut().expect("in the group")
    }

    pub(super) fn send(&mut self, text: &str) -> Vec<u8> {
        let me = &self.me;
        let id = if text.len() < 100 { format!("id-{text}") } else { format!("id-{}-{}", text.len(), &text[..90]) };
        let g = self.group.as_mut().unwrap();
        g.tell_after = None;
        g.send(me, &id, text).unwrap()
    }

    /// Both told their name and type (6e) without using up numbers: `told_tests` is about that part.
    pub(super) fn told_already(&mut self) {
        both_told(self.group.as_mut().unwrap(), &self.me);
    }

    pub(super) fn receive(&mut self, body: &[u8], confirmation: Option<&Confirmation>) -> Event {
        let (me, trust) = (&self.me, &mut self.trust);
        self.group.as_mut().unwrap().receive(me, trust, body, confirmation).unwrap()
    }

    pub(super) fn merge(&mut self) {
        let (me, trust) = (&self.me, &mut self.trust);
        self.group.as_mut().unwrap().merge_pending(me, trust).unwrap();
    }

    pub(super) fn knows(&mut self, person: &str, other: &Device) {
        self.trust.pin(person, other.me.signature_key()).unwrap();
    }
}

fn both_told(g: &mut DockGroup, me: &Identity) {
    (g.heard, g.tell_after) = (true, None);
    g.save(me).unwrap();
}

/// alice's laptop and bob's phone, docked after matching safety codes (rule 7).
pub(super) fn docked() -> (Person, Person, Device, Device) {
    let (alice, bob) = (Person::new("alice"), Person::new("bob"));
    let mut a1 = Device::new(&alice, &alice, &bob);
    let mut b1 = Device::new(&bob, &alice, &bob);
    a1.knows("bob", &b1);
    b1.knows("alice", &a1);
    a1.group = Some(DockGroup::create(&a1.me, DOCK, 0).unwrap());
    let out = a1.group.as_mut().unwrap().add_first_peer(&a1.me, &a1.trust, &verified(DOCK, b1.me.signature_key()), &b1.me.key_package()).unwrap();
    a1.merge();
    b1.group = Some(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap(), JoinAs::First { verified: &verified(DOCK, a1.me.signature_key()) }).unwrap());
    for d in [&mut a1, &mut b1] {
        d.told_already();
    }
    (alice, bob, a1, b1)
}

pub(super) fn text(event: Event) -> (String, u64) {
    match event {
        Event::Message { text, missing_before, .. } => (text, missing_before),
        other => panic!("expected a message, got {other:?}"),
    }
}

pub(super) fn out_of_step(event: &Event) -> &'static str {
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
    told(&a2, &a1);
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
    a2.group = Some(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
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

/// What my other device's entry would have told the new one (3.3, step 4), before the add.
pub(super) fn told(to: &Device, by: &Device) {
    let entry = by.group.as_ref().unwrap().entry(&by.trust, "");
    to.me.provider.set_meta(&entry_key(DOCK), &serde_json::to_vec(&Held { from: by.me.id().into(), entry }).unwrap()).unwrap();
}

/// Three devices: alice's laptop and desktop, bob's phone.
pub(super) fn three() -> (Person, Person, Device, Device, Device) {
    let (alice, bob, mut a1, mut b1) = docked();
    let mut a2 = Device::new(&alice, &alice, &bob);
    a1.knows("alice", &a2);
    let me = &a1.me;
    let out = a1.group.as_mut().unwrap().add_own_devices(me, &a1.trust, &[a2.me.key_package()]).unwrap();
    told(&a2, &a1);
    let conf = alice.confirm(&out, 0, 1);
    assert!(matches!(b1.receive(&frame(&out.commit).unwrap(), Some(&conf)), Event::Commit { .. }));
    a1.merge();
    a2.knows("alice", &a1);
    a2.knows("bob", &b1);
    a2.group = Some(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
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
    let refused = a1.group.as_mut().unwrap().add_first_peer(me, &a1.trust, &verified(DOCK, stranger.me.signature_key()), &stranger.me.key_package());
    assert_eq!(refused.unwrap_err(), DockError::Refused("only the first step of a new group"));
    let refused = a1.group.as_mut().unwrap().add_own_devices(me, &a1.trust, &[stranger.me.key_package()]);
    assert_eq!(refused.unwrap_err(), DockError::Refused("a device of another person"));

    let mut fresh = DockGroup::create(&a1.me, "dock-2", 0).unwrap();
    let unpinned = Device::new(&bob, &alice, &bob);
    let refused = fresh.add_first_peer(&a1.me, &a1.trust, &verified("dock-2", unpinned.me.signature_key()), &unpinned.me.key_package());
    assert_eq!(refused.unwrap_err(), DockError::Refused("not pinned by the safety code"));
}

#[test]
fn rule_1_the_repair_number_lives_in_the_group_id_and_only_the_first_group_joins_as_first() {
    assert_eq!(parse_group_id(&group_id("a/b", 7)), Some(("a/b".into(), 7)));
    let (alice, bob) = (Person::new("alice"), Person::new("bob"));
    let mut a1 = Device::new(&alice, &alice, &bob);
    let mut b1 = Device::new(&bob, &alice, &bob);
    a1.knows("bob", &b1);
    b1.knows("alice", &a1);
    let mut later = DockGroup::create(&a1.me, DOCK, 2).unwrap();
    let out = later.add_first_peer(&a1.me, &a1.trust, &verified(DOCK, b1.me.signature_key()), &b1.me.key_package()).unwrap();
    assert_eq!(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap(), JoinAs::First { verified: &verified(DOCK, a1.me.signature_key()) }).err(), Some(DockError::Refused("not the first step of a new group")));
    let mut other = DockGroup::create(&a1.me, "dock-9", 0).unwrap();
    let out = other.add_first_peer(&a1.me, &a1.trust, &verified("dock-9", b1.me.signature_key()), &b1.me.key_package()).unwrap();
    let v = verified(DOCK, a1.me.signature_key());
    assert_eq!(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap(), JoinAs::First { verified: &v }).err(), Some(DockError::Refused("another dock")));
}

fn repair(maker: &mut Device, person: &Person, with: &[&Device]) -> (DockGroup, Outgoing, Confirmation) {
    let kps: Vec<Vec<u8>> = with.iter().map(|d| d.me.key_package()).collect();
    let (group, out) = DockGroup::make_repair(&maker.me, &maker.trust, maker.group.as_ref().unwrap(), &kps).unwrap();
    let conf = person.confirm(&out, group.repair(), 0);
    (group, out, conf)
}

fn join_repair(d: &mut Device, out: &Outgoing, conf: &Confirmation) -> Result<DockGroup, DockError> {
    DockGroup::join(&d.me, &mut d.trust, DOCK, out.welcome.as_ref().unwrap(), JoinAs::Repair { previous: d.group.as_ref().unwrap(), confirmation: conf })
}

#[test]
fn a_repair_leaves_out_only_its_makers_own_devices_and_needs_its_hub() {
    let (alice, _, mut a1, a2, mut b1) = three();
    let (group, out, conf) = repair(&mut a1, &alice, &[&b1]);
    assert_eq!(group.repair(), 1);
    assert_eq!(out.devices.len(), 2);

    // Signed by no hub: refused before the Welcome is opened, so the key package is still there.
    let mut wrong = conf.clone();
    wrong.signature = Ed25519SecretKey::new().sign(out.statement.as_bytes()).to_base64();
    assert_eq!(join_repair(&mut b1, &out, &wrong).err(), Some(DockError::Refused("confirmation does not match")));

    let joined = join_repair(&mut b1, &out, &conf).unwrap();
    let mut group = group;
    group.repair_taken(&a1.me, &mut a1.trust).unwrap();
    a1.group = Some(group);
    b1.group = Some(joined);
    let m = a1.send("after the repair");
    assert_eq!(text(b1.receive(&m, None)).0, "after the repair");
    assert_eq!(b1.g().members().len(), 2);
    assert!(!b1.g().members().contains(&a2.me.id().to_string()));

    // The same repair again, or an older number, is refused.
    let mut b1_again = b1;
    assert_eq!(join_repair(&mut b1_again, &out, &conf).err(), Some(DockError::Refused("repair number not higher")));

    // Signed by the other person's hub: refused once the Welcome names its maker (that key package is used up).
    let (alice, bob, mut a1, _, mut b1) = three();
    let (_, out, _) = repair(&mut a1, &alice, &[&b1]);
    let by_bob = bob.confirm(&out, 1, 0);
    assert_eq!(join_repair(&mut b1, &out, &by_bob).err(), Some(DockError::Refused("confirmation does not match")));
}

#[test]
fn nobody_repairs_the_other_persons_device_away() {
    let (_, _, mut a1, _, b1) = three();
    let refused = DockGroup::make_repair(&a1.me, &a1.trust, a1.group.as_ref().unwrap(), &[]);
    assert_eq!(refused.err(), Some(DockError::Refused("leaves out a device of another person: that person repairs")));
    let _ = (&mut a1, b1);
}

#[test]
fn a_device_already_in_the_dock_accepts_only_a_repair() {
    let (alice, bob, mut a1, mut b1) = docked();
    let mut fresh = DockGroup::create(&a1.me, DOCK, 5).unwrap();
    let out = fresh.add_first_peer(&a1.me, &a1.trust, &verified(DOCK, b1.me.signature_key()), &b1.me.key_package()).unwrap();
    let w = out.welcome.unwrap();
    let v = verified(DOCK, a1.me.signature_key());
    for how in [JoinAs::First { verified: &v }, JoinAs::Added] {
        assert_eq!(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &w, how).err(), Some(DockError::Refused("already in this dock: only a repair")));
    }
    let _ = (alice, bob, &mut a1);
}

#[test]
fn rule_4_a_device_the_repairer_never_heard_of_makes_its_own_person_repair() {
    let (alice, bob, mut a1, mut b1) = docked();
    // bob adds his tablet; alice's laptop misses that commit.
    let mut b2 = Device::new(&bob, &alice, &bob);
    b1.knows("bob", &b2);
    let me = &b1.me;
    let out = b1.group.as_mut().unwrap().add_own_devices(me, &b1.trust, &[b2.me.key_package()]).unwrap();
    told(&b2, &b1);
    b1.merge();
    b2.knows("bob", &b1);
    b2.knows("alice", &a1);
    b2.group = Some(DockGroup::join(&b2.me, &mut b2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());

    // alice repairs with what she knows; bob's phone refuses, because his tablet is left out.
    let (_, out, conf) = repair(&mut a1, &alice, &[&b1]);
    assert_eq!(join_repair(&mut b1, &out, &conf).err(), Some(DockError::Refused("leaves out a device of another person")));

    // So bob's phone repairs, with the next number, without the tablet; alice joins; then bob adds the tablet.
    b1.trust.highest_repair.insert(DOCK.into(), 1);
    let (group, out, conf) = repair(&mut b1, &bob, &[&a1]);
    assert_eq!(group.repair(), 2);
    let joined = join_repair(&mut a1, &out, &conf).unwrap();
    let mut group = group;
    group.repair_taken(&b1.me, &mut b1.trust).unwrap();
    a1.group = Some(joined);
    b1.group = Some(group);
    let me = &b1.me;
    let out = b1.group.as_mut().unwrap().add_own_devices(me, &b1.trust, &[b2.me.key_package()]).unwrap();
    told(&b2, &b1);
    let conf = bob.confirm(&out, 2, 1);
    match a1.receive(&frame(&out.commit).unwrap(), Some(&conf)) {
        Event::Commit { added, .. } => assert_eq!(added, vec![b2.me.id().to_string()]),
        other => panic!("{other:?}"),
    }
    b1.merge();
    let mut tablet = b2;
    tablet.group = None;
    tablet.trust.highest_repair.clear();
    tablet.group = Some(DockGroup::join(&tablet.me, &mut tablet.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
    let m = a1.send("hello tablet");
    assert_eq!(text(tablet.receive(&m, None)).0, "hello tablet");
}

#[test]
fn a_contested_removal_stops_the_dock_for_both_people() {
    let (alice, _, mut a1, mut a2, mut b1) = three();
    // The laptop and a stolen desktop remove each other at the same epoch; the hub takes the desktop's.
    let me = &a1.me;
    let mine = a1.group.as_mut().unwrap().remove_own_devices(me, &a1.trust, &[a2.me.id().to_string()]).unwrap();
    let my_conf = alice.confirm(&mine, 0, 2);
    let me = &a2.me;
    let theirs = a2.group.as_mut().unwrap().remove_own_devices(me, &a2.trust, &[a1.me.id().to_string()]).unwrap();
    let their_conf = alice.confirm(&theirs, 0, 2);
    assert!(matches!(b1.receive(&frame(&theirs.commit).unwrap(), Some(&their_conf)), Event::Commit { .. }));
    a2.merge();

    let contest = Contest::make(&a1.me, my_conf.clone());
    // Not signed by the device it names: nothing happens.
    let mut forged = contest.clone();
    forged.device = a2.me.id().into();
    assert!(!forged.apply(&b1.me, &mut b1.trust).unwrap());
    // A removal that does not name the remover: nothing happens.
    let mut other = Contest::make(&a1.me, Confirmation { devices: vec![b1.me.id().into()], ..my_conf.clone() });
    other.removal.signature = alice.hub.sign(Confirmation::statement(DOCK, 0, 2, &mine.commit_hash, "remove", &other.removal.devices).as_bytes()).to_base64();
    assert!(!other.apply(&b1.me, &mut b1.trust).unwrap());
    assert!(b1.trust.stopped.is_empty());

    assert!(contest.apply(&b1.me, &mut b1.trust).unwrap());
    // A thief's app would not stop by itself.
    let m = a2.send("the thief writes");
    assert!(contest.apply(&a2.me, &mut a2.trust).unwrap());
    assert_eq!(out_of_step(&b1.receive(&m, None)), "stopped: compare the safety code again");
    let refused = DockGroup::make_repair(&b1.me, &b1.trust, b1.group.as_ref().unwrap(), &[]);
    assert_eq!(refused.err(), Some(DockError::Refused("stopped: compare the safety code again")));
}

#[test]
fn rule_8_a_credential_that_names_another_key_is_refused() {
    let (alice, bob, mut a1, _) = docked();
    let mut liar = Identity::new();
    liar.credential.credential = BasicCredential::new(a1.me.id().as_bytes().to_vec()).into();
    a1.trust.pin("alice", liar.signature_key()).unwrap();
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

pub(super) fn file_device(dir: &std::path::Path, key: &[u8; 32]) -> Identity {
    Identity::open(crate::store::DockProvider::open(Some(&dir.join("dock-store.db")), key).unwrap()).unwrap()
}

pub(super) fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("vocorum-dock-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn the_store_comes_back_after_a_restart_and_holds_no_plain_text() {
    let dir = temp_dir("restart");
    let key = [7u8; 32];
    let (alice, bob) = (Person::new("alice"), Person::new("bob"));
    let mut b1 = Device::new(&bob, &alice, &bob);
    let marker = "MARKER-plain-text-7f3a";
    let laptop_id;
    {
        let me = file_device(&dir, &key);
        laptop_id = me.id().to_string();
        let mut trust = Trust::default();
        trust.pin("alice", me.signature_key()).unwrap();
        trust.hub_keys = b1.trust.hub_keys.clone();
        trust.pin("bob", b1.me.signature_key()).unwrap();
        trust.save(&me).unwrap();
        b1.trust.pin("alice", me.signature_key()).unwrap();
        let mut g = DockGroup::create(&me, DOCK, 0).unwrap();
        let out = g.add_first_peer(&me, &trust, &verified(DOCK, b1.me.signature_key()), &b1.me.key_package()).unwrap();
        g.merge_pending(&me, &mut trust).unwrap();
        b1.group = Some(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap(), JoinAs::First { verified: &verified(DOCK, me.signature_key()) }).unwrap());
        both_told(&mut g, &me);
        let m = g.send(&me, "m1", marker).unwrap();
        assert_eq!(text(b1.receive(&m, None)).0, marker);
    }
    let me = file_device(&dir, &key);
    assert_eq!(me.id(), laptop_id);
    let mut trust = Trust::load(&me).unwrap();
    let mut g = DockGroup::load(&me, DOCK).unwrap().unwrap();
    assert_eq!(me.store().messages(DOCK).unwrap()[0].text, marker);
    let m = g.send(&me, "m2", "after the restart").unwrap();
    assert_eq!(text(b1.receive(&m, None)), ("after the restart".into(), 0));
    b1.told_already();
    let reply = b1.send("welcome back");
    assert_eq!(text(g.receive(&me, &mut trust, &reply, None).unwrap()).0, "welcome back");
    drop((g, me));

    for entry in std::fs::read_dir(&dir).unwrap() {
        let bytes = std::fs::read(entry.unwrap().path()).unwrap();
        assert!(!bytes.windows(marker.len()).any(|w| w == marker.as_bytes()));
        assert!(!bytes.windows(15).any(|w| w == b"SQLite format 3"));
    }
    assert!(matches!(crate::store::DockProvider::open(Some(&dir.join("dock-store.db")), &[8u8; 32]), Err(crate::store::StoreError::WrongKey)));
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_change_pending_at_a_crash_is_merged_after_the_restart_if_the_hub_took_it() {
    let dir = temp_dir("crash");
    let key = [9u8; 32];
    let (alice, bob) = (Person::new("alice"), Person::new("bob"));
    let mut b1 = Device::new(&bob, &alice, &bob);
    let commit;
    {
        let me = file_device(&dir, &key);
        let mut trust = Trust::default();
        trust.pin("alice", me.signature_key()).unwrap();
        trust.pin("bob", b1.me.signature_key()).unwrap();
        b1.trust.pin("alice", me.signature_key()).unwrap();
        let mut g = DockGroup::create(&me, DOCK, 0).unwrap();
        let out = g.add_first_peer(&me, &trust, &verified(DOCK, b1.me.signature_key()), &b1.me.key_package()).unwrap();
        g.merge_pending(&me, &mut trust).unwrap();
        b1.group = Some(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap(), JoinAs::First { verified: &verified(DOCK, me.signature_key()) }).unwrap());
        commit = g.refresh(&me).unwrap().commit;
        // The hub takes it; the device stops before it merges.
    }
    let me = file_device(&dir, &key);
    let mut trust = Trust::load(&me).unwrap();
    let mut g = DockGroup::load(&me, DOCK).unwrap().unwrap();
    assert!(g.has_pending());
    g.merge_pending(&me, &mut trust).unwrap();
    assert!(matches!(b1.receive(&frame(&commit).unwrap(), None), Event::Commit { .. }));
    both_told(&mut g, &me);
    let m = g.send(&me, "m1", "in the new epoch").unwrap();
    assert_eq!(text(b1.receive(&m, None)).0, "in the new epoch");
    // Closed first: Windows does not delete a file that is still open.
    drop((g, me));
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_message_sent_again_with_the_same_id_shows_once_and_the_outbox_keeps_order() {
    let (_, _, mut a1, mut b1) = docked();
    let me = &a1.me;
    let g = a1.group.as_mut().unwrap();
    let first = g.send(me, "same-id", "hello").unwrap();
    g.send(me, "second", "two").unwrap();
    assert_eq!(text(b1.receive(&first, None)).0, "hello");
    let again = g.send(me, "same-id", "hello").err();
    assert_eq!(again, Some(DockError::Refused("this id was sent already: send it again from the outbox")));
    let queued = a1.me.store().outbox(DOCK).unwrap();
    assert_eq!(queued.iter().map(|q| q.id.as_str()).collect::<Vec<_>>(), ["same-id", "second"]);
    a1.me.store().delivered(DOCK, &["same-id".into()]).unwrap();
    assert_eq!(a1.me.store().outbox(DOCK).unwrap().len(), 1);

    // Sealed again after a repair, the same id reaches a device that has it already: shown once.
    let me = &a1.me;
    let resealed = a1.group.as_mut().unwrap().send_inner(me, "same-id", "hello").unwrap();
    assert_eq!(b1.receive(&resealed, None), Event::Again { from: a1.me.id().into(), id: "same-id".into() });
}

#[test]
fn only_a_receipt_from_the_other_person_empties_the_outbox() {
    let (alice, bob, mut a1, mut a2, mut b1) = three();
    let _ = (alice, bob);
    a1.told_already();
    let me = &a1.me;
    let m = a1.group.as_mut().unwrap().send(me, "hello-id", "hello").unwrap();
    text(a2.receive(&m, None));
    text(b1.receive(&m, None));
    let me = &a2.me;
    let own = a2.group.as_mut().unwrap().send_receipt(me, &["hello-id".into()]).unwrap();
    assert!(matches!(a1.receive(&own, None), Event::Receipt { from_other_person: false, .. }));
    assert_eq!(a1.me.store().outbox(DOCK).unwrap().len(), 1);
    let me = &b1.me;
    let theirs = b1.group.as_mut().unwrap().send_receipt(me, &["hello-id".into()]).unwrap();
    assert!(matches!(a1.receive(&theirs, None), Event::Receipt { from_other_person: true, .. }));
    assert!(a1.me.store().outbox(DOCK).unwrap().is_empty());
}

#[test]
fn every_device_keeps_the_same_list_of_taken_changes() {
    let (alice, _, mut a1, mut a2, mut b1) = three();
    // The first Welcome begins it on both sides, as the hubs count it.
    let begun = b1.g().history()[0].clone();
    assert_eq!((begun.repair, begun.epoch), (0, -1));
    assert_eq!(a1.g().history()[0], begun);
    let me = &a1.me;
    let out = a1.group.as_mut().unwrap().refresh(me).unwrap();
    assert_eq!(a1.g().pending_hash(), Some(out.commit_hash.as_str()));
    a1.merge();
    for d in [&mut a2, &mut b1] {
        assert!(matches!(d.receive(&frame(&out.commit).unwrap(), None), Event::Commit { .. }));
    }
    let last = Taken { repair: 0, epoch: 2, hash: out.commit_hash.clone() };
    for d in [&mut a1, &mut a2, &mut b1] {
        assert_eq!(d.g().history().last(), Some(&last));
    }
    let (group, out, conf) = repair(&mut a1, &alice, &[&b1]);
    let joined = join_repair(&mut b1, &out, &conf).unwrap();
    let mut group = group;
    group.repair_taken(&a1.me, &mut a1.trust).unwrap();
    let taken = Taken { repair: 1, epoch: -1, hash: out.commit_hash.clone() };
    assert_eq!(group.history().last(), Some(&taken));
    assert_eq!(joined.history().last(), Some(&taken));
}

#[test]
fn rule_6_a_missing_message_that_comes_later_is_shown_once() {
    let (_, _, mut a1, mut b1) = docked();
    let (one, two, three) = (a1.send("one"), a1.send("two"), a1.send("three"));
    text(b1.receive(&one, None));
    assert_eq!(text(b1.receive(&three, None)), ("three".into(), 1));
    assert_eq!(text(b1.receive(&two, None)), ("two".into(), 0));
    assert_eq!(b1.receive(&two, None), Event::Duplicate);
    let four = a1.send("four");
    assert_eq!(text(b1.receive(&four, None)), ("four".into(), 0));
}

/// Why the hub hands mail out in the order it came, commits among the messages: with the commits first, a device back
/// after a few days could not read what was written before them.
#[test]
fn a_device_that_was_away_reads_everything_in_the_order_it_came() {
    let away = || {
        let (_, _, mut a1, b1) = docked();
        let mut mail = vec![];
        for day in 0..12 {
            mail.push((false, a1.send(&format!("day {day}"))));
            let out = a1.group.as_mut().unwrap().refresh(&a1.me).unwrap();
            mail.push((true, frame(&out.commit).unwrap()));
            a1.merge();
        }
        (b1, mail)
    };
    let shown = |b1: &mut Device, mail: &[(bool, Vec<u8>)]| mail.iter().filter(|(_, m)| matches!(b1.receive(m, None), Event::Message { .. })).count();
    let (mut b1, mail) = away();
    assert_eq!(shown(&mut b1, &mail), 12);
    let (mut b1, mut mail) = away();
    mail.sort_by_key(|(commit, _)| !commit);
    assert_eq!(shown(&mut b1, &mail), MAX_PAST_EPOCHS);
}

#[test]
fn a_stopped_dock_sends_nothing_and_changes_nothing() {
    let (_, _, mut a1, _b1) = docked();
    a1.trust.stopped.insert(DOCK.into());
    a1.trust.save(&a1.me).unwrap();
    let (me, trust, group) = (&a1.me, &a1.trust, a1.group.as_mut().unwrap());
    assert_eq!(group.send(me, "id-x", "to a stopped dock").err(), Some(STOPPED));
    assert_eq!(group.send_receipt(me, &["id-y".into()]).err(), Some(STOPPED));
    assert_eq!(group.refresh(me).err(), Some(STOPPED));
    assert_eq!(group.remove_own_devices(me, trust, &[]).err(), Some(STOPPED));
    assert!(me.store().outbox(DOCK).unwrap().is_empty());
}

#[test]
fn a_repair_number_far_ahead_is_refused_so_one_is_always_left() {
    let (alice, _, a1, mut b1) = docked();
    let previous = b1.group.take().unwrap();
    for (number, reason) in [(u64::MAX, "repair number too far ahead"), (REPAIR_AHEAD + 1, "repair number too far ahead"), (0, "repair number not higher")] {
        let mut far = DockGroup::create_inner(&a1.me, &format!("{DOCK}-{number}"), number).unwrap();
        let kp = DockGroup::parse_key_package(&a1.me, &b1.me.key_package()).unwrap();
        let (_, welcome, _) = far.group.add_members(&a1.me.provider, &a1.me.signer, &[kp]).unwrap();
        let welcome = MlsMessageOut::from(welcome).to_bytes().unwrap();
        let (hash, devices) = (hash_b64url(&welcome), vec![a1.me.id().to_string(), b1.me.id().to_string()]);
        let statement = Confirmation::statement(DOCK, number, 0, &hash, "repair", &devices);
        let confirmation = Confirmation { dock: DOCK.into(), repair: number, epoch: 0, commit_hash: hash, action: "repair".into(), devices, signature: alice.hub.sign(statement.as_bytes()).to_base64() };
        let joined = DockGroup::join(&b1.me, &mut b1.trust, DOCK, &welcome, JoinAs::Repair { previous: &previous, confirmation: &confirmation });
        assert_eq!(joined.err(), Some(DockError::Refused(reason)));
        assert_eq!(b1.trust.highest_repair.get(DOCK), Some(&0));
    }
}

#[test]
fn rule_6_missing_numbers_are_kept_until_they_come() {
    let (_, _, mut a1, mut b1) = docked();
    let (one, two, three, four) = (a1.send("one"), a1.send("two"), a1.send("three"), a1.send("four"));
    text(b1.receive(&one, None));
    assert_eq!(text(b1.receive(&four, None)), ("four".into(), 2));
    let from = a1.me.id().to_string();
    assert_eq!(b1.g().missing().get(&from), Some(&[2u64, 3].into()));
    assert_eq!(text(b1.receive(&three, None)).0, "three");
    assert_eq!(b1.g().missing().get(&from), Some(&[2u64].into()));
    assert_eq!(text(b1.receive(&two, None)).0, "two");
    assert!(b1.g().missing().is_empty());
}

#[test]
fn rule_6_a_sender_that_skips_again_and_again_cannot_fill_the_store() {
    let (_, _, mut a1, mut b1) = docked();
    for i in 0..5 {
        a1.g().sent += 1000;
        let m = a1.send(&format!("m{i}"));
        text(b1.receive(&m, None));
    }
    let from = a1.me.id().to_string();
    assert_eq!(b1.g().missing().get(&from).map(|m| m.len()), Some(MISSING_KEPT));
}

#[test]
fn rule_6_a_device_added_later_misses_nothing_from_before_it_came() {
    let (alice, bob, mut a1, mut b1) = docked();
    for t in ["one", "two", "three"] {
        let m = a1.send(t);
        text(b1.receive(&m, None));
        let m = b1.send(&format!("{t} from bob"));
        text(a1.receive(&m, None));
    }
    let mut a2 = Device::new(&alice, &alice, &bob);
    a2.knows("alice", &a1);
    a2.knows("bob", &b1);
    a1.knows("alice", &a2);
    let epoch = a1.g().epoch();
    let out = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]).unwrap();
    told(&a2, &a1);
    let conf = alice.confirm(&out, 0, epoch);
    let body = frame(&out.commit).unwrap();
    // One of bob's crosses the change: the new device cannot read it, and is not told it misses it.
    b1.send("crossed it");
    a1.merge();
    assert!(matches!(b1.receive(&body, Some(&conf)), Event::Commit { .. }));
    a2.group = Some(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
    let (four, _lost, six, bobs) = (a1.send("four"), a1.send("five"), a1.send("six"), b1.send("from bob"));
    assert_eq!(text(a2.receive(&four, None)), ("four".into(), 0));
    assert_eq!(text(a2.receive(&bobs, None)), ("from bob".into(), 0));
    assert!(a2.g().missing().is_empty());
    // What is lost after it came is missed.
    assert_eq!(text(a2.receive(&six, None)), ("six".into(), 1));
    assert_eq!(a2.g().missing().get(a1.me.id()), Some(&[5u64].into()));
}

#[test]
fn rule_6_a_device_there_from_the_start_misses_a_first_message_that_never_came() {
    let (alice, bob, mut a1, mut b1) = docked();
    a1.send("lost");
    let a2 = Device::new(&alice, &alice, &bob);
    a1.knows("alice", &a2);
    let epoch = a1.g().epoch();
    let out = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]).unwrap();
    let conf = alice.confirm(&out, 0, epoch);
    let body = frame(&out.commit).unwrap();
    a1.merge();
    assert!(matches!(b1.receive(&body, Some(&conf)), Event::Commit { .. }));
    let two = a1.send("two");
    assert_eq!(text(b1.receive(&two, None)), ("two".into(), 1));
}

#[test]
fn a_store_back_from_a_copy_is_told_by_its_hubs_seen_turn() {
    let dir = temp_dir("turn");
    let key = [5u8; 32];
    let (alice, bob) = (Person::new("alice"), Person::new("bob"));
    let mut b1 = Device::new(&bob, &alice, &bob);
    let copy = dir.join("copy.db");
    let seen;
    {
        let me = file_device(&dir, &key);
        assert!(!me.store().restored(0).unwrap());
        let mut trust = Trust::default();
        trust.pin("alice", me.signature_key()).unwrap();
        trust.pin("bob", b1.me.signature_key()).unwrap();
        b1.trust.pin("alice", me.signature_key()).unwrap();
        let mut g = DockGroup::create(&me, DOCK, 0).unwrap();
        let out = g.add_first_peer(&me, &trust, &verified(DOCK, b1.me.signature_key()), &b1.me.key_package()).unwrap();
        g.merge_pending(&me, &mut trust).unwrap();
        b1.group = Some(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap(), JoinAs::First { verified: &verified(DOCK, me.signature_key()) }).unwrap());
        both_told(&mut g, &me);
        g.send(&me, "m1", "one").unwrap();
        me.store().db().execute_batch(&format!("VACUUM INTO '{}'", copy.display())).unwrap();
        g.send(&me, "m2", "two").unwrap();
        let before = me.store().turn().unwrap();
        assert_eq!(me.store().turn_for_ack().unwrap(), before + 1);
        seen = me.store().turn().unwrap();
        assert!(!me.store().restored(seen).unwrap());
    }
    for f in ["dock-store.db", "dock-store.db-wal", "dock-store.db-shm"] {
        std::fs::remove_file(dir.join(f)).ok();
    }
    std::fs::rename(&copy, dir.join("dock-store.db")).unwrap();
    let me = file_device(&dir, &key);
    assert!(me.store().restored(seen).unwrap());
    // A hub restored itself knows a lower number, or none: no false alarm.
    assert!(!me.store().restored(0).unwrap());
    drop(me);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_device_that_starts_anew_is_not_taken_for_a_copy() {
    // Its hub still knows the number of the store that was given up.
    let me = Identity::new();
    assert!(!me.store().restored(500).unwrap());
    // From then on its own numbers are above it.
    assert_eq!(me.store().turn_for_ack().unwrap(), 501);
    assert!(!me.store().restored(501).unwrap());
    assert!(me.store().restored(502).unwrap());
}

/// What `on_mac` gives once the codes matched and the MAC checked: the other device's key, for this dock.
pub(super) fn verified(dock: &str, key: &[u8]) -> Verified {
    Verified { dock: dock.into(), peer: DeviceInfo { id: String::new(), mls_key: B64.encode(key), hub_key: String::new() } }
}

#[test]
fn rule_7_a_made_up_first_welcome_is_refused_three_members_another_key_another_group() {
    let (alice, bob, carol) = (Person::new("alice"), Person::new("bob"), Person::new("carol"));
    let mut a1 = Device::new(&alice, &alice, &bob);
    let mut b1 = Device::new(&bob, &alice, &bob);
    let a2 = Device::new(&alice, &alice, &bob);
    let c1 = Device::new(&carol, &alice, &bob);
    a1.knows("bob", &b1);
    a1.knows("carol", &c1);
    b1.knows("alice", &a1);
    b1.knows("alice", &a2);
    b1.knows("carol", &c1);
    let v = verified(DOCK, a1.me.signature_key());
    // Another key: a device the code did not cover (carol's, pinned some other way) makes the first group with bob.
    let mut c_trust = Trust::default();
    c_trust.pin("bob", b1.me.signature_key()).unwrap();
    let mut forged = DockGroup::create(&c1.me, DOCK, 0).unwrap();
    let out = forged.add_first_peer(&c1.me, &c_trust, &verified(DOCK, b1.me.signature_key()), &b1.me.key_package()).unwrap();
    assert_eq!(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap(), JoinAs::First { verified: &v }).err(), Some(DockError::Refused("not the device the safety code covered")));
    // Three members, as a hub could make them with openmls itself.
    let mut three = MlsGroup::new_with_group_id(&a2.me.provider, &a2.me.signer, &create_config(), group_id(DOCK, 0), a2.me.credential.clone()).unwrap();
    let kps: Vec<KeyPackage> = [b1.me.key_package(), c1.me.key_package()].iter().map(|b| DockGroup::parse_key_package(&a2.me, b).unwrap()).collect();
    let (_, welcome, _) = three.add_members(&a2.me.provider, &a2.me.signer, &kps).unwrap();
    let w = welcome.tls_serialize_detached().unwrap();
    assert_eq!(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &w, JoinAs::First { verified: &v }).err(), Some(DockError::Refused("not the first step of a new group")));
    // The inviting device takes only the key package of the key the MAC covered.
    let mut h = DockGroup::create(&a1.me, "dock-h", 0).unwrap();
    assert_eq!(h.add_first_peer(&a1.me, &a1.trust, &verified("dock-h", b1.me.signature_key()), &c1.me.key_package()).err(), Some(DockError::Refused("not the device the safety code covered")));
    // A safety code for another dock joins nothing here; the right one joins, once.
    let mut g = DockGroup::create(&a1.me, DOCK, 0).unwrap();
    let out = g.add_first_peer(&a1.me, &a1.trust, &verified(DOCK, b1.me.signature_key()), &b1.me.key_package()).unwrap();
    let w = out.welcome.unwrap();
    let v_other = Verified { dock: "dock-9".into(), ..v.clone() };
    assert_eq!(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &w, JoinAs::First { verified: &v_other }).err(), Some(DockError::Refused("the safety code was for another dock")));
    assert!(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &w, JoinAs::First { verified: &v }).is_ok());
    assert_eq!(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &w, JoinAs::First { verified: &v }).err(), Some(DockError::Refused("already in this dock: only a repair")));
}

/// A statement signed by the hub (src/dock-listener.ts, confirmStatement and the dock signing key) checks here:
/// the same bytes on both sides, a non-ASCII dock id and unsorted devices included. Made once with a throwaway key.
#[test]
fn a_confirmation_signed_by_the_hub_in_typescript_checks_in_the_crate() {
    let c = Confirmation {
        dock: "dock-\u{e9}1".into(),
        repair: 2,
        epoch: 7,
        commit_hash: "A".repeat(43),
        action: "remove".into(),
        devices: vec!["zz".into(), "aa".into()],
        signature: "VwGSnnRDFJm1ePNTmxtRNFsr6rxkMTu1JXj1iAq6mBJuLcor63m8jMyA3v5U5lE/I5TfJ0pZ3WEdpxoeskA1CA".into(),
    };
    let key = "isVe1O3sgat/pYoPyeers/MuqacBsgGBwT3GfelG8ls";
    assert_eq!(Confirmation::statement(&c.dock, c.repair, c.epoch, &c.commit_hash, &c.action, &c.devices), "vocorum-dock-confirm-v1|8:dock-\u{e9}1|1:2|1:7|43:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA|6:remove|2:aa|2:zz");
    assert!(c.signed_by(key));
    assert!(!Confirmation { action: "add".into(), ..c.clone() }.signed_by(key));
}

/// alice docks with carol too, in a dock of their own.
fn alice_and_carol(a1: &mut Device, alice: &Person, bob: &Person) -> (Device, DockGroup) {
    let carol = Person::new("carol");
    let mut c1 = Device::new(&carol, &carol, bob);
    c1.trust.hub_keys.insert("alice".into(), alice.hub.public_key().to_base64());
    a1.trust.hub_keys.insert("carol".into(), carol.hub.public_key().to_base64());
    a1.knows("carol", &c1);
    c1.knows("alice", a1);
    let mut g = DockGroup::create(&a1.me, "dock-2", 0).unwrap();
    let out = g.add_first_peer(&a1.me, &a1.trust, &verified("dock-2", c1.me.signature_key()), &c1.me.key_package()).unwrap();
    g.merge_pending(&a1.me, &mut a1.trust).unwrap();
    c1.group = Some(DockGroup::join(&c1.me, &mut c1.trust, "dock-2", &out.welcome.unwrap(), JoinAs::First { verified: &verified("dock-2", a1.me.signature_key()) }).unwrap());
    c1.told_already();
    (c1, g)
}

#[test]
fn a_friend_cannot_take_another_friends_device_for_his_own_and_cut_it_off() {
    let (alice, bob, mut a1, mut b1) = docked();
    let (mut c1, mut with_carol) = alice_and_carol(&mut a1, &alice, &bob);
    // bob has a key package of carol's, from a dock of his own with her, and his app says it is his device.
    b1.trust.pin("bob", c1.me.signature_key()).unwrap();
    let me = &b1.me;
    let out = b1.group.as_mut().unwrap().add_own_devices(me, &b1.trust, &[c1.me.key_package()]).unwrap();
    let conf = bob.confirm(&out, 0, 1);
    assert_eq!(out_of_step(&a1.receive(&frame(&out.commit).unwrap(), Some(&conf))), "adds a device of another person");
    assert_eq!(a1.trust.pins[c1.me.id()].person, "carol");
    let m = c1.send("still here");
    assert_eq!(text(with_carol.receive(&a1.me, &mut a1.trust, &m, None).unwrap()), ("still here".into(), 0));
}

#[test]
fn a_repair_brings_in_nobody_from_another_dock() {
    let (alice, bob, mut a1, mut b1) = docked();
    let (c1, _) = alice_and_carol(&mut a1, &alice, &bob);
    b1.knows("carol", &c1);
    let (_, out, conf) = repair(&mut b1, &bob, &[&a1, &c1]);
    assert_eq!(join_repair(&mut a1, &out, &conf).err().unwrap().to_string(), "not allowed: brings in a person who is not in this dock");
}

#[test]
fn after_the_safety_code_a_device_that_names_my_hub_or_belongs_to_another_is_not_pinned() {
    let (alice, bob, mut a1, _) = docked();
    let (c1, _) = alice_and_carol(&mut a1, &alice, &bob);
    let (new, dave) = (Identity::new(), Person::new("dave"));
    let says = |key: &[u8], hub: &Person| {
        let mut v = verified("dock-3", key);
        v.peer.hub_key = hub.hub.public_key().to_base64();
        v
    };
    assert_eq!(a1.trust.pin_verified(&a1.me, &says(new.signature_key(), &alice)).unwrap_err().to_string(), "not allowed: names my own hub");
    assert_eq!(a1.trust.pin_verified(&a1.me, &says(c1.me.signature_key(), &dave)).unwrap_err().to_string(), "not allowed: a device of another person");
    assert_eq!(a1.trust.pin_verified(&a1.me, &says(new.signature_key(), &dave)).unwrap(), new.id());
}

#[test]
fn undocking_drops_the_friends_pins_that_no_other_dock_needs_and_keeps_the_tombstones() {
    let (alice, bob, mut a1, b1) = docked();
    let (c1, _with_carol) = alice_and_carol(&mut a1, &alice, &bob);
    a1.trust.tombstones.insert("gone".into());
    undock(&a1.me, &mut a1.trust, DOCK).unwrap();
    assert!(DockGroup::load(&a1.me, DOCK).unwrap().is_none());
    assert!(!a1.trust.pins.contains_key(b1.me.id()));
    assert!(!a1.trust.hub_keys.contains_key("bob"));
    assert!(a1.trust.pins.contains_key(c1.me.id()) && a1.trust.pins.contains_key(a1.me.id()));
    assert!(a1.trust.tombstones.contains("gone"));
    // Docking again with bob, now behind a new hub: his device is pinned under its new person.
    a1.trust.pin("bob-new-hub", b1.me.signature_key()).unwrap();
}

// ---- My own devices (3.3): the self group, entries, and a new device added to a dock.

pub(super) const OWN: &str = "self-alice";

fn own_verified(dock: &str, key: &[u8], hub: &Person) -> Verified {
    let mut v = verified(dock, key);
    v.peer.hub_key = hub.hub.public_key().to_base64();
    v
}

/// alice's laptop (a1, docked with bob) makes her self group and approves her phone (a2) by its safety code.
pub(super) fn with_phone() -> (Person, Person, Device, Device, Device, DockGroup, DockGroup) {
    let (alice, bob, mut a1, b1) = docked();
    let mut a2 = Device::new(&alice, &alice, &bob);
    let mut own1 = DockGroup::create(&a1.me, OWN, 0).unwrap();
    a1.trust.pin_own_verified(&a1.me, &own_verified(OWN, a2.me.signature_key(), &alice)).unwrap();
    let out = own1.add_own_device(&a1.me, &a1.trust, &own_verified(OWN, a2.me.signature_key(), &alice), &a2.me.key_package()).unwrap();
    own1.merge_pending(&a1.me, &mut a1.trust).unwrap();
    let own2 = DockGroup::join(&a2.me, &mut a2.trust, OWN, &out.welcome.unwrap(), JoinAs::OwnFirst { verified: &own_verified(OWN, a1.me.signature_key(), &alice) }).unwrap();
    (alice, bob, a1, b1, a2, own1, own2)
}

#[test]
fn a_new_device_of_mine_joins_my_self_group_then_a_dock_from_one_entry() {
    let (alice, _bob, mut a1, mut b1, mut a2, mut own1, mut own2) = with_phone();
    // Pinned as mine in the Welcome's own step: a message from the laptop reads at once.
    assert_eq!(a2.trust.pins[a1.me.id()].person, "alice");
    let hello = own1.send(&a1.me, "o1", "hi phone").unwrap();
    assert_eq!(text(own2.receive(&a2.me, &mut a2.trust, &hello, None).unwrap()).0, "hi phone");
    // The entry of the dock with bob: kept on the phone, which is not in that dock.
    let entry = a1.group.as_ref().unwrap().entry(&a1.trust, "Bob");
    let sealed = own1.send_entry(&a1.me, &entry).unwrap();
    assert_eq!(own2.receive(&a2.me, &mut a2.trust, &sealed, None).unwrap(), Event::Entry { from: a1.me.id().into(), dock: DOCK.into(), kept: true });
    // The laptop adds the phone to the dock; bob takes it with alice's confirmation; the phone joins from the entry.
    let me = &a1.me;
    let out = a1.group.as_mut().unwrap().add_own_devices(me, &a1.trust, &[a2.me.key_package()]).unwrap();
    let conf = alice.confirm(&out, 0, 1);
    assert!(matches!(b1.receive(&frame(&out.commit).unwrap(), Some(&conf)), Event::Commit { .. }));
    a1.merge();
    a2.group = Some(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
    assert_eq!(a2.trust.pins[b1.me.id()].person, "bob");
    let m = b1.send("to all of alice");
    assert_eq!(text(a2.receive(&m, None)).0, "to all of alice");
}

#[test]
fn an_entry_changes_nothing_for_a_dock_this_device_is_in_and_is_out_of_step_in_a_dock() {
    let (_alice, _bob, mut a1, mut b1, a2, mut own1, mut own2) = with_phone();
    let entry = a1.group.as_ref().unwrap().entry(&a1.trust, "Bob");
    // The laptop is in the dock: an entry from the phone is not kept.
    let mut e2 = entry.clone();
    e2.tombstones.insert(b1.me.id().into());
    let sealed = own2.send_entry(&a2.me, &e2).unwrap();
    assert_eq!(own1.receive(&a1.me, &mut a1.trust, &sealed, None).unwrap(), Event::Entry { from: a2.me.id().into(), dock: DOCK.into(), kept: false });
    assert!(!a1.trust.tombstones.contains(b1.me.id()));
    // In a dock, an entry is out of step.
    assert_eq!(a1.group.as_mut().unwrap().send_entry(&a1.me, &entry).unwrap_err(), DockError::Refused("entries go in my own group, with no change of mine waiting"));
    let me = &a1.me;
    let forged = {
        let g = a1.group.as_mut().unwrap();
        g.sent += 1;
        let payload = seal_payload(g.sent, g.before, "", "", &[], Some(&entry)).unwrap();
        frame(&g.group.create_message(&me.provider, &me.signer, &payload).unwrap().to_bytes().unwrap()).unwrap()
    };
    assert_eq!(out_of_step(&b1.receive(&forged, None)), "an entry outside my own devices");
}

#[test]
fn mine_or_a_friends_is_fixed_before_the_codes() {
    let (alice, bob, mut a1, _b1) = docked();
    let other = Identity::new();
    // A self- id is never a friend's dock, and a friend's never my own.
    assert_eq!(a1.trust.pin_verified(&a1.me, &own_verified(OWN, other.signature_key(), &bob)).unwrap_err(), DockError::Refused("a safety code for my own devices"));
    assert_eq!(a1.trust.pin_own_verified(&a1.me, &own_verified("dock-9", other.signature_key(), &alice)).unwrap_err(), DockError::Refused("not a safety code for my own devices"));
    // An own device must name my hub's key.
    assert_eq!(a1.trust.pin_own_verified(&a1.me, &own_verified(OWN, other.signature_key(), &bob)).unwrap_err(), DockError::Refused("names another hub"));
    let mut g = DockGroup::create(&a1.me, OWN, 0).unwrap();
    assert_eq!(g.add_first_peer(&a1.me, &a1.trust, &verified(OWN, other.signature_key()), &other.key_package()).unwrap_err(), DockError::Refused("my own devices come in with add_own_device"));
    assert_eq!(g.add_own_devices(&a1.me, &a1.trust, &[other.key_package()]).unwrap_err(), DockError::Refused("into my own devices only by the safety code"));
    // The accepting side refuses a run of the other kind than its person started.
    let info = |id: &str| DeviceInfo { id: id.into(), mls_key: String::new(), hub_key: String::new() };
    let (_, start) = crate::sas::Starter::new(OWN, info("s"));
    assert!(crate::sas::Accepter::on_start(start.clone(), info("a"), false).is_err());
    assert!(crate::sas::Accepter::on_start(start, info("a"), true).is_ok());
}

#[test]
fn the_self_group_welcome_takes_only_the_coded_maker_and_no_removed_or_others_device() {
    let (alice, bob, mut a1, b1) = docked();
    let mut a2 = Device::new(&alice, &alice, &bob);
    let a3 = Device::new(&alice, &alice, &bob);
    // Made by a3, but the phone's code covered a1.
    let mut own3 = DockGroup::create(&a3.me, OWN, 0).unwrap();
    let mut t3 = a3.trust.clone();
    t3.pin_own_verified(&a3.me, &own_verified(OWN, a2.me.signature_key(), &alice)).unwrap();
    let out = own3.add_own_device(&a3.me, &t3, &own_verified(OWN, a2.me.signature_key(), &alice), &a2.me.key_package()).unwrap();
    assert_eq!(DockGroup::join(&a2.me, &mut a2.trust, OWN, &out.welcome.unwrap(), JoinAs::OwnFirst { verified: &own_verified(OWN, a1.me.signature_key(), &alice) }).err(), Some(DockError::Refused("not the device the safety code covered")));
    // One of the members is pinned here as another person's, or was removed: refused, nothing pinned.
    let (mut a5, a6) = (Device::new(&alice, &alice, &bob), Device::new(&alice, &alice, &bob));
    let mut own1 = DockGroup::create(&a1.me, OWN, 0).unwrap();
    for d in [&a6, &a5] {
        a1.trust.pin_own_verified(&a1.me, &own_verified(OWN, d.me.signature_key(), &alice)).unwrap();
    }
    let o = own1.add_own_device(&a1.me, &a1.trust, &own_verified(OWN, a6.me.signature_key(), &alice), &a6.me.key_package()).unwrap();
    own1.merge_pending(&a1.me, &mut a1.trust).unwrap();
    let _ = o;
    let out = own1.add_own_device(&a1.me, &a1.trust, &own_verified(OWN, a5.me.signature_key(), &alice), &a5.me.key_package()).unwrap();
    let welcome = out.welcome.unwrap();
    let v = own_verified(OWN, a1.me.signature_key(), &alice);
    let mut t = a5.trust.clone();
    t.pin("bob", a6.me.signature_key()).unwrap();
    assert_eq!(DockGroup::join(&a5.me, &mut t, OWN, &welcome, JoinAs::OwnFirst { verified: &v }).err(), Some(OTHER_PERSON));
    a5.trust.tombstones.insert(a6.me.id().into());
    assert_eq!(DockGroup::join(&a5.me, &mut a5.trust, OWN, &welcome, JoinAs::OwnFirst { verified: &v }).err(), Some(DockError::Refused("a device that is not pinned, or was removed")));
    assert!(!a5.trust.pins.contains_key(a1.me.id()));
    let _ = b1;
}

#[test]
fn an_entry_overtaken_by_a_change_is_asked_for_again_and_removal_goes_through_my_own_devices_first() {
    let (alice, _bob, mut a1, mut b1, mut a2, mut own1, mut own2) = with_phone();
    let entry = a1.group.as_ref().unwrap().entry(&a1.trust, "Bob");
    own2.receive(&a2.me, &mut a2.trust, &own1.send_entry(&a1.me, &entry).unwrap(), None).unwrap();
    // A refresh comes between: the Welcome's epoch is not the entry's next one.
    let me = &a1.me;
    let r = a1.group.as_mut().unwrap().refresh(me).unwrap();
    b1.receive(&frame(&r.commit).unwrap(), None);
    a1.merge();
    let out = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]).unwrap();
    assert_eq!(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).err(), Some(DockError::Refused("not the dock my other device told of: ask it for the entry again")));
    a1.group.as_mut().unwrap().drop_pending(&a1.me).unwrap();
    // The phone is in my own devices: a dock cannot remove it before my own group does.
    let _ = alice;
    assert_eq!(own_members(&a1.me).unwrap().len(), 2);
    let me = &a1.me;
    assert_eq!(a1.group.as_mut().unwrap().remove_own_devices(me, &a1.trust, &[a2.me.id().to_string()]).unwrap_err(), DockError::Refused("remove it from my own devices first"));
}

/// A third device of alice's, taken into her self group by the laptop; the phone takes the change.
pub(super) fn with_tablet(alice: &Person, bob: &Person, a1: &mut Device, a2: &mut Device, own1: &mut DockGroup, own2: &mut DockGroup) -> (Device, DockGroup) {
    let mut a3 = Device::new(alice, alice, bob);
    let v = own_verified(OWN, a3.me.signature_key(), alice);
    a1.trust.pin_own_verified(&a1.me, &v).unwrap();
    let epoch = own1.epoch();
    let out = own1.add_own_device(&a1.me, &a1.trust, &v, &a3.me.key_package()).unwrap();
    let conf = Confirmation { dock: OWN.into(), ..alice.confirm(&out, 0, epoch) };
    own1.merge_pending(&a1.me, &mut a1.trust).unwrap();
    assert!(matches!(own2.receive(&a2.me, &mut a2.trust, &frame(&out.commit).unwrap(), Some(&conf)).unwrap(), Event::Commit { .. }));
    let own3 = DockGroup::join(&a3.me, &mut a3.trust, OWN, &out.welcome.unwrap(), JoinAs::OwnFirst { verified: &own_verified(OWN, a1.me.signature_key(), alice) }).unwrap();
    (a3, own3)
}

/// The phone comes into the dock with bob, by its entry.
pub(super) fn phone_in_the_dock(alice: &Person, a1: &mut Device, a2: &mut Device, b1: &mut Device) {
    told(a2, a1);
    let epoch = a1.g().epoch();
    let out = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]).unwrap();
    let conf = alice.confirm(&out, 0, epoch);
    b1.receive(&frame(&out.commit).unwrap(), Some(&conf));
    a1.merge();
    a2.group = Some(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
}

#[test]
fn a_device_added_to_my_self_group_later_misses_nothing_from_before_it_came() {
    let (alice, bob, mut a1, _b1, mut a2, mut own1, mut own2) = with_phone();
    let entry = a1.group.as_ref().unwrap().entry(&a1.trust, "Bob");
    for _ in 0..3 {
        let sealed = own1.send_entry(&a1.me, &entry).unwrap();
        own2.receive(&a2.me, &mut a2.trust, &sealed, None).unwrap();
    }
    let (mut a3, mut own3) = with_tablet(&alice, &bob, &mut a1, &mut a2, &mut own1, &mut own2);
    let sealed = own1.send_entry(&a1.me, &entry).unwrap();
    assert!(matches!(own3.receive(&a3.me, &mut a3.trust, &sealed, None).unwrap(), Event::Entry { kept: true, .. }));
    assert!(own3.missing().is_empty(), "asks again for what it cannot read: {:?}", own3.missing());
}

#[test]
fn a_welcome_that_came_before_its_entry_joins_once_the_entry_is_here() {
    let (_alice, _bob, mut a1, _b1, mut a2, _own1, _own2) = with_phone();
    let entry = a1.group.as_ref().unwrap().entry(&a1.trust, "Bob");
    let out = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]).unwrap();
    let welcome = out.welcome.unwrap();
    assert!(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &welcome, JoinAs::Added).is_err());
    a2.me.provider.set_meta(&entry_key(DOCK), &serde_json::to_vec(&Held { from: a1.me.id().into(), entry }).unwrap()).unwrap();
    assert!(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &welcome, JoinAs::Added).is_ok());
}

#[test]
fn who_a_repair_of_my_self_group_leaves_out_is_removed_on_every_device_of_mine_also_the_maker() {
    let (alice, bob, mut a1, _b1, mut a2, mut own1, mut own2) = with_phone();
    let (a3, _own3) = with_tablet(&alice, &bob, &mut a1, &mut a2, &mut own1, &mut own2);
    let (mut next, out) = DockGroup::make_repair(&a1.me, &a1.trust, &own1, &[a2.me.key_package()]).unwrap();
    let conf = Confirmation { dock: OWN.into(), ..alice.confirm(&out, 1, 0) };
    DockGroup::join(&a2.me, &mut a2.trust, OWN, out.welcome.as_ref().unwrap(), JoinAs::Repair { previous: &own2, confirmation: &conf }).unwrap();
    assert!(a2.trust.tombstones.contains(a3.me.id()));
    assert!(!a1.trust.tombstones.contains(a3.me.id()), "not before the hub took it");
    next.repair_taken(&a1.me, &mut a1.trust).unwrap();
    assert!(a1.trust.tombstones.contains(a3.me.id()), "the device that made the repair goes on trusting it");
    assert!(!a1.trust.tombstones.contains(a2.me.id()));
}

#[test]
fn nothing_is_sent_to_a_dock_while_a_device_i_removed_is_still_in_it() {
    let (alice, _bob, mut a1, mut b1, mut a2, mut own1, _own2) = with_phone();
    phone_in_the_dock(&alice, &mut a1, &mut a2, &mut b1);
    let phone = a2.me.id().to_string();
    own1.remove_own_devices(&a1.me, &a1.trust, &[phone.clone()]).unwrap();
    own1.merge_pending(&a1.me, &mut a1.trust).unwrap();
    // My own devices know it is gone; the dock does not yet, so the phone could still read this.
    assert_eq!(a1.group.as_mut().unwrap().send(&a1.me, "s1", "secret").err(), Some(DockError::Refused("a device of mine that was removed is still in this dock")));
    a1.group.as_mut().unwrap().remove_own_devices(&a1.me, &a1.trust, &[phone]).unwrap();
    a1.merge();
    a1.told_already();
    assert!(a1.group.as_mut().unwrap().send(&a1.me, "s1", "secret").is_ok());
}

#[test]
fn undocking_one_friend_keeps_what_a_contest_in_another_dock_needs() {
    let (alice, bob, mut a1, mut b1) = docked();
    let (_c1, _with_carol) = alice_and_carol(&mut a1, &alice, &bob);
    let mut b2 = Device::new(&bob, &alice, &bob);
    b1.knows("bob", &b2);
    b2.knows("alice", &a1);
    b2.knows("bob", &b1);
    told(&b2, &b1);
    let out = b1.group.as_mut().unwrap().add_own_devices(&b1.me, &b1.trust, &[b2.me.key_package()]).unwrap();
    let conf = bob.confirm(&out, 0, 1);
    a1.receive(&frame(&out.commit).unwrap(), Some(&conf));
    b1.merge();
    b2.group = Some(DockGroup::join(&b2.me, &mut b2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
    // bob's two devices throw each other out; the hub took b1's.
    let mine = b2.group.as_mut().unwrap().remove_own_devices(&b2.me, &b2.trust, &[b1.me.id().to_string()]).unwrap();
    let mine_conf = bob.confirm(&mine, 0, 2);
    let theirs = b1.group.as_mut().unwrap().remove_own_devices(&b1.me, &b1.trust, &[b2.me.id().to_string()]).unwrap();
    let conf = bob.confirm(&theirs, 0, 2);
    assert!(matches!(a1.receive(&frame(&theirs.commit).unwrap(), Some(&conf)), Event::Commit { .. }));
    // alice undocks carol, which has nothing to do with bob. Then b2's contest comes.
    undock(&a1.me, &mut a1.trust, "dock-2").unwrap();
    assert!(!a1.trust.hub_keys.contains_key("carol"));
    let entry = a1.group.as_ref().unwrap().entry(&a1.trust, "Bob");
    assert!(entry.tombstones.contains(b2.me.id()), "a new device of mine is not told that bob removed it");
    assert!(Contest::make(&b2.me, mine_conf).apply(&a1.me, &mut a1.trust).unwrap(), "the contest no longer holds");
}

#[test]
fn a_device_thrown_out_of_my_self_group_can_still_contest_in_the_docks() {
    let (alice, _bob, mut a1, mut b1, mut a2, mut own1, mut own2) = with_phone();
    phone_in_the_dock(&alice, &mut a1, &mut a2, &mut b1);
    // The stolen phone was first: it removes the laptop from my own devices, then from the dock.
    let laptop = a1.me.id().to_string();
    let phone = a2.me.id().to_string();
    let out = own2.remove_own_devices(&a2.me, &a2.trust, &[laptop.clone()]).unwrap();
    let conf = Confirmation { dock: OWN.into(), ..alice.confirm(&out, 0, 1) };
    own2.merge_pending(&a2.me, &mut a2.trust).unwrap();
    let theirs = a2.group.as_mut().unwrap().remove_own_devices(&a2.me, &a2.trust, &[laptop]).unwrap();
    let their_conf = alice.confirm(&theirs, 0, 2);
    // The laptop removes the phone in the same moment, in both; its own group tells it that it is out.
    own1.remove_own_devices(&a1.me, &a1.trust, &[phone.clone()]).unwrap();
    let before = a1.group.as_mut().unwrap().remove_own_devices(&a1.me, &a1.trust, &[phone.clone()]);
    assert!(before.is_ok(), "made in my own group first, not taken yet: {before:?}");
    a1.group.as_mut().unwrap().drop_pending(&a1.me).unwrap();
    own1.drop_pending(&a1.me).unwrap();
    own1.receive(&a1.me, &mut a1.trust, &frame(&out.commit).unwrap(), Some(&conf)).unwrap();
    let mine = a1.group.as_mut().unwrap().remove_own_devices(&a1.me, &a1.trust, &[phone]);
    let mine = mine.expect("a device that is out of my own group itself");
    let my_conf = alice.confirm(&mine, 0, 2);
    assert!(matches!(b1.receive(&frame(&theirs.commit).unwrap(), Some(&their_conf)), Event::Commit { .. }));
    assert!(Contest::make(&a1.me, my_conf).apply(&b1.me, &mut b1.trust).unwrap());
}

#[test]
fn into_my_self_group_only_from_my_own_hub_and_only_one() {
    let (alice, bob, mut a1, _b1, mut a2, _own1, _own2) = with_phone();
    let other = "self-other";
    let mut a4 = Device::new(&alice, &alice, &bob);
    let mut own4 = DockGroup::create(&a1.me, other, 0).unwrap();
    let mut welcome = |d: &Device| {
        let v = own_verified(other, d.me.signature_key(), &alice);
        a1.trust.pin_own_verified(&a1.me, &v).unwrap();
        let out = own4.add_own_device(&a1.me, &a1.trust, &v, &d.me.key_package()).unwrap();
        own4.drop_pending(&a1.me).unwrap();
        out.welcome.unwrap()
    };
    let (for_a4, for_a2) = (welcome(&a4), welcome(&a2));
    assert_eq!(DockGroup::join(&a4.me, &mut a4.trust, other, &for_a4, JoinAs::OwnFirst { verified: &own_verified(other, a1.me.signature_key(), &bob) }).err(), Some(DockError::Refused("names another hub")));
    assert_eq!(DockGroup::join(&a2.me, &mut a2.trust, other, &for_a2, JoinAs::OwnFirst { verified: &own_verified(other, a1.me.signature_key(), &alice) }).err(), Some(DockError::Refused("already with my own devices")));
}

#[test]
fn undocking_keeps_what_was_read_until_its_person_deletes_it() {
    let (_, _, mut a1, mut b1) = docked();
    let m = b1.send("remember this");
    text(a1.receive(&m, None));
    undock(&a1.me, &mut a1.trust, DOCK).unwrap();
    assert!(a1.me.provider.has_message(DOCK, "id-remember this").unwrap());
    delete_history(&a1.me, DOCK).unwrap();
    assert!(!a1.me.provider.has_message(DOCK, "id-remember this").unwrap());
}
