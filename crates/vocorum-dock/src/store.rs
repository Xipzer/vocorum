//! The device store (`dock-protocol.md` 6d): one SQLCipher file per device, opened with a random raw 256-bit key
//! that the caller holds (6e). It keeps openmls's own state (through `openmls_sqlite_storage`) and ours: this
//! device's key, what it trusts, each dock's counters and pending change, the messages and the outbox.
//! Nothing docked is written anywhere else.

use std::fmt::Write;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use openmls_rust_crypto::RustCrypto;
use openmls_sqlite_storage::{Codec, SqliteStorageProvider};
use openmls_traits::OpenMlsProvider;
use rusqlite::{params, Connection, OptionalExtension};
use zeroize::Zeroizing;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("the store is not encrypted (no SQLCipher)")]
    NotEncrypted,
    #[error("wrong key, or not a store")]
    WrongKey,
    #[error("store: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("store layout: {0}")]
    Migration(String),
    #[error("store data: {0}")]
    Data(#[from] serde_json::Error),
}

#[derive(Default)]
pub struct JsonCodec;

impl Codec for JsonCodec {
    type Error = serde_json::Error;

    fn to_vec<T: serde::Serialize>(value: &T) -> Result<Vec<u8>, Self::Error> {
        serde_json::to_vec(value)
    }

    fn from_slice<T: serde::de::DeserializeOwned>(slice: &[u8]) -> Result<T, Self::Error> {
        serde_json::from_slice(slice)
    }
}

/// openmls's provider on the encrypted store.
pub struct DockProvider {
    crypto: RustCrypto,
    storage: SqliteStorageProvider<JsonCodec, Rc<Connection>>,
    db: Rc<Connection>,
    copies: Option<PathBuf>,
}

impl OpenMlsProvider for DockProvider {
    type CryptoProvider = RustCrypto;
    type RandProvider = RustCrypto;
    type StorageProvider = SqliteStorageProvider<JsonCodec, Rc<Connection>>;

    fn storage(&self) -> &Self::StorageProvider {
        &self.storage
    }

    fn crypto(&self) -> &Self::CryptoProvider {
        &self.crypto
    }

    fn rand(&self) -> &Self::RandProvider {
        &self.crypto
    }
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS dock_meta (key TEXT PRIMARY KEY, value BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS dock_groups (dock TEXT PRIMARY KEY, state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dock_messages (
  dock TEXT NOT NULL, id TEXT NOT NULL, sender TEXT NOT NULL, person TEXT NOT NULL, n INTEGER NOT NULL, text TEXT NOT NULL,
  at INTEGER NOT NULL, repair INTEGER NOT NULL, epoch INTEGER NOT NULL, copied_from TEXT, PRIMARY KEY (dock, id));
-- An edit or a deletion (text NULL) of a message that may not be here yet. A deletion stays: nothing brings it back.
CREATE TABLE IF NOT EXISTS dock_changes (dock TEXT NOT NULL, id TEXT NOT NULL, person TEXT, text TEXT, PRIMARY KEY (dock, id));
-- The history copy (3.5). `manifest` holds the key: while it is there, so is the file.
CREATE TABLE IF NOT EXISTS dock_copies_out (
  dock TEXT NOT NULL, device TEXT NOT NULL, repair INTEGER NOT NULL, epoch INTEGER NOT NULL, state TEXT NOT NULL,
  id TEXT, manifest TEXT, made INTEGER, PRIMARY KEY (dock, device));
CREATE TABLE IF NOT EXISTS dock_copies_in (
  dock TEXT PRIMARY KEY, device TEXT NOT NULL, repair INTEGER NOT NULL, epoch INTEGER NOT NULL, state TEXT NOT NULL,
  id TEXT, manifest TEXT, got INTEGER NOT NULL DEFAULT 0, made INTEGER, landed INTEGER);
CREATE TABLE IF NOT EXISTS dock_late (dock TEXT NOT NULL, device TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (dock, device, id));
CREATE TABLE IF NOT EXISTS dock_early (seq INTEGER PRIMARY KEY AUTOINCREMENT, dock TEXT NOT NULL, device TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dock_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, dock TEXT NOT NULL, id TEXT NOT NULL, repair INTEGER NOT NULL,
  epoch INTEGER NOT NULL, body BLOB NOT NULL, UNIQUE (dock, id));
";

#[cfg(test)]
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

impl DockProvider {
    /// Opens (or makes) the store at `path`, or in memory for tests. The key is used raw, never derived from a
    /// password. Refuses to work on a build without SQLCipher.
    pub fn open(path: Option<&Path>, key: &[u8; 32]) -> Result<Self, StoreError> {
        let mut db = match path {
            Some(p) => Connection::open(p)?,
            None => Connection::open_in_memory()?,
        };
        // The key as text is wiped here; SQLCipher wipes its own copy when the store closes.
        let mut said = Zeroizing::new(String::with_capacity(96));
        said.push_str("PRAGMA key = \"x'");
        for b in key {
            write!(said, "{b:02x}").expect("a string takes it");
        }
        said.push_str("'\";");
        db.execute_batch(&said)?;
        let version: Option<String> = db.query_row("PRAGMA cipher_version", [], |r| r.get(0)).optional()?;
        if version.unwrap_or_default().is_empty() {
            return Err(StoreError::NotEncrypted);
        }
        if db.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0)).is_err() {
            return Err(StoreError::WrongKey);
        }
        db.execute_batch("PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON;")?;
        if path.is_some() {
            db.execute_batch("PRAGMA journal_mode = WAL;")?;
        }
        SqliteStorageProvider::<JsonCodec, &mut Connection>::new(&mut db).run_migrations().map_err(|e| StoreError::Migration(e.to_string()))?;
        db.execute_batch(SCHEMA)?;
        let db = Rc::new(db);
        let copies = path.map(|p| p.with_extension("copies"));
        #[cfg(test)]
        let copies = copies.or_else(|| Some(std::env::temp_dir().join(format!("vocorum-dock-copies-{}", hex(&key[..8])))));
        Ok(Self { crypto: RustCrypto::default(), storage: SqliteStorageProvider::new(db.clone()), db, copies })
    }

    /// Where sealed copies lie, beside the store. Every file there is sealed with a key that is only in the store.
    pub(crate) fn copies(&self) -> Option<&Path> {
        self.copies.as_deref()
    }

    pub(crate) fn db(&self) -> &Connection {
        &self.db
    }

    /// Runs `f` as one transaction: openmls's writes and ours land together or not at all. After an error the
    /// caller loads the group again from the store, because the copy in memory may be ahead of it.
    /// Inside `begin` it is a part of that one, and only what `f` wrote goes after an error.
    pub(crate) fn atomic<T, E: From<rusqlite::Error>>(&self, f: impl FnOnce() -> Result<T, E>) -> Result<T, E> {
        let (begin, keep, undo) = if self.db.is_autocommit() { ("BEGIN IMMEDIATE", "COMMIT", "ROLLBACK") } else { ("SAVEPOINT part", "RELEASE part", "ROLLBACK TO part; RELEASE part") };
        self.db.execute_batch(begin)?;
        match f() {
            Ok(v) => {
                self.db.execute_batch(keep)?;
                Ok(v)
            }
            Err(e) => {
                self.db.execute_batch(undo).ok();
                Err(e)
            }
        }
    }

    /// The app's own notes and what the crate does until `end` land together or not at all: one piece of mail with all
    /// that follows from it.
    pub fn begin(&self) -> Result<(), StoreError> {
        Ok(self.db.execute_batch("BEGIN IMMEDIATE")?)
    }

    /// `keep` false: nothing since `begin` happened. The caller then loads what it holds in memory again.
    pub fn end(&self, keep: bool) -> Result<(), StoreError> {
        let done = self.db.execute_batch(if keep { "COMMIT" } else { "ROLLBACK" });
        if done.is_err() && !self.db.is_autocommit() {
            self.db.execute_batch("ROLLBACK").ok();
        }
        Ok(done?)
    }

    /// `turn`: one number for the whole store, raised in the same transaction as everything the device then tells
    /// its own hub (send, submit, ack) and sent with that request, to its own hub only. The hub answers with the
    /// highest it has seen; above this store's own means the store came back from a copy (6.5, Reviewer 22 Dec).
    pub fn turn(&self) -> Result<u64, StoreError> {
        Ok(self.meta("turn")?.map(|b| u64::from_be_bytes(b.try_into().unwrap_or([0; 8]))).unwrap_or(0))
    }

    pub(crate) fn bump_turn(&self) -> Result<u64, StoreError> {
        let next = self.turn()? + 1;
        self.set_meta("turn", &next.to_be_bytes())?;
        Ok(next)
    }

    /// Before an ack to the hub: raised and saved on its own, then sent with the ack.
    pub fn turn_for_ack(&self) -> Result<u64, StoreError> {
        self.atomic(|| self.bump_turn())
    }

    /// The hub's `seen` from a mail answer. True: this store is a restored copy; the device stops and joins again as
    /// a new device with a new key, in a new store. Only the device judges, never the hub. The first answer a store
    /// ever gets is no judgement: nothing was sent from it yet, and the hub may still name the number of the store
    /// this device gave up. It goes on from there.
    pub fn restored(&self, seen: u64) -> Result<bool, StoreError> {
        self.atomic(|| {
            let turn = self.turn()?;
            if self.meta("met_hub")?.is_none() {
                self.set_meta("met_hub", &[1])?;
                self.set_meta("turn", &turn.max(seen).to_be_bytes())?;
                return Ok(false);
            }
            Ok(seen > turn)
        })
    }

    pub(crate) fn meta(&self, key: &str) -> Result<Option<Vec<u8>>, StoreError> {
        Ok(self.db.query_row("SELECT value FROM dock_meta WHERE key = ?1", [key], |r| r.get(0)).optional()?)
    }

    pub(crate) fn meta_keys(&self) -> Result<Vec<String>, StoreError> {
        let mut stmt = self.db.prepare("SELECT key FROM dock_meta ORDER BY key")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub(crate) fn delete_meta(&self, key: &str) -> Result<(), StoreError> {
        self.db.execute("DELETE FROM dock_meta WHERE key = ?1", [key])?;
        Ok(())
    }

    pub(crate) fn set_meta(&self, key: &str, value: &[u8]) -> Result<(), StoreError> {
        self.db.execute("INSERT INTO dock_meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params![key, value])?;
        Ok(())
    }

    pub(crate) fn group_state(&self, dock: &str) -> Result<Option<String>, StoreError> {
        Ok(self.db.query_row("SELECT state FROM dock_groups WHERE dock = ?1", [dock], |r| r.get(0)).optional()?)
    }

    pub(crate) fn set_group_state(&self, dock: &str, state: &str) -> Result<(), StoreError> {
        self.db.execute("INSERT INTO dock_groups (dock, state) VALUES (?1, ?2) ON CONFLICT (dock) DO UPDATE SET state = excluded.state", params![dock, state])?;
        Ok(())
    }

    pub(crate) fn delete_group_state(&self, key: &str) -> Result<(), StoreError> {
        self.db.execute("DELETE FROM dock_groups WHERE dock = ?1", [key])?;
        Ok(())
    }

    /// Every group key in the store (docks, and a repair waiting as `<dock>#repair`).
    pub(crate) fn group_keys(&self) -> Result<Vec<String>, StoreError> {
        let mut stmt = self.db.prepare("SELECT dock FROM dock_groups")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// An undocked dock's groups and outbox go. Its messages stay until their person deletes them (`forget_history`).
    pub(crate) fn forget_dock(&self, dock: &str) -> Result<(), StoreError> {
        for key in [dock.to_string(), format!("{dock}#repair")] {
            self.db.execute("DELETE FROM dock_groups WHERE dock = ?1", [&key])?;
        }
        for table in ["dock_outbox", "dock_copies_out", "dock_copies_in", "dock_late", "dock_early"] {
            self.db.execute(&format!("DELETE FROM {table} WHERE dock = ?1"), [dock])?;
        }
        Ok(())
    }

    /// The messages go, and every copy of them: one that is on its way does not land. What was deleted stays known.
    pub(crate) fn forget_history(&self, dock: &str) -> Result<(), StoreError> {
        for table in ["dock_messages", "dock_late", "dock_early"] {
            self.db.execute(&format!("DELETE FROM {table} WHERE dock = ?1"), [dock])?;
        }
        self.db.execute("DELETE FROM dock_changes WHERE dock = ?1 AND text IS NOT NULL", [dock])?;
        for table in ["dock_copies_out", "dock_copies_in"] {
            self.db.execute(&format!("UPDATE {table} SET state = 'closed', manifest = NULL WHERE dock = ?1"), [dock])?;
        }
        Ok(())
    }

    /// Whether this id was here: also when it was deleted since.
    pub(crate) fn has_message(&self, dock: &str, id: &str) -> Result<bool, StoreError> {
        Ok(self.db.query_row("SELECT 1 FROM dock_messages WHERE dock = ?1 AND id = ?2 UNION SELECT 1 FROM dock_changes WHERE dock = ?1 AND id = ?2 AND text IS NULL", [dock, id], |_| Ok(())).optional()?.is_some())
    }

    pub(crate) fn save_message(&self, dock: &str, m: &StoredMessage) -> Result<(), StoreError> {
        // An edit that came before its message counts only from the message's own person.
        let edited: Option<String> = self.db.query_row("SELECT text FROM dock_changes WHERE dock = ?1 AND id = ?2 AND person = ?3", [dock, &m.id, &m.person], |r| r.get(0)).optional()?.flatten();
        self.db.execute(
            "INSERT INTO dock_messages (dock, id, sender, person, n, text, at, repair, epoch, copied_from) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) ON CONFLICT (dock, id) DO NOTHING",
            params![dock, m.id, m.sender, m.person, m.n as i64, edited.as_ref().unwrap_or(&m.text), m.at, m.repair as i64, m.epoch as i64, m.copied_from],
        )?;
        self.db.execute("DELETE FROM dock_changes WHERE dock = ?1 AND id = ?2 AND text IS NOT NULL", [dock, &m.id])?;
        Ok(())
    }

    /// An edit by a message's own person, kept until the message comes when it is not here yet. False: not theirs.
    pub fn edit_message(&self, dock: &str, id: &str, person: &str, text: &str) -> Result<bool, StoreError> {
        let author: Option<String> = self.db.query_row("SELECT person FROM dock_messages WHERE dock = ?1 AND id = ?2", [dock, id], |r| r.get(0)).optional()?;
        match author {
            Some(p) if p != person => Ok(false),
            Some(_) => Ok(self.db.execute("UPDATE dock_messages SET text = ?3 WHERE dock = ?1 AND id = ?2", [dock, id, text])? > 0),
            None => Ok(self.db.execute("INSERT INTO dock_changes (dock, id, person, text) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (dock, id) DO UPDATE SET person = excluded.person, text = excluded.text WHERE dock_changes.text IS NOT NULL", [dock, id, person, text])? > 0),
        }
    }

    /// This person deletes a message on this device: it is gone, and neither a copy nor a late one brings it back.
    pub fn delete_message(&self, dock: &str, id: &str) -> Result<(), StoreError> {
        self.db.execute("INSERT INTO dock_changes (dock, id) VALUES (?1, ?2) ON CONFLICT (dock, id) DO UPDATE SET person = NULL, text = NULL", [dock, id])?;
        self.db.execute("DELETE FROM dock_messages WHERE dock = ?1 AND id = ?2", [dock, id])?;
        self.db.execute("DELETE FROM dock_late WHERE dock = ?1 AND id = ?2", [dock, id])?;
        Ok(())
    }

    /// The messages of a dock, oldest first.
    pub fn messages(&self, dock: &str) -> Result<Vec<StoredMessage>, StoreError> {
        let mut stmt = self.db.prepare("SELECT id, sender, person, n, text, at, repair, epoch, copied_from FROM dock_messages WHERE dock = ?1 ORDER BY at, rowid")?;
        let rows = stmt.query_map([dock], stored)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// The newest `limit` messages before the message `before`, or the newest of all; oldest first.
    pub fn messages_before(&self, dock: &str, before: Option<&str>, limit: u32) -> Result<Vec<StoredMessage>, StoreError> {
        let mut stmt = self.db.prepare("SELECT id, sender, person, n, text, at, repair, epoch, copied_from FROM dock_messages WHERE dock = ?1 AND (?2 IS NULL OR (at, rowid) < (SELECT at, rowid FROM dock_messages WHERE dock = ?1 AND id = ?2)) ORDER BY at DESC, rowid DESC LIMIT ?3")?;
        let rows = stmt.query_map(params![dock, before, limit], stored)?;
        let mut out = rows.collect::<Result<Vec<_>, _>>()?;
        out.reverse();
        Ok(out)
    }

    pub fn message_at(&self, dock: &str, id: &str) -> Result<Option<i64>, StoreError> {
        Ok(self.db.query_row("SELECT at FROM dock_messages WHERE dock = ?1 AND id = ?2", [dock, id], |r| r.get(0)).optional()?)
    }

    /// Where the messages of a dock end now, in the order they came: for `unread`.
    pub fn newest(&self, dock: &str) -> Result<i64, StoreError> {
        Ok(self.db.query_row("SELECT coalesce(max(rowid), 0) FROM dock_messages WHERE dock = ?1", [dock], |r| r.get(0))?)
    }

    /// Messages of other people that came after `read`. What was copied from another device of mine is not new.
    pub fn unread(&self, dock: &str, mine: &str, read: i64) -> Result<u64, StoreError> {
        Ok(self.db.query_row("SELECT count(*) FROM dock_messages WHERE dock = ?1 AND person != ?2 AND copied_from IS NULL AND rowid > ?3", params![dock, mine, read], |r| r.get::<_, i64>(0))? as u64)
    }

    /// The message this device sent under a number, if it is still here: its id and its text.
    pub(crate) fn own_message(&self, dock: &str, sender: &str, repair: u64, n: u64) -> Result<Option<(String, String)>, StoreError> {
        Ok(self.db.query_row("SELECT id, text FROM dock_messages WHERE dock = ?1 AND sender = ?2 AND repair = ?3 AND n = ?4", params![dock, sender, repair as i64, n as i64], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
    }

    pub(crate) fn queue(&self, dock: &str, id: &str, repair: u64, epoch: u64, body: &[u8]) -> Result<(), StoreError> {
        self.db.execute("INSERT INTO dock_outbox (dock, id, repair, epoch, body) VALUES (?1, ?2, ?3, ?4, ?5)", params![dock, id, repair as i64, epoch as i64, body])?;
        Ok(())
    }

    /// The text of a message of this device that is still in the outbox.
    pub(crate) fn waiting_text(&self, dock: &str, id: &str, sender: &str) -> Result<Option<String>, StoreError> {
        Ok(self.db.query_row("SELECT m.text FROM dock_messages m JOIN dock_outbox o ON o.dock = m.dock AND o.id = m.id WHERE m.dock = ?1 AND m.id = ?2 AND m.sender = ?3", [dock, id, sender], |r| r.get(0)).optional()?)
    }

    pub(crate) fn requeue(&self, dock: &str, id: &str, n: u64, repair: u64, epoch: u64, body: &[u8]) -> Result<(), StoreError> {
        self.db.execute("UPDATE dock_outbox SET repair = ?3, epoch = ?4, body = ?5 WHERE dock = ?1 AND id = ?2", params![dock, id, repair as i64, epoch as i64, body])?;
        self.db.execute("UPDATE dock_messages SET n = ?3, repair = ?4, epoch = ?5 WHERE dock = ?1 AND id = ?2", params![dock, id, n as i64, repair as i64, epoch as i64])?;
        Ok(())
    }

    /// What waits for a receipt, in the order it was written (rule 6: openmls reads only a few out of order).
    pub fn outbox(&self, dock: &str) -> Result<Vec<Queued>, StoreError> {
        let mut stmt = self.db.prepare("SELECT id, repair, epoch, body FROM dock_outbox WHERE dock = ?1 ORDER BY seq")?;
        let rows = stmt.query_map([dock], |r| Ok(Queued { id: r.get(0)?, repair: r.get::<_, i64>(1)? as u64, epoch: r.get::<_, i64>(2)? as u64, body: r.get(3)? }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// A device of the other person sent a receipt: those messages leave the outbox.
    pub fn delivered(&self, dock: &str, ids: &[String]) -> Result<(), StoreError> {
        for id in ids {
            self.db.execute("DELETE FROM dock_outbox WHERE dock = ?1 AND id = ?2", params![dock, id])?;
        }
        Ok(())
    }
}

fn stored(r: &rusqlite::Row<'_>) -> rusqlite::Result<StoredMessage> {
    Ok(StoredMessage { id: r.get(0)?, sender: r.get(1)?, person: r.get(2)?, n: r.get::<_, i64>(3)? as u64, text: r.get(4)?, at: r.get(5)?, repair: r.get::<_, i64>(6)? as u64, epoch: r.get::<_, i64>(7)? as u64, copied_from: r.get(8)? })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredMessage {
    pub id: String,
    pub sender: String,
    pub person: String,
    pub n: u64,
    pub text: String,
    pub at: i64,
    /// The dock's repair and epoch it was sealed in: a new device of mine cannot open what is from before it came.
    pub repair: u64,
    pub epoch: u64,
    /// The device of mine that copied it here: its word, never shown as the sender's signed one.
    pub copied_from: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Queued {
    pub id: String,
    pub repair: u64,
    pub epoch: u64,
    pub body: Vec<u8>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::group::Identity;

    /// Every system reads and writes the store another one made. `VOCORUM_DOCK_STORES` is a folder carried from
    /// computer to computer: each run opens every store in it, adds a note, and leaves one of its own.
    #[test]
    fn a_store_of_another_system_opens_here() {
        let kept = std::env::var_os("VOCORUM_DOCK_STORES").map(std::path::PathBuf::from);
        let dir = kept.clone().unwrap_or_else(|| std::env::temp_dir().join(format!("vocorum-dock-stores-{}", std::process::id())));
        std::fs::create_dir_all(&dir).unwrap();
        let here = std::env::consts::OS;
        let open = |file: &Path| Identity::open(DockProvider::open(Some(file), &[7; 32]).unwrap()).unwrap();
        open(&dir.join(format!("{here}.store"))).set_note("made", Some(here.as_bytes())).unwrap();
        let mut seen = vec![];
        for entry in std::fs::read_dir(&dir).unwrap() {
            let file = entry.unwrap().path();
            if file.extension().is_some_and(|e| e == "store") {
                let me = open(&file);
                let made = String::from_utf8(me.note("made").unwrap().unwrap()).unwrap();
                assert_eq!(file.file_stem().unwrap(), made.as_str());
                for other in me.notes("been:").unwrap() {
                    assert_eq!(me.note(&format!("been:{other}")).unwrap().unwrap(), other.as_bytes());
                }
                me.set_note(&format!("been:{here}"), Some(here.as_bytes())).unwrap();
                seen.push(format!("{made} (written by {})", me.notes("been:").unwrap().join(", ")));
            }
        }
        println!("{here} opened: {}", seen.join("; "));
        if kept.is_none() {
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
}
