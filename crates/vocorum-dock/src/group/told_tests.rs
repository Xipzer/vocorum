//! Names and system types told inside the encryption (Reviewer, 22 Dec 14:16).

use super::tests::*;
use super::*;

/// alice and bob after the first Welcome: nobody told anything yet.
fn fresh() -> (Person, Person, Device, Device) {
    let (alice, bob, mut a1, mut b1) = docked();
    for (d, name, kind) in [(&mut a1, "Alice's Mac", Kind::Mac), (&mut b1, "Bob's box", Kind::Linux)] {
        let g = d.group.as_mut().unwrap();
        (g.heard, g.tell_after) = (false, Some(0));
        d.me.set_info(name, kind).unwrap();
    }
    (alice, bob, a1, b1)
}

fn tell(d: &mut Device) -> Vec<u8> {
    let g = d.group.as_mut().unwrap();
    let (n, body) = g.tell(&d.me).unwrap();
    g.tell_sent(&d.me, n).unwrap();
    body
}

fn write(d: &mut Device, text: &str) -> Result<Vec<u8>, DockError> {
    d.group.as_mut().unwrap().send(&d.me, &format!("id-{text}"), text)
}

fn ask_all(d: &mut Device, of: &str) -> Result<Vec<u8>, DockError> {
    let group = d.group.as_mut().unwrap();
    let n = group.askable(of, &Default::default());
    group.ask_again(&d.me, of, n)
}

fn told(d: &mut Device, of: &str) -> (Option<String>, Kind) {
    let t = &d.g().told()[of];
    (t.name.clone(), t.kind)
}

/// A message only a changed app makes.
fn forged(d: &mut Device, payload: &Payload) -> Vec<u8> {
    let g = d.group.as_mut().unwrap();
    g.sent = g.sent.max(payload.n);
    let sealed = g.group.create_message(&d.me.provider, &d.me.signer, &seal_with(payload).unwrap()).unwrap();
    frame(&sealed.to_bytes().unwrap()).unwrap()
}

#[test]
fn no_text_goes_out_before_both_told_their_name_and_type() {
    let (_, _, mut a1, mut b1) = fresh();
    assert_eq!(write(&mut a1, "x"), Err(DockError::Refused("this device tells its name and type first")));
    // Sealed is not sent: it is due until the hub has it, also after a restart.
    let (n, body) = a1.group.as_mut().unwrap().tell(&a1.me).unwrap();
    a1.group = DockGroup::load(&a1.me, DOCK).unwrap();
    assert!(a1.g().tell_due());
    a1.group.as_mut().unwrap().tell_sent(&a1.me, n).unwrap();
    assert_eq!(write(&mut a1, "x"), Err(DockError::Refused("the other person's device has not told its name and type yet")));
    let (a, b) = (a1.me.id().to_string(), b1.me.id().to_string());
    assert_eq!(b1.receive(&body, None), Event::Told { from: a.clone(), missing_before: 0 });
    assert_eq!(told(&mut b1, &a), (Some("Alice's Mac".into()), Kind::Mac));
    let body = tell(&mut b1);
    assert_eq!(a1.receive(&body, None), Event::Told { from: b.clone(), missing_before: 0 });
    assert_eq!(told(&mut a1, &b), (Some("Bob's box".into()), Kind::Linux));
    assert!(told(&mut a1, &b).1.others_can_read() && !Kind::Mac.others_can_read() && Kind::Unknown.others_can_read());
    let m = write(&mut a1, "hello").unwrap();
    assert_eq!(text(b1.receive(&m, None)).0, "hello");
    // Neither in the history nor in the outbox.
    assert_eq!(a1.me.store().messages(DOCK).unwrap().len(), 1);
    assert_eq!(a1.me.store().outbox(DOCK).unwrap().len(), 1);
    assert_eq!(b1.me.store().messages(DOCK).unwrap().len(), 1);
}

#[test]
fn another_device_of_mine_does_not_stand_for_the_other_person() {
    let (alice, bob, mut a1, mut a2, mut b1) = three();
    for (d, name) in [(&mut a1, "laptop"), (&mut a2, "desktop"), (&mut b1, "bobs")] {
        d.me.set_info(name, Kind::Windows).unwrap();
        let g = d.group.as_mut().unwrap();
        (g.heard, g.tell_after) = (false, Some(g.sent));
    }
    let body = tell(&mut a2);
    a1.receive(&body, None);
    tell(&mut a1);
    assert_eq!(write(&mut a1, "x").err(), Some(DockError::Refused("the other person's device has not told its name and type yet")));
    let body = tell(&mut b1);
    a1.receive(&body, None);
    write(&mut a1, "x").unwrap();
    let _ = (alice, bob);
}

#[test]
fn what_was_told_and_got_lost_is_asked_for_again_and_comes() {
    let (_, _, mut a1, mut b1) = fresh();
    let (a, b) = (a1.me.id().to_string(), b1.me.id().to_string());
    let _lost = tell(&mut a1);
    let body = tell(&mut b1);
    a1.receive(&body, None);
    // 2 is a message that got lost, 3 a receipt, 4 a message deleted since.
    let _lost = write(&mut a1, "two").unwrap();
    let _lost = a1.group.as_mut().unwrap().send_receipt(&a1.me, &["x".into()]).unwrap();
    let _lost = write(&mut a1, "four").unwrap();
    a1.me.store().delete_message(DOCK, "id-four").unwrap();
    let m = write(&mut a1, "five").unwrap();
    assert_eq!(text(b1.receive(&m, None)), ("five".into(), 4));
    assert_eq!(write(&mut b1, "x").err(), Some(DockError::Refused("the other person's device has not told its name and type yet")));
    // Asking is no text: it goes also before the other device told.
    let ask = ask_all(&mut b1, &a).unwrap();
    assert_eq!(a1.receive(&ask, None), Event::Asked { from: b.clone(), numbers: vec![1, 2, 3, 4] });
    a1.group = DockGroup::load(&a1.me, DOCK).unwrap();
    let mut answers = (1..=4).map(|n| a1.group.as_mut().unwrap().answer(&a1.me, n).unwrap()).collect::<Vec<_>>().into_iter();
    let mut next = || b1.receive(&answers.next().unwrap(), None);
    assert_eq!(next(), Event::Told { from: a.clone(), missing_before: 0 });
    assert_eq!(text(next()), ("two".into(), 0));
    assert_eq!((next(), next()), (Event::Nothing { from: a.clone() }, Event::Nothing { from: a.clone() }));
    assert!(b1.g().missing().is_empty());
    assert_eq!(told(&mut b1, &a), (Some("Alice's Mac".into()), Kind::Mac));
    write(&mut b1, "now it goes").unwrap();
    // Nothing is missing any more; and numbers that were never used are not answered.
    assert!(ask_all(&mut b1, &a).is_err());
    for n in [0, 6] {
        assert_eq!(a1.group.as_mut().unwrap().answer(&a1.me, n).err(), Some(DockError::Refused("not a number of mine")));
    }
    // The answer took no new number.
    let m = write(&mut a1, "six").unwrap();
    assert_eq!(text(b1.receive(&m, None)), ("six".into(), 0));
}

#[test]
fn an_older_name_that_comes_late_changes_nothing_and_a_question_to_another_device_is_not_mine() {
    let (_, _, mut a1, mut b1) = fresh();
    let a = a1.me.id().to_string();
    let first = tell(&mut a1);
    a1.me.set_info("Renamed", Kind::Mac).unwrap();
    let second = tell(&mut a1);
    assert_eq!(b1.receive(&second, None), Event::Told { from: a.clone(), missing_before: 1 });
    b1.receive(&first, None);
    assert_eq!(told(&mut b1, &a).0, Some("Renamed".into()));
    let ask = Payload { n: 3, q: Some(told::Ask { to: "someone else".into(), n: vec![1] }), ..Default::default() };
    let ask = forged(&mut a1, &ask);
    assert_eq!(b1.receive(&ask, None), Event::Nothing { from: a });
}

#[test]
fn a_name_and_a_type_are_foreign_input() {
    let (_, _, mut a1, mut b1) = fresh();
    let a = a1.me.id().to_string();
    let long = "x".repeat(65);
    let mut n = 0;
    for (name, kind, want) in [
        ("two\nlines", "mac", (None, Kind::Mac)),
        ("Mac \u{202e}xuniL", "linux", (None, Kind::Linux)),
        ("a\u{200b}b", "windows", (None, Kind::Windows)),
        (long.as_str(), "mac", (None, Kind::Mac)),
        ("\u{2800}", "mac", (None, Kind::Mac)),
        ("  ", "mac", (None, Kind::Mac)),
        ("Fine name \u{e9}\u{1f600}", "Mac", (Some("Fine name \u{e9}\u{1f600}".to_string()), Kind::Unknown)),
        ("box", "mac, safe", (Some("box".into()), Kind::Unknown)),
    ] {
        n += 1;
        let tell: told::Tell = serde_json::from_value(serde_json::json!({ "name": name, "kind": kind, "device": b1.me.id() })).unwrap();
        let body = forged(&mut a1, &Payload { n, d: Some(tell), ..Default::default() });
        assert_eq!(b1.receive(&body, None), Event::Told { from: a.clone(), missing_before: 0 });
        assert_eq!(told(&mut b1, &a), want, "{name:?}");
        // A device named in the message is not heard: it speaks for its sender alone.
        let b = b1.me.id().to_string();
        assert!(!b1.g().told().contains_key(&b));
    }
    assert!(a1.me.set_info("bad\u{202e}", Kind::Mac).is_err());
}

#[test]
fn a_device_added_later_stops_nothing_gets_the_names_from_the_entry_and_everyone_tells_again() {
    let (alice, _bob, mut a1, mut b1, mut a2, mut own1, mut own2) = with_phone();
    for (d, name) in [(&mut a1, "laptop"), (&mut a2, "phone"), (&mut b1, "bobs")] {
        d.me.set_info(name, Kind::Linux).unwrap();
    }
    let (from_a, from_b) = (tell(&mut a1), tell(&mut b1));
    a1.receive(&from_b, None);
    b1.receive(&from_a, None);
    let entry = a1.group.as_ref().unwrap().entry(&a1.trust, "Bob");
    own2.receive(&a2.me, &mut a2.trust, &own1.send_entry(&a1.me, &entry).unwrap(), None).unwrap();
    let out = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]).unwrap();
    let conf = alice.confirm(&out, 0, 1);
    b1.receive(&frame(&out.commit).unwrap(), Some(&conf));
    a1.merge();
    a2.group = Some(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
    let (laptop, phone, bobs) = (a1.me.id().to_string(), a2.me.id().to_string(), b1.me.id().to_string());
    assert_eq!((told(&mut a2, &laptop).0, told(&mut a2, &bobs).0), (Some("laptop".into()), Some("bobs".into())));
    // Everyone tells again; the phone says nothing, and the others write on.
    assert!(a1.g().tell_due() && b1.g().tell_due() && a2.g().tell_due());
    let (from_a, from_b) = (tell(&mut a1), tell(&mut b1));
    a1.receive(&from_b, None);
    b1.receive(&from_a, None);
    let m = write(&mut b1, "the phone is off").unwrap();
    assert_eq!(text(a1.receive(&m, None)).0, "the phone is off");
    assert!(!b1.g().told().contains_key(&phone));
    let body = tell(&mut a2);
    b1.receive(&body, None);
    assert_eq!(told(&mut b1, &phone).0, Some("phone".into()));
    write(&mut a2, "from the phone").unwrap();
}

#[test]
fn a_device_that_came_in_while_mine_was_on_its_way_is_told_too() {
    let (alice, bob, mut a1, mut b1) = fresh();
    let a2 = Device::new(&alice, &alice, &bob);
    a1.knows("alice", &a2);
    let (n, _) = b1.group.as_mut().unwrap().tell(&b1.me).unwrap();
    let out = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]).unwrap();
    b1.receive(&frame(&out.commit).unwrap(), Some(&alice.confirm(&out, 0, 1)));
    b1.group.as_mut().unwrap().tell_sent(&b1.me, n).unwrap();
    assert!(b1.g().tell_due());
}

#[test]
fn after_a_repair_the_names_are_known_and_each_tells_again() {
    let (alice, _, mut a1, mut b1) = fresh();
    let (from_a, from_b) = (tell(&mut a1), tell(&mut b1));
    a1.receive(&from_b, None);
    b1.receive(&from_a, None);
    let (mut next, out) = DockGroup::make_repair(&a1.me, &a1.trust, a1.group.as_ref().unwrap(), &[b1.me.key_package()]).unwrap();
    let conf = alice.confirm(&out, 1, 0);
    next.repair_taken(&a1.me, &mut a1.trust).unwrap();
    a1.group = Some(next);
    let previous = b1.group.take().unwrap();
    b1.group = Some(DockGroup::join(&b1.me, &mut b1.trust, DOCK, &out.welcome.unwrap(), JoinAs::Repair { previous: &previous, confirmation: &conf }).unwrap());
    let (a, b) = (a1.me.id().to_string(), b1.me.id().to_string());
    assert_eq!((told(&mut a1, &b).0, told(&mut b1, &a).0), (Some("Bob's box".into()), Some("Alice's Mac".into())));
    assert!(a1.g().tell_due() && b1.g().tell_due());
    a1.me.set_info("New name", Kind::Mac).unwrap();
    let body = tell(&mut a1);
    b1.receive(&body, None);
    assert_eq!(told(&mut b1, &a).0, Some("New name".into()));
    write(&mut a1, "goes on").unwrap();
}

/// alice's laptop and phone and bob's: `before` messages of bob's from before the phone came, which heard nothing yet.
fn phone_came_after(before: usize) -> (Device, Device, Device, Vec<Vec<u8>>) {
    let (alice, _bob, mut a1, mut b1, mut a2, mut own1, mut own2) = with_phone();
    for d in [&mut a1, &mut a2, &mut b1] {
        d.me.set_info("box", Kind::Linux).unwrap();
    }
    a1.send("mine");
    let old = (1..=before).map(|i| b1.send(&format!("old {i}"))).collect();
    let entry = a1.group.as_ref().unwrap().entry(&a1.trust, "Bob");
    own2.receive(&a2.me, &mut a2.trust, &own1.send_entry(&a1.me, &entry).unwrap(), None).unwrap();
    let out = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]).unwrap();
    b1.receive(&frame(&out.commit).unwrap(), Some(&alice.confirm(&out, 0, 1)));
    a1.merge();
    a2.group = Some(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &out.welcome.unwrap(), JoinAs::Added).unwrap());
    (a1, a2, b1, old)
}

#[test]
fn a_device_added_later_is_not_answered_for_what_was_before_it() {
    let (mut a1, mut a2, mut b1, _) = phone_came_after(3);
    b1.send("new");
    // Only a changed app asks for these: they come from my own other device, with the history, or not at all.
    let ask = |n: u64, to: &Device| Payload { n, q: Some(told::Ask { to: to.me.id().into(), n: vec![1, 2, 3, 4] }), ..Default::default() };
    let phone = a2.me.id().to_string();
    let body = forged(&mut a2, &ask(1, &b1));
    assert_eq!(b1.receive(&body, None), Event::Asked { from: phone.clone(), numbers: vec![4] });
    b1.group = DockGroup::load(&b1.me, DOCK).unwrap();
    let body = forged(&mut a2, &ask(2, &b1));
    assert_eq!(b1.receive(&body, None), Event::Asked { from: phone.clone(), numbers: vec![4] });
    // The device that was there gets them all; and the one that added the phone keeps to it too.
    let body = forged(&mut a1, &ask(2, &b1));
    assert_eq!(b1.receive(&body, None), Event::Asked { from: a1.me.id().into(), numbers: vec![1, 2, 3, 4] });
    a1.group.as_mut().unwrap().sent = 4;
    let body = forged(&mut a2, &ask(3, &a1));
    assert_eq!(a1.receive(&body, None), Event::Asked { from: phone, numbers: vec![2, 3, 4] });
}

#[test]
fn an_answer_to_another_device_leaves_no_gaps_on_one_that_heard_nothing_yet() {
    let (mut a1, mut a2, mut b1, old) = phone_came_after(5);
    a1.receive(&old[0], None);
    a1.receive(&old[4], None);
    let ask = ask_all(&mut a1, b1.me.id()).unwrap();
    let Event::Asked { numbers, .. } = b1.receive(&ask, None) else { panic!() };
    assert_eq!(numbers, vec![2, 3, 4]);
    let answer = b1.group.as_mut().unwrap().answer(&b1.me, 2).unwrap();
    assert_eq!(text(a1.receive(&answer, None)).0, "old 2");
    a2.receive(&answer, None);
    let m = b1.send("new");
    assert_eq!(text(a2.receive(&m, None)), ("new".into(), 0));
    assert!(a2.g().missing().is_empty());
}

#[test]
fn what_could_not_be_sealed_uses_no_number() {
    let (alice, bob, mut a1, mut b1) = docked();
    // No name yet.
    assert!(a1.group.as_mut().unwrap().tell(&a1.me).is_err());
    a1.me.set_info("box", Kind::Linux).unwrap();
    let a2 = Device::new(&alice, &alice, &bob);
    a1.knows("alice", &a2);
    a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[a2.me.key_package()]).unwrap();
    // A change of mine waits.
    assert!(a1.group.as_mut().unwrap().tell(&a1.me).is_err());
    a1.group.as_mut().unwrap().drop_pending(&a1.me).unwrap();
    let m = a1.send("first");
    assert_eq!(text(b1.receive(&m, None)), ("first".into(), 0));
}

/// One piece of mail and what the app notes of it are one write: an app that ends between them has neither.
#[test]
fn mail_the_app_did_not_finish_comes_again() {
    let (_, _, mut a1, mut b1) = fresh();
    let (a, b) = (tell(&mut a1), tell(&mut b1));
    b1.receive(&a, None);
    a1.receive(&b, None);
    let body = write(&mut a1, "x").unwrap();
    for keep in [false, true] {
        b1.me.store().begin().unwrap();
        assert!(matches!(b1.receive(&body, None), Event::Message { .. }));
        b1.me.set_note("owed", Some(b"1")).unwrap();
        b1.me.store().end(keep).unwrap();
        b1.group = DockGroup::load(&b1.me, DOCK).unwrap();
        assert_eq!(b1.me.store().messages(DOCK).unwrap().len(), keep as usize);
        assert_eq!(b1.me.note("owed").unwrap().is_some(), keep);
    }
}
