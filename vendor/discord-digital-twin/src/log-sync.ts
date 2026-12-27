// Commits reach the disk together, beside the work of the thread that serves everyone.
//
// With SQLite's own `synchronous = FULL` every commit waits for the disk, and node:sqlite runs on
// the one thread that answers every device and bot: each write stopped all of them for as long as
// the disk took (about 15 ms on a busy machine, several times for one message). Here a commit is
// written to SQLite's log and returns (`synchronous = NORMAL`: a crash of the program loses nothing
// and the file is never left torn), and the log is forced to the disk off that thread. One flush
// covers every commit made before it, so thirty messages at once cost one or two flushes.
//
// What a power cut may still take is what no flush has covered yet. So nobody is told of it first:
// an answer to a write, and the news of a message, wait for settled().
//
// A flush the disk refused is the end of that log for this process. Linux may drop what it could not
// write and let the next flush succeed, so a later success proves nothing of what came before: from
// there on every write is answered as not saved, and the log is not folded into its database either.
// The hub starts again (onRefused): SQLite then reads the log with its checksums, and start() writes
// all of it into the database before anything new is called saved. When the disk refuses that too,
// that start ends as well.

import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { openAside, readAside } from './aside.js'
import { writeRefused } from './may-write.js'

// The name of a file made just now is on the disk. Windows writes names through, and a file system that has no such thing for
// a folder keeps them by itself; a folder that may be used but not listed cannot be asked. SQLite asks no more of either, and
// no start would mend it: it is no refusal of the disk.
const NO_FLUSH = ['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'ENOTTY', 'EBADF', 'EPERM', 'EACCES']
const named = (error: NodeJS.ErrnoException) => { if (!NO_FLUSH.includes(error.code ?? '')) throw error }
const folder = (file: string) => (process.platform === 'win32' ? null : path.dirname(path.resolve(file)))
async function nameKept(file: string) {
  const at = folder(file), dir = at && await fs.promises.open(at, 'r').catch(named)
  if (dir) await dir.sync().catch(named).finally(() => dir.close())
}
function nameKeptNow(file: string) {
  const at = folder(file)
  let dir: number | null = null
  try {
    if (at) fs.fsyncSync(dir = fs.openSync(at, 'r'))
  } catch (error) {
    named(error as Error)
  } finally {
    if (dir !== null) fs.closeSync(dir)
  }
}
const datasync = (fd: number) => new Promise<void>((resolve, reject) => fs.fdatasync(fd, (error) => (error ? reject(error) : resolve())))
// A commit nobody waits for is on the disk this soon all the same.
const UNASKED_MS = 50
// SQLite moves what its log holds into the file after 1000 pages, inside a commit, and waits for the
// disk while it does. Here the second thread does it (aside.ts), after this many commits. A log that
// still grows past the pages below is cleaned by SQLite itself, as ever.
// The first commit after that begins the log again, and there SQLite does wait, on the one thread that answers
// everyone: some 15 ms, or a second and more while other programs keep the disk busy. So it is seldom, and put
// off while the last flush was slow, for as long as the log may still grow.
const CLEAN_AFTER = 300
const CLEAN_AT_LAST = 900
const QUICK_MS = 25
const CLEAN_ITSELF_PAGES = 24_000
// How soon a log another program was reading is asked for again.
const BUSY_AGAIN_MS = 2000

const logs = new Set<LogSync>()
const listeners = new Set<(error: Error) => void>()
// Databases whose log the disk refused: held, so that nothing closes them before the process ends.
const unproven: DatabaseSync[] = []
// Databases whose log another program reads right now: each is asked for again.
const busy = new WeakSet<DatabaseSync>()

// Told once, when a disk refuses a log for the first time.
export function onRefused(listener: (error: Error) => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

const flushes = new Set<(file: string, ms: number) => void>()

// Told of each flush of a log, and how long it took: that long everybody waited for what was written.
export function onFlushed(listener: (file: string, ms: number) => void) {
  flushes.add(listener)
  return () => void flushes.delete(listener)
}

// A listener that fails is not the disk refusing: what was written is kept, and the hub goes on saving.
function tell(file: string, ms: number) {
  for (const listener of flushes) {
    try { listener(file, ms) } catch (error) { console.warn('[disk] a flush could not be told of:', error) }
  }
}

// Resolves when every commit made before the call is on the disk; rejects when the disk refused.
export async function settled(): Promise<void> {
  await Promise.all([...logs].map((log) => log.settled()))
}

// What only reads makes nothing to keep. Anything else counts: a needless flush costs little.
const READS = /^\s*(?:SELECT|PRAGMA|EXPLAIN|BEGIN|ROLLBACK)\b/i

class Refused extends Error {}
const refusal = (file: string, cause: unknown) => new Refused(`The disk refused to keep ${path.basename(file)}: nothing is saved until the hub starts again`, { cause })

function refuse(db: DatabaseSync, refused: Refused) {
  unproven.push(db)
  // Nor does SQLite move this log into the database by itself.
  if (db.isOpen) db.exec('PRAGMA wal_autocheckpoint = 0')
  console.error('[sqlite]', refused)
  for (const tell of listeners) tell(refused)
}

// Another program that has the file is not waited for.
function atOnce<T>(db: DatabaseSync, does: () => T): T {
  const { timeout } = db.prepare('PRAGMA busy_timeout').get() as { timeout: number }
  db.exec('PRAGMA busy_timeout = 0')
  try {
    return does()
  } finally {
    db.exec(`PRAGMA busy_timeout = ${timeout}`)
  }
}

// False while another program reads the file, or a transaction is open here.
const beginLogAgain = (db: DatabaseSync): boolean =>
  !db.isTransaction && atOnce(db, () => !(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number }).busy)

// SQLite waits for the disk with the first commit of a log: of an earlier one something may stand behind the new head, and
// after a power cut that would count again. In an empty file nothing does. So its first commit is made here, without that
// wait, and changes nothing; what comes after it is flushed as ever.
function beginEmpty(db: DatabaseSync) {
  if (writeRefused()) return
  const { user_version: same } = db.prepare('PRAGMA user_version').get() as { user_version: number }
  db.exec('PRAGMA synchronous = OFF')
  try {
    atOnce(db, () => db.exec(`PRAGMA user_version = ${same}`))
  } catch {
    // Another program writes, or the disk is full: the first commit waits, as SQLite has it.
  } finally {
    db.exec('PRAGMA synchronous = NORMAL')
  }
}

// What an earlier run left in the log, written once more as it stands. A disk that refused it may have
// dropped bytes Linux still shows: a flush alone then proves nothing, and a power cut would take them
// and every commit after them.
function writeLeftAgain(db: DatabaseSync, file: string) {
  db.exec('BEGIN IMMEDIATE') // Nobody else adds to the log, or begins it again, meanwhile.
  try {
    const fd = fs.openSync(`${file}-wal`, 'r+')
    try {
      const left = fs.readFileSync(fd)
      for (let at = 0; at < left.length;) at += fs.writeSync(fd, left, at, left.length - at, at)
      fs.fdatasyncSync(fd)
    } catch (cause) {
      throw refusal(file, cause)
    } finally {
      fs.closeSync(fd)
    }
  } finally {
    db.exec('ROLLBACK')
  }
}

export class LogSync {
  private made = 0
  private kept = 0
  private round: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private cleaned = 0
  private cleaning = false
  private refused: Refused | null = null
  // Its name, on its way to the disk since the log was made: the first flush waits for that too.
  private name: Promise<void> | null

  private constructor(
    private readonly db: DatabaseSync,
    private readonly file: string,
    private readonly fd: number,
  ) {
    this.name = nameKept(file)
    this.name.catch(() => {}) // Told by the flush.
  }

  // For a database file in WAL mode. Null when it is not one, or when its log cannot be flushed from
  // here: SQLite then goes on waiting for the disk in every commit, as it does by itself.
  // A copy of the hub reads the file for a second or two at a time: the start does not wait for it,
  // and `later` is given the log as soon as nobody reads.
  static start(db: DatabaseSync, file: string, later: (log: LogSync) => void, first = true): LogSync | null {
    if (!file || file === ':memory:' || busy.has(db)) return null
    if ((db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined)?.journal_mode !== 'wal') return null
    let fd: number | null = null
    try {
      // What an earlier run left in the log, read and checked by SQLite just now, goes into the
      // database and onto the disk; the log begins again. Nothing at all after an ordinary stop.
      let begun = false
      const left = (fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0
      try {
        begun = beginLogAgain(db)
      } catch (error) {
        // The database does not take it: the log stays, and is made sure of as it stands.
        if (first) writeLeftAgain(db, file)
        throw error
      }
      if (!begun) {
        if (first) writeLeftAgain(db, file)
        busy.add(db)
        setTimeout(() => {
          busy.delete(db)
          const log = db.isOpen ? LogSync.start(db, file, later, false) : null
          if (log) later(log)
        }, BUSY_AGAIN_MS).unref()
        return null
      }
      // The first read makes the log. It stays the same file for as long as this connection is open.
      db.prepare('SELECT count(*) FROM sqlite_schema').get()
      fd = fs.openSync(`${file}-wal`, 'r+')
      // That it is cut off is on the disk before anything new stands in it. One that was empty has nothing to wait for.
      if (left) fs.fdatasyncSync(fd)
    } catch (error) {
      if (fd !== null) fs.closeSync(fd)
      // Whatever this run adds would stand behind bytes that may be gone: nothing begins on it.
      if (error instanceof Refused) {
        refuse(db, error)
        throw error
      }
      console.error(`[sqlite] ${path.basename(file)} waits for the disk in every write: its log cannot be flushed apart:`, error)
      return null
    }
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec(`PRAGMA wal_autocheckpoint = ${CLEAN_ITSELF_PAGES}`)
    beginEmpty(db)
    openAside(file)
    const log = new LogSync(db, file, fd)
    logs.add(log)
    return log
  }

  // After a statement ran: outside a transaction what it wrote is committed; inside one, COMMIT says so.
  ran(sql: string) {
    if (this.refused || this.db.isTransaction || READS.test(sql)) return
    this.made++
    this.timer ??= setTimeout(() => {
      this.timer = null
      this.settled().catch((error) => console.error('[sqlite] a write is not on the disk yet:', error))
    }, UNASKED_MS)
  }

  async settled(): Promise<void> {
    const upTo = this.made
    // A flush that was running when the commit was made may have missed it: the next one has it.
    while (this.kept < upTo && !this.refused) await (this.round ??= this.flush())
    if (this.refused) throw this.refused
  }

  private async flush() {
    const upTo = this.made, began = performance.now()
    try {
      await datasync(this.fd)
      await this.name
      this.name = null
      // close() may have covered more meanwhile: an older count would start one more flush, on a file that is closed.
      this.kept = Math.max(this.kept, upTo)
      const took = performance.now() - began
      this.clean(took < QUICK_MS)
      tell(path.basename(this.file), took)
    } catch (error) {
      this.refuse(error as Error)
    } finally {
      this.round = null
    }
  }

  private refuse(cause: Error) {
    refuse(this.db, (this.refused = refusal(this.file, cause)))
  }

  private clean(quick: boolean) {
    if (this.cleaning || this.kept - this.cleaned < (quick ? CLEAN_AFTER : CLEAN_AT_LAST)) return
    this.cleaning = true
    this.cleaned = this.kept
    readAside(this.file, 'PRAGMA wal_checkpoint(PASSIVE)')
      // Without the thread SQLite cleans up inside a commit again, at the pages it does so by itself.
      .catch(() => { if (this.db.isOpen && !this.refused) this.db.exec('PRAGMA wal_autocheckpoint = 1000') })
      .finally(() => { this.cleaning = false })
  }

  // Before the database closes. A flush still running keeps the file until it is done. False when the
  // disk refused: the last connection to close folds the log into the database, so it stays open.
  close(): boolean {
    logs.delete(this)
    if (this.timer) clearTimeout(this.timer)
    if (!this.refused && this.kept < this.made) {
      try {
        fs.fdatasyncSync(this.fd)
        if (this.name) nameKeptNow(this.file)
        this.kept = this.made
      } catch (error) {
        this.refuse(error as Error)
      }
    }
    if (this.round) void this.round.catch(() => {}).then(() => fs.closeSync(this.fd))
    else fs.closeSync(this.fd)
    return !this.refused
  }
}
