// Quick access to each account on the Usage rows (docs/plan-usage.md, Actions): make a login or key
// the one in use, sign a login out or remove a key, on every machine that has it or on one. The hub
// asks each machine's bot, which holds the logins; nothing here ever sees more than a masked hint.
// A key cannot be revoked from here (no provider takes that from the key itself): after removing it
// the provider's own keys page is one tap away.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { call } from './api.ts'
import { activeOn, makerOfAccount, type PlanAccount, type Slot } from './plans.ts'
import { store, useStore } from './store.ts'
import type { SheetAction, SheetAt, SheetSpec } from './Sheet.tsx'

export const PLAN_ACCOUNT_FEATURE = 'plan-account'

type Result = { machine: string; ok: boolean; error?: string }
type Action = 'activate' | 'remove'

// Where a provider's keys are revoked, by the names the bots report.
const KEY_PAGES: Record<string, string> = {
  Claude: 'https://console.anthropic.com/settings/keys',
  Anthropic: 'https://console.anthropic.com/settings/keys',
  ChatGPT: 'https://platform.openai.com/api-keys',
  OpenAI: 'https://platform.openai.com/api-keys',
}
export const keyPage = (a: Pick<PlanAccount, 'provider'>) => KEY_PAGES[a.provider] ?? null

const WHY: Record<string, string> = { timeout: 'did not answer', offline: 'is offline', unsupported: 'cannot do this yet', gone: 'no longer has it' }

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
  if (!completeResults(results, machines)) throw new Error(`Could not confirm the change on ${machines.join(', ')}. Check Usage before trying again.`)
  return results
}

// One line for what happened: done, or which machines did not do it and why.
function outcome(a: PlanAccount, action: Action, results: Result[]): string {
  const failed = results.filter((r) => !r.ok)
  const done = action === 'activate' ? `${a.name} is now active on ${results.filter((r) => r.ok).map((r) => r.machine).join(', ')}` : a.kind === 'key' ? `${a.name} removed` : `Signed out of ${a.name}`
  if (!failed.length) return action !== 'activate' && results.length > 1 ? `${done} on ${results.length} machines` : done
  const why = failed.map((r) => `${r.machine} ${WHY[r.error ?? ''] ?? r.error ?? 'refused'}`).join(', ')
  return failed.length === results.length ? `Not done: ${why}` : `${done}, except: ${why}`
}

// Only the facts behind a choice matter. A new reading, a change in remaining
// quota or a different machine's picker should leave an open question alone.
type Scope = (accounts: PlanAccount[]) => string | undefined
const identity = (a: PlanAccount) => [a.id, a.kind, a.provider, a.name, a.account, a.hint]
export const accountScope = (id: string): Scope => accounts => {
  const a = accounts.find(row => row.id === id)
  return a && JSON.stringify([identity(a), [...a.machines].sort(), [...activeOn(a)].sort(),
    a.active, a.status === 'login', a.threads.filter(t => t.working).length])
}
export const pickerScope = (machine: string, maker: Slot['maker']): Scope => accounts => {
  const choices = accounts.filter(a => makerOfAccount(a) === maker && (a.machines.includes(machine) || activeOn(a).includes(machine)))
  choices.sort((a, b) => a.id.localeCompare(b.id))
  return JSON.stringify(choices.map(a => [identity(a), a.machines.includes(machine), activeOn(a).includes(machine), a.status === 'login']))
}

type Controls = {
  ask: (spec: SheetSpec) => void
  run: (a: PlanAccount, action: Action, machines: string[], confirmedPaid?: boolean) => void
}
const allowed = () => {
  const { state, pendingAccess } = store.data
  return !pendingAccess && state?.hub_owner === true && !!state.features?.includes(PLAN_ACCOUNT_FEATURE) && state.features.includes('plan-usage')
}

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

// A selection can run after Back has closed its sheet. Keep its signal until
// the row changes or leaves, including through a second, confirming sheet.
export function useAccountActions<T>(accounts: PlanAccount[]) {
  const acts = useStore(allowed)
  const [menu, setMenu] = useState<(SheetSpec & { signal: AbortSignal }) | null>(null)
  const [said, setSaid] = useState<T | null>(null)
  const pending = useRef<{ controller: AbortController; matches: (rows: PlanAccount[]) => boolean } | null>(null)
  const latest = useRef(accounts)
  useLayoutEffect(() => () => pending.current?.controller.abort(), [])
  useLayoutEffect(() => {
    latest.current = accounts
    const open = pending.current
    if (open && (!acts || !open.matches(accounts))) {
      open.controller.abort()
      pending.current = null
      setMenu(null)
      setSaid(null)
    }
  }, [accounts, acts])
  useEffect(() => {
    if (!said) return
    const open = pending.current
    const timer = window.setTimeout(() => {
      if (pending.current !== open) return
      open?.controller.abort()
      pending.current = null
      setSaid(null)
    }, 8000)
    return () => window.clearTimeout(timer)
  }, [said])

  const viewer = store.viewerGuard()
  function begin(scope: Scope, message: (text: string) => T): Controls | null {
    const key = scope(accounts)
    if (!viewer() || !allowed() || !key || key !== scope(latest.current)) return null
    pending.current?.controller.abort()
    setSaid(null)
    const controller = new AbortController()
    const open = { controller, matches: (rows: PlanAccount[]) => scope(rows) === key }
    pending.current = open
    const current = () => !controller.signal.aborted && viewer() && allowed()
    const say = (text: string) => { if (current()) setSaid(message(text)) }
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
        open.matches = rows => {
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
        if (!open.matches(latest.current)) return
        trackFeedback(a, action, machines, controller.signal, () => {
          controller.abort()
          pending.current = null
          setSaid(null)
        })
        void accountAction(a, action, machines, confirmedPaid).then(
          results => say(outcome(a, action, results)),
          (error: Error) => say(error.message),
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
  const where = machines.join(', ')
  ask({
    at,
    title: `Use ${a.name} on ${where}?`,
    subtitle: `${[PAID_KEY, hint(a)].filter(Boolean).join(' · ')}. Agents on ${where} will run on this key, and its provider bills what they use`,
    confirm: true,
    groups: [[{ label: `Use this API key on ${where}`, icon: 'key', costly: true, run: () => run(a, 'activate', machines, true) }]],
  })
}

// Signing out or removing asks first, and names where: every machine, or one of them. It is undone only
// at each machine (kimaki login), so its answers are costly (Sheet.tsx): never under the keyboard as it opens.
export function confirmSpec(a: PlanAccount, at: SheetAt | undefined, { run }: Controls): SheetSpec {
  const verb = a.kind === 'key' || a.status === 'login' ? 'Remove' : 'Sign out'
  const working = a.threads.filter((t) => t.working).length
  const notes = [
    hint(a),
    working ? `${working} running ${working === 1 ? 'thread uses' : 'threads use'} it now` : '',
    // OpenCode makes the provider's next saved login or key the one in use (Hub, 19 Dec): none left, none is.
    a.active ? 'Another one saved for this provider takes over, if there is one' : '',
    a.kind === 'key' && keyPage(a) ? 'The key still works elsewhere until revoked on the provider\u2019s page' : '',
  ].filter(Boolean)
  const where: SheetAction[] = a.machines.length > 1
    ? [
        { label: `${verb} on all ${a.machines.length} machines`, icon: 'trash', red: true, costly: true, run: () => run(a, 'remove', a.machines) },
        ...a.machines.map((m): SheetAction => ({ label: `Only on ${m}`, icon: 'monitor', red: true, costly: true, run: () => run(a, 'remove', [m]) })),
      ]
    : [{ label: verb, icon: 'trash', red: true, costly: true, run: () => run(a, 'remove', a.machines) }]
  return { at, title: verb === 'Remove' ? `Remove ${a.name}?` : `Sign out of ${a.name}?`, subtitle: notes.join('. ') || undefined, confirm: true, groups: [where] }
}

// The row's menu: a right click or More on desktop, a hold or More on touch. Make active names the
// machine where it is saved on more than one, and is offered only where it is not active yet.
export function accountMenu(a: PlanAccount, at: SheetAt | undefined, controls: Controls): SheetSpec {
  const page = a.kind === 'key' ? keyPage(a) : null
  const usable = a.status !== 'login'
  const off = a.machines.filter((m) => !activeOn(a).includes(m))
  const making: SheetAction[] = !usable ? []
    : off.map((m) => ({ label: a.machines.length === 1 ? 'Make active' : `Make active on ${m}`, icon: 'check', sub: a.kind === 'key' ? PAID_KEY : undefined, run: () => activate(a, [m], at, controls) }))
  return {
    at,
    title: a.name,
    subtitle: [hint(a), a.machines.join(', ')].filter(Boolean).join(' · ') || undefined,
    groups: ([
      making,
      a.status === 'login' ? [{ label: 'Sign in again', icon: 'key', sub: `Run kimaki login on ${a.machines.join(' or ')}`, disabled: true, run: () => {} }] : [],
      [
        { label: a.kind === 'key' ? 'Remove key' : a.status === 'login' ? 'Remove login' : 'Sign out', icon: a.kind === 'key' ? 'trash' : 'signout', red: true, run: () => controls.ask(confirmSpec(a, at, controls)) },
        ...(page ? [{ label: 'Revoke on provider\u2019s page', icon: 'external' as const, run: () => void window.open(page, '_blank', 'noopener') }] : []),
      ],
    ] as SheetAction[][]).filter((g) => g.length),
  }
}
