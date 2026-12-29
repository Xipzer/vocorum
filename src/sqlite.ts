// The hub's own database on Node's built-in SQLite (node:sqlite), with the
// small part of @libsql/client's interface the hub uses: execute, batch and
// close. @libsql/client keeps native memory for every statement it runs
// (about 2 KB each, never freed), so a busy hub grew without bound.

import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { NoThread, readAside } from 'discord-digital-twin/src/aside'
import { LogSync, settled } from 'discord-digital-twin/src/log-sync'
import { mayCommit, mayRun } from 'discord-digital-twin/src/may-write'

export type InValue = null | string | number | bigint | boolean | Uint8Array | ArrayBuffer | Date
export type InStatement = string | { sql: string; args?: InValue[] }
export type Row = Record<string, unknown>
export type ResultSet = { rows: Row[]; rowsAffected: number; lastInsertRowid: bigint | undefined }

const CACHE = 300
// How soon a log that another program or the second thread was reading is emptied again.
const BUSY_AGAIN_MS = 2000

function bind(value: InValue): null | string | number | bigint | Uint8Array {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value instanceof Date) return value.getTime()
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return value
}

export class SqliteDb {
  private db: DatabaseSync
  private statements = new Map<string, StatementSync>()
  private log: LogSync | null = null
  // Whether the open transaction holds a write (may-write.ts).
  private wrote = false
  private emptying: ReturnType<typeof setTimeout> | null = null
  // What reads of whole tables came to (kept), and how often each of those tables was written to since they are watched.
  private known = new Map<string, { at: string; value: unknown }>()
  private writes: Map<string, number> | null = null

  constructor(readonly file: string) {
    this.db = new DatabaseSync(file)
  }

  // From here a write does not wait for the disk itself: settled() does (log-sync.ts). WAL mode only.
  flushTogether() {
    this.log ??= LogSync.start(this.db, this.file, (log) => { this.log = log })
  }

  // What was deleted leaves the log too: secure_delete wipes the page in the file, not the older copy of it in the log.
  // Never waits for a reader: while there is one it is tried again, beside the caller, until it is done; a start of the
  // hub empties the log anyway. Rejects when the disk refused the log: nothing is moved from it then (log-sync.ts).
  async emptyLog(): Promise<void> {
    await settled()
    if (!this.db.isOpen || this.emptyNow()) return
    this.emptying ??= setTimeout(() => {
      this.emptying = null
      this.emptyLog().catch((error) => console.error('[sqlite] what was deleted is still in the log until the hub starts again:', error))
    }, BUSY_AGAIN_MS).unref()
  }

  private emptyNow(): boolean {
    if (this.db.isTransaction) return false
    const { timeout } = this.db.prepare('PRAGMA busy_timeout').get() as { timeout: number }
    this.db.exec('PRAGMA busy_timeout = 0')
    try {
      return !(this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number }).busy
    } finally {
      this.db.exec(`PRAGMA busy_timeout = ${timeout}`)
    }
  }

  private prepare(sql: string) {
    let statement = this.statements.get(sql)
    if (statement) {
      // Most recently used last.
      this.statements.delete(sql)
      this.statements.set(sql, statement)
      return statement
    }
    statement = this.db.prepare(sql)
    this.statements.set(sql, statement)
    if (this.statements.size > CACHE) this.statements.delete(this.statements.keys().next().value!)
    return statement
  }

  private run(input: InStatement, here = false): ResultSet {
    const { sql, args = [] } = typeof input === 'string' ? { sql: input, args: [] } : input
    const statement = this.prepare(sql)
    if (!here && mayRun(sql)) this.wrote = true
    const values = args.map(bind)
    if (statement.columns().length > 0) {
      const rows = statement.all(...values) as Row[]
      this.log?.ran(sql)
      return { rows, rowsAffected: 0, lastInsertRowid: undefined }
    }
    // Whole: the id of a message is more than a number holds, and since Node 26 the write that has one then
    // throws, though it is done; so does every write after it, which is told the same last id.
    statement.setReadBigInts(true)
    const result = statement.run(...values)
    this.log?.ran(sql)
    return { rows: [], rowsAffected: Number(result.changes), lastInsertRowid: BigInt(result.lastInsertRowid) }
  }

  async execute(input: InStatement): Promise<ResultSet> {
    return this.run(input)
  }

  // A write that reading needs and that says nothing to anybody else (a sign-in): also while another computer may be in charge.
  async executeHere(input: InStatement): Promise<ResultSet> {
    return this.run(input, true)
  }

  // A read that goes through a large part of the database: on the second thread (aside.ts), so that
  // everyone else is served meanwhile. It sees every write made before the call.
  async executeAside(input: Exclude<InStatement, string>): Promise<ResultSet> {
    if (this.log) {
      try {
        return { rows: await readAside(this.file, input.sql, (input.args ?? []).map(bind)), rowsAffected: 0, lastInsertRowid: undefined }
      } catch (error) {
        if (!(error instanceof NoThread)) throw error
      }
    }
    return this.run(input)
  }

  // For a final eligibility check followed by a synchronous handoff.
  rowsNow(sql: string, args: InValue[] = []): Row[] {
    return this.prepare(sql).all(...args.map(bind)) as Row[]
  }

  /** What `read` makes of these tables, kept until a row of one of them is written, by whomever and in whatever way: SQLite itself
   *  says so (triggers of this connection alone, nothing is added to the file). Shared with every other caller: not to be written to. */
  kept<T>(name: string, tables: readonly string[], read: () => T): T {
    if (!this.writes) {
      this.writes = new Map()
      this.db.function('table_written', (table) => { this.writes!.set(String(table), this.writes!.get(String(table))! + 1); return null })
    }
    for (const table of tables) if (!this.writes.has(table)) {
      this.writes.set(table, 0)
      for (const when of ['INSERT', 'UPDATE', 'DELETE']) this.db.exec(`CREATE TEMP TRIGGER "${table}_${when}_kept" AFTER ${when} ON main."${table}" BEGIN SELECT table_written('${table}'); END`)
    }
    // Another program's write to any table is known by this number alone.
    const others = this.prepare('PRAGMA data_version').get()!['data_version'], at = [others, ...tables.map((table) => this.writes!.get(table))].join()
    const had = this.known.get(name)
    if (had?.at === at) return had.value as T
    const value = read()
    this.known.set(name, { at, value })
    return value
  }

  // All statements in one transaction ('write' takes the write lock at once).
  async batch(statements: InStatement[], mode: 'write' | 'read' | 'deferred' = 'deferred', check?: (read: (input: InStatement) => ResultSet) => boolean): Promise<ResultSet[]> {
    this.db.exec(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN')
    this.wrote = false
    try {
      // Compare under the same lock as the write, with no yield in between.
      if (check && !check(input => this.run(input))) {
        this.db.exec('ROLLBACK')
        return []
      }
      const results = statements.map((s) => this.run(s))
      if (this.wrote) mayCommit()
      this.db.exec('COMMIT')
      this.log?.ran('COMMIT')
      return results
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  close() {
    if (this.emptying) clearTimeout(this.emptying)
    this.emptying = null
    this.statements.clear()
    const proven = this.log?.close() !== false
    this.log = null
    if (proven && this.db.isOpen) this.db.close()
  }
}

// file:/path or a plain path.
export function openSqlite(url: string) {
  return new SqliteDb(url.replace(/^file:/, ''))
}
