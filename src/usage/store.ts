// Where the counts live: the hub's own usage.db, apart from hub.db and twin.db. One row per
// day (the hub machine's own days, by its own clock when a post arrives), device kind, width
// bucket, surface and action. Nothing finer than a day is kept: no minute, no hour, so the
// file cannot say when the owner was at which device. Days are kept a year. The file is opened on
// first use, and made when the owner switches counting on: a hub that never counted has none.

import fs from 'node:fs'
import { SqliteDb } from '../sqlite.ts'
import { RANGES, type Device, type UsageReport, type Viewport } from './allow.ts'

export const DAY = 86_400_000
export const KEEP_DAYS = 365
const PRUNE_EVERY = 3_600_000

export type Counted = { viewport: Viewport; surface: string; action: string; n: number }

// The hub machine's own calendar day.
export function dayKey(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// The day `back` days before the day of `at`, whatever the clocks did in between.
export function dayBefore(at: number, back: number): string {
  const d = new Date(at)
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, 12).getTime())
}

export const range = (days: number): number => ((RANGES as readonly number[]).includes(days) ? days : RANGES[0])

// What a hub that has never counted reports.
export const nothing = (days: number): UsageReport => ({ on: false, since: null, days: range(days), counted: 1, surfaces: [], viewports: [], devices: [], actions: [], total: { opens: 0, dwell: 0, watch: 0, rows: 0 } })

export class UsageStore {
  private db: SqliteDb | null = null
  private opening: Promise<SqliteDb> | null = null
  private pruned = 0

  constructor(
    readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  // One connection, however many ask at once while it is being made.
  private open(): Promise<SqliteDb> {
    this.opening ??= this.make().catch((error) => {
      this.opening = null
      throw error
    })
    return this.opening
  }

  private async make(): Promise<SqliteDb> {
    const db = new SqliteDb(this.file)
    this.db = db
    // The hub's folder is the owner's alone; so is this file and the ones SQLite keeps beside it
    // (they take its mode), wherever the folder is.
    fs.chmodSync(this.file, 0o600)
    // As hub.db: a write-ahead log, so a post is an append and not a rewrite with a journal file.
    // hub.db leaves synchronous at SQLite's default (every commit reaches the disk); these counts
    // are disposable, so here the disk is synced at checkpoints only.
    await db.execute('PRAGMA journal_mode = WAL')
    await db.execute('PRAGMA synchronous = NORMAL')
    await db.execute('PRAGMA busy_timeout = 5000')
    await db.execute(`CREATE TABLE IF NOT EXISTS usage_days (
      day TEXT NOT NULL, device TEXT NOT NULL, viewport TEXT NOT NULL, surface TEXT NOT NULL, action TEXT NOT NULL, n INTEGER NOT NULL,
      PRIMARY KEY (day, device, viewport, surface, action)
    ) WITHOUT ROWID`)
    await db.execute('CREATE TABLE IF NOT EXISTS usage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID')
    // A file from before only days were kept: its minute-by-minute rows go, from the file's
    // pages as well as its tables, and its start becomes a day.
    if ((await db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'usage_minutes'")).rows.length) {
      await db.execute('DROP TABLE usage_minutes')
      await db.execute('VACUUM')
      await db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    }
    // Counting is off until the owner switches it on. A file from before that was asked, when it was on
    // until switched off, holds a start and no choice: it stays on.
    const start = (await db.execute("SELECT value FROM usage_meta WHERE key = 'since'")).rows[0]
    await db.batch([{ sql: "INSERT OR IGNORE INTO usage_meta (key, value) VALUES ('on', ?)", args: [start ? '1' : '0'] }, { sql: "INSERT OR IGNORE INTO usage_meta (key, value) VALUES ('since', ?)", args: [dayKey(this.now())] }], 'write')
    const since = String(start?.['value'] ?? '')
    if (/^\d+$/.test(since)) await db.execute({ sql: "UPDATE usage_meta SET value = ? WHERE key = 'since'", args: [dayKey(Number(since))] })
    return db
  }

  // Whether there is a file at all: a hub that has never counted has none.
  exists(): boolean {
    return fs.existsSync(this.file)
  }

  close() {
    this.db?.close()
    this.db = null
    this.opening = null
  }

  private async meta(key: string): Promise<string | null> {
    const db = await this.open()
    const row = (await db.execute({ sql: 'SELECT value FROM usage_meta WHERE key = ?', args: [key] })).rows[0]
    return row ? String(row['value']) : null
  }

  private async setMeta(key: string, value: string) {
    const db = await this.open()
    await db.execute({ sql: 'INSERT INTO usage_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', args: [key, value] })
  }

  // The switch on the Usage page.
  async on(): Promise<boolean> {
    return (await this.meta('on')) === '1'
  }

  async setOn(on: boolean) {
    await this.setMeta('on', on ? '1' : '0')
  }

  // The day counting started: when the file was made, or last cleared.
  async since(): Promise<string> {
    return (await this.meta('since'))!
  }

  // Added to today's totals: the day is the hub's own, read from its clock as the post arrives.
  async record(device: Device, rows: Counted[]) {
    if (!rows.length) return
    const db = await this.open()
    const day = dayKey(this.now())
    await db.batch(
      rows.map((r) => ({ sql: 'INSERT INTO usage_days (day, device, viewport, surface, action, n) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (day, device, viewport, surface, action) DO UPDATE SET n = n + excluded.n', args: [day, device, r.viewport, r.surface, r.action, r.n] })),
      'write',
    )
    await this.prune()
  }

  // Days past a year go when something is written or read, at most once an hour.
  async prune(force = false) {
    const now = this.now()
    if (!force && now - this.pruned < PRUNE_EVERY) return
    this.pruned = now
    const db = await this.open()
    await db.execute({ sql: 'DELETE FROM usage_days WHERE day < ?', args: [dayBefore(now, KEEP_DAYS)] })
  }

  // Every count, and counting starts again from today.
  async clear() {
    const db = await this.open()
    await db.batch(['DELETE FROM usage_days', { sql: "UPDATE usage_meta SET value = ? WHERE key = 'since'", args: [dayKey(this.now())] }], 'write')
  }

  async report(days: number): Promise<UsageReport> {
    days = range(days)
    await this.prune()
    const db = await this.open()
    const now = this.now()
    const from = dayBefore(now, days - 1)
    const since = await this.since()
    const rows = async (sql: string) => (await db.execute({ sql, args: [from] })).rows
    const sums = "SUM(CASE WHEN action = 'dwell' THEN n ELSE 0 END) AS dwell, SUM(CASE WHEN action = 'watch' THEN n ELSE 0 END) AS watch"
    const timed = (r: Record<string, unknown>) => ({ dwell: Number(r['dwell']), watch: Number(r['watch']) })
    const surfaces = (await rows(`SELECT surface, SUM(CASE WHEN action IN ('open', 'open-auto') THEN n ELSE 0 END) AS opens, ${sums} FROM usage_days WHERE day >= ? GROUP BY surface HAVING opens > 0 OR dwell > 0 OR watch > 0 ORDER BY dwell + watch DESC, opens DESC, surface`))
      .map((r) => ({ surface: String(r['surface']), opens: Number(r['opens']), ...timed(r) }))
    const viewports = (await rows(`SELECT viewport, ${sums} FROM usage_days WHERE day >= ? AND action IN ('dwell', 'watch') GROUP BY viewport ORDER BY dwell + watch DESC, viewport`)).map((r) => ({ viewport: String(r['viewport']), ...timed(r) }))
    const devices = (await rows(`SELECT device, ${sums} FROM usage_days WHERE day >= ? AND action IN ('dwell', 'watch') GROUP BY device ORDER BY dwell + watch DESC, device`)).map((r) => ({ device: String(r['device']), ...timed(r) }))
    const actions = (await rows("SELECT surface, action, SUM(n) AS n FROM usage_days WHERE day >= ? AND action NOT IN ('dwell', 'watch') GROUP BY surface, action ORDER BY n DESC, surface, action LIMIT 15")).map((r) => ({ surface: String(r['surface']), action: String(r['action']), n: Number(r['n']) }))
    const stored = Number((await rows('SELECT COUNT(*) AS c FROM usage_days WHERE day >= ?'))[0]!['c'])
    // Days of the range since counting started, today included.
    let counted = 0
    for (let back = 0; back < days; back++) if (dayBefore(now, back) >= since) counted++
    return {
      on: await this.on(),
      since,
      days,
      counted: Math.max(1, counted),
      surfaces,
      viewports,
      devices,
      actions,
      total: { opens: surfaces.reduce((sum, s) => sum + s.opens, 0), dwell: surfaces.reduce((sum, s) => sum + s.dwell, 0), watch: surfaces.reduce((sum, s) => sum + s.watch, 0), rows: stored },
    }
  }
}
