// When a login ends (docs/plan-usage.md). A provider ends one some weeks after its sign-in, however often it is renewed;
// each machine has a sign-in of its own. What a machine goes on with then is worked out here, for the pages; and where it
// has nothing to go on with, its owner is told once: only then is there something for him to do.
import { createHash } from 'node:crypto'
import type { Hub } from './hub.ts'

const HOUR = 3_600_000, DAY = 24 * HOUR
/** Said on the pages from so long before. */
export const SAID_MS = 3 * DAY
const LAST_MS = DAY
// Settled for less than this, it is the same news when it is back: a bot that starts reports in pieces.
const SAME_MS = HOUR
const EVERY_MS = 5 * 60_000

/** One login as a machine has it. `line`: the account, the same on every machine. `stays`: its bot is set not to go on with
 *  another one by itself when this one ends. In what is told of it, only where there is another one. */
export type Login = { line: string; provider: string; name: string; ended: boolean; active: boolean; used: boolean; ends_at?: number; ends_about?: boolean; stays?: boolean }
export type LoginNews = { id: string; provider: string; name: string; machines: string[]; at: number; ends_at?: number; ends_about?: boolean; stays?: boolean }

const until = (l: Login) => l.ends_at ?? Infinity
// By its age alone it may go on for a day or two more: such a one has ended when its machine says so.
const over = (l: Login, now: number) => l.ended || (!l.ends_about && until(l) <= now)
// A new sign-in stands beside the old one of the same account until that one is removed: the one that lasts is the account's.
// A machine that stays goes on with neither by itself: there it is the one in use.
const lasting = (mine: readonly Login[], now: number) =>
  [...Map.groupBy(mine, (l) => l.line).values()].map((same) => same.find((l) => l.active && l.stays) ?? same.reduce((a, b) => (Number(over(a, now)) - Number(over(b, now)) || until(b) - until(a)) > 0 ? b : a))

/** When this login ends on a machine, and what its agents use then; nothing while that is more than three days off. */
export function endOn(line: string, all: readonly Login[], now: number): { at: number; about?: true; then?: string; stays?: true } | undefined {
  const mine = lasting(all, now), it = mine.find((l) => l.line === line)
  if (!it || over(it, now) || until(it) <= now || until(it) - now > SAID_MS) return undefined
  const then = (it.stays ? all : mine).filter((l) => l !== it && l.provider === it.provider && !over(l, now) && until(l) > until(it))
    .sort((a, b) => Number(b.active) - Number(a.active) || (until(b) > until(a) ? 1 : until(b) < until(a) ? -1 : 0))[0]
  return { at: it.ends_at!, ...(it.ends_about && { about: true }), ...(then && (it.stays ? { stays: true } : { then: then.line })) }
}

/** The logins of a machine it needs him for: each maker its agents use whose logins have all ended, or end within a day. */
export function needed(all: readonly Login[], now: number): Login[] {
  return [...Map.groupBy(lasting(all, now), (l) => l.provider).values()].flatMap((every) => {
    if (!every.some((l) => l.used)) return []
    const own = every.filter((l) => l.active && l.stays), logins = own.length ? own : every
    const left = logins.filter((l) => !over(l, now))
    if (left.some((l) => until(l) - now > LAST_MS)) return []
    const of = left.length ? left : logins.some((l) => l.active) ? logins.filter((l) => l.active) : logins
    const one = of.reduce((a, b) => (until(b) > until(a) ? b : a))
    return [one.stays && !all.some((l) => l !== one && l.provider === one.provider && !over(l, now)) ? { ...one, stays: false } : one]
  })
}

const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]!)

export class LoginAlarm {
  // By account: since when, and when it was settled.
  private told = new Map<string, { at: number; settled?: number }>()
  private news: LoginNews[] = []
  private timer: NodeJS.Timeout | undefined
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly hub: Hub, private readonly fleet: () => Promise<Array<{ machine: string; logins: Login[] }>>) {}

  async start() {
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS login_news (login TEXT PRIMARY KEY, at INTEGER NOT NULL, settled INTEGER)')
    for (const r of (await this.hub.store.db.execute('SELECT login, at, settled FROM login_news')).rows) this.told.set(String(r['login']), { at: Number(r['at']), ...(r['settled'] !== null && { settled: Number(r['settled']) }) })
    this.timer = setInterval(() => void this.check(), EVERY_MS).unref()
    void this.check()
  }

  stop() {
    clearInterval(this.timer)
  }

  /** What waits for him now, for the hub's owner alone. */
  current(): readonly LoginNews[] {
    return this.news
  }

  /** After each report, and as time passes. */
  check(now = Date.now()): Promise<void> {
    return (this.queue = this.queue.then(() => this.look(now)).catch((error) => console.error('[usage] the logins that end were not looked at:', error)))
  }

  private async look(now: number) {
    const db = this.hub.store.db, was = JSON.stringify(this.news)
    const waits = new Map<string, { of: Login; machines: string[]; here: boolean }>()
    for (const { machine, logins } of await this.fleet()) for (const of of needed(logins, now)) {
      const one = waits.get(of.line) ?? { of, machines: [], here: false }
      one.machines.push(machine)
      if (of.stays) one.of = { ...one.of, stays: true }
      // One that is off can do nothing with a new sign-in: it is told once it is back.
      one.here ||= this.hub.inbox.online(machine)
      waits.set(of.line, one)
    }
    for (const [line, told] of this.told) {
      if (waits.has(line)) continue
      if (told.settled === undefined) {
        this.told.set(line, { ...told, settled: now })
        await db.execute({ sql: 'UPDATE login_news SET settled = ? WHERE login = ?', args: [now, line] })
      } else if (now - told.settled > SAME_MS) {
        this.told.delete(line)
        await db.execute({ sql: 'DELETE FROM login_news WHERE login = ?', args: [line] })
      }
    }
    const fresh: string[] = []
    for (const [line, { here }] of waits) {
      const told = this.told.get(line)
      if (told ? told.settled === undefined : !here) continue
      const again = told && now - told.settled! <= SAME_MS, at = again ? told.at : now
      this.told.set(line, { at })
      // Before he is told: a hub that stops in between does not tell him twice.
      await db.execute({ sql: 'INSERT INTO login_news (login, at) VALUES (?, ?) ON CONFLICT(login) DO UPDATE SET at = excluded.at, settled = NULL', args: [line, at] })
      if (!again) fresh.push(line)
    }
    const idOf = (line: string) => createHash('sha256').update(line).digest('hex').slice(0, 16)
    this.news = [...waits].flatMap(([line, { of, machines }]): LoginNews[] => {
      const told = this.told.get(line)
      const ends = !over(of, now) && { ends_at: of.ends_at!, ...(of.ends_about && { ends_about: true }) }
      return told ? [{ id: idOf(line), provider: of.provider, name: of.name, machines: machines.sort((a, b) => a.localeCompare(b)), at: told.at, ...ends, ...(of.stays && { stays: true }) }] : []
    }).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
    if (JSON.stringify(this.news) !== was) this.hub.events.send('LOGIN_NEWS', { news: this.news }, { hubOwner: true })
    for (const line of fresh) {
      const one = this.news.find((n) => n.id === idOf(line))!
      await this.hub.notifications.tellOwner({
        title: `Sign in to ${one.provider} again`,
        body: `${one.name} ${one.ends_at ? 'ends within a day' : 'has ended'}. ${one.stays ? `Sign in, or choose another login, on ${listed(one.machines)}.` : `${listed(one.machines)} ${one.machines.length > 1 ? 'have' : 'has'} no other ${one.provider} login.`}`,
        tag: `login:${one.id}`,
        url: '/#/x/usage',
      }, () => this.news.some((n) => n.id === one.id))
    }
  }
}
