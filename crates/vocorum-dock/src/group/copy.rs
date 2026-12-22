//! The history copy for a new device of mine (`dock-protocol.md` 3.5). The device that added it to a dock seals what it
//! has read there, up to the epoch before the new one came, once into a file, and tells the key in the self group. The
//! parts travel by any way: nothing about them is trusted but what their seal and the whole's hash say.

use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use openmls_traits::types::AeadType;
use rusqlite::{params, OptionalExtension, Row};

use super::*;
use crate::store::StoredMessage;

const COPY_LABEL: &str = "vocorum-copy-v1";
/// Plain bytes in a part; every part but the last is full, so a part's place in the file is its number.
pub const PART: usize = 60 * 1024;
pub const SEALED_PART: usize = PART + 16;
pub const COPY_MAX: u64 = 2 * 1024 * 1024 * 1024;
const LINE_MAX: usize = 128 * 1024;
const KEPT_MS: i64 = 7 * 24 * 3600 * 1000;
const EARLY_KEPT: i64 = 256;
const DAMAGED: DockError = DockError::Refused("the copy is damaged");

/// What the device that seals a copy tells the new one, in the self group only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    pub id: String,
    pub to: DeviceId,
    pub dock: String,
    /// The last repair and epoch the new device cannot read.
    pub cut: (u64, u64),
    key: String,
    pub parts: u64,
    pub bytes: u64,
    sha256: String,
}

/// One message of the history: nothing else is in a copy, and fields it does not name are dropped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Line {
    id: String,
    sender: DeviceId,
    person: String,
    n: u64,
    text: String,
    at: i64,
    repair: u64,
    epoch: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "k")]
pub(super) enum Wire {
    Copy(Manifest),
    Taken { to: DeviceId, dock: String, id: String },
    /// A message from before the cut that reached the old device after it had sealed the copy.
    Late { to: DeviceId, dock: String, message: Line },
    /// The person pressed "copy again" on the new device.
    Again { to: DeviceId, dock: String },
}

impl Wire {
    fn to(&self) -> &str {
        match self {
            Wire::Copy(m) => &m.to,
            Wire::Taken { to, .. } | Wire::Late { to, .. } | Wire::Again { to, .. } => to,
        }
    }

    pub(super) fn dock(&self) -> &str {
        match self {
            Wire::Copy(m) => &m.dock,
            Wire::Taken { dock, .. } | Wire::Late { dock, .. } | Wire::Again { dock, .. } => dock,
        }
    }
}

/// A copy this device owes a new device of mine. `bytes` is about what it will be, to ask the person above 200 MB.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Due {
    pub dock: String,
    pub device: DeviceId,
    pub bytes: u64,
}

/// The part this device wants next, and from which device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wanted {
    pub id: String,
    pub from: DeviceId,
    pub n: u64,
    pub parts: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Progress {
    /// Give this part next. The same answer after a part that was not wanted: repeated, moved or damaged.
    Want(u64),
    /// Every part is here and the history is in the store.
    Landed,
    /// The whole was not what the manifest said: nothing was taken, and key and parts are gone.
    Spoiled,
}

/// What has to go into the hub's hands before `late_sent`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Late {
    pub dock: String,
    pub device: DeviceId,
    pub id: String,
    pub body: Vec<u8>,
}

fn io(e: std::io::Error) -> DockError {
    DockError::Store(format!("copy file: {e}"))
}

fn random<const N: usize>() -> Result<[u8; N], DockError> {
    let mut out = [0u8; N];
    getrandom::fill(&mut out).map_err(|_| DockError::Store("no randomness".into()))?;
    Ok(out)
}

fn nonce(n: u64) -> [u8; 12] {
    let mut out = [0u8; 12];
    out[4..].copy_from_slice(&n.to_be_bytes());
    out
}

fn bound(id: &str, n: u64, parts: u64) -> Vec<u8> {
    fields(COPY_LABEL, &[id, &n.to_string(), &parts.to_string()]).into_bytes()
}

fn folder(me: &Identity) -> Result<&Path, DockError> {
    me.provider.copies().ok_or(DockError::Refused("a store in memory keeps no copy"))
}

fn file_of(me: &Identity, id: &str, end: &str) -> Result<PathBuf, DockError> {
    Ok(folder(me)?.join(format!("{id}.{end}")))
}

/// The id becomes a file name, so it is exactly what `seal_copy` makes: 16 bytes.
fn is_id(id: &str) -> bool {
    id.len() == 22 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn key32(key: &str) -> Option<[u8; 32]> {
    B64URL.decode(key).ok()?.try_into().ok()
}

fn line_of(r: &Row) -> rusqlite::Result<Line> {
    Ok(Line { id: r.get(0)?, sender: r.get(1)?, person: r.get(2)?, n: r.get::<_, i64>(3)? as u64, text: r.get(4)?, at: r.get(5)?, repair: r.get::<_, i64>(6)? as u64, epoch: r.get::<_, i64>(7)? as u64 })
}

/// The messages up to a cut, oldest first, each as one line of JSON.
fn each_line(me: &Identity, dock: &str, cut: (u64, u64), mut f: impl FnMut(&[u8]) -> Result<(), DockError>) -> Result<(), DockError> {
    let mut stmt = me.provider.db().prepare("SELECT id, sender, person, n, text, at, repair, epoch FROM dock_messages WHERE dock = ?1 AND (repair < ?2 OR (repair = ?2 AND epoch <= ?3)) ORDER BY at, rowid")?;
    let mut rows = stmt.query(params![dock, cut.0 as i64, cut.1 as i64])?;
    while let Some(r) = rows.next()? {
        let mut line = serde_json::to_vec(&line_of(r)?).map_err(|_| DockError::Malformed)?;
        line.push(b'\n');
        f(&line)?;
    }
    Ok(())
}

/// A message this device did not have: kept, and passed on to a new device of mine whose copy was sealed without it.
/// Returns false when the store has the id already, or it was deleted here.
pub(super) fn save_new(me: &Identity, dock: &str, m: &StoredMessage) -> Result<bool, DockError> {
    if me.provider.has_message(dock, &m.id)? {
        return Ok(false);
    }
    me.provider.save_message(dock, m)?;
    me.provider.db().execute(
        "INSERT INTO dock_late (dock, device, id) SELECT dock, device, ?2 FROM dock_copies_out WHERE dock = ?1 AND state <> 'due' AND (repair > ?3 OR (repair = ?3 AND epoch >= ?4)) ON CONFLICT DO NOTHING",
        params![dock, m.id, m.repair as i64, m.epoch as i64],
    )?;
    Ok(true)
}

/// My commit that added devices of mine to a dock was taken: each is owed the history up to the epoch before it.
pub(super) fn owe(me: &Identity, trust: &Trust, dock: &str, repair: u64, cut: u64, devices: &[DeviceId]) -> Result<(), DockError> {
    let mine = trust.mine(me)?;
    for id in devices.iter().filter(|id| !is_own(dock) && trust.pins.get(*id).is_some_and(|p| p.person == mine)) {
        me.provider.db().execute("INSERT INTO dock_copies_out (dock, device, repair, epoch, state) VALUES (?1, ?2, ?3, ?4, 'due') ON CONFLICT DO NOTHING", params![dock, id, repair as i64, cut as i64])?;
    }
    Ok(())
}

/// This device was added to a dock: it takes one copy, from the device that added it, up to the epoch before.
pub(super) fn expect(me: &Identity, trust: &Trust, dock: &str, repair: u64, cut: u64, from: &str, people: &BTreeSet<String>) -> Result<(), DockError> {
    me.provider.db().execute("INSERT OR REPLACE INTO dock_copies_in (dock, device, repair, epoch, state, made) VALUES (?1, ?2, ?3, ?4, 'open', ?5)", params![dock, from, repair as i64, cut as i64, now_ms()])?;
    // What overtook the Welcome.
    let early: Vec<(String, String)> = {
        let mut stmt = me.provider.db().prepare("SELECT device, body FROM dock_early WHERE dock = ?1 ORDER BY seq")?;
        let rows = stmt.query_map([dock], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        rows
    };
    me.provider.db().execute("DELETE FROM dock_early WHERE dock = ?1", [dock])?;
    for (device, body) in early {
        let wire: Wire = serde_json::from_str(&body).map_err(|_| DockError::Malformed)?;
        take_wire(me, trust, &device, wire, Some((repair, cut + 1, people)))?;
    }
    Ok(())
}

/// The people of a dock, by its devices.
pub(super) fn people_of(trust: &Trust, members: &[DeviceId]) -> BTreeSet<String> {
    members.iter().filter_map(|id| trust.pins.get(id)).map(|p| p.person.clone()).collect()
}

struct Incoming {
    from: DeviceId,
    cut: (u64, u64),
    state: String,
    got: u64,
    manifest: Option<Manifest>,
}

fn incoming(me: &Identity, dock: &str) -> Result<Option<Incoming>, DockError> {
    let row = me.provider.db().query_row("SELECT device, repair, epoch, state, got, manifest FROM dock_copies_in WHERE dock = ?1", [dock], |r| {
        Ok((Incoming { from: r.get(0)?, cut: (r.get::<_, i64>(1)? as u64, r.get::<_, i64>(2)? as u64), state: r.get(3)?, got: r.get::<_, i64>(4)? as u64, manifest: None }, r.get::<_, Option<String>>(5)?))
    });
    let Some((mut row, manifest)) = row.optional()? else { return Ok(None) };
    row.manifest = manifest.map(|m| serde_json::from_str(&m)).transpose().map_err(|_| DockError::Malformed)?;
    Ok(Some(row))
}

/// What another device of mine says about a copy. `dock_now`: the dock's repair, epoch and people, when its group is
/// being joined and not in the store yet. The answer names what came of it.
pub(super) fn take_wire(me: &Identity, trust: &Trust, from: &str, wire: Wire, dock_now: Option<(u64, u64, &BTreeSet<String>)>) -> Result<&'static str, DockError> {
    if wire.to() != me.id() {
        return Ok("for another device");
    }
    let db = me.provider.db();
    let dock = wire.dock().to_string();
    match wire {
        Wire::Taken { id, .. } => {
            let done = db.execute("UPDATE dock_copies_out SET state = 'closed', manifest = NULL WHERE dock = ?1 AND device = ?2 AND id = ?3 AND state = 'sealed'", params![dock, from, id])?;
            Ok(if done > 0 { "taken" } else { "refused" })
        }
        Wire::Again { .. } => {
            let again = db.execute("UPDATE dock_copies_out SET state = 'due', id = NULL, manifest = NULL, made = NULL WHERE dock = ?1 AND device = ?2", params![dock, from])?;
            Ok(if again > 0 { "again" } else { "refused" })
        }
        Wire::Copy(_) | Wire::Late { .. } => {
            let Some(row) = incoming(me, &dock)? else {
                // The Welcome may come after it: kept only from the device whose entry says it is adding me.
                let held: Option<Held> = me.provider.meta(&entry_key(&dock))?.and_then(|b| serde_json::from_slice(&b).ok());
                let kept: i64 = db.query_row("SELECT count(*) FROM dock_early WHERE dock = ?1", [&dock], |r| r.get(0))?;
                if held.is_none_or(|h| h.from != from) || kept >= EARLY_KEPT {
                    return Ok("refused");
                }
                db.execute("INSERT INTO dock_early (dock, device, at, body) VALUES (?1, ?2, ?3, ?4)", params![dock, from, now_ms(), serde_json::to_string(&wire).map_err(|_| DockError::Malformed)?])?;
                return Ok("early");
            };
            if row.from != from {
                return Ok("refused");
            }
            match wire {
                Wire::Copy(m) => {
                    if row.state == "taking" && row.manifest.as_ref() == Some(&m) {
                        return Ok("offered");
                    }
                    let whole = m.bytes <= COPY_MAX && m.parts == m.bytes.div_ceil(PART as u64);
                    if row.state != "open" || m.cut != row.cut || !is_id(&m.id) || key32(&m.key).is_none() || !whole {
                        return Ok("refused");
                    }
                    let empty = m.parts == 0;
                    let kept = if empty { None } else { Some(serde_json::to_string(&m).map_err(|_| DockError::Malformed)?) };
                    db.execute("UPDATE dock_copies_in SET state = ?2, id = ?3, manifest = ?4, got = 0, made = ?5 WHERE dock = ?1", params![dock, if empty { "landed" } else { "taking" }, m.id, kept, now_ms()])?;
                    Ok("offered")
                }
                Wire::Late { message, .. } => {
                    let group = if dock_now.is_none() { DockGroup::load(me, &dock)? } else { None };
                    let people = group.as_ref().map(|g| people_of(trust, &g.members()));
                    let (repair, epoch, people) = match (&group, &people, dock_now) {
                        (_, _, Some(now)) => now,
                        (Some(g), Some(p), _) => (g.repair, g.epoch(), p),
                        _ => return Ok("refused"),
                    };
                    // The old device cannot open older ones either: from here on it could only make them up.
                    if repair != row.cut.0 || epoch > row.cut.1 + MAX_PAST_EPOCHS as u64 || check_line(me, trust, people, row.cut, &message).is_err() {
                        return Ok("refused");
                    }
                    take_line(me, &dock, from, message)?;
                    Ok("late")
                }
                _ => unreachable!(),
            }
        }
    }
}

/// A line of my other device's history, read as foreign input: from before the cut, by someone of this dock, not by
/// this device, and of no other person than the one pinned. A device removed since is no reason to refuse it.
fn check_line(me: &Identity, trust: &Trust, people: &BTreeSet<String>, cut: (u64, u64), line: &Line) -> Result<(), DockError> {
    let other = trust.pins.get(&line.sender).is_some_and(|p| p.person != line.person);
    if !is_message_id(&line.id) || line.sender.len() > 64 || line.text.len() > BODY_MAX || line.sender == me.id() || other || !people.contains(&line.person) || (line.repair, line.epoch) > cut || line.n > i64::MAX as u64 || line.at < 0 {
        return Err(DAMAGED);
    }
    Ok(())
}

fn take_line(me: &Identity, dock: &str, from: &str, line: Line) -> Result<bool, DockError> {
    let m = StoredMessage { id: line.id, sender: line.sender, person: line.person, n: line.n, text: line.text, at: line.at.min(now_ms()), repair: line.repair, epoch: line.epoch, copied_from: Some(from.into()) };
    save_new(me, dock, &m)
}

/// A removed device gets and gives no more: its copies end, both ways, and what it was still owed.
pub(super) fn end_removed(me: &Identity, trust: &Trust) -> Result<(), DockError> {
    let db = me.provider.db();
    let all = trust.tombstones.contains(me.id());
    let devices: Vec<String> = {
        let mut stmt = db.prepare("SELECT device FROM dock_copies_out UNION SELECT device FROM dock_copies_in UNION SELECT device FROM dock_early")?;
        let rows = stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        rows
    };
    for id in devices.into_iter().filter(|id| all || trust.tombstones.contains(id)) {
        db.execute("DELETE FROM dock_copies_out WHERE device = ?1", [&id])?;
        db.execute("DELETE FROM dock_late WHERE device = ?1", [&id])?;
        db.execute("DELETE FROM dock_early WHERE device = ?1", [&id])?;
        db.execute("UPDATE dock_copies_in SET state = 'closed', manifest = NULL WHERE device = ?1", [&id])?;
    }
    Ok(())
}

/// Files whose key is gone go too. The key goes first, in its transaction: a file left by a crash opens for nobody.
pub(super) fn sweep(me: &Identity) -> Result<(), DockError> {
    let Some(dir) = me.provider.copies().filter(|d| d.exists()) else { return Ok(()) };
    let mut stmt = me.provider.db().prepare("SELECT id || '.out' FROM dock_copies_out WHERE manifest IS NOT NULL UNION SELECT id || '.in' FROM dock_copies_in WHERE manifest IS NOT NULL")?;
    let kept: BTreeSet<String> = stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
    for entry in fs::read_dir(dir).map_err(io)? {
        let entry = entry.map_err(io)?;
        if !kept.contains(entry.file_name().to_string_lossy().as_ref()) {
            fs::remove_file(entry.path()).map_err(io)?;
        }
    }
    // Only an empty folder goes.
    fs::remove_dir(dir).ok();
    Ok(())
}

/// Keys and files older than 7 days go, on both devices. Run at every start, and once a day.
pub fn expire_copies(me: &Identity) -> Result<(), DockError> {
    expire_before(me, now_ms() - KEPT_MS)
}

pub(super) fn expire_before(me: &Identity, before: i64) -> Result<(), DockError> {
    me.provider.atomic(|| -> Result<(), DockError> {
        for table in ["dock_copies_out", "dock_copies_in"] {
            me.provider.db().execute(&format!("UPDATE {table} SET state = 'closed', manifest = NULL WHERE manifest IS NOT NULL AND made < ?1"), [before])?;
        }
        // A copy that never came: this device no longer waits for it (`WAITS`).
        me.provider.db().execute("UPDATE dock_copies_in SET state = 'closed' WHERE state = 'open' AND made < ?1", [before])?;
        me.provider.db().execute("DELETE FROM dock_early WHERE at < ?1", [before])?;
        Ok(())
    })?;
    sweep(me)
}

/// This device's own history of the dock is still to come: a copy sealed now would lack it, and all of it would follow
/// as late messages, one by one.
const WAITS: &str = "EXISTS (SELECT 1 FROM dock_copies_in i WHERE i.dock = c.dock AND i.state IN ('open', 'taking'))";

/// The copies this device can seal now, the most recently used dock first.
pub fn copies_due(me: &Identity) -> Result<Vec<Due>, DockError> {
    let mut stmt = me.provider.db().prepare(&format!(
        "SELECT c.dock, c.device, (SELECT coalesce(sum(length(CAST(text AS BLOB)) + 200), 0) FROM dock_messages m WHERE m.dock = c.dock) FROM dock_copies_out c
         WHERE c.state = 'due' AND NOT {WAITS} ORDER BY (SELECT max(at) FROM dock_messages m WHERE m.dock = c.dock) DESC",
    ))?;
    let rows = stmt.query_map([], |r| Ok(Due { dock: r.get(0)?, device: r.get(1)?, bytes: r.get::<_, i64>(2)? as u64 }))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Seals a due copy, whole and once, into its file. Only bytes of that file are ever given out: sealing a part again
/// after a message changed would use its key and nonce for two texts. Cut off half-way, the key was never kept, and the
/// next try makes a new one with a new id.
pub fn seal_copy(me: &Identity, trust: &Trust, dock: &str, device: &str) -> Result<Manifest, DockError> {
    if trust.tombstones.contains(device) || !own_members(me)?.contains(device) || !DockGroup::load(me, dock)?.is_some_and(|g| g.members().iter().any(|id| id == device)) {
        return Err(DockError::Refused("a copy goes only to a device of mine that is in this dock"));
    }
    let id = B64URL.encode(random::<16>()?);
    let key = random::<32>()?;
    fs::create_dir_all(folder(me)?).map_err(io)?;
    let path = file_of(me, &id, "out")?;
    let sealed = me.provider.atomic(|| {
        let db = me.provider.db();
        let cut = db.query_row(&format!("SELECT repair, epoch FROM dock_copies_out c WHERE dock = ?1 AND device = ?2 AND state = 'due' AND NOT {WAITS}"), params![dock, device], |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, i64>(1)? as u64)));
        let cut = cut.optional()?.ok_or(DockError::Refused("no copy is due"))?;
        let (mut bytes, mut hash) = (0u64, Sha256::new());
        each_line(me, dock, cut, |line| {
            bytes += line.len() as u64;
            hash.update(line);
            Ok(())
        })?;
        if bytes > COPY_MAX {
            return Err(DockError::TooLong);
        }
        let parts = bytes.div_ceil(PART as u64);
        let mut file = BufWriter::new(OpenOptions::new().write(true).create_new(true).open(&path).map_err(io)?);
        let (mut part, mut n) = (Vec::with_capacity(PART), 0u64);
        let mut seal = |part: &mut Vec<u8>| -> Result<(), DockError> {
            let sealed = me.provider.crypto().aead_encrypt(AeadType::ChaCha20Poly1305, &key, part, &nonce(n), &bound(&id, n, parts)).map_err(mls)?;
            file.write_all(&sealed).map_err(io)?;
            part.clear();
            n += 1;
            Ok(())
        };
        each_line(me, dock, cut, |mut line| {
            while !line.is_empty() {
                let (now, rest) = line.split_at(line.len().min(PART - part.len()));
                part.extend_from_slice(now);
                line = rest;
                if part.len() == PART {
                    seal(&mut part)?;
                }
            }
            Ok(())
        })?;
        if !part.is_empty() {
            seal(&mut part)?;
        }
        file.into_inner().map_err(|e| io(e.into_error()))?.sync_all().map_err(io)?;
        let manifest = Manifest { id: id.clone(), to: device.into(), dock: dock.into(), cut, key: B64URL.encode(key), parts, bytes, sha256: B64URL.encode(hash.finalize()) };
        db.execute("UPDATE dock_copies_out SET state = 'sealed', id = ?3, manifest = ?4, made = ?5 WHERE dock = ?1 AND device = ?2", params![dock, device, id, serde_json::to_string(&manifest).map_err(|_| DockError::Malformed)?, now_ms()])?;
        Ok(manifest)
    });
    if sealed.is_err() {
        fs::remove_file(&path).ok();
    }
    sealed
}

fn sealed_copy(me: &Identity, id: &str) -> Result<Manifest, DockError> {
    let kept: Option<String> = me.provider.db().query_row("SELECT manifest FROM dock_copies_out WHERE id = ?1 AND state = 'sealed'", [id], |r| r.get(0)).optional()?;
    serde_json::from_str(&kept.ok_or(DockError::Refused("no such copy"))?).map_err(|_| DockError::Malformed)
}

/// A part of a sealed copy, as it is in the file: the same bytes every time.
pub fn copy_part(me: &Identity, id: &str, n: u64) -> Result<Vec<u8>, DockError> {
    let m = sealed_copy(me, id)?;
    if n >= m.parts {
        return Err(DockError::Refused("no such part"));
    }
    let mut file = File::open(file_of(me, id, "out")?).map_err(io)?;
    file.seek(SeekFrom::Start(n * SEALED_PART as u64)).map_err(io)?;
    let mut part = vec![0; sealed_len(&m, n)];
    file.read_exact(&mut part).map_err(io)?;
    Ok(part)
}

fn sealed_len(m: &Manifest, n: u64) -> usize {
    (m.bytes - n * PART as u64).min(PART as u64) as usize + 16
}

/// The part this device wants next of a dock's copy. None: nothing is on its way.
pub fn copy_wanted(me: &Identity, dock: &str) -> Result<Option<Wanted>, DockError> {
    let Some(row) = incoming(me, dock)?.filter(|r| r.state == "taking") else { return Ok(None) };
    let m = row.manifest.ok_or(DAMAGED)?;
    // Parts that are no longer on this disk are asked for again.
    let here = fs::metadata(file_of(me, &m.id, "in")?).map(|f| f.len()).unwrap_or(0);
    let got = row.got.min(here / SEALED_PART as u64);
    if got < row.got && !(row.got == m.parts && here == m.bytes + 16 * m.parts) {
        me.provider.db().execute("UPDATE dock_copies_in SET got = ?2 WHERE dock = ?1", params![dock, got as i64])?;
        return Ok(Some(Wanted { id: m.id, from: row.from, n: got, parts: m.parts }));
    }
    Ok(Some(Wanted { id: m.id, from: row.from, n: row.got, parts: m.parts }))
}

/// One sealed part, from whatever way it came. The last one lands the whole history in one step. After a crash just
/// before that, `copy_wanted` names a part past the end: call this with anything to land it.
pub fn take_part(me: &Identity, trust: &Trust, dock: &str, n: u64, part: &[u8]) -> Result<Progress, DockError> {
    let wanted = copy_wanted(me, dock)?.ok_or(DockError::Refused("no copy is on its way"))?;
    let row = incoming(me, dock)?.ok_or(DAMAGED)?;
    let m = row.manifest.ok_or(DAMAGED)?;
    let mut got = wanted.n;
    if got < m.parts {
        let key = key32(&m.key).ok_or(DAMAGED)?;
        if n != got || part.len() != sealed_len(&m, n) || me.provider.crypto().aead_decrypt(AeadType::ChaCha20Poly1305, &key, part, &nonce(n), &bound(&m.id, n, m.parts)).is_err() {
            return Ok(Progress::Want(got));
        }
        fs::create_dir_all(folder(me)?).map_err(io)?;
        let mut file = OpenOptions::new().write(true).create(true).truncate(false).open(file_of(me, &m.id, "in")?).map_err(io)?;
        file.seek(SeekFrom::Start(n * SEALED_PART as u64)).map_err(io)?;
        file.write_all(part).map_err(io)?;
        file.sync_data().map_err(io)?;
        got += 1;
        me.provider.db().execute("UPDATE dock_copies_in SET got = ?2 WHERE dock = ?1", params![dock, got as i64])?;
        if got < m.parts {
            return Ok(Progress::Want(got));
        }
    }
    let landed = me.provider.atomic(|| {
        land(me, trust, dock, &row.from, &m)?;
        me.provider.db().execute("UPDATE dock_copies_in SET state = 'landed', manifest = NULL, landed = ?2 WHERE dock = ?1", params![dock, now_ms()])?;
        Ok(())
    });
    let progress = match landed {
        Ok(()) => Progress::Landed,
        Err(e) if e == DAMAGED => {
            me.provider.db().execute("UPDATE dock_copies_in SET state = 'closed', manifest = NULL WHERE dock = ?1", [dock])?;
            Progress::Spoiled
        }
        Err(e) => return Err(e),
    };
    sweep(me)?;
    Ok(progress)
}

fn land(me: &Identity, trust: &Trust, dock: &str, from: &str, m: &Manifest) -> Result<(), DockError> {
    let people = people_of(trust, &DockGroup::load(me, dock)?.ok_or(DockError::Refused("not in this dock"))?.members());
    let key = key32(&m.key).ok_or(DAMAGED)?;
    let mut file = File::open(file_of(me, &m.id, "in")?).map_err(io)?;
    let (mut hash, mut bytes, mut rest) = (Sha256::new(), 0u64, Vec::new());
    for n in 0..m.parts {
        let mut part = vec![0; sealed_len(m, n)];
        file.read_exact(&mut part).map_err(io)?;
        let plain = me.provider.crypto().aead_decrypt(AeadType::ChaCha20Poly1305, &key, &part, &nonce(n), &bound(&m.id, n, m.parts)).map_err(|_| DAMAGED)?;
        hash.update(&plain);
        bytes += plain.len() as u64;
        rest.extend(plain);
        let mut start = 0;
        while let Some(end) = rest[start..].iter().position(|b| *b == b'\n').map(|i| start + i) {
            let line: Line = serde_json::from_slice(&rest[start..end]).map_err(|_| DAMAGED)?;
            check_line(me, trust, &people, m.cut, &line)?;
            take_line(me, dock, from, line)?;
            start = end + 1;
        }
        rest.drain(..start);
        if rest.len() > LINE_MAX {
            return Err(DAMAGED);
        }
    }
    if !rest.is_empty() || bytes != m.bytes || B64URL.encode(hash.finalize()) != m.sha256 {
        return Err(DAMAGED);
    }
    Ok(())
}

/// For the one line where a copy ends: the device of mine a dock's history was copied from, and when.
pub fn copied(me: &Identity, dock: &str) -> Result<Option<(DeviceId, i64)>, DockError> {
    Ok(me.provider.db().query_row("SELECT device, landed FROM dock_copies_in WHERE dock = ?1 AND landed IS NOT NULL", [dock], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
}

impl DockGroup {
    fn seal_wire(&mut self, me: &Identity, wire: Wire) -> Result<Vec<u8>, DockError> {
        if !is_own(&self.dock) || self.pending.is_some() {
            return Err(DockError::Refused("copies are told in my own group, with no change of mine waiting"));
        }
        if !self.members().iter().any(|id| id == wire.to()) {
            return Err(DockError::Refused("not one of my own devices"));
        }
        self.may_send(me)?;
        me.provider.bump_turn()?;
        self.sent += 1;
        let payload = seal_with(&Payload { n: self.sent, b: self.before, id: String::new(), t: String::new(), r: vec![], s: None, c: Some(wire), p: String::new() })?;
        let message = self.group.create_message(&me.provider, &me.signer, &payload).map_err(mls)?;
        self.save(me)?;
        frame(&message.to_bytes().map_err(mls)?)
    }

    /// Tells the new device of a sealed copy. Told twice, it is one copy.
    pub fn send_copy(&mut self, me: &Identity, id: &str) -> Result<Vec<u8>, DockError> {
        me.provider.atomic(|| {
            let manifest = sealed_copy(me, id)?;
            self.seal_wire(me, Wire::Copy(manifest))
        })
    }

    /// The history of a dock landed here: the device that copied it drops its key and file. Until it hears of it, it
    /// keeps them for 7 days at most, so this may be told again.
    pub fn send_copy_taken(&mut self, me: &Identity, dock: &str) -> Result<Vec<u8>, DockError> {
        me.provider.atomic(|| {
            let row = me.provider.db().query_row("SELECT device, id FROM dock_copies_in WHERE dock = ?1 AND state = 'landed'", [dock], |r| Ok((r.get(0)?, r.get(1)?)));
            let (to, id) = row.optional()?.ok_or(DockError::Refused("no copy landed"))?;
            self.seal_wire(me, Wire::Taken { to, dock: dock.into(), id })
        })
    }

    /// The person pressed "copy again" on this device: the one way a second copy of a dock is taken.
    pub fn ask_copy_again(&mut self, me: &Identity, dock: &str) -> Result<Vec<u8>, DockError> {
        let body = me.provider.atomic(|| {
            let row = incoming(me, dock)?.ok_or(DockError::Refused("no device of mine added this one to the dock"))?;
            me.provider.db().execute("UPDATE dock_copies_in SET state = 'open', id = NULL, manifest = NULL, got = 0, made = ?2 WHERE dock = ?1", params![dock, now_ms()])?;
            self.seal_wire(me, Wire::Again { to: row.from, dock: dock.into() })
        })?;
        sweep(me)?;
        Ok(body)
    }

    /// The next message a new device of mine cannot open and its copy did not have. It stays next until `late_sent`.
    pub fn next_late(&mut self, me: &Identity) -> Result<Option<Late>, DockError> {
        me.provider.atomic(|| {
            let row = me.provider.db().query_row("SELECT m.id, m.sender, m.person, m.n, m.text, m.at, m.repair, m.epoch, l.dock, l.device FROM dock_late l JOIN dock_messages m ON m.dock = l.dock AND m.id = l.id ORDER BY l.rowid LIMIT 1", [], |r| Ok((line_of(r)?, r.get::<_, String>(8)?, r.get::<_, String>(9)?)));
            let Some((message, dock, device)) = row.optional()? else { return Ok(None) };
            let id = message.id.clone();
            let body = self.seal_wire(me, Wire::Late { to: device.clone(), dock: dock.clone(), message })?;
            Ok(Some(Late { dock, device, id, body }))
        })
    }
}

/// The hub has it: the next one is next.
pub fn late_sent(me: &Identity, late: &Late) -> Result<(), DockError> {
    me.provider.db().execute("DELETE FROM dock_late WHERE dock = ?1 AND device = ?2 AND id = ?3", params![late.dock, late.device, late.id])?;
    Ok(())
}

#[cfg(test)]
#[path = "copy_tests.rs"]
mod tests;
