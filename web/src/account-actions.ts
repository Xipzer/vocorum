// Quick access to each account on the Usage rows (docs/plan-usage.md, Actions): make a login or key
// the one in use, sign a login out or remove a key, on every machine that has it or on one. The hub
// asks each machine's bot, which holds the logins; nothing here ever sees more than a masked hint.
// A key cannot be revoked from here (no provider takes that from the key itself): after removing it
// the provider's own keys page is one tap away.

import { useLayoutEffect, useRef, useState } from 'react'
import { call } from './api.ts'
import { awayLine, awayNow } from './computer-away.ts'
import { sideBySide } from './direction.ts'
import { failureText } from './failure.ts'
import { signInAt } from './login.tsx'
import { actionAccounts, guardAccountAction } from './dashboard-reports.ts'
import { activeOn, makerOfAccount, onMachine, shortName, signedOutOn, type PlanAccount, type Slot } from './plans.ts'
import { machineName, store, useStore } from './store.ts'
import type { SheetAction, SheetAt, SheetSpec } from './Sheet.tsx'

export { PLAN_ACCOUNT_FEATURE } from './dashboard-reports.ts'
import { openOutside } from './outside.ts'

export const listed = (machines: string[], word = ', ') => sideBySide(machines.map(machineName), word)

/** `moved_to`: over his own limit there, so that machine went on at once with this one. */
type Result = { machine: string; ok: boolean; error?: string; moved_to?: string }
type Action = 'activate' | 'remove'

// Where a provider's keys are revoked, by the names the bots report.
const KEY_PAGES: Record<string, string> = {
  Claude: 'https://console.anthropic.com/settings/keys',
  Anthropic: 'https://console.anthropic.com/settings/keys',
  ChatGPT: 'https://platform.openai.com/api-keys',
  OpenAI: 'https://platform.openai.com/api-keys',
}
export const keyPage = (a: Pick<PlanAccount, 'provider'>) => KEY_PAGES[a.provider] ?? null

const WHY: Record<string, string> = { timeout: 'did not answer', unsupported: 'cannot do this yet', gone: 'no longer has it', 'signed-out': 'needs a new sign-in' }

// The Hub deduplicates names case-insensitively, then answers in its own
// order and spelling. A missing answer is different from a machine refusing.
function completeResults(results: unknown, machines: string[]): results is Result[] {
  const waiting = new Set(machines.map(m => m.toLowerCase()))
  if (!waiting.size || !Array.isArray(results) || results.length !== waiting.size) return false
  for (const r of results) {
    if (typeof r?.machine !== 'string' || !waiting.delete(r.machine.toLowerCase())) return false
    if (typeof r.ok !== 'boolean' || (r.error !== undefined && (r.ok || typeof r.error !== 'string'))) return false
  }
  return true
}

// `confirmedPaid`: the person said yes to a key that is billed by use. The hub makes no key active
// without it (src/plan-usage.ts), so only the question below may pass it.
export async function accountAction(a: PlanAccount, action: Action, machines: string[], confirmedPaid = false): Promise<Result[]> {
  const path = `/client/usage/plans/${encodeURIComponent(a.id)}${action === 'activate' ? '/activate' : ''}`
  const reply = await call<{ results?: unknown } | null>(path, { method: action === 'activate' ? 'POST' : 'DELETE', json: { machines, ...(confirmedPaid && { confirmed_paid: true }) } })
  const results = reply?.results
  if (!completeResults(results, machines)) throw new Error(`Could not confirm the change on ${listed(machines)}. Check Usage before trying again.`)
  return results
}

// One line for what happened: done, or which machines did not do it and why.
function outcome(a: PlanAccount, action: Action, results: Result[]): string {
  const failed = results.filter((r) => !r.ok), moved = results.length === 1 ? actionAccounts()?.find((b) => b.id === results[0]!.moved_to) : undefined
  if (moved) return `${shortName(a)} is at your limit. ${machineName(results[0]!.machine)} uses ${shortName(moved)}`
  const done = action === 'activate' ? `${a.name} is now active on ${listed(results.filter((r) => r.ok).map((r) => r.machine))}` : a.kind === 'key' ? `${a.name} removed` : `Signed out of ${a.name}`
  if (!failed.length) return action !== 'activate' && results.length > 1 ? `${done} on ${results.length} machines` : done
  // What a machine's bot says in a sentence of its own is said as it came, and by its machine where several were asked.
  const own = (r: Result) => (r.error && / .*[.!?]$/.test(r.error) ? r.error : '')
  if (results.length === 1 && own(failed[0]!)) return own(failed[0]!)
  const why = failed.map((r) => (r.error === 'offline' ? awayLine(r.machine) : `${machineName(r.machine)}${own(r) ? `: ${own(r).slice(0, -1)}` : ` ${WHY[r.error ?? ''] ?? r.error ?? 'refused'}`}`)).join(', ')
  return failed.length === results.length ? `Not done: ${why}` : `${done}, except: ${why}`
}

// Only the facts behind a choice matter. A new reading, a change in remaining
// quota or a different machine's picker should leave an open question alone.
type Scope = (accounts: PlanAccount[]) => string | undefined
const identity = (a: PlanAccount) => [a.id, a.kind, a.provider, a.name, a.account, a.hint]
export const accountScope = (id: string): Scope => accounts => {
  const a = accounts.find(row => row.id === id)
  return a && JSON.stringify([identity(a), [...a.machines].sort(), [...activeOn(a)].sort(),
    a.active, a.status === 'login', signedOutOn(a).sort(), a.threads.filter(t => t.working).length])
}
export const pickerScope = (machine: string, maker: Slot['maker']): Scope => accounts => {
  const choices = accounts.filter(a => makerOfAccount(a) === maker && (a.machines.includes(machine) || activeOn(a).includes(machine)))
  choices.sort((a, b) => a.id.localeCompare(b.id))
  return JSON.stringify(choices.map(a => [identity(a), a.machines.includes(machine), activeOn(a).includes(machine), onMachine(a, machine).status === 'login']))
}
// A choice made on a machine's line goes with that line: one asked where nothing is in use any more has no place to
// stand, and must not come back with it.
export const slotScope = (machine: string, maker: Slot['maker'], id: string): Scope => accounts =>
  accounts.some(a => makerOfAccount(a) === maker && activeOn(a).includes(machine)) ? accountScope(id)(accounts) : undefined

type Controls = {
  ask: (spec: SheetSpec) => void
  run: (a: PlanAccount, action: Action, machines: string[], confirmedPaid?: boolean) => void
}
const allowed = () => !!actionAccounts()

// A row and a picker in another panel can both change the same machine.
// Supersede feedback only once the next choice is actually submitted.
const feedback = new Set<(next: PlanAccount, action: Action, machines: string[]) => void>()
function trackFeedback(a: PlanAccount, action: Action, machines: string[], signal: AbortSignal, clear: () => void) {
  for (const notify of feedback) notify(a, action, machines)
  const supersede = (next: PlanAccount, kind: Action, on: string[]) => {
    const sameSlot = action === 'activate' && kind === 'activate' && makerOfAccount(a) === makerOfAccount(next)
    if ((sameSlot || a.id === next.id) && machines.some(m => on.includes(m))) clear()
  }
  feedback.add(supersede)
  signal.addEventListener('abort', () => feedback.delete(supersede), { once: true })
}

// The menus and answers of a list of accounts, each under its row's name (`row`): an account that moves in the
// list keeps its answer, and two rows can each wait for their own.
// A selection can run after Back has closed its sheet. Keep its signal until
// the row changes or leaves, including through a second, confirming sheet.
export function useAccountActions(accounts: PlanAccount[]) {
  const acts = useStore(allowed)
  const [menu, setMenu] = useState<(SheetSpec & { signal: AbortSignal }) | null>(null)
  const [said, setSaid] = useState<Readonly<Record<string, string>>>({})
  const pending = useRef(new Map<string, AbortController>())
  useLayoutEffect(() => {
    const all = pending.current
    return () => { for (const controller of all.values()) controller.abort() }
  }, [])

  const viewer = store.viewerGuard()
  function begin(row: string, scope: Scope): Controls | null {
    // The button can still show the previous report while Back holds renders.
    const rows = actionAccounts()
    const key = scope(accounts)
    if (!viewer() || !rows || !key || key !== scope(rows)) return null
    const clear = () => setSaid(({ [row]: old, ...rest }) => rest)
    pending.current.get(row)?.abort()
    clear()
    const controller = new AbortController()
    pending.current.set(row, controller)
    let matches = (rows: PlanAccount[]) => scope(rows) === key
    const retire = () => {
      controller.abort()
      if (pending.current.get(row) !== controller) return
      pending.current.delete(row)
      setMenu((open) => (open?.signal === controller.signal ? null : open))
      clear()
    }
    guardAccountAction(() => {
      const next = actionAccounts()
      if (!viewer() || !next || !matches(next)) retire()
    }, controller.signal)
    const current = () => !controller.signal.aborted && viewer() && allowed()
    const say = (text: string) => {
      if (!current()) return
      setSaid((all) => ({ ...all, [row]: text }))
      const timer = window.setTimeout(retire, 8000)
      controller.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true })
    }
    return {
      ask(spec) {
        if (current()) setMenu({ ...spec, signal: controller.signal })
      },
      run(a, action, machines, confirmedPaid) {
        if (!current()) return
        // A successful activation can itself change the tick before the reply.
        // Keep the result only while the same account still has these machines.
        const target = accounts.find(row => row.id === a.id)
        if (!target || !machines.length) return
        const who = JSON.stringify(identity(target))
        const seenActive = new Set<string>()
        matches = rows => {
          const row = rows.find(r => r.id === a.id)
          if (!row || JSON.stringify(identity(row)) !== who || !machines.every(m => row.machines.includes(m))) return false
          // Once the report shows the switch, a subsequent switch away
          // retires the old answer even if it came from another device.
          if (action !== 'activate') return true
          for (const m of machines) {
            if (activeOn(row).includes(m)) seenActive.add(m)
            else if (seenActive.has(m)) return false
          }
          return true
        }
        if (!matches(actionAccounts() ?? [])) return retire()
        trackFeedback(a, action, machines, controller.signal, retire)
        void accountAction(a, action, machines, confirmedPaid).then(
          results => say(outcome(a, action, results)),
          (error: Error) => say(failureText(error)),
        )
      },
    }
  }
  return { acts, menu, said, begin, close: () => setMenu(null) }
}

// The masked hint where it says more than the name (a login shown by its email is that email).
const hint = (a: PlanAccount) => (a.hint && a.hint !== a.name ? a.hint : '')

/** What a key is, wherever one can be picked: the provider bills it by use, which a plan login is not. */
export const PAID_KEY = 'API key, pay per use'
// Making an account the one in use. A key costs money by use, so it is never done in one tap: it asks
// first, says what it is and names the machines.
export function activate(a: PlanAccount, machines: string[], at: SheetAt | undefined, { ask, run }: Controls) {
  if (a.kind !== 'key') return run(a, 'activate', machines)
  const where = listed(machines)
  ask({
    at,
    title: `Use ${a.name} on ${where}?`,
    subtitle: `${[PAID_KEY, hint(a)].filter(Boolean).join(' · ')}. Agents on ${where} will run on this key, and its provider bills what they use`,
    confirm: true,
    groups: [[{ label: `Use This API Key on ${where}`, icon: 'key', costly: true, spends: true, run: () => run(a, 'activate', machines, true) }]],
  })
}

// Signing out or removing asks first, and names where: every machine, or one of them. It is undone only
// at each machine (kimaki login), so its answers are costly (Sheet.tsx): never under the keyboard as it opens.
export function confirmSpec(a: PlanAccount, at: SheetAt | undefined, { run }: Controls): SheetSpec {
  const verb = a.kind === 'key' || a.status === 'login' ? 'Remove' : 'Sign Out'
  const working = a.threads.filter((t) => t.working).length
  const notes = [
    hint(a),
    working ? `${working} running ${working === 1 ? 'thread uses' : 'threads use'} it now` : '',
    // OpenCode makes the provider's next saved login or key the one in use: none left, none is.
    a.active ? 'Another one saved for this provider takes over, if there is one' : '',
    a.kind === 'key' && keyPage(a) ? 'The key still works elsewhere until revoked on the provider\u2019s page' : '',
  ].filter(Boolean)
  const away = signedOutOn(a)
  const where: SheetAction[] = a.machines.length > 1
    ? [
        { label: `${verb} on All ${a.machines.length} Machines`, icon: 'trash', red: true, costly: true, run: () => run(a, 'remove', a.machines) },
        ...a.machines.filter((m) => !away.includes(m)).map((m): SheetAction => ({ label: `Only on ${machineName(m)}`, icon: 'server', red: true, costly: true, run: () => run(a, 'remove', [m]) })),
      ]
    : [{ label: verb, icon: 'trash', red: true, costly: true, run: () => run(a, 'remove', a.machines) }]
  return { at, title: verb === 'Remove' ? `Remove ${a.name}?` : `Sign out of ${a.name}?`, subtitle: notes.join('. ') || undefined, confirm: true, groups: [where] }
}

// The expired login of one machine by itself: the account stays signed in on the others.
const loginOn = (a: PlanAccount, m: string): PlanAccount => ({ ...onMachine(a, m), name: `${a.name} on ${machineName(m)}`, hint: undefined, machines: [m], active: activeOn(a).includes(m), threads: [] })

/** Signing in again, on each machine it can be started from here; for the others, what to do there. */
export function signIns(machines: string[], otherwise = 'Sign in again'): SheetAction[] {
  const here = machines.flatMap((m) => { const run = signInAt(m); return run ? [{ m, run }] : [] }), rest = machines.filter((m) => !here.some((h) => h.m === m))
  return [
    ...here.map(({ m, run }): SheetAction => ({ label: `Sign In Again on ${machineName(m)}`, icon: 'key', run })),
    ...(rest.length ? [{ label: otherwise, icon: 'key' as const, sub: `Run kimaki login on ${listed(rest, ' or ')}`, disabled: true, run: () => {} }] : []),
  ]
}

// What can be done with an account besides choosing it for a machine: make it active where it is saved and not in
// use, sign it out or remove it. Where only some machines are signed out of it, what is left to do there is said for
// those alone. `begin` gives the controls when one is picked.
// `sign`: signing in where it is not, one computer after another, and which of them that is for.
export function accountGroups(a: PlanAccount, at: SheetAt | undefined, begin: () => Controls | null, limit?: SheetAction, sign?: { action: SheetAction; machines: string[] }): SheetAction[][] {
  const page = a.kind === 'key' ? keyPage(a) : null
  const away = signedOutOn(a)
  const off = a.status === 'login' ? [] : a.machines.filter((m) => !activeOn(a).includes(m) && !away.includes(m))
  // All at once are those that are there: one that is off would only say that it did not answer.
  const gone = off.filter((m) => awayNow(m)), there = off.filter((m) => !gone.includes(m))
  const besides = (machines: string[]) => machines.filter((m) => !sign?.machines.includes(m))
  const act = (what: (controls: Controls) => void) => () => {
    const controls = begin()
    if (controls) what(controls)
  }
  return ([
    [
      ...(there.length > 1 ? [{ label: 'Make Active on All', icon: 'check' as const, sub: [a.kind === 'key' ? PAID_KEY : '', gone.length ? `Not on ${listed(gone)}` : ''].filter(Boolean).join(' · ') || undefined, run: act((controls) => activate(a, there, at, controls)) }] : []),
      ...off.map((m): SheetAction => ({ label: a.machines.length === 1 ? 'Make Active' : `Make Active on ${machineName(m)}`, icon: 'check', sub: [a.kind === 'key' ? PAID_KEY : '', awayNow(m) ?? (onMachine(a, m).status === 'unreachable' ? 'Not reachable' : '')].filter(Boolean).join(' · ') || undefined, run: act((controls) => activate(a, [m], at, controls)) })),
    ],
    sign ? [sign.action] : [],
    a.status === 'login' ? signIns(besides(a.machines)) : [],
    away.length ? [
      ...signIns(besides(away), `Signed out on ${listed(besides(away))}`),
      ...away.map((m) => ({ label: `Remove Login on ${machineName(m)}`, icon: 'signout', red: true, run: act((controls) => controls.ask(confirmSpec(loginOn(a, m), at, controls))) })),
    ] : [],
    limit ? [limit] : [],
    [
      { label: a.kind === 'key' ? 'Remove Key' : a.status === 'login' ? 'Remove Login' : 'Sign Out', icon: a.kind === 'key' ? 'trash' : 'signout', red: true, run: act((controls) => controls.ask(confirmSpec(a, at, controls))) },
      ...(page ? [{ label: 'Revoke on Provider\u2019s Page', icon: 'external' as const, run: () => void openOutside(page) }] : []),
    ],
  ] as SheetAction[][]).filter((g) => g.length)
}
