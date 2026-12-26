// Rows of the message database, kept in memory for as long as nobody changes them.
//
// A reconnecting app is told of every channel and of the last message of every thread. Reading those
// again for each app, when almost none had changed, kept everyone else waiting. SQLite itself says
// which row a write touched (watchRows in node-sqlite.ts), so nothing here has to be told of a
// change, and no write can be forgotten.

import { mayKeep, watchRows } from './node-sqlite.js'

export class KeptRows<T extends { id: string }> {
  private rows = new Map<string, T>()
  // Every row of the table is in `rows`, but for these, which changed since.
  private whole = false
  private stale = new Set<string>()
  // Reads on their way, and what changed since each began: that is not kept from them.
  private reads = new Set<{ touched: Set<string>; all: boolean }>()
  private watched = false

  // load: the rows of these ids as they are in the database now, or every row.
  constructor(
    private readonly url: string,
    private readonly table: string,
    private readonly load: (ids: string[] | null) => Promise<T[]>,
  ) {}

  private changed(id: string | null) {
    for (const read of this.reads) id === null ? (read.all = true) : read.touched.add(id)
    if (id === null) {
      this.rows.clear()
      this.stale.clear()
      this.whole = false
    } else if (this.whole) this.stale.add(id)
    else this.rows.delete(id)
  }

  // While a transaction is open the database itself is asked.
  private keeping() {
    this.watched ||= watchRows(this.url, this.table, (id) => this.changed(id))
    return this.watched && mayKeep(this.url)
  }

  // The rows of these ids; an id without a row is left out. Rows are shared with every other
  // caller: not to be written to.
  async get(ids: Iterable<string>): Promise<Map<string, T>> {
    if (!this.keeping()) return new Map((await this.load([...new Set(ids)])).map((row) => [row.id, row]))
    const found = new Map<string, T>()
    const missing = new Set<string>()
    for (const id of ids) {
      const row = this.stale.has(id) ? undefined : this.rows.get(id)
      if (row) found.set(id, row)
      else if (!this.whole || this.stale.has(id)) missing.add(id)
    }
    if (missing.size) for (const row of await this.read([...missing])) found.set(row.id, row)
    return found
  }

  // Every row of the table, as the database lists them: one that changed keeps its place, a new one comes last.
  async all(): Promise<T[]> {
    if (!this.keeping()) return this.load(null)
    if (!this.whole) return this.read(null)
    if (!this.stale.size) return [...this.rows.values()]
    const kept = [...this.rows.values()], stale = new Set(this.stale)
    const again = new Map((await this.read([...stale])).map((row) => [row.id, row]))
    const all = kept.flatMap((row) => (stale.has(row.id) ? (again.get(row.id) ?? []) : row))
    for (const row of kept) again.delete(row.id)
    return [...all, ...again.values()]
  }

  // Forgets all but these: for a set that moves on, like each thread's last message.
  keepOnly(ids: ReadonlySet<string>) {
    for (const id of this.rows.keys()) if (!ids.has(id)) this.rows.delete(id)
  }

  private async read(ids: string[] | null): Promise<T[]> {
    const read = { touched: new Set<string>(), all: false }
    this.reads.add(read)
    try {
      const rows = await this.load(ids)
      if (read.all) return rows
      if (!ids) {
        this.rows = new Map(rows.map((row) => [row.id, row]))
        this.stale = new Set(read.touched)
        this.whole = true
        return rows
      }
      const found = new Map(rows.map((row) => [row.id, row]))
      for (const id of ids) {
        if (read.touched.has(id)) continue
        const row = found.get(id)
        if (row) this.rows.set(id, row)
        else this.rows.delete(id)
        this.stale.delete(id)
      }
      return rows
    } finally {
      this.reads.delete(read)
    }
  }
}
