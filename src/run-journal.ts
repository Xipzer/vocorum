// When the root execution in a Kimaki thread started, read from the recorder's own journal
// (session-events/<thread>.jsonl beside its kimaki.db). The recorder persists the source events
// across process restarts. Never substitute its write time, a snapshot's observation time,
// typing, a queue receipt or a chat timestamp for a start.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { kimakiDirs } from './links.ts'

const THREAD = /^\d{1,20}$/
const MAX_LINE = 256 * 1024
const MAX_FILE = 24 * 1024 * 1024 // recorder rolls over at 20 MiB
// Only a parsing filter: every other record (prompts, text, reasoning, tools) is skipped
// unparsed. Binding, durable sequence and time are checked inside fold.
const RELEVANT = /"type"\s*:\s*"(?:kimaki\.snapshot|session\.execution\.(?:started|succeeded|failed|interrupted))"/
const token = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,96}$/.test(v) ? v : null)
const millis = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v < 8.64e15 ? v : null)

// startedAt: the running root execution's start, or null (idle, ended, or running since an
// unknown time). seq and observedAt keep replayed and out-of-order records from moving it.
type Run = { startedAt: number | null; seq: number; observedAt: number }
const noRun = (): Run => ({ startedAt: null, seq: -1, observedAt: 0 })

function fold(run: Run, root: string, e: any) {
  const at = millis(e?.type === 'kimaki.snapshot' ? e.at : e?.created)
  if (!at) return
  if (e.type === 'kimaki.snapshot') {
    // The recorder (re)connected. Idle ends a run; active says one is on, but a reconnect may
    // have missed an end and a new start, and the list names no execution to tell which.
    if (Array.isArray(e.activeSessionIds) && at >= run.observedAt) Object.assign(run, { startedAt: null, observedAt: at })
    return
  }
  const seq = e.durable?.seq
  if (!token(e.id) || !Number.isSafeInteger(seq) || seq <= run.seq || e.durable.aggregateID !== root || e.data?.sessionID !== root) return
  run.seq = seq
  if (at < run.observedAt) return
  run.observedAt = at
  run.startedAt = e.type === 'session.execution.started' ? at : null
}

type Cursor = { root: string; file: string; dev: number; ino: number; offset: number; anchor: string; run: Run }

export class RunJournal {
  private cursors = new Map<string, Cursor>()
  private jobs = new Map<string, Promise<number | null>>()
  private scanner: Promise<void> = Promise.resolve()
  private watchers = new Map<string, fs.FSWatcher>()
  private changes = new Map<string, NodeJS.Timeout>()
  private stopped = false

  constructor(
    private readonly hubRoot: string,
    private readonly interested: (id: string) => boolean,
    private readonly changed: (id: string) => void,
  ) {}

  // Observe filenames only. Coalesce bursts for tracked threads.
  start() {
    this.stopped = false
    this.ensureWatches()
  }
  private ensureWatches() {
    for (const dir of kimakiDirs(this.hubRoot)) {
      const journal = path.join(dir, 'session-events')
      if (this.watchers.has(journal)) continue
      try {
        const w = fs.watch(journal, { persistent: false }, (_, name) => {
          const id = name?.match(/^(\d{1,20})\.jsonl$/)?.[1]
          if (id) this.schedule(id)
        })
        this.watchers.set(journal, w)
        w.on('error', () => {
          w.close()
          this.watchers.delete(journal)
        })
      } catch {
        /* a machine without a local recorder has no evidence */
      }
    }
  }
  private schedule(id: string) {
    if (this.stopped || !this.interested(id) || this.changes.has(id)) return
    this.changes.set(
      id,
      setTimeout(() => {
        this.changes.delete(id)
        if (!this.stopped && this.interested(id)) this.changed(id)
      }, 150).unref(),
    )
  }
  stop() {
    this.stopped = true
    for (const w of this.watchers.values()) w.close()
    this.watchers.clear()
    for (const timer of this.changes.values()) clearTimeout(timer)
    this.changes.clear()
    this.cursors.clear()
  }
  cached(id: string) {
    return this.cursors.has(id)
  }
  // The start of the thread's running root execution, or null.
  startedAt(id: string): Promise<number | null> {
    const job = this.jobs.get(id)
    if (job) return job
    // A reconnect with many busy rows must not read all their journals in parallel.
    const read = this.scanner.then(() => this.readBound(id)).finally(() => this.jobs.delete(id))
    this.scanner = read.then(
      () => {},
      () => {},
    )
    this.jobs.set(id, read)
    return read
  }

  // Validate the thread -> root binding from the recorder's OWN database, read-only.
  // Prefer the hub-side recording; distinct roots in two homes are ambiguous.
  private bindings(id: string) {
    const homes = kimakiDirs(this.hubRoot).map((dir) => ({ dbFile: path.join(dir, 'kimaki.db'), file: path.join(dir, 'session-events', `${id}.jsonl`) }))
    if (!homes.some(({ file }) => fs.existsSync(file))) return undefined
    let bound: string | undefined, source: { root: string; file: string } | undefined
    for (const { dbFile, file } of homes) {
      if (!fs.existsSync(dbFile)) continue
      let db: DatabaseSync | undefined
      try {
        db = new DatabaseSync(dbFile, { readOnly: true })
        const root = token(db.prepare('SELECT session_id FROM thread_sessions WHERE thread_id=?').get(id)?.session_id)
        if (!root) continue
        if (bound && root !== bound) return undefined
        bound = root
        if (!source && fs.existsSync(file)) source = { root, file }
      } catch {
        if (fs.existsSync(file)) return undefined
      } finally {
        db?.close()
      }
    }
    return source
  }
  private async readBound(id: string): Promise<number | null> {
    const unknown = () => {
      this.cursors.delete(id)
      return null
    }
    if (!THREAD.test(id) || this.stopped) return unknown()
    this.ensureWatches()
    const source = this.bindings(id)
    if (!source) return unknown()
    const { file, root } = source
    const fd = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)).catch(() => null)
    if (!fd) return unknown()
    try {
      const stat = await fd.stat()
      if (!stat.isFile() || stat.size > MAX_FILE) return unknown()
      let c = this.cursors.get(id)
      const anchorAt = async (offset: number) => {
        const n = Math.min(offset, 64),
          b = Buffer.alloc(n)
        const { bytesRead } = await fd.read(b, 0, n, offset - n)
        return createHash('sha256').update(b.subarray(0, bytesRead)).digest('hex')
      }
      if (
        c &&
        c.file === file &&
        c.root === root &&
        c.ino === stat.ino &&
        c.dev === stat.dev &&
        c.offset <= stat.size &&
        c.offset &&
        (await anchorAt(c.offset)) !== c.anchor
      )
        c = undefined
      if (!c || c.file !== file || c.root !== root || c.ino !== stat.ino || c.dev !== stat.dev || c.offset > stat.size)
        c = { file, root, dev: stat.dev, ino: stat.ino, offset: 0, anchor: '', run: noRun() }
      let pos = c.offset,
        left = Buffer.alloc(0),
        skip = false
      while (pos < stat.size && !this.stopped) {
        const part = Buffer.allocUnsafe(Math.min(65536, stat.size - pos))
        const { bytesRead } = await fd.read(part, 0, part.length, pos)
        if (!bytesRead) return unknown()
        pos += bytesRead
        const data = Buffer.concat([left, part.subarray(0, bytesRead)])
        let i = 0,
          end: number
        while ((end = data.indexOf(10, i)) >= 0) {
          if (!skip && end - i <= MAX_LINE) {
            try {
              const line = data.toString('utf8', i, end)
              if (RELEVANT.test(line)) fold(c.run, root, JSON.parse(line).event)
            } catch {
              /* a damaged record is not evidence */
            }
          }
          i = end + 1
          skip = false
          c.offset = pos - data.length + i
        }
        if (data.length - i > MAX_LINE) skip = true
        left = skip ? Buffer.alloc(0) : data.subarray(i)
      }
      if (this.stopped) return unknown()
      const endStat = await fd.stat()
      if (endStat.size !== stat.size) this.schedule(id)
      if (endStat.size < stat.size) return unknown()
      const binding = this.bindings(id)
      if (binding?.root !== root || binding.file !== file) return unknown()
      c.anchor = await anchorAt(c.offset)
      this.cursors.delete(id)
      this.cursors.set(id, c)
      if (this.cursors.size > 64) this.cursors.delete(this.cursors.keys().next().value!)
      return c.run.startedAt
    } catch {
      return unknown()
    } finally {
      await fd.close()
    }
  }
}
