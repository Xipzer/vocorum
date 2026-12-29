// Limits: how much of each limit an agent's login or API key has used, as its provider last
// reported it. The rules the page draws from: which state an account is in, which come first,
// when a limit would run out at the pace so far, and the words for each.

export type PlanLimit = {
  id: string
  label: string
  /** Percent used (0 to 100) when there is no `limit`; else a count out of `limit`. */
  used: number
  limit?: number
  /** What a counted limit counts: "requests", "tokens". */
  unit?: string
  /** How long the limit's window is, in ms; with `resets_at` it says how far through it is. */
  window?: number
  resets_at?: number | null
  /** Set by `asOf` on a limit that has reset since: when it was last read. What is used now is not known. */
  last_read?: number
}

export type PlanAccount = {
  id: string
  /** Who the plan or key is with: "Claude", "ChatGPT". */
  provider: string
  kind: 'plan' | 'key'
  /** The plan's name or the key's label: "Max", "Pro", "Agents key". */
  name: string
  /** A masked key or login, never the secret: "sk-…4f2a". */
  hint?: string
  /** The login's email. */
  account?: string
  /** Sessions run on it now. */
  active?: boolean
  /** The machines whose agents use it now (each machine's own report), by the names in `machines`. */
  active_on?: string[]
  machines: string[]
  /** The machines whose own sign-in of it does not work now; `status` says so only when none works. */
  out?: Array<{ machine: string; status: 'login' | 'unreachable'; since?: number }>
  /** Where its sign-in ends within three days: when (`about`: by its age), and the login (an id) that machine goes on with. */
  ends?: Array<{ machine: string; at: number; about?: true; then?: string; stays?: true }>
  /** What the provider last said: usable, refused for a limit, out of credit (known only once a
   *  call has failed for it), needing a new sign-in, or its token service not answering. */
  status: 'ok' | 'limited' | 'credit' | 'login' | 'unreachable'
  since?: number
  /** When a refused account is usable again, if the provider said. */
  until?: number | null
  /** What a refusal covers: the limit's name, and the one model when it is not the whole account. */
  limited_by?: { limit?: string; model?: string }
  limits: PlanLimit[]
  /** What a key's agents spent, by each machine's own count of its runs, and the amount set for the month. */
  spend?: { today?: number; month?: number; unit?: string }
  spend_limit?: { month: number; unit?: string }
  /** How much of its week agents may use before they go on with another login: on every machine, and on one by its name. */
  own_limit?: OwnLimit
  /** The machines that go by it, and those where it is reached. */
  own_limit_on?: string[]
  at_own_limit?: string[]
  /** Credit a provider reports for a login. No provider gives an API key's balance or spend. */
  balance?: { amount: number; unit?: string }
  /** Paid use beyond the plan: on or off, and this month's use against its cap. */
  extra?: { enabled: boolean; used?: number; limit?: number }
  /** `machine`: where each runs, by the names in `machines`; an older hub does not say. */
  threads: Array<{ id: string; name: string; working?: boolean; machine?: string }>
  /** The last refusal: when, for how long (when its end is known), and what it covered. */
  last_limited?: { at: number; ms?: number; limit?: string; model?: string } | null
  /** When these numbers were read. */
  read_at: number
  /** Set by `asOf`: it had no room when last read, and its limit has reset since. */
  reset_since?: true
}

import { duration } from '../../src/duration.ts'
import { limitWords } from '../../src/limit-window.ts'
import { agoIn, clock, dayMonth, daysOff, formatted, timeLeft } from './time-format.ts'
import { ownLimitOn, theWeek, type OwnLimit } from '../../src/own-limit.ts'
import { makerName, makerOf, type Maker } from './makers.ts'

export type PlanState = 'stopped' | 'close' | 'ok'

/** From this share of a limit on, an account is close to it. */
export const CLOSE = 80

export const share = (l: PlanLimit) => Math.max(0, Math.min(100, l.limit ? (l.used / l.limit) * 100 : l.used))

/** What a limit measures: one for some hours or a day, or the long one, which one that does not say its length counts as. */
export const limitMeasure = (l: PlanLimit) => (l.window && l.window < 2 * 86_400_000 ? 'session' : 'week')

/** A share as a whole number: 100 is said only of a limit that is reached. */
export const whole = (used: number) => (used >= 100 ? 100 : Math.min(99, Math.round(used)))

/** The limit nearest its end, or null when the account reports none. */
export const tightest = (a: PlanAccount) => a.limits.reduce<PlanLimit | null>((best, l) => (!best || share(l) > share(best) ? l : best), null)

// Nothing is used of it and it would end a whole window from when it was read: it begins with the first use, so it has no end yet.
const BEGUN = 5 * 60_000
const unbegun = (l: PlanLimit, read: number) => l.used === 0 && !!l.window && !!l.resets_at && l.window > BEGUN && l.resets_at - read > l.window - BEGUN

/** What a report says as of `now`: a limit past its reset starts again unused, and a refusal past its
 *  end no longer stands. That is worked out, not read: what is used since is not known, so such a limit
 *  says when it was last read instead of a number. */
export function asOf(accounts: PlanAccount[], now: number): PlanAccount[] {
  const past = (at: number | null | undefined) => typeof at === 'number' && at <= now
  return accounts.map((told) => {
    const a = told.limits.some((l) => unbegun(l, told.read_at)) ? { ...told, limits: told.limits.map((l) => (unbegun(l, told.read_at) ? { ...l, resets_at: null } : l)) } : told
    const refused = a.status !== 'ok' && past(a.until)
    if (!refused && !a.limits.some((l) => past(l.resets_at))) return a
    const { since, until, limited_by, ...rest } = a
    return {
      ...rest,
      ...((refused || a.limits.some((l) => past(l.resets_at) && share(l) >= 100)) && { reset_since: true as const }),
      ...(refused ? { status: 'ok' as const } : { ...(since !== undefined && { since }), ...(until !== undefined && { until }), ...(limited_by && { limited_by }) }),
      limits: a.limits.map((l) => (past(l.resets_at) ? { ...l, used: 0, resets_at: null, last_read: a.read_at } : l)),
    }
  })
}

/** When `asOf` next says something new, or null. */
export function changesAt(accounts: PlanAccount[], now: number): number | null {
  const times = accounts.flatMap((a) => [...(a.status !== 'ok' ? [a.until] : []), ...a.limits.map((l) => l.resets_at)]).filter((t): t is number => typeof t === 'number' && t > now)
  return times.length ? Math.min(...times) : null
}

/** A model as he says it: "Fable" for claude-fable-5-2. */
export const modelWord = (id: string) => id.replace(/^claude-/i, '').split(/[- ]/)[0]!.replace(/^./, (c) => c.toUpperCase())

/** Refused for one model only: the rest of the account still works. */
export const partly = (a: PlanAccount) => a.status === 'limited' && Boolean(a.limited_by?.model)

export function stateOf(a: PlanAccount): PlanState {
  if (partly(a)) return 'close'
  if (a.status !== 'ok') return 'stopped'
  if (atOwnLimit(a)) return 'ok'
  const t = tightest(a)
  return t && whole(share(t)) >= CLOSE ? 'close' : 'ok'
}

/** How much of its monthly limit a key has spent, in per cent; past 100 when it is over. Nothing stops there. */
export const capShare = (a: PlanAccount) => (a.kind === 'key' && a.spend?.month !== undefined && a.spend_limit ? (a.spend.month / a.spend_limit.month) * 100 : null)
const overCap = (a: PlanAccount) => (capShare(a) ?? 0) >= 100

/** The one limit his own is counted on. */
export const week = (a: PlanAccount) => theWeek(a.limits)
/** The per cent that holds for a login on a machine; without one, where it is the same on all it is saved on. */
export function ownLimit(a: PlanAccount, machine?: string): number | undefined {
  if (machine) return ownLimitOn(a.own_limit, machine)
  const each = new Set((a.own_limit_on ?? []).map((m) => ownLimitOn(a.own_limit, m)))
  return each.size === 1 ? [...each][0] : undefined
}
/** Every per cent that holds for it on some machine, for the marks on its bar. */
export const ownLimits = (a: PlanAccount) => [...new Set((a.own_limit_on ?? []).flatMap((m) => ownLimitOn(a.own_limit, m) ?? []))]
/** At his own limit there; without a machine, on every one it is saved on. Agents pass it over, nothing is wrong with it.
 *  Not once the week has started again since it was read. */
export function atOwnLimit(a: PlanAccount, machine?: string): boolean {
  const at = week(a)?.last_read === undefined ? a.at_own_limit ?? [] : []
  return machine ? at.includes(machine) : at.length > 0 && a.machines.every((m) => at.includes(m))
}

/** Known to have room: not at a limit when last read, whatever has reset since, nor past an amount or a share he set. */
export const hasRoom = (a: PlanAccount) => stateOf(a) !== 'stopped' && !a.reset_since && !overCap(a) && !atOwnLimit(a)

/** Computers in the order the app lists them everywhere (`fleet`); one that is not in it comes after them, by name. */
export function inFleetOrder(machines: string[], fleet: readonly string[]): string[] {
  const place = new Map(fleet.map((name, i) => [name.toLowerCase(), i])), at = (m: string) => place.get(m.toLowerCase()) ?? fleet.length
  return [...machines].sort((a, b) => at(a) - at(b) || a.localeCompare(b))
}
/** Each account with its computers in that order. */
export const placed = (accounts: PlanAccount[], fleet: readonly string[]) => accounts.map((a) => ({ ...a, machines: inFleetOrder(a.machines, fleet), ...(a.active_on && { active_on: inFleetOrder(a.active_on, fleet) }), ...(a.own_limit_on && { own_limit_on: inFleetOrder(a.own_limit_on, fleet) }) }))

/** What a share of 100 says by itself. */
export const stateAt = (used: number): PlanState => (used >= 100 ? 'stopped' : whole(used) >= CLOSE ? 'close' : 'ok')
export const limitState = (l: PlanLimit): PlanState => stateAt(share(l))

const RANK: Record<PlanState, number> = { stopped: 0, close: 1, ok: 2 }

/** What cannot be used first, then the nearest to a limit. */
export function inOrder(accounts: PlanAccount[]): PlanAccount[] {
  const near = (a: PlanAccount) => {
    const t = tightest(a)
    return t ? share(t) : 0
  }
  return [...accounts].sort((a, b) => RANK[stateOf(a)] - RANK[stateOf(b)] || near(b) - near(a) || a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name))
}

/** How far through its window a limit is, 0 to 1; null when it has no window or no reset time. */
export function elapsed(l: PlanLimit, now: number): number | null {
  if (!l.window || !l.resets_at) return null
  return Math.max(0, Math.min(1, 1 - (l.resets_at - now) / l.window))
}

// A forecast needs a window long enough to act on, and enough of it gone to mean something.
const FORECAST_MIN_WINDOW = 3_600_000
const FORECAST_MIN_ELAPSED = 0.1
const FORECAST_MARGIN = 5 * 60_000

/** When the limit would be reached at the pace so far, if that is before it resets; else null. */
export function runsOutAt(l: PlanLimit, now: number): number | null {
  const gone = elapsed(l, now)
  const used = share(l)
  if (gone === null || !l.window || !l.resets_at || l.window < FORECAST_MIN_WINDOW || gone < FORECAST_MIN_ELAPSED || used <= 0 || used >= 100) return null
  const start = l.resets_at - l.window
  const full = start + ((now - start) * 100) / used
  return full < l.resets_at - FORECAST_MARGIN ? full : null
}

// --- words

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()

// A weekday names one day only while it is not this day of last week or the next.
const weekdayTells = (t: number, now: number) => Math.abs(daysOff(t, now)) < 7

/** A moment by the clock: "14:20" today, "tomorrow 09:00", "Mon 09:00", "12 Dec". */
export function moment(t: number, now: number): string {
  if (sameDay(t, now)) return clock(t)
  if (daysOff(t, now) === 1) return `tomorrow ${clock(t)}`
  if (daysOff(t, now) === -1) return `yesterday ${clock(t)}`
  const d = new Date(t)
  if (weekdayTells(t, now)) return `${formatted(d, 'weekday')} ${clock(t)}`
  return dayMonth(d)
}

/** When its sign-in ends, on `machine` or first of all: "Ends Sun 14:20", by the day alone where only its age says so. */
export function endsText(a: PlanAccount, now: number, machine?: string): string {
  const end = (a.ends ?? []).filter((e) => e.at > now && (!machine || e.machine === machine)).sort((x, y) => x.at - y.at)[0]
  return end ? endWords(end, now) : ''
}
export const endWords = ({ at, about }: { at: number; about?: true }, now: number) => {
  const when = moment(at, now)
  return `Ends ${about ? (sameDay(at, now) ? 'today' : when.replace(/ \d\d?[:.].*$/, '')) : when}`
}
/** The same in the fewest letters, for a narrow column: "14:20" today, "Mon 09:00" within the week, "12 Dec". */
export function shortMoment(t: number, now: number): string {
  if (sameDay(t, now)) return clock(t)
  const d = new Date(t)
  return weekdayTells(t, now) ? `${formatted(d, 'weekday')} ${clock(t)}` : dayMonth(d)
}

/** A limit counted afresh every minute has no reset worth telling, and no pace. */
export const rolling = (l: PlanLimit) => (l.window ?? 0) > 0 && l.window! <= 60_000

/** When a limit starts again, in words and by the clock: "resets in 2h 10m" and "16:52"; "back in 38m" once it is spent. */
export function resets(l: PlanLimit, now: number): { words: string; at: string } | null {
  if (rolling(l)) return { words: 'each minute', at: '' }
  if (l.last_read !== undefined) return { words: `Reset · read ${agoIn(l.last_read, now)}`, at: '' }
  // A window that has not started (nothing used in it yet) has no reset to tell.
  if (!l.resets_at) return l.window && share(l) === 0 ? { words: 'not used yet', at: '' } : null
  if (l.resets_at <= now) return null
  return { words: `${share(l) >= 100 ? 'back' : 'resets'} in ${timeLeft(l.resets_at - now)}`, at: moment(l.resets_at, now) }
}

const short = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n))

/** How much is used and how much is left: "62% used · 38% left", or in a counted limit's own numbers. */
export function usedLeft(l: PlanLimit): { used: string; left: string } {
  if (l.limit) return { used: `${short(l.used)} of ${short(l.limit)}`, left: `${short(Math.max(0, l.limit - l.used))} left` }
  // Its limit has reset since: nothing is known of it but that.
  if (l.last_read !== undefined) return { used: '', left: '' }
  const used = whole(share(l))
  return { used: `${used}% used`, left: `${100 - used}% left` }
}

const limitName = (name: string) => limitWords(name) ?? name.replace(/^seven_day\b(?=_|$)|^seven_day_/i, 'Weekly ').replace(/^five_hour/i, '5-hour').replaceAll('_', ' ').trim()

export const AT_OWN_LIMIT = 'At your limit'
/** An account's state in a word or two; when it cannot be used, why and until or since when. */
export function stateText(a: PlanAccount, now: number): string {
  if (a.status === 'limited') {
    const until = a.until && a.until > now ? ` until ${moment(a.until, now)}` : ''
    // One model refused: named, since the rest still works. Else the limit that did it, when known.
    if (a.limited_by?.model) return `${modelWord(a.limited_by.model)} limited${until}`
    return `Limited${until}${a.limited_by?.limit ? ` · ${limitName(a.limited_by.limit)}` : ''}`
  }
  if (a.status === 'credit') return a.since ? `Out of credit since ${moment(a.since, now)}` : 'Out of credit'
  if (a.status === 'login') return a.since ? `Signed out since ${moment(a.since, now)}` : 'Signed out'
  if (a.status === 'unreachable') return a.since ? `Not reachable since ${moment(a.since, now)}` : 'Not reachable'
  if (atOwnLimit(a)) return AT_OWN_LIMIT
  // Nothing reported, or not since a limit reset: nothing is claimed.
  const ends = endsText(a, now)
  if (ends) return ends
  if (!a.limits.length || a.reset_since || a.limits.some((l) => l.last_read !== undefined)) return stateOf(a) === 'close' ? 'Close' : ''
  return stateOf(a) === 'close' ? 'Close' : 'Fine'
}

/** When it was last refused: "last limited Wed 11:42, 41m", with the model or limit when known. */
export function lastLimited(a: PlanAccount, now: number): string {
  const l = a.last_limited
  if (!l) return ''
  const what = l.model ? modelWord(l.model) : l.limit && limitName(l.limit)
  return `last limited ${moment(l.at, now)}${l.ms ? `, ${duration(l.ms, 'minute')}` : ''}${what ? ` (${what})` : ''}`
}

/** Credit a login has: "1,240 credits". */
export const balanceText = (b: NonNullable<PlanAccount['balance']>) => `${b.amount.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${b.unit ?? 'credits'}`

/** The plan or key in a few words: "Claude Max", "Claude Agents key". */
const plain = (a: PlanAccount) => {
  if (a.name === a.account || a.name === a.hint) return a.provider
  return `${a.name} `.toLowerCase().startsWith(`${a.provider} `.toLowerCase()) ? a.name : `${a.provider} ${a.name}`
}
/** What an account is called in a sentence: its plan or key, or its login when two share those words. */
export const called = (a: PlanAccount, all: PlanAccount[]) => (all.filter((b) => plain(b) === plain(a)).length > 1 && (a.account ?? a.hint) ? (a.account ?? a.hint)! : plain(a))
/** The name on its row: the login it is signed in as, or the key's label. */
export const title = (a: PlanAccount) => (a.kind === 'key' ? a.name : (a.account ?? a.hint ?? plain(a)))
// A login saved twice under one name on one machine is numbered by the agent's credential store:
// "sam@example.com (2)". The machine it is on is what tells such rows apart when the list spans machines.
const COPY = / \(\d+\)$/
/** The machines an account is saved on, when the list covers more than one: "Mac", "Mac, Studio". */
export const device = (a: PlanAccount, all: PlanAccount[]) => (new Set(all.flatMap((b) => b.machines)).size > 1 ? a.machines.join(', ') : '')
/** The machines whose agents run on it now. Without `active_on` (an older hub) an account in use is
 *  placed only when it is saved on one machine. */
export const activeOn = (a: PlanAccount) => a.active_on ?? (a.active && a.machines.length === 1 ? a.machines : [])
/** An account as one machine has it: whether the sign-in works is that machine's own, all else the account's.
 *  It can be a copy, so two are compared by `id`. */
export function onMachine(a: PlanAccount, machine: string): PlanAccount {
  const out = a.out?.find((o) => o.machine === machine)
  return out ? { ...a, status: out.status, since: out.since, until: undefined, limited_by: undefined } : a
}
/** The machines it is signed out on while the account itself is not. */
export const signedOutOn = (a: PlanAccount) => (a.status === 'login' ? [] : a.machines.filter((m) => onMachine(a, m).status === 'login'))
/** Where its provider sells more, once a login has run out: a key's prepaid credit, or paid use past a plan's limits, for the plans
 *  that may have it. A team's is bought by who runs it. */
export function creditPage(a: Pick<PlanAccount, 'provider' | 'kind' | 'name' | 'status'>): string | undefined {
  if (a.kind === 'key') return a.status === 'credit' ? KEY_CREDIT[a.provider] : undefined
  if (a.status !== 'limited' && a.status !== 'credit') return
  const page = PLAN_CREDIT[a.provider]
  return page?.plans.test(a.name) ? page.at : undefined
}
const KEY_CREDIT: Record<string, string> = {
  Anthropic: 'https://platform.claude.com/spending/billing',
  OpenAI: 'https://platform.openai.com/settings/organization/billing/overview',
}
const PLAN_CREDIT: Record<string, { at: string; plans: RegExp }> = {
  Claude: { at: 'https://claude.ai/settings/usage', plans: /\b(Pro|Max|Ultra)\b/i },
  ChatGPT: { at: 'https://chatgpt.com/codex/settings/usage', plans: /\b(Plus|Pro)\b/i },
}

/** Usable now: not out of credit, at a limit, signed out or unreachable (one model refused still is). */
export const usable = (a: PlanAccount) => stateOf(a) !== 'stopped'
const resetSince = (a: PlanAccount) => a.reset_since === true || a.limits.some((l) => l.last_read !== undefined)
const usedShare = (a: PlanAccount) => {
  const t = tightest(a)
  return t ? share(t) : 0
}
/** What can be used first, what is in use first among those (on `machine`, when given), then what is known
 *  to have room before what has only reset since it was read, then the most room, logins before keys (a key is paid by use); what cannot be used now after all of them. */
export function byUse(accounts: PlanAccount[], machine?: string): PlanAccount[] {
  const on = (a: PlanAccount) => (machine ? activeOn(a).includes(machine) : Boolean(a.active) || activeOn(a).length > 0)
  return [...accounts].sort((a, b) => Number(usable(b)) - Number(usable(a)) || Number(on(b)) - Number(on(a)) || Number(resetSince(a)) - Number(resetSince(b)) || RANK[stateOf(b)] - RANK[stateOf(a)]
    || Number(a.kind === 'key') - Number(b.kind === 'key') || usedShare(a) - usedShare(b) || a.provider.localeCompare(b.provider) || title(a).localeCompare(title(b)))
}
/** A provider as a machine has it: a Claude login and an Anthropic key are one, of which OpenCode uses one. */
export const makerOfAccount = (a: Pick<PlanAccount, 'provider'>): Maker => makerOf({ id: a.provider.toLowerCase(), provider: a.provider.toLowerCase() })
export const makerTitle = (maker: Maker) => makerName({ id: maker, provider: maker })
export type Slot = {
  maker: Maker
  /** The one its agents use (`using[0]`); more than one only where machines disagree. */
  active: PlanAccount | null
  using: PlanAccount[]
  /** Everything that machine has for the provider, by `byUse` there. */
  choices: PlanAccount[]
  /** What is in use cannot be used now and this login, saved there, can. Never a key: a key is paid by
   *  use, and the suggestion is one tap. */
  switchTo: PlanAccount | null
}
/** Each machine (in the order of `fleet`), per provider, with the one in use, the others to switch to and the one to
 *  offer, each as that machine has it. */
export function slots(accounts: PlanAccount[], fleet: readonly string[] = []): Array<{ machine: string; slots: Slot[] }> {
  const machines = inFleetOrder([...new Set(accounts.flatMap((a) => [...a.machines, ...activeOn(a)]))], fleet)
  return machines.map((machine) => {
    const here = accounts.filter((a) => a.machines.includes(machine) || activeOn(a).includes(machine)).map((a) => onMachine(a, machine))
    const makers = [...new Set(here.map(makerOfAccount))].sort((a, b) => a.localeCompare(b))
    return {
      machine,
      slots: makers.map((maker) => {
        const choices = byUse(here.filter((a) => makerOfAccount(a) === maker), machine)
        const using = choices.filter((a) => activeOn(a).includes(machine))
        const stuck = using.length > 0 && !using.some(usable)
        return { maker, active: using[0] ?? null, using, choices, switchTo: stuck ? (choices.find((a) => a.kind === 'plan' && usable(a) && !atOwnLimit(a, machine) && !using.includes(a)) ?? null) : null }
      }),
    }
  })
}
/** Where an account is active, said on its card: "Active on beta, gamma", "Saved on alpha, not active". */
export function activeText(a: PlanAccount): string {
  const on = activeOn(a)
  if (on.length) {
    const rest = a.machines.filter((m) => !on.includes(m))
    return `Active on ${on.join(', ')}${rest.length ? ` · also saved on ${rest.join(', ')}` : ''}`
  }
  return a.active ? 'Active' : `Saved on ${a.machines.join(', ')}, not active`
}
/** An account in a few letters: a login's name before the @, a key's label. */
export const shortName = (a: PlanAccount) => (a.kind === 'key' ? a.name : title(a).replace(/@.*$/, '').replace(COPY, ''))
/** The name on its row in a list: without the store's "(2)" once its machine tells it from the same name. */
export function named(a: PlanAccount, all: PlanAccount[]) {
  const name = title(a), bare = name.replace(COPY, '')
  if (bare === name) return name
  const on = device(a, all)
  return on && !all.some((b) => b.id !== a.id && title(b).replace(COPY, '') === bare && device(b, all) === on) ? bare : name
}
/** Its name where a line has little room: a login's name before the @, and all of the address only beside another
 *  login of that maker with the same one. */
export function lineName(a: PlanAccount, all: PlanAccount[]) {
  const full = named(a, all), login = (b: PlanAccount) => title(b).replace(COPY, '')
  const other = all.some((b) => makerOfAccount(b) === makerOfAccount(a) && shortName(b) === shortName(a) && login(b) !== login(a))
  return a.kind === 'key' || other ? full : shortName(a) + (COPY.exec(full)?.[0] ?? '')
}
/** What plan it is, in the one or two words the provider has for it: "Max 20x", "Pro", "API key". Empty where nobody said. */
export function planWord(a: PlanAccount) {
  if (a.kind === 'key') return 'API key'
  if (a.name === a.account || a.name === a.hint) return ''
  const own = a.name.toLowerCase().startsWith(`${a.provider} `.toLowerCase()) ? a.name.slice(a.provider.length + 1) : a.name
  return own.charAt(0).toUpperCase() + own.slice(1)
}
/** Under the name: what kind of account it is. */
export const kindLine = (a: PlanAccount) => (a.kind === 'key' ? `${a.provider} API key${a.hint ? ` · ${a.hint}` : ''}` : (a.account ?? a.hint) ? `${plain(a)} login` : 'Login')

/** With all of a maker's logins at his limit, agents go on with the one that has most left: which, in one sentence a
 *  maker, and on which machines (by their names, `nameOf`) where it is not so on all that use one. */
export function pastOwnLimits(accounts: PlanAccount[], nameOf: (machine: string) => string): string {
  const plans = accounts.filter((a) => a.kind === 'plan')
  return [...new Set(plans.map((a) => a.provider))].flatMap((provider) => {
    const logins = plans.filter((a) => a.provider === provider), there = (m: string) => logins.filter((a) => a.machines.includes(m) && usable(onMachine(a, m)))
    const running = [...new Set(logins.flatMap(activeOn))]
    // One just reached is still in use for a moment, while another has room.
    const past = running.filter((m) => logins.some((a) => activeOn(a).includes(m) && atOwnLimit(a, m)) && there(m).every((a) => atOwnLimit(a, m)))
    if (!past.length) return []
    const on = past.length < running.length ? `On ${past.map(nameOf).join(' and ')}, ` : ''
    if (new Set(past.flatMap(there)).size === 1) return `${on ? `${on}y` : 'Y'}our ${provider} login is at your limit, and agents go on with it.`
    const names = new Set(logins.filter((a) => activeOn(a).some((m) => past.includes(m))).map((a) => lineName(a, accounts)))
    return `${on ? `${on}a` : 'A'}ll ${provider} logins are at your limit, so agents go on with ${[...names].join(' and ')}.`
  }).join(' ')
}

/** Whether it says anything of how much is left. A key has no limits of its own, and a plan does not always tell them. */
const tells = (a: PlanAccount) => a.status !== 'ok' || a.limits.length > 0 || capShare(a) !== null || a.balance !== undefined
/** Who has room, in the fewest words. Of one alone its own line says it, and where none tells it, it is not known. */
export const withRoom = (accounts: PlanAccount[]) => (accounts.length > 1 && accounts.some(tells) ? accounts.filter(hasRoom).length : null)

/** The sentence at the top: who has room, and when the next tight limit frees up. */
export function headline(accounts: PlanAccount[], now: number): string {
  const total = accounts.length
  if (!total) return ''
  if (!accounts.some(tells)) return total > 1 ? `Your ${total} accounts can be used. What is left of them is not known.` : accounts[0]!.kind === 'key' ? 'Your key can be used. Its credit is not known.' : 'Your account can be used. Its limits are not known.'
  const room = accounts.filter(hasRoom).length
  const since = accounts.some((a) => a.reset_since), over = accounts.some((a) => overCap(a) && usable(a))
  const first = total === 1 ? (room ? 'Your account has room.' : over ? 'Your key is past its monthly limit.' : atOwnLimit(accounts[0]!) ? 'Your account is at your limit.' : since ? 'Your account has reset since it was last read.' : 'Your account cannot be used now.') : room === total ? `All ${total} accounts have room.` : room === 0 ? (over ? `None of your ${total} accounts has room.` : since ? `None of your ${total} accounts is known to have room.` : `None of your ${total} accounts can be used now.`) : `${room} of ${total} accounts ${room === 1 ? 'has' : 'have'} room.`
  // What is spent or close, and comes back by itself: the soonest of those.
  const waits: Array<{ at: number; what: string; whole?: true }> = []
  for (const a of accounts) {
    const tight = a.limits.filter((l) => share(l) >= CLOSE && !rolling(l) && l.resets_at && l.resets_at > now)
    for (const l of tight) waits.push({ at: l.resets_at!, what: `${l.label} on ${called(a, accounts)}` })
    if (!tight.length && a.status === 'limited' && a.until && a.until > now) waits.push(partly(a) ? { at: a.until, what: `${modelWord(a.limited_by!.model!)} on ${called(a, accounts)}` } : { at: a.until, what: called(a, accounts), whole: true })
  }
  const next = waits.sort((x, y) => x.at - y.at)[0]
  if (!next) return first
  return next.whole ? `${first} ${next.what} is back in ${timeLeft(next.at - now)}.` : `${first} The next limit to free up is ${next.what}, in ${timeLeft(next.at - now)}.`
}
