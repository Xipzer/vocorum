// The hub's own database on Node's built-in SQLite (node:sqlite), with the
// small part of @libsql/client's interface the hub uses: execute, batch and
// close. @libsql/client keeps native memory for every statement it runs
// (about 2 KB each, never freed), so a busy hub grew without bound.

import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { NoThread, readAside } from 'discord-digital-twin/src/aside'
import { LogSync } from 'discord-digital-twin/src/log-sync'

export type InValue = null | string | number | bigint | boolean | Uint8Array | ArrayBuffer | Date
export type InStatement = string | { sql: string; args?: InValue[] }
export type Row = Record<string, unknown>
export type ResultSet = { rows: Row[]; rowsAffected: number; lastInsertRowid: bigint | undefined }

const CACHE = 300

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

  constructor(readonly file: string) {
    this.db = new DatabaseSync(file)
  }

  // From here a write does not wait for the disk itself: settled() does (log-sync.ts). WAL mode only.
  flushTogether() {
    this.log ??= LogSync.start(this.db, this.file, (log) => { this.log = log })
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

  private run(input: InStatement): ResultSet {
    const { sql, args = [] } = typeof input === 'string' ? { sql: input, args: [] } : input
    const statement = this.prepare(sql)
    const values = args.map(bind)
    if (statement.columns().length > 0) {
      const rows = statement.all(...values) as Row[]
      this.log?.ran(sql)
      return { rows, rowsAffected: 0, lastInsertRowid: undefined }
    }
    const result = statement.run(...values)
    this.log?.ran(sql)
    return { rows: [], rowsAffected: Number(result.changes), lastInsertRowid: BigInt(result.lastInsertRowid) }
  }

  async execute(input: InStatement): Promise<ResultSet> {
    return this.run(input)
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

  // All statements in one transaction ('write' takes the write lock at once).
  async batch(statements: InStatement[], mode: 'write' | 'read' | 'deferred' = 'deferred', check?: (read: (input: InStatement) => ResultSet) => boolean): Promise<ResultSet[]> {
    this.db.exec(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      // Compare under the same lock as the write, with no yield in between.
      if (check && !check(input => this.run(input))) {
        this.db.exec('ROLLBACK')
        return []
      }
      const results = statements.map((s) => this.run(s))
      this.db.exec('COMMIT')
      this.log?.ran('COMMIT')
      return results
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  close() {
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
