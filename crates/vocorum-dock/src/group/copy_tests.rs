//! The history copy (3.5): the tests Reviewer asked for on 22 Dec, and what a damaged or made-up copy can do.

use super::*;
use crate::group::tests::*;

struct Run {
    alice: Person,
    bob: Person,
    a1: Device,
    b1: Device,
    a2: Device,
    own1: DockGroup,
    own2: DockGroup,
}

/// alice's laptop and bob talked `n` times, then her phone came into the dock.
fn talked(n: usize) -> Run {
    let (alice, bob, mut a1, mut b1, mut a2, own1, own2) = with_phone();
    for i in 0..n {
        let m = b1.send(&format!("before {i}"));
        a1.receive(&m, None);
    }
    phone_in_the_dock(&alice, &mut a1, &mut a2, &mut b1);
    Run { alice, bob, a1, b1, a2, own1, own2 }
}

impl Run {
    fn to_phone(&mut self, body: &[u8]) -> &'static str {
        match self.own2.receive(&self.a2.me, &mut self.a2.trust, body, None).unwrap() {
            Event::Copy { what, .. } => what,
            other => panic!("expected a copy, got {other:?}"),
        }
    }

    fn to_laptop(&mut self, body: &[u8]) -> &'static str {
        match self.own1.receive(&self.a1.me, &mut self.a1.trust, body, None).unwrap() {
            Event::Copy { what, .. } => what,
            other => panic!("expected a copy, got {other:?}"),
        }
    }

    fn offer(&mut self) -> Manifest {
        let m = seal_copy(&self.a1.me, &self.a1.trust, DOCK, self.a2.me.id()).unwrap();
        let body = self.own1.send_copy(&self.a1.me, &m.id).unwrap();
        assert_eq!(self.to_phone(&body), "offered");
        m
    }

    fn part(&self, m: &Manifest, n: u64) -> Vec<u8> {
        copy_part(&self.a1.me, &m.id, n).unwrap()
    }

    fn take(&self, n: u64, part: &[u8]) -> Progress {
        take_part(&self.a2.me, &self.a2.trust, DOCK, n, part).unwrap()
    }

    fn rest(&self, m: &Manifest) -> Progress {
        loop {
            let want = copy_wanted(&self.a2.me, DOCK).unwrap().unwrap();
            match self.take(want.n, &self.part(m, want.n)) {
                Progress::Want(_) => {}
                end => return end,
            }
        }
    }

    fn phone_texts(&self) -> Vec<String> {
        texts(&self.a2.me)
    }
}

fn texts(me: &Identity) -> Vec<String> {
    me.store().messages(DOCK).unwrap().into_iter().map(|m| m.text).collect()
}

fn files(me: &Identity) -> usize {
    fs::read_dir(me.provider.copies().unwrap()).map(|d| d.count()).unwrap_or(0)
}

/// Long enough for several parts.
fn long(r: &mut Run) {
    for i in 0..5 {
        r.a1.me.store().edit_message(DOCK, &format!("id-before {i}"), "bob", &format!("{i}{}", "x".repeat(50_000))).unwrap();
    }
}

#[test]
fn a_new_device_gets_the_whole_history_once_marked_as_copied() {
    let mut r = talked(5);
    long(&mut r);
    let due = copies_due(&r.a1.me).unwrap();
    assert_eq!((due.len(), due[0].dock.as_str(), due[0].device.as_str()), (1, DOCK, r.a2.me.id()));
    let m = r.offer();
    assert!(m.parts > 3 && copies_due(&r.a1.me).unwrap().is_empty());
    assert_eq!(r.rest(&m), Progress::Landed);
    assert_eq!(r.phone_texts(), texts(&r.a1.me));
    let laptop = r.a1.me.id().to_string();
    assert!(r.a2.me.store().messages(DOCK).unwrap().iter().all(|m| m.copied_from.as_ref() == Some(&laptop) && m.person == "bob" && m.epoch == 1));
    assert_eq!(copied(&r.a2.me, DOCK).unwrap().unwrap().0, laptop);
    // Key and file go on both sides.
    assert_eq!(files(&r.a2.me), 0);
    assert_eq!(files(&r.a1.me), 1);
    let done = r.own2.send_copy_taken(&r.a2.me, DOCK).unwrap();
    assert_eq!(r.to_laptop(&done), "taken");
    assert_eq!(files(&r.a1.me), 0);
    assert!(copy_part(&r.a1.me, &m.id, 0).is_err());
}

#[test]
fn a_part_is_sealed_once_also_when_the_sender_dies_and_a_message_is_edited_meanwhile() {
    let dir = temp_dir("copy-restart");
    let key = [3u8; 32];
    let mut r = talked(5);
    long(&mut r);
    // The same laptop, its store in a file, so it can die.
    let path = dir.join("dock-store.db");
    r.a1.me.provider.db().execute_batch(&format!("ATTACH DATABASE '{}' AS disk KEY \"x'{}'\"; SELECT sqlcipher_export('disk'); DETACH DATABASE disk;", path.display(), "03".repeat(32))).unwrap();
    r.a1.me = file_device(&dir, &key);
    let m = r.offer();
    let first: Vec<_> = (0..m.parts).map(|n| r.part(&m, n)).collect();
    assert_eq!(r.take(0, &first[0]), Progress::Want(1));
    r.a1.me.store().edit_message(DOCK, "id-before 4", "bob", "edited since").unwrap();
    r.a1.me = file_device(&dir, &key);
    assert_eq!((0..m.parts).map(|n| r.part(&m, n)).collect::<Vec<_>>(), first, "sealed anew with the same key");
    assert_eq!(r.rest(&m), Progress::Landed);
    assert!(r.phone_texts()[4].starts_with("4xxx"));
    // No plain text on the disk, neither in the store nor in the copy.
    for entry in fs::read_dir(&dir).unwrap().chain(fs::read_dir(dir.join("dock-store.copies")).unwrap()) {
        let entry = entry.unwrap().path();
        if entry.is_file() {
            assert!(!fs::read(entry).unwrap().windows(20).any(|w| w == [b'x'; 20]));
        }
    }
    drop(r);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn sealing_cut_off_leaves_neither_key_nor_file() {
    let r = talked(2);
    r.a1.me.provider.db().execute_batch("CREATE TEMP TRIGGER stop BEFORE UPDATE ON dock_copies_out BEGIN SELECT RAISE(ABORT, 'stop'); END").unwrap();
    assert!(seal_copy(&r.a1.me, &r.a1.trust, DOCK, r.a2.me.id()).is_err());
    assert_eq!(files(&r.a1.me), 0);
    // Killed before it could clean up: the file goes at the next start.
    fs::write(file_of(&r.a1.me, "left", "out").unwrap(), b"x").unwrap();
    expire_copies(&r.a1.me).unwrap();
    assert_eq!((files(&r.a1.me), copies_due(&r.a1.me).unwrap().len()), (0, 1));
}

#[test]
fn a_message_from_before_the_cut_that_comes_after_the_copy_is_passed_on() {
    let (alice, _bob, mut a1, mut b1, mut a2, own1, own2) = with_phone();
    let early = b1.send("first");
    a1.receive(&early, None);
    let crossed = b1.send("crossed");
    phone_in_the_dock(&alice, &mut a1, &mut a2, &mut b1);
    let mut r = Run { alice, bob: _bob, a1, b1, a2, own1, own2 };
    let m = r.offer();
    assert_eq!(r.rest(&m), Progress::Landed);
    assert_eq!(r.a1.receive(&crossed, None), Event::Message { from: r.b1.me.id().into(), n: 2, id: "id-crossed".into(), text: "crossed".into(), missing_before: 0 });
    assert_ne!(r.phone_texts().last().unwrap(), "crossed");
    let late = r.own1.next_late(&r.a1.me).unwrap().unwrap();
    // An answer that got lost: the same one again, shown once.
    let again = r.own1.next_late(&r.a1.me).unwrap().unwrap();
    assert_eq!((r.to_phone(&late.body), r.to_phone(&again.body)), ("late", "late"));
    late_sent(&r.a1.me, &late).unwrap();
    assert!(r.own1.next_late(&r.a1.me).unwrap().is_none());
    assert_eq!(r.phone_texts(), ["first", "crossed"]);
    // From after the cut the phone reads for itself: nothing is passed on.
    let after = r.b1.send("after");
    r.a1.receive(&after, None);
    r.a2.receive(&after, None);
    assert!(r.own1.next_late(&r.a1.me).unwrap().is_none());
    assert_eq!(r.a2.me.store().messages(DOCK).unwrap().last().unwrap().copied_from, None);
}

#[test]
fn a_late_message_counts_only_five_epochs_long_and_only_from_before_the_cut() {
    let mut r = talked(1);
    let m = r.offer();
    r.rest(&m);
    let line = |id: &str, epoch| Line { id: id.into(), sender: r.b1.me.id().into(), person: "bob".into(), n: 9, text: "made up".into(), at: 1, repair: 0, epoch };
    let (old, new, later) = (line("old", 1), line("new", 2), line("later", 1));
    let wire = |r: &mut Run, message| {
        let to = r.a2.me.id().to_string();
        let body = r.own1.seal_wire(&r.a1.me, Wire::Late { to, dock: DOCK.into(), message }).unwrap();
        r.to_phone(&body)
    };
    assert_eq!(wire(&mut r, new), "refused");
    assert_eq!(wire(&mut r, old), "late");
    for _ in 0..5 {
        let out = r.b1.group.as_mut().unwrap().refresh(&r.b1.me).unwrap();
        r.b1.merge();
        assert!(matches!(r.a2.receive(&frame(&out.commit).unwrap(), None), Event::Commit { .. }));
    }
    assert_eq!(r.a2.g().epoch(), 7);
    assert_eq!(wire(&mut r, later), "refused");
}

#[test]
fn what_the_new_device_has_wins_and_a_deletion_during_the_copy_holds() {
    let mut r = talked(3);
    let m = r.offer();
    let phone = r.a2.me.store();
    phone.delete_message(DOCK, "id-before 0").unwrap();
    phone.edit_message(DOCK, "id-before 1", "bob", "edited by bob").unwrap();
    phone.edit_message(DOCK, "id-before 2", "alice", "edited by another").unwrap();
    assert_eq!(r.rest(&m), Progress::Landed);
    assert_eq!(r.phone_texts(), ["edited by bob", "before 2"]);
    // Asked for again, what was deleted and what is here stays so.
    let ask = r.own2.ask_copy_again(&r.a2.me, DOCK).unwrap();
    assert_eq!(r.to_laptop(&ask), "again");
    let m = r.offer();
    assert_eq!(r.rest(&m), Progress::Landed);
    assert_eq!(r.phone_texts(), ["edited by bob", "before 2"]);
}

#[test]
fn deleting_the_history_ends_the_copy_on_either_device() {
    let mut r = talked(3);
    long(&mut r);
    let m = r.offer();
    r.take(0, &r.part(&m, 0));
    delete_history(&r.a2.me, DOCK).unwrap();
    assert_eq!((copy_wanted(&r.a2.me, DOCK).unwrap(), files(&r.a2.me)), (None, 0));
    delete_history(&r.a1.me, DOCK).unwrap();
    assert!(copy_part(&r.a1.me, &m.id, 0).is_err());
    assert_eq!(files(&r.a1.me), 0);
}

#[test]
fn a_second_copy_nobody_asked_for_is_refused() {
    let mut r = talked(1);
    let m = r.offer();
    r.rest(&m);
    // The laptop makes another one by itself: refused, also with the first one's name.
    r.a1.me.provider.db().execute("UPDATE dock_copies_out SET state = 'due'", []).unwrap();
    let second = seal_copy(&r.a1.me, &r.a1.trust, DOCK, r.a2.me.id()).unwrap();
    for m in [second, m] {
        let body = r.own1.seal_wire(&r.a1.me, Wire::Copy(m)).unwrap();
        assert_eq!(r.to_phone(&body), "refused");
    }
    assert!(copy_wanted(&r.a2.me, DOCK).unwrap().is_none());
    // Neither does the phone give one to the laptop, which nobody added, nor to a dock it is not in.
    let made = |dock: &str, to: &str| Manifest { id: B64URL.encode([1u8; 16]), to: to.into(), dock: dock.into(), cut: (0, 1), key: B64URL.encode([1u8; 32]), parts: 1, bytes: 9, sha256: String::new() };
    let to = r.a1.me.id().to_string();
    let body = r.own2.seal_wire(&r.a2.me, Wire::Copy(made(DOCK, &to))).unwrap();
    assert_eq!(r.to_laptop(&body), "refused");
    let to = r.a2.me.id().to_string();
    let body = r.own1.seal_wire(&r.a1.me, Wire::Copy(made("dock-9", &to))).unwrap();
    assert_eq!(r.to_phone(&body), "refused");
}

#[test]
fn only_the_device_that_added_me_copies() {
    let mut r = talked(1);
    let (mut a3, mut own3) = with_tablet(&r.alice, &r.bob, &mut r.a1, &mut r.a2, &mut r.own1, &mut r.own2);
    let m = Manifest { id: B64URL.encode([1u8; 16]), to: r.a2.me.id().into(), dock: DOCK.into(), cut: (0, 1), key: B64URL.encode([1u8; 32]), parts: 1, bytes: 9, sha256: String::new() };
    let body = own3.seal_wire(&a3.me, Wire::Copy(m)).unwrap();
    assert_eq!(r.to_phone(&body), "refused");
    // A copy for the phone is nothing to the tablet.
    let m = seal_copy(&r.a1.me, &r.a1.trust, DOCK, r.a2.me.id()).unwrap();
    let body = r.own1.send_copy(&r.a1.me, &m.id).unwrap();
    assert!(matches!(own3.receive(&a3.me, &mut a3.trust, &body, None).unwrap(), Event::Copy { what: "for another device", .. }));
}

#[test]
fn a_copy_told_before_the_welcome_came_is_kept_until_the_dock_is_joined() {
    let (alice, bob, mut a1, mut b1, mut a2, own1, own2) = with_phone();
    let m = b1.send("before");
    a1.receive(&m, None);
    let entry = a1.group.as_ref().unwrap().entry(&a1.trust, "Bob");
    let out = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]).unwrap();
    a1.merge();
    let mut r = Run { alice, bob, a1, b1, a2: Device { me: a2.me, trust: std::mem::take(&mut a2.trust), group: None }, own1, own2 };
    let m = seal_copy(&r.a1.me, &r.a1.trust, DOCK, r.a2.me.id()).unwrap();
    let body = r.own1.send_copy(&r.a1.me, &m.id).unwrap();
    assert_eq!(r.to_phone(&body), "refused", "nothing said it is adding me");
    r.a2.me.provider.set_meta(&entry_key(DOCK), &serde_json::to_vec(&Held { from: r.a1.me.id().into(), entry }).unwrap()).unwrap();
    let body = r.own1.send_copy(&r.a1.me, &m.id).unwrap();
    assert_eq!(r.to_phone(&body), "early");
    r.a2.group = Some(DockGroup::join(&r.a2.me, &mut r.a2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
    assert_eq!(r.rest(&m), Progress::Landed);
    assert_eq!(r.phone_texts(), ["before"]);
}

#[test]
fn a_part_moved_repeated_changed_or_missing_is_asked_for_again() {
    let mut r = talked(5);
    long(&mut r);
    let m = r.offer();
    let (zero, one) = (r.part(&m, 0), r.part(&m, 1));
    assert_eq!(r.take(0, &one), Progress::Want(0));
    assert_eq!(r.take(1, &one), Progress::Want(0), "one was left out");
    let mut bad = zero.clone();
    bad[7] ^= 1;
    assert_eq!(r.take(0, &bad), Progress::Want(0));
    assert_eq!(r.take(0, &zero[..100]), Progress::Want(0));
    assert_eq!(r.take(0, &zero), Progress::Want(1));
    assert_eq!(r.take(0, &zero), Progress::Want(1));
    assert_eq!(r.take(1, &zero), Progress::Want(1));
    // The phone's file was lost half-way: it asks from the start.
    fs::remove_file(file_of(&r.a2.me, &m.id, "in").unwrap()).unwrap();
    assert_eq!(copy_wanted(&r.a2.me, DOCK).unwrap().unwrap().n, 0);
    assert!(r.phone_texts().is_empty(), "nothing shows before it is whole");
    assert_eq!(r.rest(&m), Progress::Landed);
}

#[test]
fn a_copy_that_is_not_what_it_says_leaves_nothing() {
    for (label, change) in [("hash", 0), ("a stranger", 1), ("after the cut", 2), ("by the new device itself", 3)] {
        let mut r = talked(2);
        let id = r.a2.me.id().to_string();
        let sql = match change {
            1 => "UPDATE dock_messages SET person = 'mallory' WHERE id = 'id-before 1'".to_string(),
            2 => "UPDATE dock_copies_out SET epoch = 9".to_string(),
            3 => format!("UPDATE dock_messages SET sender = '{id}', person = 'alice' WHERE id = 'id-before 1'"),
            _ => "SELECT 1".to_string(),
        };
        r.a1.me.provider.db().execute_batch(&sql).unwrap();
        let mut m = seal_copy(&r.a1.me, &r.a1.trust, DOCK, &id).unwrap();
        if change == 0 {
            m.sha256 = String::new();
        }
        if change == 2 {
            let body = r.own1.send_copy(&r.a1.me, &m.id).unwrap();
            assert_eq!(r.to_phone(&body), "refused", "{label}");
            continue;
        }
        let body = r.own1.seal_wire(&r.a1.me, Wire::Copy(m.clone())).unwrap();
        assert_eq!(r.to_phone(&body), "offered");
        assert_eq!(r.rest(&m), Progress::Spoiled, "{label}");
        assert!(r.phone_texts().is_empty(), "{label}");
        assert_eq!(files(&r.a2.me), 0);
    }
}

#[test]
fn messages_of_a_device_removed_since_are_copied() {
    let (alice, bob, mut a1, mut b1, mut a2, own1, own2) = with_phone();
    let mut b2 = Device::new(&bob, &alice, &bob);
    b1.knows("bob", &b2);
    let out = b1.group.as_mut().unwrap().add_own_devices(&b1.me, &b1.trust, &[b2.me.key_package()]).unwrap();
    told(&b2, &b1);
    a1.receive(&frame(&out.commit).unwrap(), Some(&bob.confirm(&out, 0, 1)));
    b1.merge();
    b2.knows("bob", &b1);
    b2.group = Some(DockGroup::join(&b2.me, &mut b2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
    let m = b2.send("from bob's old phone");
    assert!(matches!(a1.receive(&m, None), Event::Message { .. }));
    let out = b1.group.as_mut().unwrap().remove_own_devices(&b1.me, &b1.trust, &[b2.me.id().to_string()]).unwrap();
    assert!(matches!(a1.receive(&frame(&out.commit).unwrap(), Some(&bob.confirm(&out, 0, 2))), Event::Commit { .. }));
    b1.merge();
    phone_in_the_dock(&alice, &mut a1, &mut a2, &mut b1);
    let mut r = Run { alice, bob, a1, b1, a2, own1, own2 };
    let m = r.offer();
    assert_eq!(r.rest(&m), Progress::Landed);
    assert_eq!(r.phone_texts(), ["from bob's old phone"]);
}

#[test]
fn the_new_device_removed_half_way_ends_the_copy() {
    let mut r = talked(5);
    long(&mut r);
    let m = r.offer();
    r.take(0, &r.part(&m, 0));
    let phone = r.a2.me.id().to_string();
    r.own1.remove_own_devices(&r.a1.me, &r.a1.trust, &[phone.clone()]).unwrap();
    r.own1.merge_pending(&r.a1.me, &mut r.a1.trust).unwrap();
    assert!(copy_part(&r.a1.me, &m.id, 1).is_err());
    assert_eq!(files(&r.a1.me), 0);
    assert!(seal_copy(&r.a1.me, &r.a1.trust, DOCK, &phone).is_err());
}

#[test]
fn after_seven_days_key_and_file_are_gone_on_both() {
    let mut r = talked(5);
    long(&mut r);
    let m = r.offer();
    r.take(0, &r.part(&m, 0));
    for me in [&r.a1.me, &r.a2.me] {
        expire_copies(me).unwrap();
        assert_eq!(files(me), 1);
        expire_before(me, now_ms() + 1).unwrap();
        assert_eq!(files(me), 0);
    }
    assert!(copy_part(&r.a1.me, &m.id, 0).is_err());
    assert!(copy_wanted(&r.a2.me, DOCK).unwrap().is_none());
}

#[test]
fn an_empty_history_lands_at_once_and_a_copy_in_a_dock_is_out_of_step() {
    let mut r = talked(0);
    let m = r.offer();
    assert_eq!((m.parts, copy_wanted(&r.a2.me, DOCK).unwrap()), (0, None));
    assert!(r.own2.send_copy_taken(&r.a2.me, DOCK).is_ok());
    let g = r.a1.group.as_mut().unwrap();
    assert!(g.send_copy(&r.a1.me, &m.id).is_err());
    let payload = seal_with(&Payload { n: 9, b: 0, id: String::new(), t: String::new(), r: vec![], s: None, c: Some(Wire::Copy(m)), ..Default::default() }).unwrap();
    let body = frame(&g.group.create_message(&r.a1.me.provider, &r.a1.me.signer, &payload).unwrap().to_bytes().unwrap()).unwrap();
    assert_eq!(out_of_step(&r.b1.receive(&body, None)), "a copy outside my own devices");
}

#[test]
fn a_late_message_of_the_greatest_length_fits() {
    let mut r = talked(1);
    let m = r.offer();
    r.rest(&m);
    let text = "\"".repeat((BODY_MAX / 2 - 200) / 2);
    let message = Line { id: "i".repeat(36), sender: r.b1.me.id().into(), person: "bob".into(), n: 9, text, at: now_ms(), repair: 0, epoch: 1 };
    let to = r.a2.me.id().to_string();
    let body = r.own1.seal_wire(&r.a1.me, Wire::Late { to, dock: DOCK.into(), message }).unwrap();
    assert_eq!(r.to_phone(&body), "late");
}

/// What a changed app of the friend's can seal: `send` would refuse it.
fn raw(b: &mut Device, n: u64, id: &str, text: &str) -> Vec<u8> {
    let g = b.group.as_mut().unwrap();
    let payload = serde_json::to_vec(&Payload { n, b: 0, id: id.into(), t: text.into(), r: vec![], s: None, c: None, ..Default::default() }).unwrap();
    frame(&g.group.create_message(&b.me.provider, &b.me.signer, &payload).unwrap().to_bytes().unwrap()).unwrap()
}

#[test]
fn a_message_no_app_sends_neither_spoils_the_copy_nor_stops_the_late_ones() {
    let (alice, bob, mut a1, mut b1, mut a2, own1, own2) = with_phone();
    let first = b1.send("first");
    a1.receive(&first, None);
    let odd = [raw(&mut b1, 2, &"i".repeat(200), "a"), raw(&mut b1, 3, "", "b"), raw(&mut b1, u64::MAX, "c", "c")];
    for body in &odd {
        assert_eq!(out_of_step(&a1.receive(body, None)), "no message of this version");
    }
    let long = raw(&mut b1, 4, "long", &"x".repeat(63 * 1024));
    let crossed = b1.send("crossed");
    phone_in_the_dock(&alice, &mut a1, &mut a2, &mut b1);
    let mut r = Run { alice, bob, a1, b1, a2, own1, own2 };
    let m = r.offer();
    assert_eq!(r.rest(&m), Progress::Landed);
    assert_eq!(out_of_step(&r.a1.receive(&long, None)), "no message of this version");
    r.a1.receive(&crossed, None);
    let late = r.own1.next_late(&r.a1.me).unwrap().unwrap();
    assert_eq!(r.to_phone(&late.body), "late");
    assert_eq!(r.phone_texts(), ["first", "crossed"]);
    assert!(r.b1.group.as_mut().unwrap().send(&r.b1.me, &"i".repeat(200), "a").is_err());
}

#[test]
fn a_device_whose_own_history_is_still_coming_copies_after_it_landed() {
    let mut r = talked(3);
    // The phone has added a tablet of mine to the dock before its own copy landed.
    let owed = |r: &Run| r.a2.me.provider.db().execute("INSERT OR REPLACE INTO dock_copies_out (dock, device, repair, epoch, state) VALUES (?1, 'tablet', 0, 2, 'due')", [DOCK]).unwrap();
    owed(&r);
    assert!(copies_due(&r.a2.me).unwrap().is_empty());
    let m = r.offer();
    assert!(copies_due(&r.a2.me).unwrap().is_empty());
    assert_eq!(r.rest(&m), Progress::Landed);
    assert_eq!(copies_due(&r.a2.me).unwrap().len(), 1);
    assert_eq!(r.a2.me.provider.db().query_row("SELECT count(*) FROM dock_late", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    // One that never comes holds it up for seven days, no longer.
    let mut r = talked(1);
    owed(&r);
    expire_before(&r.a2.me, now_ms() + 1).unwrap();
    assert_eq!(copies_due(&r.a2.me).unwrap().len(), 1);
    let m = seal_copy(&r.a1.me, &r.a1.trust, DOCK, r.a2.me.id()).unwrap();
    let body = r.own1.send_copy(&r.a1.me, &m.id).unwrap();
    assert_eq!(r.to_phone(&body), "refused");
}
