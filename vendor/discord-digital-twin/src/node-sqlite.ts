// Prisma on Node's built-in SQLite (node:sqlite) instead of @libsql/client,
// which keeps native memory for every statement it runs (several KB each,
// never freed): a busy server grew by hundreds of MB a day.
//
// Prisma's libsql adapter only needs a client with execute, transaction,
// executeMultiple and close, so this gives it one over node:sqlite and reuses
// the adapter's type mapping and error handling as they are.

import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { PrismaLibSql } from '@prisma/adapter-libsql'
import { LogSync } from './log-sync.js'
import { mayCommit, mayRun } from './may-write.js'

type Value = null | string | number | bigint | boolean | Uint8Array | ArrayBuffer | Date
type Statement = string | { sql: string; args?: Value[] }
type Result = { columns: string[]; columnTypes: string[]; rows: unknown[][]; rowsAffected: number; lastInsertRowid: bigint | undefined }

// One connection per database within a process, shared by every client of it:
// in-memory databases are shared like libsql's cache=shared, and two
// connections never fight over locks.
type Changed = (id: string | null, added?: boolean) => void
type Entry = {
  db: DatabaseSync
  users: number
  statements: Map<string, StatementSync>
  log: LogSync | null
  // Whether the open transaction holds a write (may-write.ts).
  wrote: boolean
  // Who is told of changed rows, by table, and the database's own count of other connections' writes.
  watchers: Map<string, Set<Changed>>
  others: { read: StatementSync; seen: number } | null
}
const open = new Map<string, Entry>()
const CACHE = 300

function named(url: string) {
  const memory = url.includes(':memory:')
  const file = memory ? ':memory:' : url.replace(/^file:/, '').replace(/\?.*$/, '')
  return { file, key: memory ? url : file }
}

// From here this database's writes do not wait for the disk themselves: settled() does (log-sync.ts).
export function flushTogether(url: string) {
  const { file, key } = named(url)
  const entry = open.get(key)
  if (entry) entry.log ??= LogSync.start(entry.db, file, (log) => { entry.log = log })
}

// Calls `changed` with the id of each row of `table` a write adds, changes or removes, while the
// write runs (`added`: it adds the row), and with null when another program wrote to the file. By triggers of this connection
// alone: nothing is added to the file. False when the database is not open here. `id`: the column that names the row, one for a table.
export function watchRows(url: string, table: string, changed: Changed, id = 'id'): boolean {
  const entry = open.get(named(url).key)
  if (!entry) return false
  if (!entry.others) {
    entry.db.function('row_changed', { varargs: true }, (name, when, ...ids) => {
      for (const tell of entry.watchers.get(String(name)) ?? []) for (const id of ids) tell(String(id), when === 'INSERT')
      return null
    })
    const read = entry.db.prepare('PRAGMA data_version')
    entry.others = { read, seen: Number(read.get()!['data_version']) }
  }
  if (!entry.watchers.has(table)) {
    entry.watchers.set(table, new Set())
    for (const [when, ids] of [['INSERT', `new."${id}"`], ['UPDATE', `old."${id}", new."${id}"`], ['DELETE', `old."${id}"`]] as const) {
      entry.db.exec(`CREATE TEMP TRIGGER "${table}_${when}_told" AFTER ${when} ON main."${table}" BEGIN SELECT row_changed('${table}', '${when}', ${ids}); END`)
    }
  }
  entry.watchers.get(table)!.add(changed)
  return true
}

// Whether rows kept from this database may stand for it now: not while a transaction is open, whose
// changes may still be undone. Another program's write is noticed here, and drops them all.
export function mayKeep(url: string): boolean {
  const entry = open.get(named(url).key)
  if (!entry?.others || entry.db.isTransaction) return false
  const now = Number(entry.others.read.get()!['data_version'])
  if (now !== entry.others.seen) {
    entry.others.seen = now
    for (const watchers of entry.watchers.values()) for (const tell of watchers) tell(null)
  }
  return true
}

// Every row of a table as it stands in the file, or null while a transaction is open here or the database is not. Thousands of
// them came through Prisma's plan and mapping in eighty milliseconds, in which nobody was answered; this takes ten.
// `where`: only the rows with this value in a column.
export function wholeTable(url: string, table: string, columns: string[], where?: { column: string; value: string }): Array<Record<string, unknown>> | null {
  const entry = open.get(named(url).key)
  if (!entry || entry.db.isTransaction) return null
  return entry.db.prepare(`SELECT ${columns.map((name) => `"${name}"`).join(', ')} FROM "${table}"${where ? ` WHERE "${where.column}" = ?` : ''}`).all(...(where ? [where.value] : []))
}

function connection(url: string) {
  const { file, key } = named(url)
  let entry = open.get(key)
  if (!entry) {
    entry = { db: new DatabaseSync(file), users: 0, statements: new Map(), log: null, wrote: false, watchers: new Map(), others: null }
    open.set(key, entry)
  }
  entry.users++
  return { key, entry }
}

function bind(value: Value): null | string | number | bigint | Uint8Array {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value instanceof Date) return value.toISOString()
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (value === undefined) return null
  return value
}

// libsql hands blobs back as ArrayBuffer; the adapter expects that.
function unbind(value: unknown) {
  return value instanceof Uint8Array ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) : value
}

class NodeSqliteClient {
  private readonly key: string
  private readonly entry: Entry
  private closed = false

  constructor(url: string) {
    ;({ key: this.key, entry: this.entry } = connection(url))
  }

  private prepare(sql: string) {
    const cache = this.entry.statements
    let statement = cache.get(sql)
    if (statement) {
      cache.delete(sql)
      cache.set(sql, statement)
      return statement
    }
    statement = this.entry.db.prepare(sql)
    statement.setReturnArrays(true)
    cache.set(sql, statement)
    if (cache.size > CACHE) cache.delete(cache.keys().next().value!)
    return statement
  }

  run(input: Statement): Result {
    const { sql, args = [] } = typeof input === 'string' ? { sql: input, args: [] } : input
    if (mayRun(sql)) this.entry.wrote = true
    try {
      const statement = this.prepare(sql)
      const values = args.map(bind)
      const described = statement.columns()
      if (described.length > 0) {
        const rows = (statement.all(...values) as unknown as unknown[][]).map((row) => row.map(unbind))
        this.entry.log?.ran(sql)
        return { columns: described.map((c) => c.name), columnTypes: described.map((c) => c.type ?? ''), rows, rowsAffected: 0, lastInsertRowid: undefined }
      }
      const done = statement.run(...values)
      this.entry.log?.ran(sql)
      return { columns: [], columnTypes: [], rows: [], rowsAffected: Number(done.changes), lastInsertRowid: BigInt(done.lastInsertRowid) }
    } catch (error) {
      throw driverError(error)
    }
  }

  async execute(input: Statement) {
    return this.run(input)
  }

  async executeMultiple(script: string) {
    mayRun(script)
    try {
      this.entry.db.exec(script)
      this.entry.log?.ran(script)
    } catch (error) {
      throw driverError(error)
    }
  }

  async batch(statements: Statement[]) {
    const tx = await this.transaction('write')
    try {
      const results = statements.map((s) => tx.run(s))
      await tx.commit()
      return results
    } catch (error) {
      await tx.rollback()
      throw error
    }
  }

  // The adapter serialises everything on this client while a transaction is open.
  async transaction(mode: 'deferred' | 'write' | 'read' = 'deferred') {
    this.entry.db.exec(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN DEFERRED')
    const { entry } = this
    const { db, log } = entry
    entry.wrote = false
    const run = (s: Statement) => this.run(s)
    return {
      run,
      execute: async (s: Statement) => run(s),
      commit: async () => {
        if (!db.isTransaction) return
        try {
          if (entry.wrote) mayCommit()
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        db.exec('COMMIT')
        log?.ran('COMMIT')
      },
      rollback: async () => {
        if (db.isTransaction) db.exec('ROLLBACK')
      },
      close: () => {
        if (db.isTransaction) db.exec('ROLLBACK')
      },
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    if (--this.entry.users > 0) return
    open.delete(this.key)
    this.entry.statements.clear()
    if (this.entry.log?.close() === false) return
    if (this.entry.db.isOpen) this.entry.db.close()
  }
}

// Shaped like libsql's errors, so the adapter maps constraint violations the same way.
function driverError(error: unknown) {
  const e = error as { message?: string; errcode?: number; code?: string }
  const rawCode = typeof e.errcode === 'number' ? e.errcode : undefined
  return Object.assign(new Error(e.message ?? String(error)), { code: `SQLITE_${rawCode ?? 'ERROR'}`, rawCode })
}

export class PrismaNodeSqlite extends PrismaLibSql {
  override createClient(config: { url: string }) {
    return new NodeSqliteClient(config.url) as never
  }
}
