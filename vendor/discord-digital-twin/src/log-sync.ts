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

import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { openAside, readAside } from './aside.js'

const datasync = (fd: number) => new Promise<void>((resolve, reject) => fs.fdatasync(fd, (error) => (error ? reject(error) : resolve())))
// A commit nobody waits for is on the disk this soon all the same.
const UNASKED_MS = 50
// SQLite moves what its log holds into the file after 1000 pages, inside a commit, and waits for the
// disk while it does. Here the second thread does it (aside.ts), after this many commits. A log that
// still grows past the pages below is cleaned by SQLite itself, as ever.
const CLEAN_AFTER = 100
const CLEAN_ITSELF_PAGES = 8000

const logs = new Set<LogSync>()

// Resolves when every commit made before the call is on the disk; rejects when the disk refused.
export async function settled(): Promise<void> {
  await Promise.all([...logs].map((log) => log.settled()))
}

// What only reads makes nothing to keep. Anything else counts: a needless flush costs little.
const READS = /^\s*(?:SELECT|PRAGMA|EXPLAIN|BEGIN|ROLLBACK)\b/i

export class LogSync {
  private made = 0
  private kept = 0
  private round: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private cleaned = 0
  private cleaning = false

  private constructor(
    private readonly db: DatabaseSync,
    private readonly file: string,
    private readonly fd: number,
  ) {}

  // For a database file in WAL mode. Null when it is not one, or when its log cannot be flushed from
  // here: SQLite then goes on waiting for the disk in every commit, as it does by itself.
  static start(db: DatabaseSync, file: string): LogSync | null {
    if (!file || file === ':memory:') return null
    if ((db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined)?.journal_mode !== 'wal') return null
    let fd: number | null = null
    try {
      // The first read makes the log. It stays the same file for as long as this connection is open.
      db.prepare('SELECT count(*) FROM sqlite_schema').get()
      fd = fs.openSync(`${file}-wal`, 'r+')
      fs.fdatasyncSync(fd)
      // Its name too, which SQLite forces only with its own first flush. Windows writes names through.
      if (process.platform !== 'win32') {
        const dir = fs.openSync(path.dirname(path.resolve(file)), 'r')
        try {
          fs.fsyncSync(dir)
        } finally {
          fs.closeSync(dir)
        }
      }
    } catch (error) {
      if (fd !== null) fs.closeSync(fd)
      console.error(`[sqlite] ${path.basename(file)} waits for the disk in every write: its log cannot be flushed apart:`, error)
      return null
    }
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec(`PRAGMA wal_autocheckpoint = ${CLEAN_ITSELF_PAGES}`)
    openAside(file)
    const log = new LogSync(db, file, fd)
    logs.add(log)
    return log
  }

  // After a statement ran: outside a transaction what it wrote is committed; inside one, COMMIT says so.
  ran(sql: string) {
    if (this.db.isTransaction || READS.test(sql)) return
    this.made++
    this.timer ??= setTimeout(() => {
      this.timer = null
      this.settled().catch((error) => console.error('[sqlite] a write is not on the disk yet:', error))
    }, UNASKED_MS)
  }

  async settled(): Promise<void> {
    const upTo = this.made
    // A flush that was running when the commit was made may have missed it: the next one has it.
    while (this.kept < upTo) await (this.round ??= this.flush())
  }

  private async flush() {
    const upTo = this.made
    try {
      await datasync(this.fd)
      this.kept = upTo
      this.clean()
    } finally {
      this.round = null
    }
  }

  private clean() {
    if (this.cleaning || this.kept - this.cleaned < CLEAN_AFTER) return
    this.cleaning = true
    this.cleaned = this.kept
    readAside(this.file, 'PRAGMA wal_checkpoint(PASSIVE)')
      // Without the thread SQLite cleans up inside a commit again, at the pages it does so by itself.
      .catch(() => { if (this.db.isOpen) this.db.exec('PRAGMA wal_autocheckpoint = 1000') })
      .finally(() => { this.cleaning = false })
  }

  // Before the database closes. A flush still running keeps the file until it is done.
  close() {
    logs.delete(this)
    if (this.timer) clearTimeout(this.timer)
    if (this.kept < this.made) fs.fdatasyncSync(this.fd)
    this.kept = this.made
    if (this.round) void this.round.catch(() => {}).then(() => fs.closeSync(this.fd))
    else fs.closeSync(this.fd)
  }
}
