// Plans and keys (docs/plan-usage.md): how much of each limit an agent's login or API key has
// used, as its provider last said. A machine's hub bot reports the accounts it runs on (it holds the
// logins; the hub never sees a token), the hub keeps the last report of each machine, and the hub's
// owner reads them as one list: an account used on several machines is one line.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { maskSecrets } from './workspace-board.ts'

export const PLAN_USAGE_FEATURE = 'plan-usage'
const STATUSES = ['ok', 'limited', 'credit', 'login', 'unreachable'] as const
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
  status: (typeof STATUSES)[number]
  since?: number
  until?: number | null
  /** What a refusal covers: the limit's name, and the one model when it is not the whole account. */
  limited_by?: { limit?: string; model?: string }
  limits: PlanLimit[]
  spend?: { today: number; month: number }
  /** Credit a provider reports for the login (not for API keys: no provider gives a key's balance). */
  balance?: { amount: number; unit?: string }
  /** Paid use beyond the plan: on or off, and this month's use against its cap. */
  extra?: { enabled: boolean; used?: number; limit?: number }
  threads: Array<{ id: string; name: string; working?: boolean }>
  /** The last refusal: when, for how long (ms, when its end is known), and what it covered. */
  last_limited?: { at: number; ms?: number; limit?: string; model?: string } | null
  read_at: number
}
// What a machine reports: its own accounts, threads by id.
type Reported = Omit<PlanAccount, 'machines' | 'threads'> & { threads: Array<{ id: string; working?: boolean }> }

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
    const window = optional(l['window'], (x) => num(x, 'limit.window'))
    return { id: typeof l['id'] === 'string' && ID.test(l['id']) ? l['id'] : String(i), label: text(l['label'], 'limit.label'), used, ...(limit !== undefined && { limit }), ...(unit && { unit }), ...(window !== undefined && { window }), ...(l['resets_at'] !== undefined && { resets_at: l['resets_at'] === null ? null : num(l['resets_at'], 'limit.resets_at') }) }
  })
  const spend = optional(v['spend'], (s) => (isObj(s) ? { today: num(s['today'], 'spend.today'), month: num(s['month'], 'spend.month') } : bad('spend must be an object')))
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
  const since = optional(v['since'], (x) => num(x, 'since'))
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

export class PlanUsage {
  private reports = new Map<string, Reported[]>()

  constructor(private readonly hub: Hub) {}

  async init() {
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS plan_usage (machine TEXT PRIMARY KEY, accounts TEXT NOT NULL, at INTEGER NOT NULL)')
    for (const row of (await this.hub.store.db.execute('SELECT machine, accounts FROM plan_usage')).rows) this.reports.set(String(row['machine']), JSON.parse(String(row['accounts'])) as Reported[])
  }

  // PUT /hub/usage/plans {accounts}: everything this machine runs on now. It replaces the
  // machine's last report, so an account it no longer has is gone from it.
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    if (pathname !== '/hub/usage/plans' || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const body = await readJson(req)
    const accounts = (Array.isArray(body['accounts']) ? body['accounts'] : bad('accounts must be a list')).map(account)
    if (new Set(accounts.map((a) => a.id)).size !== accounts.length) bad('account ids must differ')
    const key = machine.toLowerCase()
    this.reports.set(key, accounts)
    await this.hub.store.db.execute({ sql: 'INSERT INTO plan_usage (machine, accounts, at) VALUES (?, ?, ?) ON CONFLICT(machine) DO UPDATE SET accounts = excluded.accounts, at = excluded.at', args: [key, JSON.stringify(accounts), Date.now()] })
    this.hub.events.send('USAGE_PLANS', { at: Date.now() }, { hubOwner: true })
    return { accounts: accounts.length }
  }

  // One list for the owner: an account several machines run on is one line with all of them, its
  // numbers from the machine that read them last. Only machines that still have a bot are counted.
  async read(): Promise<{ accounts: PlanAccount[] }> {
    // Each machine by its own spelling ("Studio", "Mac"); reports are kept by the lower-cased name.
    const active = new Map((await this.hub.store.listBots()).filter((b) => !b.revokedAt).map((b) => [b.machine.toLowerCase(), b.machine]))
    // One line per account: by its login where the machines say it (each machine has its own id
    // for the same login), else by id.
    const key = (a: Reported) => (a.account ? `${a.provider}\0${a.kind}\0${a.account.toLowerCase()}` : a.id)
    const merged = new Map<string, { newest: Reported; refused: Reported | null; active: boolean; machines: Set<string>; threads: Map<string, boolean | undefined> }>()
    const now = Date.now()
    for (const [machine, accounts] of this.reports) {
      if (!active.has(machine)) continue
      for (const reported of accounts) {
        const entry = merged.get(key(reported)) ?? { newest: reported, refused: null, active: false, machines: new Set<string>(), threads: new Map<string, boolean | undefined>() }
        if (reported.read_at > entry.newest.read_at) entry.newest = reported
        // A refusal is the account's, whichever machine met it (not every machine tracks them):
        // it stands until that machine says otherwise or its time has passed.
        const stands = reported.status !== 'ok' && !(typeof reported.until === 'number' && reported.until <= now)
        if (stands && (!entry.refused || reported.read_at > entry.refused.read_at)) entry.refused = reported
        entry.active ||= reported.active === true
        entry.machines.add(machine)
        for (const thread of reported.threads) entry.threads.set(thread.id, thread.working ?? entry.threads.get(thread.id))
        merged.set(key(reported), entry)
      }
    }
    const ids = [...new Set([...merged.values()].flatMap((entry) => [...entry.threads.keys()]))]
    const names = new Map(ids.length ? (await this.hub.twin.prisma.channel.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((c) => [c.id, c.name ?? '']) : [])
    const accounts = [...merged.values()].map(({ newest, refused, active: used, machines, threads }): PlanAccount => {
      const { threads: _own, status: _status, since: _since, until: _until, limited_by: _by, active: _active, ...rest } = newest
      // No refusal stands: usable, also when the newest report is a refusal whose time has passed.
      const state: Pick<Reported, 'status' | 'since' | 'until' | 'limited_by'> = refused ?? (newest.status === 'ok' ? newest : { status: 'ok' })
      return {
        ...rest,
        status: state.status,
        ...(state.since !== undefined && { since: state.since }),
        ...(state.until !== undefined && { until: state.until }),
        ...(state.limited_by && { limited_by: state.limited_by }),
        ...((used || newest.active !== undefined) && { active: used }),
        machines: [...machines].map((m) => active.get(m) ?? m).sort((a, b) => a.localeCompare(b)),
        // Threads the hub still has; working as the bot said, else as the hub sees the thread.
        threads: [...threads].flatMap(([id, working]) => (names.has(id) ? [{ id, name: names.get(id)!, working: working ?? this.hub.sessions.summaryOf(id)?.state === 'busy' }] : [])),
      }
    })
    return { accounts }
  }
}
