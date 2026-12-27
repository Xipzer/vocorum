// Says in a thread that the live copy of the hub on another computer has stopped (config copyAlerts).
//
// The measure is the newest whole copy the other computer has confirmed (replicas.json), and how
// old it is by now. A sender that died, one that fails and a computer that is off all come to the
// same, an ever older copy: nobody has to report a fault for it to be noticed here.
import { createHash } from 'node:crypto'
import { SentBefore } from 'discord-digital-twin/src'
import type { Hub } from './hub.ts'
import type { ReplicaReports, Stopped } from './replica-health.ts'
import { readReplicaStatus } from './replica-status.ts'

const HOUR = 3_600_000
const LATE_MS = 6 * HOUR
const AGAIN_MS = 24 * HOUR
// The same old copy must have been seen this long: a clock that was put right, and a computer that
// was off or asleep, give the next copy time to arrive first.
const SEEN_MS = HOUR / 2
const CHECK_MS = 60_000

const why = (name: string, stopped: Stopped | undefined) =>
  !stopped ? 'Nothing says why: what sends it is not running, or still busy with one copy.'
  : stopped.why === 'limit' ? `It has reached its limit of ${Math.round(stopped.bytes / 1e8) / 10} GB and does not go on by itself.`
  : { off: '', away: `${name} does not answer: it is off, asleep or out of reach.`, disk: `The disk of ${name} is full. It goes on by itself once there is room.`, failed: 'Every try since then has failed on this computer.' }[stopped.why]

const long = (ms: number) => ms < 2 * AGAIN_MS ? `${Math.floor(ms / HOUR)} hours` : `${Math.floor(ms / AGAIN_MS)} days`

export class CopyAlarm {
  private timer: NodeJS.Timeout | undefined
  private reports: ReplicaReports = {}
  // Since when this hub has seen each copy as it is, on a clock that nobody sets.
  private seen = new Map<string, { cutAt: number | null; since: number }>()
  private running = false
  private trouble = ''

  constructor(private hub: Hub) {}

  async start() {
    if (!this.hub.options.config.copyAlerts) return
    // What was said of a copy that is late: which one, and how many days it was late then.
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS copy_alarms (copy TEXT PRIMARY KEY, cut_at INTEGER, days INTEGER NOT NULL)')
    this.timer = setInterval(() => void this.check(), CHECK_MS).unref()
  }

  stop() {
    clearInterval(this.timer)
  }

  // now: the time of day; clock: one that only runs forward.
  async check(now = Date.now(), clock = performance.now()) {
    if (this.running) return
    this.running = true
    try {
      await this.look(now, clock)
      this.trouble = ''
    } catch (error) {
      if (String(error) !== this.trouble) console.error('[copies] the thread for copy alerts was not told:', error)
      this.trouble = String(error)
    } finally {
      this.running = false
    }
  }

  private async look(now: number, clock: number) {
    // While it cannot be read, the last one stands and its copies grow old.
    this.reports = (await readReplicaStatus(this.hub.options.paths.root, now)) ?? this.reports
    const db = this.hub.store.db
    const said = new Map((await db.execute('SELECT copy, cut_at, days FROM copy_alarms')).rows.map((r) => [String(r['copy']), { cutAt: r['cut_at'] === null ? null : Number(r['cut_at']), days: Number(r['days']) }]))
    for (const name of said.keys()) if (!this.reports[name] || this.reports[name].stopped?.why === 'off') await db.execute({ sql: 'DELETE FROM copy_alarms WHERE copy = ?', args: [name] })
    for (const [name, { cutAt, stopped }] of Object.entries(this.reports)) {
      if (stopped?.why === 'off') continue
      const known = said.get(name)
      let seen = this.seen.get(name)
      if (!seen || seen.cutAt !== cutAt) this.seen.set(name, seen = { cutAt, since: clock })
      const watched = clock - seen.since
      const age = Math.max(watched, cutAt === null ? 0 : now - cutAt)
      if (age >= LATE_MS && watched >= SEEN_MS) {
        const days = Math.floor((age - LATE_MS) / AGAIN_MS)
        if (known && known.cutAt === cutAt && known.days >= days) continue
        const last = cutAt === null ? `There is no whole live copy of this hub on ${name}.` : `The live copy of this hub on ${name} is ${long(age)} old. The last whole one is from <t:${Math.floor(cutAt / 1000)}:f>.`
        await this.say([name, cutAt, days], `${last} ${why(name, stopped)}`)
        await db.execute({ sql: 'INSERT INTO copy_alarms (copy, cut_at, days) VALUES (?, ?, ?) ON CONFLICT(copy) DO UPDATE SET cut_at = excluded.cut_at, days = excluded.days', args: [name, cutAt, days] })
      } else if (known && cutAt !== null && cutAt !== known.cutAt && age < LATE_MS) {
        await this.say([name, known.cutAt, 'well'], `The live copy of this hub on ${name} is up to date again${known.cutAt === null ? '' : `, after standing still since <t:${Math.floor(known.cutAt / 1000)}:f>`}.`)
        await db.execute({ sql: 'DELETE FROM copy_alarms WHERE copy = ?', args: [name] })
      }
    }
  }

  // Once for each `about`, also when the hub stops between the message and the note of it.
  private async say(about: unknown[], content: string) {
    const nonce = createHash('sha256').update(JSON.stringify(about)).digest('hex').slice(0, 24)
    await this.hub.twin.simulateUserMessage({ channelId: this.hub.options.config.copyAlerts!, userId: this.hub.options.config.botUserId, content, nonce, once: true })
      .catch((error) => { if (!(error instanceof SentBefore)) throw error })
  }
}
