// Plans and keys (docs/plan-usage.md): how much of each limit an agent's login or API key has
// used, as its provider last said. A machine's hub bot reports the accounts it runs on (it holds the
// logins; the hub never sees a token), the hub keeps the last report of each machine, and the hub's
// owner reads them as one list: an account used on several machines is one line. What it has used, a
// limit and its credit are the account's; whether a sign-in works is each machine's own.
// The owner can make an account the one in use, or remove it, on the machines that have it: the hub
// asks each machine's bot (PLAN_ACCOUNT {request, account, action}, by its own id for the account)
// and the bot answers PUT /hub/usage/plans/actions/<request> {ok, error?} after reporting again.

import crypto from 'node:crypto'
import type http from 'node:http'
import { HttpError } from './auth.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { limitWindow, limitWords } from './limit-window.ts'
import { endOn, LoginAlarm, type Login } from './login-news.ts'
import { maskSecrets } from './mask-secrets.ts'
import { EVERY_MODEL, ownLimitOn, theWeek, type OwnLimit } from './own-limit.ts'
import { SignIns } from './sign-ins.ts'

export const PLAN_USAGE_FEATURE = 'plan-usage'
export const PLAN_ACCOUNT_FEATURE = 'plan-account'
export const KEY_LIMIT_FEATURE = 'key-limit'
/** A machine whose bot goes on with another login at the share of the week the owner set (OWN_LIMITS). */
export const OWN_LIMIT_FEATURE = 'own-limit'
const ACTIONS = ['activate', 'remove'] as const
// What a page from before the app asked first shows when it tries its one-tap switch to a key.
const PAID_UNCONFIRMED = 'Reload or reopen the app to switch to an API key'
type Action = (typeof ACTIONS)[number]
// One deadline for every machine asked: a bot that has not answered by then is "timeout".
const ACTION_MS = 15_000
/** `moved_to`: made active over its own limit, the machine went on at once with this account (a line's id). */
export type ActionResult = { machine: string; ok: boolean; error?: string; moved_to?: string }
const STATUSES = ['ok', 'limited', 'credit', 'login', 'unreachable'] as const
// What a machine says of its own sign-in, not of the account. The one that can work again by itself first.
const OUT = ['unreachable', 'login'] as const
type Out = (typeof OUT)[number]
const KINDS = ['plan', 'key'] as const

export type PlanLimit = { id: string; label: string; used: number; limit?: number; unit?: string; window?: number; resets_at?: number | null }
export type PlanAccount = {
  id: string
  provider: string
  kind: (typeof KINDS)[number]
  name: string
  hint?: string
  /** The login's email: the same account saved on two machines is one line. */
  account?: string
  /** Sessions run on it now. */
  active?: boolean
  machines: string[]
  /** The machines whose sessions run on it now (each machine's own report). */
  active_on?: string[]
  /** The machines whose own sign-in of it does not work now; `status` says so only when none works. */
  out?: Array<{ machine: string; status: Out; since?: number }>
  /** Where its sign-in ends within three days: when (`about`: by its age, the provider did not say), and the line that machine goes on with.
   *  `stays`: it has another one, and is set not to go on with it by itself. */
  ends?: Array<{ machine: string; at: number; about?: true; then?: string; stays?: true }>
  status: (typeof STATUSES)[number]
  since?: number
  until?: number | null
  /** What a refusal covers: the limit's name, and the one model when it is not the whole account. */
  limited_by?: { limit?: string; model?: string }
  limits: PlanLimit[]
  spend?: { today: number; month: number; counter?: string }
  /** What the owner wants to spend on this key in a month. It is only shown: nothing stops at it. */
  spend_limit?: { month: number }
  /** How much of its week (per cent) the owner lets agents use: on every machine, and on one by its name. */
  own_limit?: OwnLimit
  /** The machines that go by it, and those where it is reached. */
  own_limit_on?: string[]
  at_own_limit?: string[]
  /** Credit a provider reports for the login (not for API keys: no provider gives a key's balance). */
  balance?: { amount: number; unit?: string }
  /** Paid use beyond the plan: on or off, and this month's use against its cap. */
  extra?: { enabled: boolean; used?: number; limit?: number }
  threads: Array<{ id: string; name: string; working?: boolean }>
  /** It had no room when it was last read, and that refusal has ended since. */
  reset_since?: true
  /** The last refusal: when, for how long (ms, when its end is known), and what it covered. */
  last_limited?: { at: number; ms?: number; limit?: string; model?: string } | null
  read_at: number
}
// What a machine reports: its own accounts, threads by id.
type Reported = Omit<PlanAccount, 'machines' | 'threads' | 'spend_limit' | 'own_limit' | 'own_limit_on' | 'at_own_limit' | 'out' | 'ends'> & { ends_at?: number; ends_about?: true; stays?: true; threads: Array<{ id: string; working?: boolean }> }
// What a machine (by its own spelling) has of an account: the key, or a sign-in, of which an expired one
// can stand beside the new one. `at`: when it said so. `out`: that sign-in does not work now.
type Held = { machine: string; at: number; a: Reported; out?: Out }

const bad = (message: string): never => {
  throw new HttpError(400, message)
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
// Shown text: one line, and never a secret (a bot that sent a whole key by mistake shows as masked).
const text = (v: unknown, name: string) => (typeof v === 'string' && v.trim() ? maskSecrets(v.replace(/\s+/g, ' ').trim()) : bad(`${name} must be text`))
const num = (v: unknown, name: string) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : bad(`${name} must be a number, zero or more`))
const optional = <T>(v: unknown, read: (v: unknown) => T) => (v === undefined || v === null ? undefined : read(v))
const ID = /^[A-Za-z0-9_.:@+-]{1,128}$/

function account(v: unknown): Reported {
  if (!isObj(v)) return bad('accounts must hold objects')
  const id = typeof v['id'] === 'string' && ID.test(v['id']) ? v['id'] : bad('an account id is 1 to 128 of letters, digits and _.:@+-')
  // An id is kept and compared, so it must not be the secret itself: no long unbroken run, as a key or token is.
  if (/[A-Za-z0-9_+-]{32,}/.test(id)) bad('an account id must not be a key or token')
  const limits = (Array.isArray(v['limits']) ? v['limits'] : v['limits'] === undefined ? [] : bad('limits must be a list')).map((l, i): PlanLimit => {
    if (!isObj(l)) return bad('limits must hold objects')
    const limit = optional(l['limit'], (x) => num(x, 'limit.limit'))
    const used = num(l['used'], 'limit.used')
    if (limit === undefined && used > 100) bad('limit.used is a percent (0 to 100) when there is no limit')
    const unit = optional(l['unit'], (x) => text(x, 'limit.unit'))
    const label = text(l['label'], 'limit.label')
    const window = optional(l['window'], (x) => num(x, 'limit.window')) ?? limitWindow(label)
    return { id: typeof l['id'] === 'string' && ID.test(l['id']) ? l['id'] : String(i), label: limitWords(label) ?? label, used, ...(limit !== undefined && { limit }), ...(unit && { unit }), ...(window !== undefined && { window }), ...(l['resets_at'] !== undefined && { resets_at: l['resets_at'] === null ? null : num(l['resets_at'], 'limit.resets_at') }) }
  })
  const spend = optional(v['spend'], (s) => (isObj(s) ? { today: num(s['today'], 'spend.today'), month: num(s['month'], 'spend.month'), ...(typeof s['counter'] === 'string' && s['counter'].length <= 64 && { counter: s['counter'] }) } : bad('spend must be an object')))
  // How long it lasted: said as `ms`, or as its end (`until`).
  const lastLimited = v['last_limited'] === null ? null : optional(v['last_limited'], (s) => {
    if (!isObj(s)) return bad('last_limited must be an object')
    const at = num(s['at'], 'last_limited.at')
    const until = optional(s['until'], (x) => num(x, 'last_limited.until'))
    const ms = optional(s['ms'], (x) => num(x, 'last_limited.ms')) ?? (until !== undefined && until >= at ? until - at : undefined)
    const limit = optional(s['limit'], (x) => text(x, 'last_limited.limit')), model = optional(s['model'], (x) => text(x, 'last_limited.model'))
    return { at, ...(ms !== undefined && { ms }), ...(limit && { limit }), ...(model && { model }) }
  })
  const hint = optional(v['hint'], (x) => text(x, 'hint'))
  const login = optional(v['account'], (x) => text(x, 'account'))
  const limitedBy = optional(v['limited_by'], (s) => {
    if (!isObj(s)) return bad('limited_by must be an object')
    const limit = optional(s['limit'], (x) => text(x, 'limited_by.limit')), model = optional(s['model'], (x) => text(x, 'limited_by.model'))
    return { ...(limit && { limit }), ...(model && { model }) }
  })
  const balance = optional(v['balance'], (s) => {
    if (!isObj(s)) return bad('balance must be an object')
    const unit = optional(s['unit'], (x) => text(x, 'balance.unit'))
    return { amount: num(s['amount'], 'balance.amount'), ...(unit && { unit }) }
  })
  const extra = optional(v['extra'], (s) => {
    if (!isObj(s) || typeof s['enabled'] !== 'boolean') return bad('extra must be {enabled, used?, limit?}')
    const used = optional(s['used'], (x) => num(x, 'extra.used')), limit = optional(s['limit'], (x) => num(x, 'extra.limit'))
    return { enabled: s['enabled'], ...(used !== undefined && { used }), ...(limit !== undefined && { limit }) }
  })
  if (v['active'] !== undefined && typeof v['active'] !== 'boolean') bad('active must be true or false')
  const since = optional(v['since'], (x) => num(x, 'since')), ends = optional(v['ends_at'], (x) => num(x, 'ends_at'))
  const threads = (Array.isArray(v['threads']) ? v['threads'] : v['threads'] === undefined ? [] : bad('threads must be a list')).map((t) => {
    // A thread id alone, or {id, working?}.
    if (typeof t === 'string' && /^\d{1,20}$/.test(t)) return { id: t }
    if (!isObj(t) || typeof t['id'] !== 'string' || !/^\d{1,20}$/.test(t['id'])) return bad('threads must hold thread ids or {id}')
    return { id: t['id'], ...(typeof t['working'] === 'boolean' && { working: t['working'] }) }
  })
  return {
    id,
    provider: text(v['provider'], 'provider'),
    kind: KINDS.find((k) => k === v['kind']) ?? bad(`kind must be one of ${KINDS.join(', ')}`),
    name: text(v['name'], 'name'),
    ...(hint && { hint }),
    ...(login && { account: login }),
    ...(typeof v['active'] === 'boolean' && { active: v['active'] }),
    ...(ends !== undefined && { ends_at: ends, ...(v['ends_about'] === true && { ends_about: true }) }),
    ...(v['stays'] === true && { stays: true }),
    status: STATUSES.find((s) => s === v['status']) ?? bad(`status must be one of ${STATUSES.join(', ')}`),
    ...(since !== undefined && { since }),
    ...(v['until'] !== undefined && { until: v['until'] === null ? null : num(v['until'], 'until') }),
    ...(limitedBy && { limited_by: limitedBy }),
    limits,
    ...(spend && { spend }),
    ...(balance && { balance }),
    ...(extra && { extra }),
    threads,
    ...(lastLimited !== undefined && { last_limited: lastLimited }),
    read_at: optional(v['read_at'], (x) => num(x, 'read_at')) ?? Date.now(),
  }
}

// One line per account: by its login where the machines say it (each machine has its own id for the
// same login), else by id.
const lineOf = (a: Reported) => (a.account ? `${a.provider}\0${a.kind}\0${a.account.toLowerCase()}` : a.id)

// A sign-in that has expired often comes without its account. The address it is saved under says whose it
// is, with the store's number behind a second copy ("sam@example.com (2)"); a masked one says nothing.
const ADDRESS = /^([^\s@…*]+@[^\s@…*.]+(?:\.[^\s@…*.]+)+)(?: \(\d+\))?$/
function withAccount(a: Reported): Reported {
  const account = a.kind === 'plan' && !a.account ? ADDRESS.exec(a.hint ?? '')?.[1] : undefined
  return account ? { ...a, account, hint: account, ...(a.name === a.hint && { name: account }) } : a
}

// A refusal stands until its machine says otherwise, or its time has passed.
const stands = (a: Reported, now: number) => a.status !== 'ok' && !(typeof a.until === 'number' && a.until <= now)
// A key is the same one everywhere: refused on one machine, it is refused.
const signIn = (a: Reported) => (a.kind === 'plan' ? OUT.find((status) => status === a.status) : undefined)
// One whose own end has passed is over, before its machine finds that out (as login-news.ts tells it). By its age alone it may go on.
const ended = (a: Reported, now: number) => a.kind === 'plan' && a.status === 'ok' && a.ends_at !== undefined && !a.ends_about && a.ends_at <= now

const onEach = (held: Held[]) => Map.groupBy(held, (h) => h.machine.toLowerCase())
const spelled = (held: Held[]) => [...new Set(held.map((h) => h.machine))].sort((a, b) => a.localeCompare(b))
// The sign-in to go by: one that works, else one that can again by itself; the newest of those.
const rank = (h: Held) => (h.out ? 1 + OUT.indexOf(h.out) : 0)
const best = (held: Held[]) => held.reduce((a, b) => ((rank(a) - rank(b) || b.a.read_at - a.a.read_at) > 0 ? b : a))
// The report a line has its numbers and its id from: the newest. A sign-in that is out has read nothing
// since, whatever time it gives: it comes after every other, and without numbers after those with some.
const readAt = (a: Reported) => (signIn(a) && !a.limits.length ? 0 : a.read_at)
const newest = (held: Held[]) => held.map((h) => h.a).reduce((a, b) => ((Number(!!signIn(a)) - Number(!!signIn(b)) || readAt(b) - readAt(a)) > 0 ? b : a))

// Under what a key's monthly limit is kept: its line, so that it holds on every machine and is there again
// when the key was away for a while.
const limitKey = (a: Reported) => lineOf(a).replaceAll('\0', '\n')
const LIMIT_MAX = 1_000_000

// A key's spend is each machine's own count of its own runs, by UTC day and month: over the machines
// it is their sum, and a figure from an earlier day or month is not today's or this month's. A machine
// set up again under another name goes on with its own count (`counter`): only its newest report stands.
function spendNow(counts: Array<{ spend: NonNullable<Reported['spend']>; at: number }>, now: number) {
  const day = (t: number) => new Date(t).toISOString().slice(0, 10)
  const today = day(now)
  const own = new Map<unknown, (typeof counts)[number]>()
  for (const c of [...counts].sort((a, b) => a.at - b.at)) own.set(c.spend.counter ?? c, c)
  const sum = { today: 0, month: 0 }
  for (const { spend, at } of own.values()) {
    if (day(at) === today) sum.today += spend.today
    if (day(at).slice(0, 7) === today.slice(0, 7)) sum.month += spend.month
  }
  const cents = (n: number) => Math.round(n * 100) / 100
  return { today: cents(sum.today), month: cents(sum.month) }
}

// Just after a refusal a provider can still read 98 or 99%, a little behind; a reset drops it well below.
// The machines' rotation uses the same number.
const ROOM_BELOW = 95
type Reading = { room: boolean; at: number }

// A limit the provider lifted early (its person used a reset) is over, whatever end the refusal was given:
// a newer reading of that same limit shows room. A refusal of one model is lifted by that model's own
// limit alone, and one of the account that names no limit by all of them. Never read since: it stands.
function lifted(a: Reported, readings: ReadonlyMap<string, Reading>) {
  if (a.status !== 'limited') return false
  const at = a.since ?? a.last_limited?.at ?? a.read_at
  const { limit, model } = a.limited_by ?? {}
  if (model && (!limit || EVERY_MODEL.test(limit))) return false
  const same = limit ? [readings.get(limit)] : [...readings.values()]
  return same.length > 0 && same.every((r) => r !== undefined && r.room && r.at > at)
}

type Answer = { ok: boolean; error?: string; movedTo?: string }

export class PlanUsage {
  // `at`: when the machine sent it, by the hub's clock.
  private reports = new Map<string, { accounts: Reported[]; at: number }>()
  private keyLimits = new Map<string, number>()
  // By the login's line; a machine's own number under its name in lower case.
  private ownLimits = new Map<string, OwnLimit>()
  // What each machine was last told of them.
  private told = new Map<string, string>()
  private actions = new Map<string, { machine: string; done: (answer: Answer) => void }>()

  readonly logins: LoginAlarm
  readonly signIns: SignIns

  constructor(private readonly hub: Hub) {
    this.signIns = new SignIns(hub, {
      line: async (id) => {
        const held = this.lines(await this.machines(), Date.now()).find((held) => newest(held).id === id)
        const a = held && newest(held)
        return a?.kind === 'plan' ? { provider: a.provider, ...(a.account && { account: a.account }) } : undefined
      },
      machine: async (name) => ((await this.machines()).has(name.toLowerCase()) ? name.toLowerCase() : undefined),
      lineOn: async (machine, id) => this.lineOn(await this.machines(), machine, id),
    })
    this.logins = new LoginAlarm(hub, async () => {
      const now = Date.now()
      return [...(await this.machines())].map(([key, machine]) => ({ machine, logins: this.loginsOn(key, now) }))
    })
  }

  private loginsOn(machine: string, now: number): Login[] {
    return (this.reports.get(machine.toLowerCase())?.accounts ?? []).map(withAccount).filter((a) => a.kind === 'plan').map((a) => ({
      line: lineOf(a), provider: a.provider, name: a.account ?? a.hint ?? a.name, ended: a.status === 'login' && stands(a, now), active: a.active === true,
      used: a.active === true || a.threads.length > 0, ...(a.ends_at !== undefined && { ends_at: a.ends_at, ...(a.ends_about && { ends_about: true }) }),
      ...(a.stays && { stays: true }),
    }))
  }

  async init() {
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS plan_usage (machine TEXT PRIMARY KEY, accounts TEXT NOT NULL, at INTEGER NOT NULL)')
    for (const row of (await this.hub.store.db.execute('SELECT machine, accounts, at FROM plan_usage')).rows) this.reports.set(String(row['machine']), { accounts: JSON.parse(String(row['accounts'])) as Reported[], at: Number(row['at']) })
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS key_limits (key TEXT PRIMARY KEY, month REAL NOT NULL)')
    for (const row of (await this.hub.store.db.execute('SELECT key, month FROM key_limits')).rows) this.keyLimits.set(String(row['key']), Number(row['month']))
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS own_limits (login TEXT PRIMARY KEY, limits TEXT NOT NULL)')
    for (const row of (await this.hub.store.db.execute('SELECT login, limits FROM own_limits')).rows) this.ownLimits.set(String(row['login']), JSON.parse(String(row['limits'])) as OwnLimit)
    await this.logins.start()
  }

  // A machine's bot is told what holds for the logins it has, by its own ids for them: all of it as it connects, on
  // a change, and once it reports a login it was not told about. It keeps that, and goes by it without the hub.
  tellOwnLimits(machine: string, always = false) {
    const key = machine.toLowerCase()
    if (!this.hub.queues.hasFeature(key, OWN_LIMIT_FEATURE)) return
    const limits = Object.fromEntries((this.reports.get(key)?.accounts ?? []).map(withAccount).flatMap((a) => {
      const most = a.kind === 'plan' ? ownLimitOn(this.ownLimits.get(limitKey(a)), key) : undefined
      return most === undefined ? [] : [[a.id, most]]
    }))
    const said = JSON.stringify(limits)
    if (!always && this.told.get(key) === said) return
    this.told.set(key, said)
    this.hub.queues.dispatch(key, 'OWN_LIMITS', { limits }, OWN_LIMIT_FEATURE)
  }

  // PUT /hub/usage/plans {accounts}: everything this machine runs on now. It replaces the
  // machine's last report, so an account it no longer has is gone from it.
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    let params: Record<string, string> | null
    if (pathname.startsWith('/hub/usage/sign-ins/')) return this.signIns.handleBot(req, pathname, machine)
    if ((params = match('/hub/usage/plans/actions/:request', pathname)) && req.method === 'PUT') {
      const waiting = this.actions.get(params['request']!)
      if (!waiting || waiting.machine !== machine.toLowerCase()) throw new HttpError(404, 'No account action was asked for under that id')
      const body = await readJson(req)
      if (typeof body['ok'] !== 'boolean') bad('ok must be true or false')
      const error = body['ok'] ? undefined : optional(body['error'], (x) => text(x, 'error').slice(0, 200)) ?? 'failed'
      const movedTo = body['ok'] ? optional(body['moved_to'], (x) => (typeof x === 'string' && ID.test(x) ? x : bad('moved_to must be an account id'))) : undefined
      waiting.done({ ok: body['ok'] as boolean, ...(error && { error }), ...(movedTo && { movedTo }) })
      return {}
    }
    if (pathname !== '/hub/usage/plans' || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const body = await readJson(req)
    const accounts = (Array.isArray(body['accounts']) ? body['accounts'] : bad('accounts must be a list')).map(account)
    if (new Set(accounts.map((a) => a.id)).size !== accounts.length) bad('account ids must differ')
    const key = machine.toLowerCase()
    const at = Date.now()
    this.reports.set(key, { accounts, at })
    await this.hub.store.db.execute({ sql: 'INSERT INTO plan_usage (machine, accounts, at) VALUES (?, ?, ?) ON CONFLICT(machine) DO UPDATE SET accounts = excluded.accounts, at = excluded.at', args: [key, JSON.stringify(accounts), at] })
    this.tellOwnLimits(key)
    this.hub.events.send('USAGE_PLANS', { at }, { hubOwner: true })
    void this.logins.check()
    return { accounts: accounts.length }
  }

  /** Its logins and keys went with it, and what was set for it alone: another computer by that name begins with none of them. */
  async computerGone(name: string) {
    await this.hub.store.db.execute({ sql: 'DELETE FROM plan_usage WHERE machine = ?', args: [name] })
    for (const [login, { all, on }] of [...this.ownLimits]) {
      if (on?.[name] === undefined) continue
      const { [name]: _, ...others } = on
      await this.keepOwnLimit(login, { ...(all !== undefined && { all }), ...(Object.keys(others).length > 0 && { on: others }) })
    }
    this.told.delete(name)
    if (!this.reports.delete(name)) return
    this.hub.events.send('USAGE_PLANS', { at: Date.now() }, { hubOwner: true })
    await this.logins.check()
  }

  // Each machine that still has a bot, by its own spelling ("Studio", "Mac"); reports are kept by the lower-cased name.
  private async machines() {
    return new Map((await this.hub.store.listBots()).filter((b) => !b.revokedAt).map((b) => [b.machine.toLowerCase(), b.machine]))
  }

  // Each account with what those machines have of it: what the owner reads, and what a machine is asked about.
  private lines(active: ReadonlyMap<string, string>, now: number) {
    const held = [...this.reports].flatMap(([key, { accounts, at }]): Held[] => {
      const machine = active.get(key)
      return machine ? accounts.map(withAccount).map((a): Reported => (ended(a, now) ? { ...a, status: 'login', since: a.ends_at! } : a)).map((a) => ({ machine, at, a, out: stands(a, now) ? signIn(a) : undefined })) : []
    })
    return [...Map.groupBy(held, (h) => lineOf(h.a)).values()]
  }

  // Whether a machine's agents go by his own limits. One that is away does as it did: what he set holds there when it is back.
  private readonly goneBy = new Set<string>()
  private goesBy(machine: string) {
    if (this.hub.queues.shows(machine, OWN_LIMIT_FEATURE)) this.goneBy.add(machine)
    else if (this.hub.queues.connected(machine)) this.goneBy.delete(machine)
    return this.goneBy.has(machine)
  }

  // The line's id for what a machine reports under an id of its own.
  private lineOn(active: ReadonlyMap<string, string>, machine: string, id: string) {
    const own = this.reports.get(machine)?.accounts.find((a) => a.id === id)
    const held = own && this.lines(active, Date.now()).find((held) => lineOf(newest(held)) === lineOf(withAccount(own)))
    return held && newest(held).id
  }

  // One list for the owner: an account several machines run on is one line with all of them, its
  // numbers from the machine that read them last. Only machines that still have a bot are counted.
  // `silent`: the computers that never told theirs, so that no account is not taken for none being there.
  async read(): Promise<{ accounts: PlanAccount[]; silent?: string[] }> {
    const now = Date.now()
    const active = await this.machines()
    const lines = this.lines(active, now).map((held) => {
      const readings = new Map<string, Reading>(), threads = new Map<string, { machine: string; working?: boolean }>()
      // The newest report last: a thread that went to another machine is on that one.
      for (const { a, machine } of [...held].sort((x, y) => x.at - y.at)) {
        for (const l of a.limits) {
          if (a.read_at >= (readings.get(l.id)?.at ?? 0)) readings.set(l.id, { room: (l.used / (l.limit || 100)) * 100 < ROOM_BELOW, at: a.read_at })
        }
        for (const thread of a.threads) threads.set(thread.id, { machine, working: thread.working ?? threads.get(thread.id)?.working })
      }
      return { held, readings, threads }
    })
    const ids = [...new Set(lines.flatMap((line) => [...line.threads.keys()]))]
    const names = new Map(ids.length ? (await this.hub.twin.prisma.channel.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((c) => [c.id, c.name ?? '']) : [])
    const idOf = new Map(lines.map(({ held }) => [lineOf(held[0]!.a), newest(held).id])), on = new Map<string, Login[]>()
    for (const m of new Set(lines.flatMap(({ held }) => held.map((h) => h.machine)))) on.set(m, this.loginsOn(m, now))
    const accounts = lines.map(({ held, readings, threads }): PlanAccount => {
      const last = newest(held), first = best(held), using = held.filter((h) => h.a.active === true)
      const { threads: _own, status: _status, since: _since, until: _until, limited_by: _by, active: _active, spend: _spend, ends_at: _ends, ends_about: _about, stays: _stays, ...rest } = last
      // A limit and the credit are the account's, whichever machine met the refusal (not every one tracks them).
      const refused = held.filter((h) => !h.out && stands(h.a, now) && !lifted(h.a, readings)).reduce<Reported | null>((to, { a }) => (!to || a.read_at > to.read_at ? a : to), null)
      // A sign-in is its machine's: one that has expired says nothing of the others, and the line itself says so
      // only when none works.
      const out = [...onEach(held).values()].map(best).flatMap(({ machine, a, out }) => (out ? [{ machine, status: out, ...(a.since !== undefined && { since: a.since }) }] : [])).sort((a, b) => a.machine.localeCompare(b.machine))
      // No refusal stands: usable, also when the newest report is a refusal whose time has passed.
      const state: Pick<Reported, 'status' | 'since' | 'until' | 'limited_by'> = first.out ? { status: first.out, since: first.a.since } : refused ?? (last.status === 'ok' ? last : { status: 'ok' })
      // It had no room when it was last read, and may have some since.
      const since = !first.out && !refused && last.status === 'limited' && !lifted(last, readings)
      const month = last.kind === 'key' ? this.keyLimits.get(limitKey(last)) : undefined
      const ends = last.kind === 'plan' ? spelled(held).flatMap((machine) => {
        const end = endOn(lineOf(last), on.get(machine)!, now)
        return end ? [{ machine, ...end, ...(end.then && { then: idOf.get(end.then)! }) }] : []
      }) : []
      const own = last.kind === 'plan' ? this.ownLimits.get(limitKey(last)) : undefined, week = theWeek(last.limits)
      const goBy = last.kind === 'plan' && week ? spelled(held).filter((m) => this.goesBy(m.toLowerCase())) : []
      const past = week?.resets_at && week.resets_at <= now
      const at = goBy.filter((m) => week && !past && (week.used / (week.limit || 100)) * 100 >= (ownLimitOn(own, m) ?? Infinity))
      const spent = held.flatMap(({ a, at }) => (a.spend ? [{ spend: a.spend, at }] : []))
      return {
        ...rest,
        status: state.status,
        ...(state.since !== undefined && { since: state.since }),
        ...(state.until !== undefined && { until: state.until }),
        ...(state.limited_by && { limited_by: state.limited_by }),
        ...(spent.length > 0 && { spend: spendNow(spent, now) }),
        ...(month !== undefined && { spend_limit: { month } }),
        ...(own && goBy.length > 0 && { own_limit: { ...own, ...(own.on && { on: Object.fromEntries(Object.entries(own.on).map(([m, most]) => [active.get(m) ?? m, most])) }) } }),
        ...(goBy.length > 0 && { own_limit_on: goBy }),
        ...(at.length > 0 && { at_own_limit: at }),
        ...((using.length > 0 || last.active !== undefined) && { active: using.length > 0 }),
        ...(since && { reset_since: true as const }),
        machines: spelled(held),
        ...((using.length > 0 || last.active !== undefined) && { active_on: spelled(using) }),
        ...(out.length > 0 && { out }),
        ...(ends.length > 0 && { ends }),
        // Threads the hub still has; working as the bot said, else as the hub sees the thread.
        threads: [...threads].flatMap(([id, { machine, working }]) => (names.has(id) ? [{ id, name: names.get(id)!, machine, working: working ?? this.hub.sessions.summaryOf(id)?.state === 'busy' }] : [])),
      }
    })
    const silent = (await this.hub.sessions.machines()).filter((m) => m.online !== null && !this.reports.has(m.name.toLowerCase())).map((m) => m.name)
    return { accounts, ...(silent.length > 0 && { silent }) }
  }

  // POST /client/usage/plans/<id>/activate, DELETE /client/usage/plans/<id> {machines?}: <id> is a line's
  // id from read(). Each machine is asked by its own id for that account; the answer has one result per
  // machine, also where it has two sign-ins of it: a working one is made active, all of them are removed.
  // The caller checks the viewer is the hub's owner.
  // A key is billed by use, so making one active also needs `confirmed_paid: true`: the app sends it
  // only from the question it asks first. Held here and not only in the app, because a page from
  // before the app asked still has its one-tap switch; it is refused, and shows the reason.
  async handleClient(req: http.IncomingMessage, pathname: string, userId: string): Promise<{ results: ActionResult[] } | { spend_limit: PlanAccount['spend_limit'] | null } | { own_limit: OwnLimit | null } | undefined> {
    const activate = match('/client/usage/plans/:id/activate', pathname)
    const remove = match('/client/usage/plans/:id', pathname)
    const limit = match('/client/usage/plans/:id/limit', pathname)
    const action: Action | 'limit' | null = limit && req.method === 'PUT' ? 'limit' : activate && req.method === 'POST' ? 'activate' : remove && req.method === 'DELETE' ? 'remove' : null
    if (!action) return undefined
    const id = decodeURIComponent((limit ?? activate ?? remove)!['id']!)
    const body = await readJson(req).catch(() => ({}) as Record<string, unknown>)
    const active = await this.machines()
    const lines = this.lines(active, Date.now())
    // A line's id is that of the machine that read it last: what was opened to type a limit in may still have another
    // machine's. Only for that, and only where no second line has it.
    const by = action === 'limit' ? lines.filter((held) => held.some((h) => h.a.id === id)) : []
    const held = lines.find((held) => newest(held).id === id) ?? (by.length === 1 ? by[0] : undefined)
    if (!held) throw new HttpError(404, 'No account has that id')
    const line = newest(held), holders = onEach(held)
    if (action === 'limit' && line.kind === 'plan') return { own_limit: await this.setOwnLimit(line, body['week'], active, userId) }
    if (action === 'limit') return { spend_limit: await this.setKeyLimit(line, body['month'], userId) }
    if (action === 'activate' && line.kind === 'key' && body['confirmed_paid'] !== true) throw new HttpError(409, PAID_UNCONFIRMED)
    const asked = body['machines'] === undefined || body['machines'] === null ? [...holders.keys()]
      : Array.isArray(body['machines']) && body['machines'].length > 0 && body['machines'].every((m) => typeof m === 'string') ? [...new Set((body['machines'] as string[]).map((m) => m.toLowerCase()))]
      : bad('machines must be a list of machine names')
    const strangers = asked.filter((m) => !holders.has(m))
    if (strangers.length) bad(`${strangers.map((m) => active.get(m) ?? m).join(', ')} does not have this account`)
    const results = await Promise.all(asked.sort().map((machine) => this.askAbout(machine, holders.get(machine)!, action).then(({ movedTo, ...answer }): ActionResult => {
      const now = movedTo && this.lineOn(active, machine, movedTo)
      return { machine: active.get(machine) ?? machine, ...answer, ...(now && { moved_to: now }) }
    })))
    console.log(`[usage] ${userId} ${action} ${id} on ${results.map((r) => `${r.machine}: ${r.ok ? 'ok' : r.error}`).join(', ')}`)
    return { results }
  }

  // PUT /client/usage/plans/<id>/limit {month}: dollars a month, or null for none.
  private async setKeyLimit(a: Reported, month: unknown, userId: string) {
    if (a.kind !== 'key') bad('Only an API key has a monthly limit')
    if (month !== null && !(typeof month === 'number' && month >= 0.01 && month <= LIMIT_MAX)) bad(`month must be dollars, from 0.01 to ${LIMIT_MAX}, or null for no limit`)
    const key = limitKey(a), next = month === null ? null : Math.round((month as number) * 100) / 100
    if (next === null) await this.hub.store.db.execute({ sql: 'DELETE FROM key_limits WHERE key = ?', args: [key] })
    else await this.hub.store.db.execute({ sql: 'INSERT INTO key_limits (key, month) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET month = excluded.month', args: [key, next] })
    if (next === null) this.keyLimits.delete(key)
    else this.keyLimits.set(key, next)
    console.log(`[usage] ${userId} ${next === null ? 'took the monthly limit off' : 'set a monthly limit on'} ${a.id}`)
    this.hub.events.send('USAGE_PLANS', { at: Date.now() }, { hubOwner: true })
    return next === null ? null : { month: next }
  }

  // PUT /client/usage/plans/<id>/limit {week: {all?, on?: {<machine>: n | null}} | null}: whole per cents of the week.
  // Without `all` there is none for every machine; a machine that is not named keeps its own (it may be away).
  private async setOwnLimit(a: Reported, week: unknown, active: ReadonlyMap<string, string>, userId: string) {
    const share = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 100 ? v : bad('A limit is a whole per cent, from 1 to 100'))
    if (week !== null && !isObj(week)) bad('week must be {all?, on?} or null')
    const asked = (week ?? {}) as Record<string, unknown>
    const all = optional(asked['all'], share), key = limitKey(a), kept = new Map(week === null ? [] : Object.entries(this.ownLimits.get(key)?.on ?? {}))
    for (const [m, v] of Object.entries(optional(asked['on'], (x) => (isObj(x) ? x : bad('on must be an object'))) ?? {})) {
      const machine = active.has(m.toLowerCase()) ? m.toLowerCase() : bad('No machine has that name')
      if (v === null) kept.delete(machine)
      else kept.set(machine, share(v))
    }
    const on = [...kept]
    const next: OwnLimit | null = all === undefined && !on.length ? null : { ...(all !== undefined && { all }), ...(on.length > 0 && { on: Object.fromEntries(on) }) }
    await this.keepOwnLimit(key, next ?? {})
    console.log(`[usage] ${userId} ${next ? 'set a limit of their own on' : 'took their own limit off'} ${a.id}`)
    for (const machine of active.keys()) this.tellOwnLimits(machine)
    this.hub.events.send('USAGE_PLANS', { at: Date.now() }, { hubOwner: true })
    return next
  }

  private async keepOwnLimit(login: string, next: OwnLimit) {
    if (next.all === undefined && !next.on) {
      await this.hub.store.db.execute({ sql: 'DELETE FROM own_limits WHERE login = ?', args: [login] })
      this.ownLimits.delete(login)
    } else {
      await this.hub.store.db.execute({ sql: 'INSERT INTO own_limits (login, limits) VALUES (?, ?) ON CONFLICT(login) DO UPDATE SET limits = excluded.limits', args: [login, JSON.stringify(next)] })
      this.ownLimits.set(login, next)
    }
  }

  // Agents put on an expired sign-in stop, so no machine is asked for that.
  private async askAbout(machine: string, own: Held[], action: Action): Promise<Answer> {
    if (action === 'remove') {
      const answers = await Promise.all(own.map((h) => this.ask(machine, h.a.id, action)))
      return answers.find((answer) => !answer.ok) ?? { ok: true }
    }
    const { a, out } = best(own)
    return out === 'login' ? { ok: false, error: 'signed-out' } : this.ask(machine, a.id, action)
  }

  private ask(machine: string, account: string, action: Action): Promise<Answer> {
    if (!this.hub.queues.hasFeature(machine, PLAN_ACCOUNT_FEATURE)) {
      return Promise.resolve({ ok: false, error: this.hub.queues.connected(machine) ? 'unsupported' : 'offline' })
    }
    const request = crypto.randomBytes(9).toString('base64url')
    return new Promise((resolve) => {
      const timer = setTimeout(() => (this.actions.delete(request), resolve({ ok: false, error: 'timeout' })), ACTION_MS)
      this.actions.set(request, { machine, done: (answer) => (clearTimeout(timer), this.actions.delete(request), resolve(answer)) })
      if (this.hub.queues.dispatch(machine, 'PLAN_ACCOUNT', { request, account, action }, PLAN_ACCOUNT_FEATURE) === 0) {
        clearTimeout(timer)
        this.actions.delete(request)
        resolve({ ok: false, error: 'offline' })
      }
    })
  }
}
