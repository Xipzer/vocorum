import { expect, test } from 'vitest'
import { activeText, byUse, device, kindLine, named, shortName, slots, stateText, lastLimited, type PlanAccount } from '../web/src/plans.ts'

test('already branded plans and provider limit codes read naturally everywhere', () => {
  const a: PlanAccount = { id: 'a', provider: 'Claude', name: 'Claude Pro', account: 'demo@example.org', kind: 'plan', machines: [], status: 'limited', limits: [], threads: [], read_at: 0, limited_by: { limit: 'seven_day' }, last_limited: { at: 1, limit: 'five_hour' } }
  expect(kindLine(a)).toBe('Claude Pro login')
  expect(kindLine({ ...a, name: a.account! })).toBe('Claude login')
  expect(stateText(a, 2)).toBe('Limited · Weekly')
  expect(lastLimited(a, 2)).toContain('5-hour')
})

test('a login numbered "(2)" by its store loses the number once its machine tells it apart, and keeps it beside a copy on the same machine', () => {
  const login = (id: string, hint: string, machines: string[]): PlanAccount => ({ id, provider: 'Claude', name: 'Max', hint, kind: 'plan', machines, status: 'login', limits: [], threads: [], read_at: 0 })
  const here = login('a', 'pat@example.com', ['Studio']), there = login('b', 'pat@example.com (2)', ['Mac'])
  const twin = login('c', 'kim@example.com', ['Mac']), copy = login('d', 'kim@example.com (2)', ['Mac'])
  const all = [here, there, twin, copy]
  expect([here, there, twin, copy].map((a) => [named(a, all), device(a, all)])).toEqual([['pat@example.com', 'Studio'], ['pat@example.com', 'Mac'], ['kim@example.com', 'Mac'], ['kim@example.com (2)', 'Mac']])
  // One machine only: no tag, and nothing to tell the copies apart by, so the number stays.
  expect([named(there, [there]), device(there, [there])]).toEqual(['pat@example.com (2)', ''])
})

test('each machine with what its agents use now: by the machines that say so, else only an account on one machine', () => {
  const acct = (id: string, kind: 'plan' | 'key', name: string, machines: string[], more: Partial<PlanAccount> = {}): PlanAccount => ({ id, provider: 'Claude', name, kind, machines, status: 'ok', limits: [], threads: [], read_at: 0, ...more })
  const work = acct('w', 'plan', 'Max', ['Mac', 'Studio'], { account: 'work@example.com', active: true, active_on: ['Studio'] })
  const home = acct('h', 'plan', 'Pro', ['Mac'], { account: 'home@example.com', active: true })
  const key = acct('k', 'key', 'Agents key', ['Studio'], { hint: 'sk-…4f2a', active: true, active_on: ['Studio'] })
  const spare = acct('s', 'plan', 'Max', ['Mac', 'Studio'], { account: 'spare@example.com', active: true })
  const using = (all: PlanAccount[]) => slots(all).map(({ machine, slots }) => [machine, slots.flatMap((s) => s.using).map(shortName)] as const)
  const shown = using([work, home, key, spare])
  // Mac uses the login saved only there; Studio the work login and the key. The spare one says
  // it is in use but not where (an older hub): it is not placed.
  expect(shown).toEqual([['Mac', ['home']], ['Studio', expect.arrayContaining(['work', 'Agents key'])]])
  expect(using([{ ...work, active_on: [] }]).map(([, names]) => names.length)).toEqual([0, 0])
})

// Machines > Usage ("how do you change the active account?"): each machine, per provider, the
// one login or key its agents use, the others saved there to switch to, and one to switch to when it is out.
const H = 3_600_000
const at = (id: string, provider: string, kind: 'plan' | 'key', machines: string[], more: Partial<PlanAccount> = {}): PlanAccount =>
  ({ id, provider, name: kind === 'key' ? id : 'Ultra', kind, machines, status: 'ok', limits: [], threads: [], read_at: 0, ...(kind === 'plan' && { account: `${id}@example.test` }), ...more })
const weekly = (used: number) => [{ id: 'w', label: 'Weekly limit', used, window: 168 * H, resets_at: 100 * H }]
const avery = at('avery', 'Claude', 'plan', ['beta', 'gamma'], { active: true, active_on: ['beta', 'gamma'], limits: weekly(54) })
const blake = at('blake', 'Claude', 'plan', ['alpha', 'beta'], { active: true, active_on: ['alpha'], limits: weekly(0) })
const out = at('Anthropic 5', 'Anthropic', 'key', ['beta'], { status: 'credit' })
const spare = at('Anthropic', 'Anthropic', 'key', ['beta'])
const pro = at('casey', 'ChatGPT', 'plan', ['beta'], { active: true, active_on: ['beta'], status: 'limited', until: 60 * H, limits: weekly(100) })
const free = at('free', 'ChatGPT', 'plan', ['gamma'], { active: true, active_on: ['gamma'], limits: weekly(0) })
const fleet = [out, pro, avery, blake, spare, free]

test('usable accounts come first, those in use first among them; out of credit and at a limit go below', () => {
  expect(byUse(fleet).map((a) => a.id)).toEqual(['free', 'blake', 'avery', 'Anthropic', 'casey', 'Anthropic 5'])
})

test('each machine, per provider: the one in use, and what else is saved there to switch to', () => {
  const lines = slots(fleet).map(({ machine, slots }) => [machine, slots.map((s) => [s.maker, s.active?.id ?? null, s.choices.map((c) => c.id), s.switchTo?.id ?? null])])
  // A Claude login and an Anthropic key are one provider on a machine: OpenCode keeps one of them in use.
  // The choices: usable first, the one in use on that machine first among them.
  expect(lines).toEqual([
    ['alpha', [['anthropic', 'blake', ['blake'], null]]],
    ['beta', [['anthropic', 'avery', ['avery', 'blake', 'Anthropic', 'Anthropic 5'], null], ['openai', 'casey', ['casey'], null]]],
    ['gamma', [['anthropic', 'avery', ['avery'], null], ['openai', 'free', ['free'], null]]],
  ])
  // The one in use on beta runs out: switch beta to the usable login with the most room, a key only after logins.
  const spent = { ...avery, status: 'limited' as const, until: 50 * H }
  const beta = slots([out, pro, spent, blake, spare, free]).find((m) => m.machine === 'beta')!.slots[0]!
  expect([beta.active?.id, beta.switchTo?.id]).toEqual(['avery', 'blake'])
  // No other login saved there, only a usable key: a key is paid by use, so it is never the suggestion.
  expect(slots([out, pro, spent, { ...blake, machines: ['alpha'] }, spare, free]).find((m) => m.machine === 'beta')!.slots[0]!.switchTo).toBeNull()
  // Gamma has nothing else saved for it: nothing to suggest.
  expect(slots([spent]).find((m) => m.machine === 'gamma')!.slots[0]!.switchTo).toBeNull()
})

test('a card says where it is active, not just "in use"', () => {
  expect(activeText(avery)).toBe('Active on beta, gamma')
  expect(activeText(blake)).toBe('Active on alpha · also saved on beta')
  expect(activeText(spare)).toBe('Saved on beta, not active')
  // An older hub says it is in use but not where.
  expect(activeText({ ...spare, active: true })).toBe('Active on beta')
  expect(activeText({ ...spare, machines: ['a', 'b'], active: true })).toBe('Active')
})
