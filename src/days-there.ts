// The days on which the owner had his hand on one of his devices. What waits for him, a question, a failure or a run he has
// not looked at, is history after a week; and a week in which he was not there is none: after nine days away, the question of
// the first day still stands as he comes back.
import type { Hub } from './hub.ts'

const DAY = 86_400_000
/** Nobody is asked about anything older, however long he was away. */
const MOST = 366
/** Before this was first written down: the day of a computer whose clock has not been set yet. */
const FIRST = Date.UTC(2026, 0) / DAY

export class DaysThere {
  private days = new Set<number>()
  // Of the days before this was written down nothing is known: they count as his.
  private from = Infinity
  private last = -Infinity

  constructor(private readonly hub: Hub) {}

  async start(now = Date.now()) {
    const { db } = this.hub.store
    await db.execute('CREATE TABLE IF NOT EXISTS days_there (day INTEGER PRIMARY KEY)')
    this.days = new Set((await db.execute('SELECT day FROM days_there')).rows.map((r) => Number(r['day'])))
    this.from = Math.min(...this.days)
    if (!this.days.size) await this.note(now)
    if (this.days.has(Math.floor(now / DAY))) this.last = now
  }

  /** His hand is on one of them. */
  async note(now = Date.now()) {
    const day = Math.floor(now / DAY)
    this.last = now
    // A clock that is wrong for a while would make every day since one without him.
    if (this.days.has(day) || day < (this.from === Infinity ? FIRST : this.from)) return
    this.days.add(day)
    try {
      await this.hub.store.db.execute({ sql: 'INSERT OR IGNORE INTO days_there (day) VALUES (?)', args: [day] })
      this.from = Math.min(this.from, day)
    } catch (error) {
      // Tried again with his next move.
      this.days.delete(day)
      throw error
    }
  }

  /** The moment `count` days ago, of those on which he was there. */
  ago(count: number, now = Date.now()): number {
    const today = Math.floor(now / DAY)
    let day = today, left = count
    while (left > 0 && today - day < MOST) if (this.there(day--)) left--
    return Math.min(now - count * DAY, (day + 1) * DAY + (now % DAY))
  }

  /** He was there on the day of this moment. */
  on(at: number) {
    return this.there(Math.floor(at / DAY))
  }

  /** He has been at none of them for an hour, or since the hub began on a day on which he was not there yet. */
  away(now = Date.now()): boolean {
    return now - this.last > 3_600_000
  }

  private there(day: number) {
    return day < this.from || this.days.has(day)
  }
}
