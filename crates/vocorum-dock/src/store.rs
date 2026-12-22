//! The device store (`dock-protocol.md` 6d): one SQLCipher file per device, opened with a random raw 256-bit key
//! that the caller holds (6e). It keeps openmls's own state (through `openmls_sqlite_storage`) and ours: this
//! device's key, what it trusts, each dock's counters and pending change, the messages and the outbox.
//! Nothing docked is written anywhere else.

use std::path::Path;
use std::rc::Rc;

use openmls_rust_crypto::RustCrypto;
use openmls_sqlite_storage::{Codec, SqliteStorageProvider};
use openmls_traits::OpenMlsProvider;
use rusqlite::{params, Connection, OptionalExtension};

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
  dock TEXT NOT NULL, id TEXT NOT NULL, sender TEXT NOT NULL, n INTEGER NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (dock, id));
CREATE TABLE IF NOT EXISTS dock_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, dock TEXT NOT NULL, id TEXT NOT NULL, repair INTEGER NOT NULL,
  epoch INTEGER NOT NULL, body BLOB NOT NULL, UNIQUE (dock, id));
";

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
        db.execute_batch(&format!("PRAGMA key = \"x'{}'\";", hex(key)))?;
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
        Ok(Self { crypto: RustCrypto::default(), storage: SqliteStorageProvider::new(db.clone()), db })
    }

    #[cfg(test)]
    pub(crate) fn db(&self) -> &Connection {
        &self.db
    }

    /// Runs `f` as one transaction: openmls's writes and ours land together or not at all. After an error the
    /// caller loads the group again from the store, because the copy in memory may be ahead of it.
    pub(crate) fn atomic<T, E: From<rusqlite::Error>>(&self, f: impl FnOnce() -> Result<T, E>) -> Result<T, E> {
        self.db.execute_batch("BEGIN IMMEDIATE")?;
        match f() {
            Ok(v) => {
                self.db.execute_batch("COMMIT")?;
                Ok(v)
            }
            Err(e) => {
                self.db.execute_batch("ROLLBACK").ok();
                Err(e)
            }
        }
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
        self.db.execute("DELETE FROM dock_outbox WHERE dock = ?1", [dock])?;
        Ok(())
    }

    pub(crate) fn forget_history(&self, dock: &str) -> Result<(), StoreError> {
        self.db.execute("DELETE FROM dock_messages WHERE dock = ?1", [dock])?;
        Ok(())
    }

    pub(crate) fn has_message(&self, dock: &str, id: &str) -> Result<bool, StoreError> {
        Ok(self.db.query_row("SELECT 1 FROM dock_messages WHERE dock = ?1 AND id = ?2", [dock, id], |_| Ok(())).optional()?.is_some())
    }

    pub(crate) fn save_message(&self, dock: &str, id: &str, sender: &str, n: u64, text: &str, at: i64) -> Result<(), StoreError> {
        self.db.execute("INSERT INTO dock_messages (dock, id, sender, n, text, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (dock, id) DO NOTHING", params![dock, id, sender, n as i64, text, at])?;
        Ok(())
    }

    /// The messages of a dock, oldest first.
    pub fn messages(&self, dock: &str) -> Result<Vec<StoredMessage>, StoreError> {
        let mut stmt = self.db.prepare("SELECT id, sender, n, text, at FROM dock_messages WHERE dock = ?1 ORDER BY at, rowid")?;
        let rows = stmt.query_map([dock], |r| Ok(StoredMessage { id: r.get(0)?, sender: r.get(1)?, n: r.get::<_, i64>(2)? as u64, text: r.get(3)?, at: r.get(4)? }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub(crate) fn queue(&self, dock: &str, id: &str, repair: u64, epoch: u64, body: &[u8]) -> Result<(), StoreError> {
        self.db.execute("INSERT INTO dock_outbox (dock, id, repair, epoch, body) VALUES (?1, ?2, ?3, ?4, ?5)", params![dock, id, repair as i64, epoch as i64, body])?;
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredMessage {
    pub id: String,
    pub sender: String,
    pub n: u64,
    pub text: String,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Queued {
    pub id: String,
    pub repair: u64,
    pub epoch: u64,
    pub body: Vec<u8>,
}
