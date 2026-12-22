// The docked chats while they are open: one thread of its own holds the store, the keys in it and all that was
// read from it (none of them may change threads), and does one job after another. Shut: the thread drops them.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Instant;

use vocorum_dock::group::{Identity, Taken, Trust};
use vocorum_dock::store::{DockProvider, StoreError};
use zeroize::Zeroizing;

pub type Key = Zeroizing<[u8; 32]>;

/// What the thread holds.
pub struct Shelf {
  pub me: Identity,
  pub trust: Trust,
  /// Safety codes being compared, by dock.
  pub runs: HashMap<String, super::verify::Run>,
  /// The one with another device of mine, over the line of its own.
  pub own_run: Option<super::own::OwnRun>,
  /// What the hub last said of open invites and of my devices, for the page.
  pub invites: serde_json::Value,
  pub devices: serde_json::Value,
  /// Mail that could not be taken yet, and how often it was tried: (dock, number).
  pub tries: HashMap<(String, u64), u32>,
  /// Runs of my own devices this one has begun to answer: each once.
  pub over: std::collections::HashSet<String>,
  /// The last change the hub was told of, since the chats were opened.
  pub told: HashMap<String, Taken>,
  /// When a device was last asked for what did not come: (dock, device).
  pub asked: HashMap<(String, String), Instant>,
}

impl Shelf {
  fn open(file: &Path, key: &Key) -> Result<Self, OpenError> {
    let store = DockProvider::open(Some(file), key).map_err(|e| match e {
      StoreError::WrongKey => OpenError::WrongKey,
      e => OpenError::Failed(e.to_string()),
    })?;
    let failed = |e: vocorum_dock::group::DockError| OpenError::Failed(e.to_string());
    let me = Identity::open(store).map_err(failed)?;
    let trust = Trust::load(&me).map_err(failed)?;
    Ok(Self { me, trust, runs: HashMap::new(), own_run: None, tries: HashMap::new(), invites: Default::default(), devices: Default::default(), over: Default::default(), told: HashMap::new(), asked: HashMap::new() })
  }
}

#[derive(Debug, PartialEq)]
pub enum OpenError {
  WrongKey,
  /// The chats were shut while they were being opened.
  Shut,
  Failed(String),
}

type Job = Box<dyn FnOnce(&mut Shelf) + Send>;

struct Open {
  jobs: mpsc::Sender<Job>,
  stop: Arc<AtomicBool>,
  thread: JoinHandle<()>,
}

#[derive(Default)]
struct Now {
  open: Option<Open>,
  // Raised by every shut: an opening that began before one does not end open.
  shuts: u64,
}

pub struct Shelves {
  file: PathBuf,
  now: Mutex<Now>,
}

pub const SHUT: &str = "shut";

impl Shelves {
  pub fn new(dir: &Path) -> Self {
    Self { file: dir.join("docks.db"), now: Mutex::default() }
  }

  pub fn file(&self) -> &Path {
    &self.file
  }

  fn now(&self) -> std::sync::MutexGuard<'_, Now> {
    self.now.lock().unwrap_or_else(|e| e.into_inner())
  }

  pub fn is_open(&self) -> bool {
    self.now().open.is_some()
  }

  /// Taken before the person is asked, handed to `open`.
  pub fn ticket(&self) -> u64 {
    self.now().shuts
  }

  /// Opens the store, or makes it where there is none. Waits for the disk.
  pub fn open(&self, key: Key, ticket: u64) -> Result<(), OpenError> {
    let (jobs, work) = mpsc::channel::<Job>();
    let (tell, told) = mpsc::channel();
    let stop = Arc::new(AtomicBool::new(false));
    let (file, stopped) = (self.file.clone(), stop.clone());
    let thread = std::thread::Builder::new()
      .name("docks".into())
      .spawn(move || {
        let opened = Shelf::open(&file, &key);
        drop(key);
        let mut shelf = match opened {
          Ok(shelf) => shelf,
          Err(error) => return drop(tell.send(Err(error))),
        };
        let _ = tell.send(Ok(()));
        while let Ok(job) = work.recv() {
          if stopped.load(Ordering::SeqCst) {
            break;
          }
          job(&mut shelf);
        }
      })
      .map_err(|e| OpenError::Failed(e.to_string()))?;
    told.recv().map_err(|_| OpenError::Failed("the store's thread ended".into()))??;
    let mut now = self.now();
    if now.shuts != ticket {
      return Err(OpenError::Shut);
    }
    if now.open.is_none() {
      now.open = Some(Open { jobs, stop, thread });
    }
    Ok(())
  }

  /// Shuts at once: no job begins after this, and the thread lets go of the keys when the one it does now is done.
  /// What it gives back can be waited for.
  pub fn shut(&self) -> Option<JoinHandle<()>> {
    let mut now = self.now();
    now.shuts += 1;
    now.open.take().map(|open| {
      open.stop.store(true, Ordering::SeqCst);
      open.thread
    })
  }

  /// One job on the open chats, after those before it.
  pub async fn run<T: Send + 'static>(&self, job: impl FnOnce(&mut Shelf) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (tell, told) = tokio::sync::oneshot::channel();
    let job: Job = Box::new(move |shelf| drop(tell.send(job(shelf))));
    self.now().open.as_ref().ok_or(SHUT)?.jobs.send(job).map_err(|_| SHUT)?;
    // Shut while it waited in the line: the job was dropped.
    told.await.map_err(|_| SHUT)?
  }

  /// The store and all beside it, for good. Only while shut.
  pub fn remove(&self) -> Result<(), String> {
    if self.is_open() {
      return Err("busy: open".into());
    }
    let gone = |r: std::io::Result<()>| match r {
      Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
      _ => Ok(()),
    };
    // The store last: while it is there, the rest is still known to belong to it.
    gone(std::fs::remove_dir_all(self.file.with_extension("copies")))?;
    for end in ["-wal", "-shm", ""] {
      gone(std::fs::remove_file(format!("{}{end}", self.file.display())))?;
    }
    Ok(())
  }
}
