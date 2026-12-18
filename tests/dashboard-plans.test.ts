import { expect, test } from 'vitest'
import { device, kindLine, named, stateText, lastLimited, type PlanAccount } from '../web/src/plans.ts'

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
