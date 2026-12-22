//! What a device tells of itself inside the encryption (`dock-protocol.md` 6e and section 11, rule 9): its name and its
//! system type. A device speaks only for itself: MLS names the sender, the message names no device. And how a message
//! that did not come is asked for again (rule 6), because what was told must not get lost.

use super::*;

const NAME_MAX: usize = 64;
const ASK_MAX: usize = 64;
const TELLS_KEPT: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Mac,
    Windows,
    Linux,
    #[default]
    Unknown,
}

impl Kind {
    fn read(kind: &str) -> Self {
        match kind {
            "mac" => Kind::Mac,
            "windows" => Kind::Windows,
            "linux" => Kind::Linux,
            _ => Kind::Unknown,
        }
    }

    /// Whether the sentence about other programs that can read the chat belongs to it (6e). Also for one not known.
    pub fn others_can_read(self) -> bool {
        self != Kind::Mac
    }
}

/// A device as it told of itself, checked: a name that breaks the rules is none, a type not on the list is unknown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Told {
    pub name: Option<String>,
    pub kind: Kind,
    /// The number it was told under: an older one that comes later changes nothing. 0: known from before this group.
    pub(super) n: u64,
}

/// As it travels: foreign input until it is a `Told`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Tell {
    name: String,
    kind: String,
}

/// The numbers one device asks another for. The whole group gets it; only the device named answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Ask {
    pub(super) to: DeviceId,
    pub(super) n: Vec<u64>,
}

/// Characters that are not seen, or that turn the direction of the text around them.
fn hidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}' | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}' | '\u{2800}' | '\u{3164}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}

fn read_name(name: &str) -> Option<String> {
    let name = name.trim();
    let fits = !name.is_empty() && name.chars().count() <= NAME_MAX && !name.chars().any(hidden);
    fits.then(|| name.to_owned())
}

impl Told {
    pub(super) fn read(tell: &Tell, n: u64) -> Self {
        Self { name: read_name(&tell.name), kind: Kind::read(&tell.kind), n }
    }

    /// Known from before this group: from my other device's entry, or from the group a repair replaced.
    pub(super) fn carried(&self) -> Self {
        Self { name: self.name.as_deref().and_then(read_name), kind: self.kind, n: 0 }
    }
}

impl Identity {
    /// This device's own name and system type, as it will tell them. The app sets them at its start.
    pub fn set_info(&self, name: &str, kind: Kind) -> Result<(), DockError> {
        let name = read_name(name).ok_or(DockError::Refused("not a name for a device"))?;
        let kind = serde_json::to_value(kind).ok().and_then(|k| k.as_str().map(str::to_owned)).unwrap_or_default();
        let tell = serde_json::to_vec(&Tell { name, kind }).map_err(|_| DockError::Malformed)?;
        Ok(self.provider.set_meta("info", &tell)?)
    }

    /// What this device tells of itself, also before it did.
    pub fn tells(&self) -> Result<Told, DockError> {
        Ok(Told::read(&self.info()?, 0))
    }

    fn info(&self) -> Result<Tell, DockError> {
        let info = self.provider.meta("info")?.ok_or(DockError::Refused("this device has no name yet"))?;
        serde_json::from_slice(&info).map_err(|_| DockError::Malformed)
    }
}

impl DockGroup {
    /// The devices that told their name and type. One that is in the group but not in here is "a new device", with the
    /// sentence for a type not known.
    pub fn told(&self) -> &BTreeMap<DeviceId, Told> {
        &self.told
    }

    /// Whether this device has to `tell` now: at the start, after devices came in, after a repair.
    pub fn tell_due(&self) -> bool {
        self.tell_after.is_some()
    }

    /// This device's name and type, sealed, with its number for `tell_sent`. Never an alert.
    pub fn tell(&mut self, me: &Identity) -> Result<(u64, Vec<u8>), DockError> {
        me.provider.atomic(|| {
            self.may_seal(me)?;
            let tell = me.info()?;
            me.provider.bump_turn()?;
            self.sent += 1;
            let n = self.sent;
            self.told.insert(me.id().into(), Told::read(&tell, n));
            self.tells.insert(n);
            if self.tells.len() > TELLS_KEPT {
                self.tells.pop_first();
            }
            let body = self.seal(me, &Payload { n, b: self.before, d: Some(tell), ..Default::default() })?;
            self.save(me)?;
            Ok((n, body))
        })
    }

    /// My hub has it. Before that it is still due; so it is when a device came in after it was sealed.
    pub fn tell_sent(&mut self, me: &Identity, n: u64) -> Result<(), DockError> {
        if self.tell_after.is_some_and(|after| n > after && self.tells.contains(&n)) {
            self.tell_after = None;
            me.provider.atomic(|| self.save(me))?;
        }
        Ok(())
    }

    /// Text goes out only after this device told its name and type, and after the other person's first device did
    /// (6e): both people have read who can read along before anything is written. A device added later stops nothing.
    pub(super) fn may_write(&self) -> Result<(), DockError> {
        if is_own(&self.dock) {
            return Ok(());
        }
        if self.tell_due() {
            return Err(DockError::Refused("this device tells its name and type first"));
        }
        if !self.heard {
            return Err(DockError::Refused("the other person's device has not told its name and type yet"));
        }
        Ok(())
    }

    pub(super) fn take_told(&mut self, trust: &Trust, me: &Identity, from: &str, tell: &Tell, n: u64) {
        if self.told.get(from).is_none_or(|t| n > t.n) {
            self.told.insert(from.into(), Told::read(tell, n));
        }
        self.heard |= trust.pins.get(from).map(|p| &p.person) != trust.pins.get(me.id()).map(|p| &p.person);
    }

    /// After a repair: what the devices told in the group before stays known, and each tells again.
    pub(super) fn carry_told(&mut self, before: &DockGroup) {
        self.told = before.told.iter().map(|(id, t)| (id.clone(), t.carried())).collect();
        self.heard = before.heard;
    }

    /// The numbers a question to `of` would name: those that did not come, without the ones given up, at most 64.
    pub fn askable(&self, of: &str, given_up: &BTreeSet<u64>) -> Vec<u64> {
        self.missing.get(of).into_iter().flatten().filter(|n| !given_up.contains(n)).take(ASK_MAX).copied().collect()
    }

    /// Asks `of` for these numbers again (rule 6). How often is the app's to say.
    pub fn ask_again(&mut self, me: &Identity, of: &str, n: Vec<u64>) -> Result<Vec<u8>, DockError> {
        if n.is_empty() || n.len() > ASK_MAX || n.iter().any(|n| !self.missing.get(of).is_some_and(|m| m.contains(n))) {
            return Err(DockError::Refused("nothing is missing from that device"));
        }
        me.provider.atomic(|| {
            self.may_seal(me)?;
            me.provider.bump_turn()?;
            self.sent += 1;
            let body = self.seal(me, &Payload { n: self.sent, b: self.before, q: Some(Ask { to: of.into(), n }), ..Default::default() })?;
            self.save(me)?;
            Ok(body)
        })
    }

    pub(super) fn asked(&self, me: &Identity, from: DeviceId, ask: Ask) -> Event {
        if ask.to != me.id() {
            return Event::Nothing { from };
        }
        // What was before a device came it has from its own person's other device, or not at all.
        let came = self.came.get(&from).copied().unwrap_or(0);
        let numbers: BTreeSet<u64> = ask.n.into_iter().take(ASK_MAX).filter(|n| *n > came && *n <= self.sent).collect();
        Event::Asked { from, numbers: numbers.into_iter().collect() }
    }

    /// One number, sealed again under itself, so the gap closes: my name and type as they are now if I told them there,
    /// the message if it is still here, and nothing for all else (a receipt, a message deleted since).
    pub fn answer(&mut self, me: &Identity, n: u64) -> Result<Vec<u8>, DockError> {
        if n == 0 || n > self.sent {
            return Err(DockError::Refused("not a number of mine"));
        }
        me.provider.atomic(|| {
            self.may_seal(me)?;
            me.provider.bump_turn()?;
            let mut payload = Payload { n, b: self.before, ..Default::default() };
            if self.tells.contains(&n) {
                payload.d = Some(me.info()?);
            } else if let Some((id, text)) = me.provider.own_message(&self.dock, me.id(), self.repair, n)? {
                (payload.id, payload.t) = (id, text);
            }
            let body = self.seal(me, &payload)?;
            self.save(me)?;
            Ok(body)
        })
    }

    /// Asked before a number is taken: one taken for nothing is a gap for all others.
    fn may_seal(&self, me: &Identity) -> Result<(), DockError> {
        if self.pending.is_some() {
            return Err(DockError::Refused("a change of mine waits for the ordering hub"));
        }
        self.may_send(me)
    }

    fn seal(&mut self, me: &Identity, payload: &Payload) -> Result<Vec<u8>, DockError> {
        let message = self.group.create_message(&me.provider, &me.signer, &seal_with(payload)?).map_err(mls)?;
        frame(&message.to_bytes().map_err(mls)?)
    }
}
