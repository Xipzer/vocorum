import { expect, test } from 'vitest'
import { kindLine, stateText, lastLimited, type PlanAccount } from '../web/src/plans.ts'

test('already branded plans and provider limit codes read naturally everywhere', () => {
  const a: PlanAccount = { id: 'a', provider: 'Claude', name: 'Claude Pro', account: 'demo@example.org', kind: 'plan', machines: [], status: 'limited', limits: [], threads: [], read_at: 0, limited_by: { limit: 'seven_day' }, last_limited: { at: 1, limit: 'five_hour' } }
  expect(kindLine(a)).toBe('Claude Pro login')
  expect(kindLine({ ...a, name: a.account! })).toBe('Claude login')
  expect(stateText(a, 2)).toBe('Limited · Weekly')
  expect(lastLimited(a, 2)).toContain('5-hour')
})
