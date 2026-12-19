import { expect, test } from 'vitest'
import { device, inUse, kindLine, named, shortName, stateText, lastLimited, type PlanAccount } from '../web/src/plans.ts'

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
  const shown = inUse([work, home, key, spare]).map(({ machine, using }) => [machine, using.map(shortName)])
  // Mac uses the login saved only there; Studio the work login and the key. The spare one says
  // it is in use but not where (an older hub): it is not placed.
  expect(shown).toEqual([['Mac', ['home']], ['Studio', expect.arrayContaining(['work', 'Agents key'])]])
  expect(inUse([{ ...work, active_on: [] }]).map((r) => r.using.length)).toEqual([0, 0])
})
