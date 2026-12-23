// The rules behind Limits on the Usage page: which state an account is in, which come first,
// when a limit would run out at the pace so far, and the words for each.

import { expect, test } from 'vitest'
import { balanceText, called, headline, inOrder, kindLine, lastLimited, limitState, moment, partly, resets, runsOutAt, share, span, stateOf, stateText, title, usedLeft, type PlanAccount, type PlanLimit } from '../web/src/plans.ts'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = new Date(2026, 11, 4, 14, 42).getTime()
const limit = (used: number, window = 5 * HOUR, left = 2 * HOUR, extra: Partial<PlanLimit> = {}): PlanLimit => ({ id: 'l', label: '5-hour', used, window, resets_at: NOW + left, ...extra })
const account = (id: string, limits: PlanLimit[], extra: Partial<PlanAccount> = {}): PlanAccount => ({ id, provider: 'Studio', kind: 'plan', name: id, machines: ['desk-pc'], status: 'ok', limits, threads: [], read_at: NOW, ...extra })

test('a share is a percent, or a count out of its limit, kept between 0 and 100; used and left in the limit\'s own numbers', () => {
  expect(share(limit(61))).toBe(61)
  expect(share(limit(12, MIN, MIN, { limit: 50 }))).toBe(24)
  expect(share(limit(140))).toBe(100)
  expect(usedLeft(limit(62))).toEqual({ used: '62% used', left: '38% left' })
  expect(usedLeft(limit(38_000, MIN, MIN, { limit: 400_000 }))).toEqual({ used: '38k of 400k', left: '362k left' })
  expect(usedLeft(limit(12, MIN, MIN, { limit: 50 }))).toEqual({ used: '12 of 50', left: '38 left' })
})

test('state: stopped when the provider refuses it, close from 80% of any limit, else room', () => {
  expect(stateOf(account('a', [limit(79)]))).toBe('ok')
  expect(stateOf(account('a', [limit(20), limit(80)]))).toBe('close')
  expect(stateOf(account('a', [limit(10)], { status: 'credit' }))).toBe('stopped')
  expect(stateOf(account('a', []))).toBe('ok')
  expect([limitState(limit(100)), limitState(limit(85)), limitState(limit(5))]).toEqual(['stopped', 'close', 'ok'])
})

test('order: what cannot be used, then the nearest to a limit', () => {
  const list = [account('roomy', [limit(10)]), account('close', [limit(90)]), account('out', [], { status: 'login' }), account('half', [limit(50)])]
  expect(inOrder(list).map((a) => a.id)).toEqual(['out', 'close', 'half', 'roomy'])
})

test('pace: a limit ahead of its window says when it runs out; one behind, or too early to tell, says nothing', () => {
  // 3 of 5 hours gone (60%) and 84% used: full 3 h / 0.84 after its start, 86 minutes before the reset.
  const ahead = limit(84)
  expect(Math.round((ahead.resets_at! - runsOutAt(ahead, NOW)!) / MIN)).toBe(86)
  expect(runsOutAt(limit(40), NOW)).toBeNull()
  // Six minutes into a five-hour window: no pace yet.
  expect(runsOutAt(limit(30, 5 * HOUR, 5 * HOUR - 6 * MIN), NOW)).toBeNull()
  // A limit counted each minute, a spent one and one with no reset time have none.
  expect(runsOutAt(limit(40, MIN, 20_000, { limit: 50 }), NOW)).toBeNull()
  expect(runsOutAt(limit(100), NOW)).toBeNull()
  expect(runsOutAt({ id: 'l', label: 'Weekly', used: 90 }, NOW)).toBeNull()
})

test('words: spans, moments by the clock, when a limit resets and an account\'s state', () => {
  expect([span(38 * MIN), span(72 * MIN), span(2 * HOUR), span(3 * DAY + 18 * HOUR), span(5 * DAY)]).toEqual(['38m', '1h 12m', '2h', '3d 18h', '5d'])
  expect(moment(NOW + 38 * MIN, NOW)).toBe('15:20')
  expect(moment(NOW + DAY, NOW)).toBe('tomorrow 14:42')
  expect(moment(NOW - DAY, NOW)).toBe('yesterday 14:42')
  expect(moment(NOW + 3 * DAY, NOW)).toMatch(/^\w{3} 14:42$/)
  expect(resets(limit(10, 5 * HOUR, 130 * MIN), NOW)).toEqual({ words: 'resets in 2h 10m', at: '16:52' })
  expect(resets(limit(100, 5 * HOUR, 38 * MIN), NOW)).toEqual({ words: 'back in 38m', at: '15:20' })
  expect(resets(limit(10, MIN, 20_000), NOW)).toEqual({ words: 'each minute', at: '' })
  expect(resets({ id: 'l', label: 'Weekly', used: 10 }, NOW)).toBeNull()
  // A window nothing has been used in yet has not started: it has no reset to tell.
  expect(resets({ id: 'l', label: 'Weekly Opus', used: 0, window: 7 * DAY, resets_at: null }, NOW)).toEqual({ words: 'not used yet', at: '' })
  expect(stateText(account('a', [limit(10)]), NOW)).toBe('Fine')
  expect(stateText(account('a', [limit(85)]), NOW)).toBe('Close')
  expect(stateText(account('a', []), NOW)).toBe('')
  expect(stateText(account('a', [], { status: 'limited', until: NOW + 38 * MIN }), NOW)).toBe('Limited until 15:20')
  expect(stateText(account('a', [], { status: 'credit', since: NOW - 2 * HOUR }), NOW)).toBe('Out of credit since 12:42')
  expect(stateText(account('a', [], { status: 'login' }), NOW)).toBe('Signed out')
  expect(stateText(account('a', [], { status: 'unreachable', since: NOW - 40 * MIN }), NOW)).toBe('Not reachable since 14:02')
  expect(stateText(account('a', [], { status: 'limited', until: NOW + 38 * MIN, limited_by: { limit: '5-hour' } }), NOW)).toBe('Limited until 15:20 · 5-hour')
  expect(lastLimited(account('a', [], { last_limited: { at: NOW - DAY, ms: 41 * MIN } }), NOW)).toBe('last limited yesterday 14:42, 41m')
  expect(lastLimited(account('a', [], { last_limited: { at: NOW - DAY, model: 'Opus' } }), NOW)).toBe('last limited yesterday 14:42 (Opus)')
  expect(lastLimited(account('a', []), NOW)).toBe('')
  expect([balanceText({ amount: 1240, unit: 'credits' }), balanceText({ amount: 3.5 })]).toEqual(['1,240 credits', '3.5 credits'])
})

test('refused for one model only: the account still has room, and its state names the model', () => {
  const opus = account('Max', [limit(20), limit(100, 7 * DAY, 2 * DAY, { label: 'Weekly Opus' })], { status: 'limited', until: NOW + 2 * DAY, limited_by: { limit: 'Weekly Opus', model: 'Opus' } })
  expect(partly(opus)).toBe(true)
  expect(stateOf(opus)).toBe('close')
  expect(stateText(opus, NOW)).toMatch(/^Opus limited until \w{3} 14:42$/)
  // A model by the word he uses, and a login that is refused for it alone is not one that comes "back".
  const fable = account('Max', [limit(43)], { status: 'limited', until: NOW + 2 * DAY, limited_by: { model: 'claude-fable-5-2' } })
  expect(stateText(fable, NOW)).toMatch(/^Fable limited until /)
  expect(headline([fable, account('Team', [limit(10)])], NOW)).toBe('All 2 accounts have room. The next limit to free up is Fable on Studio Max, in 2d.')
  expect(headline([opus, account('Team', [limit(10)])], NOW)).toMatch(/^All 2 accounts have room\. The next limit to free up is Weekly Opus on Studio Max, in 2d\.$/)
})

test('names: a login is named by who is signed in, a key by its label; in a sentence by its plan, or its login when two share a plan', () => {
  const max = account('Max', [], { account: 'sam@example.com' })
  const other = account('Max', [], { id: 'max2', account: 'work@example.com' })
  const key = account('Agents key', [], { kind: 'key', hint: 'sk-…4f2a' })
  expect([title(max), kindLine(max)]).toEqual(['sam@example.com', 'Studio Max login'])
  expect([title(key), kindLine(key)]).toEqual(['Agents key', 'Studio API key · sk-…4f2a'])
  expect([title(account('Team', [])), kindLine(account('Team', []))]).toEqual(['Studio Team', 'Login'])
  expect(called(max, [max, key])).toBe('Studio Max')
  expect(called(max, [max, other])).toBe('sam@example.com')
})

test('the sentence on top: who has room, and the next tight limit to free up', () => {
  const fine = account('Team', [limit(10)])
  const close = account('Pro', [limit(84, 5 * HOUR, 170 * MIN), limit(47, 7 * DAY, 2 * DAY, { label: 'Weekly' })])
  const out = account('Max', [limit(100, 5 * HOUR, 38 * MIN)], { status: 'limited', until: NOW + 38 * MIN })
  expect(headline([fine, account('Other', [limit(20)])], NOW)).toBe('All 2 accounts have room.')
  expect(headline([fine, close], NOW)).toBe('All 2 accounts have room. The next limit to free up is 5-hour on Studio Pro, in 2h 50m.')
  expect(headline([fine, close, out], NOW)).toBe('2 of 3 accounts have room. The next limit to free up is 5-hour on Studio Max, in 38m.')
  expect(headline([out], NOW)).toBe('Your account cannot be used now. The next limit to free up is 5-hour on Studio Max, in 38m.')
  // Limited with no limit to name: the account itself. Out of credit does not come back by itself.
  expect(headline([fine, account('Max', [], { status: 'limited', until: NOW + HOUR })], NOW)).toBe('1 of 2 accounts has room. Studio Max is back in 1h.')
  expect(headline([fine, account('Key', [], { status: 'credit' })], NOW)).toBe('1 of 2 accounts has room.')
  expect(headline([], NOW)).toBe('')
})
