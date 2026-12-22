//! What a hub or a changed app of the other person can make with openmls itself, and what a device answers (3.1).

use super::tests::*;
use super::*;

fn wire(message: MlsMessageOut) -> Vec<u8> {
    frame(&message.to_bytes().unwrap()).unwrap()
}

/// Nobody new came in, nobody went, and the dock still works.
fn unchanged(a1: &mut Device, b1: &mut Device) {
    assert_eq!((a1.g().members().len(), a1.g().epoch()), (2, 1));
    let m = a1.send("still here");
    assert_eq!(text(b1.receive(&m, None)).0, "still here");
}

#[test]
fn nobody_comes_in_from_outside_by_a_commit_or_a_proposal() {
    let (alice, bob, mut a1, mut b1) = docked();
    // The most a hub could get: the group's public side, from a changed app of the friend's.
    let info = b1.group.as_ref().unwrap().group.export_group_info(b1.me.provider.crypto(), &b1.me.signer, true).unwrap();
    let MlsMessageBodyIn::GroupInfo(info) = MlsMessageIn::tls_deserialize_exact(info.to_bytes().unwrap()).unwrap().extract() else { panic!() };
    let hub = Identity::new();
    let (_, bundle) = MlsGroup::external_commit_builder()
        .with_config(join_config())
        .build_group(&hub.provider, info, hub.credential.clone())
        .unwrap()
        .load_psks(hub.provider.storage())
        .unwrap()
        .build(hub.provider.rand(), hub.provider.crypto(), &hub.signer, |_| true)
        .unwrap()
        .finalize(&hub.provider)
        .unwrap();
    let (commit, _, _) = bundle.into_messages();
    assert_eq!(out_of_step(&a1.receive(&wire(commit), None)), "not sealed");

    let bundle = KeyPackage::builder().build(CIPHERSUITE, &hub.provider, &hub.signer, hub.credential.clone()).unwrap();
    let ask = JoinProposal::new::<<DockProvider as OpenMlsProvider>::StorageProvider>(bundle.key_package().clone(), a1.g().group.group_id().clone(), a1.g().group.epoch(), &hub.signer).unwrap();
    assert_eq!(out_of_step(&a1.receive(&wire(ask), None)), "not sealed");
    unchanged(&mut a1, &mut b1);
    let _ = (alice, bob);
}

#[test]
fn a_device_no_one_pinned_changes_nothing_and_neither_does_the_other_person_for_mine() {
    // bob's app adds a device it calls alice's: she never approved it, and it is pinned as hers here.
    let (alice, bob, mut a1, mut b1) = docked();
    let hers = Device::new(&alice, &alice, &bob);
    a1.knows("alice", &hers);
    b1.knows("bob", &hers);
    let kp = DockGroup::parse_key_package(&b1.me, &hers.me.key_package()).unwrap();
    let g = b1.group.as_mut().unwrap();
    let (commit, _, _) = g.group.add_members(&b1.me.provider, &b1.me.signer, &[kp]).unwrap();
    let out = g.outgoing(commit, None, "add", vec![hers.me.id().into()], 1).unwrap();
    assert_eq!(out_of_step(&a1.receive(&frame(&out.commit).unwrap(), Some(&bob.confirm(&out, 0, 1)))), "adds a device of another person");

    // A committer whose pin is gone.
    let (_, _, mut a1, mut b1) = docked();
    let out = b1.group.as_mut().unwrap().refresh(&b1.me).unwrap();
    a1.trust.pins.remove(b1.me.id());
    assert_eq!(out_of_step(&a1.receive(&frame(&out.commit).unwrap(), None)), "committer not pinned");
}

#[test]
fn a_change_of_signature_key_is_refused() {
    let (_, _, mut a1, mut b1) = docked();
    let other = Identity::new();
    let g = b1.group.as_mut().unwrap();
    let bundle = g.group.self_update_with_new_signer(&b1.me.provider, &b1.me.signer, NewSignerBundle { signer: &other.signer, credential_with_key: other.credential.clone() }, LeafNodeParameters::default()).unwrap();
    let (commit, _, _) = bundle.into_messages();
    assert_eq!(out_of_step(&a1.receive(&wire(commit), None)), "changes a signature key or credential");
    assert_eq!((a1.g().members().len(), a1.g().epoch()), (2, 1));
}

#[test]
fn a_proposal_of_the_friends_is_refused_alone_and_carried_in_a_commit() {
    let (alice, bob, mut a1, mut a2, mut b1) = three();
    // bob's app proposes to remove alice's desktop.
    let g = b1.group.as_mut().unwrap();
    let leaf = g.group.members().find(|m| member_id(&m.credential, &m.signature_key).as_deref() == Some(a2.me.id())).unwrap().index;
    let (proposal, _) = g.group.propose_remove_member(&b1.me.provider, &b1.me.signer, leaf).unwrap();
    let sealed = wire(proposal);
    assert_eq!(out_of_step(&a2.receive(&sealed, None)), "proposals on their own are not allowed");
    // alice's laptop, with a changed app, takes it and carries it in its commit, with her hub's confirmation.
    let g = a1.group.as_mut().unwrap();
    let message = MlsMessageIn::tls_deserialize_exact(unframe(&sealed).unwrap()).unwrap().try_into_protocol_message().unwrap();
    let ProcessedMessageContent::ProposalMessage(p) = g.group.process_message(&a1.me.provider, message).unwrap().into_content() else { panic!() };
    g.group.store_pending_proposal(a1.me.provider.storage(), *p).unwrap();
    let (commit, _, _) = g.group.commit_to_pending_proposals(&a1.me.provider, &a1.me.signer).unwrap();
    let out = g.outgoing(commit, None, "remove", vec![a2.me.id().into()], 2).unwrap();
    let event = a2.receive(&frame(&out.commit).unwrap(), Some(&alice.confirm(&out, 0, 2)));
    // openmls itself: this device never kept that proposal. `check_commit` refuses one by reference beside it.
    assert_eq!(out_of_step(&event), "refused by openmls");
    assert_eq!(a2.g().members().len(), 3);
    let _ = bob;
}

#[test]
fn a_welcome_opens_once_and_no_key_package_is_a_last_resort() {
    let (alice, bob, mut a1, _b1, mut a2, _own1, _own2) = with_phone();
    let entry = a1.group.as_ref().unwrap().entry(&a1.trust, "Bob");
    let kp = a2.me.key_package();
    assert!(!DockGroup::parse_key_package(&a1.me, &kp).unwrap().last_resort());
    let out = a1.group.as_mut().unwrap().add_own_devices(&a1.me, &a1.trust, &[kp]).unwrap();
    let held = serde_json::to_vec(&Held { from: a1.me.id().into(), entry }).unwrap();
    let welcome = out.welcome.unwrap();
    a2.me.provider.set_meta(&entry_key(DOCK), &held).unwrap();
    DockGroup::join(&a2.me, &mut a2.trust, DOCK, &welcome, JoinAs::Added).unwrap();
    // Also when this device forgot that it was ever in this dock: the key it was made for is used up.
    a2.trust.highest_repair.remove(DOCK);
    a2.me.provider.set_meta(&entry_key(DOCK), &held).unwrap();
    assert!(matches!(DockGroup::join(&a2.me, &mut a2.trust, DOCK, &welcome, JoinAs::Added).err(), Some(DockError::Mls(_))));
    // One that says it may be used again and again is not taken.
    let bundle = KeyPackage::builder().leaf_node_capabilities(Capabilities::new(None, None, Some(&[ExtensionType::LastResort]), None, None)).mark_as_last_resort().build(CIPHERSUITE, &a2.me.provider, &a2.me.signer, a2.me.credential.clone()).unwrap();
    let bytes = MlsMessageOut::from(bundle.key_package().clone()).to_bytes().unwrap();
    assert_eq!(DockGroup::parse_key_package(&a1.me, &bytes).err(), Some(DockError::Refused("last-resort key package")));
    let _ = (alice, bob);
}

#[test]
fn a_device_that_knows_of_a_change_to_come_sends_nothing_before_it() {
    let (_, _, mut a1, mut b1) = docked();
    let out = a1.group.as_mut().unwrap().refresh(&a1.me).unwrap();
    a1.merge();
    let m = a1.send("in the new epoch");
    assert_eq!(b1.receive(&m, None), Event::Ahead);
    let stopped = Some(DockError::Refused("a change is still to come: nothing goes out before it"));
    assert_eq!(b1.group.as_mut().unwrap().send(&b1.me, "x", "x").err(), stopped);
    // Also after a restart.
    b1.group = DockGroup::load(&b1.me, DOCK).unwrap();
    assert_eq!(b1.group.as_mut().unwrap().send_receipt(&b1.me, &["x".into()]).err(), stopped);
    assert!(matches!(b1.receive(&frame(&out.commit).unwrap(), None), Event::Commit { .. }));
    assert_eq!(text(b1.receive(&m, None)).0, "in the new epoch");
    b1.send("caught up");
}

#[test]
fn a_repair_that_was_not_taken_can_be_dropped_and_made_again() {
    let (_, _, a1, b1) = docked();
    let make = || DockGroup::make_repair(&a1.me, &a1.trust, a1.group.as_ref().unwrap(), &[b1.me.key_package()]).map(|(g, _)| g.repair());
    assert_eq!(make().unwrap(), 1);
    assert_eq!(make().err(), Some(DockError::Refused("a repair of mine waits: ask the hub, then drop it")));
    DockGroup::drop_repair(&a1.me, DOCK).unwrap();
    assert_eq!(make().unwrap(), 1);
}

#[test]
fn a_change_merged_already_comes_back_as_known_not_as_too_old() {
    let (_, _, mut a1, mut b1) = docked();
    let out = a1.group.as_mut().unwrap().refresh(&a1.me).unwrap();
    a1.merge();
    let body = frame(&out.commit).unwrap();
    assert!(matches!(b1.receive(&body, None), Event::Commit { .. }));
    assert_eq!((a1.receive(&body, None), b1.receive(&body, None)), (Event::Duplicate, Event::Duplicate));
}
