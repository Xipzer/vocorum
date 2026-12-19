// Quick access to each account on the Usage rows (docs/plan-usage.md, Actions): make a login or key
// the one in use, sign a login out or remove a key, on every machine that has it or on one. The hub
// asks each machine's bot, which holds the logins; nothing here ever sees more than a masked hint.
// A key cannot be revoked from here (no provider takes that from the key itself): after removing it
// the provider's own keys page is one tap away.

import { call } from './api.ts'
import { activeOn, type PlanAccount } from './plans.ts'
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

// `confirmedPaid`: the person said yes to a key that is billed by use. The hub makes no key active
// without it (src/plan-usage.ts), so only the question below may pass it.
export async function accountAction(a: PlanAccount, action: Action, machines: string[], confirmedPaid = false): Promise<Result[]> {
  const path = `/client/usage/plans/${encodeURIComponent(a.id)}${action === 'activate' ? '/activate' : ''}`
  const { results } = await call<{ results: Result[] }>(path, { method: action === 'activate' ? 'POST' : 'DELETE', json: { machines, ...(confirmedPaid && { confirmed_paid: true }) } })
  return results
}

// One line for what happened: done, or which machines did not do it and why.
export function outcome(a: PlanAccount, action: Action, results: Result[]): string {
  const failed = results.filter((r) => !r.ok)
  const done = action === 'activate' ? `${a.name} is now active on ${results.filter((r) => r.ok).map((r) => r.machine).join(', ')}` : a.kind === 'key' ? `${a.name} removed` : `Signed out of ${a.name}`
  if (!failed.length) return action !== 'activate' && results.length > 1 ? `${done} on ${results.length} machines` : done
  const why = failed.map((r) => `${r.machine} ${WHY[r.error ?? ''] ?? r.error ?? 'refused'}`).join(', ')
  return failed.length === results.length ? `Not done: ${why}` : `${done}, except: ${why}`
}

// What happened is said on the row itself (`say`): the Dashboard has no chat to show a notice in.
type Say = (text: string) => void
function run(a: PlanAccount, action: Action, machines: string[], say: Say, confirmedPaid = false) {
  void accountAction(a, action, machines, confirmedPaid).then(
    (results) => say(outcome(a, action, results)),
    (error: Error) => say(error.message),
  )
}

// The masked hint where it says more than the name (a login shown by its email is that email).
const hint = (a: PlanAccount) => (a.hint && a.hint !== a.name ? a.hint : '')

/** What a key is, wherever one can be picked: the provider bills it by use, which a plan login is not. */
export const PAID_KEY = 'API key, pay per use'
// Making an account the one in use. A key costs money by use, so it is never done in one tap: it asks
// first, says what it is and names the machines.
export function activate(a: PlanAccount, machines: string[], at: SheetAt | undefined, ask: (spec: SheetSpec) => void, say: Say) {
  if (a.kind !== 'key') return run(a, 'activate', machines, say)
  const where = machines.join(', ')
  ask({
    at,
    title: `Use ${a.name} on ${where}?`,
    subtitle: `${[PAID_KEY, hint(a)].filter(Boolean).join(' · ')}. Agents on ${where} will run on this key, and its provider bills what they use`,
    confirm: true,
    groups: [[{ label: `Use this API key on ${where}`, icon: 'key', costly: true, run: () => run(a, 'activate', machines, say, true) }]],
  })
}

// Signing out or removing asks first, and names where: every machine, or one of them. It is undone only
// at each machine (kimaki login), so its answers are costly (Sheet.tsx): never under the keyboard as it opens.
export function confirmSpec(a: PlanAccount, at: SheetAt | undefined, say: Say): SheetSpec {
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
        { label: `${verb} on all ${a.machines.length} machines`, icon: 'trash', red: true, costly: true, run: () => run(a, 'remove', a.machines, say) },
        ...a.machines.map((m): SheetAction => ({ label: `Only on ${m}`, icon: 'monitor', red: true, costly: true, run: () => run(a, 'remove', [m], say) })),
      ]
    : [{ label: verb, icon: 'trash', red: true, costly: true, run: () => run(a, 'remove', a.machines, say) }]
  return { at, title: verb === 'Remove' ? `Remove ${a.name}?` : `Sign out of ${a.name}?`, subtitle: notes.join('. ') || undefined, confirm: true, groups: [where] }
}

// The row's menu: a right click or More on desktop, a hold or More on touch. Make active names the
// machine where it is saved on more than one, and is offered only where it is not active yet.
export function accountMenu(a: PlanAccount, at: SheetAt | undefined, ask: (spec: SheetSpec) => void, say: Say): SheetSpec {
  const page = a.kind === 'key' ? keyPage(a) : null
  const usable = a.status !== 'login'
  const off = a.machines.filter((m) => !activeOn(a).includes(m))
  const making: SheetAction[] = !usable ? []
    : off.map((m) => ({ label: a.machines.length === 1 ? 'Make active' : `Make active on ${m}`, icon: 'check', sub: a.kind === 'key' ? PAID_KEY : undefined, run: () => activate(a, [m], at, ask, say) }))
  return {
    at,
    title: a.name,
    subtitle: [hint(a), a.machines.join(', ')].filter(Boolean).join(' · ') || undefined,
    groups: ([
      making,
      a.status === 'login' ? [{ label: 'Sign in again', icon: 'key', sub: `Run kimaki login on ${a.machines.join(' or ')}`, disabled: true, run: () => {} }] : [],
      [
        { label: a.kind === 'key' ? 'Remove key' : a.status === 'login' ? 'Remove login' : 'Sign out', icon: a.kind === 'key' ? 'trash' : 'signout', red: true, run: () => ask(confirmSpec(a, at, say)) },
        ...(page ? [{ label: 'Revoke on provider\u2019s page', icon: 'external' as const, run: () => void window.open(page, '_blank', 'noopener') }] : []),
      ],
    ] as SheetAction[][]).filter((g) => g.length),
  }
}
