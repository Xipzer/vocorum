// The rules behind Limits on the Usage page: which state an account is in, which come first,
// when a limit would run out at the pace so far, and the words for each.

import { expect, test } from 'vitest'
import { limitWindow, limitWords } from '../src/limit-window.ts'
import { saveTimeFormat } from '../web/src/time-format.ts'
import { asOf, balanceText, called, headline, inOrder, kindLine, lastLimited, limitState, moment, partly, pastOwnLimits, placed, resets, runsOutAt, share, shortMoment, slots, stateOf, stateText, title, usedLeft, type PlanAccount, type PlanLimit } from '../web/src/plans.ts'

saveTimeFormat('24')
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

test('words: moments by the clock, when a limit resets and an account\'s state', () => {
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

test('a moment is told by its weekday only while that names one day, and in the time format chosen for the app', () => {
  // Friday 14:42: the Friday before was a week ago, though less than seven days have gone by.
  for (const words of [moment, shortMoment]) {
    expect(words(NOW - 7 * DAY + 3 * HOUR, NOW)).not.toMatch(/:/)
    expect(words(NOW + 7 * DAY - 3 * HOUR, NOW)).not.toMatch(/:/)
    // Last Saturday and the Thursday to come are the only ones near.
    expect(words(NOW - 6 * DAY - 3 * HOUR, NOW)).toMatch(/^\w{3} 11:42$/)
    expect(words(NOW + 6 * DAY + 3 * HOUR, NOW)).toMatch(/^\w{3} 17:42$/)
  }
  saveTimeFormat('12')
  try { expect(moment(NOW + 38 * MIN, NOW)).toMatch(/^3:20\sPM$/) } finally { saveTimeFormat('24') }
})

test('a limit with nothing used that would end a whole window from its reading has not begun: no end is told', () => {
  const week = (used: number, left: number) => account('a', [limit(used, 7 * DAY, left)], { read_at: NOW })
  expect(resets(asOf([week(0, 7 * DAY)], NOW)[0]!.limits[0]!, NOW)).toEqual({ words: 'not used yet', at: '' })
  // An hour later the same reading still says so, and does not count down.
  expect(resets(asOf([week(0, 7 * DAY)], NOW + HOUR)[0]!.limits[0]!, NOW + HOUR)?.words).toBe('not used yet')
  expect(resets(asOf([week(0, 6 * DAY)], NOW)[0]!.limits[0]!, NOW)?.words).toBe('resets in 6d')
  expect(resets(asOf([week(1, 7 * DAY)], NOW)[0]!.limits[0]!, NOW)?.words).toBe('resets in 7d')
})

test('computers stand in the order of the app\'s own list, one it does not know after them', () => {
  const a = account('a', [], { machines: ['attic', 'desk', 'loft', 'Yard'], active_on: ['attic', 'desk'] }), fleet = ['yard', 'desk', 'attic']
  expect(placed([a], fleet)[0]).toMatchObject({ machines: ['Yard', 'desk', 'attic', 'loft'], active_on: ['desk', 'attic'] })
  expect(slots([a], fleet).map((m) => m.machine)).toEqual(['Yard', 'desk', 'attic', 'loft'])
})

test('a limit told by its length alone gets words and a window', () => {
  expect(['720 hour', '720_hour', '168_hour', '5_hour', '36 hour', 'seven_day', 'Weekly limit'].map(limitWords)).toEqual(['30-day limit', '30-day limit', 'Weekly limit', '5-hour limit', '36-hour limit', undefined, undefined])
  expect([limitWindow('720 hour'), limitWindow('Weekly limit')]).toEqual([30 * DAY, undefined])
  expect(stateText(account('a', [], { status: 'limited', limited_by: { limit: '720_hour' } }), NOW)).toBe('Limited \u00b7 30-day limit')
})

test('with every login of a maker at his limit, one sentence says which one agents go on with, and where', () => {
  const week = limit(80, 7 * DAY, DAY, { id: 'seven_day', label: 'Weekly limit' })
  const login = (who: string, on: string[], at: string[], extra: Partial<PlanAccount> = {}) => account(who, [week], { account: `${who}@example.com`, machines: ['desk', 'loft'], active_on: on, own_limit_on: ['desk', 'loft'], at_own_limit: at, ...extra })
  const both = ['desk', 'loft'], say = (...all: PlanAccount[]) => pastOwnLimits(all, (m) => m.toUpperCase())
  expect(say(login('sam', both, both), login('kim', [], both))).toBe('All Studio logins are at your limit, so agents go on with sam.')
  expect(say(login('sam', ['desk'], both), login('kim', ['loft'], both))).toBe('All Studio logins are at your limit, so agents go on with sam and kim.')
  // One still has room: nothing is said, also in the moment before agents move to it.
  expect(say(login('sam', both, both), login('kim', [], []))).toBe('')
  // Only one of the computers has none left.
  expect(say(login('sam', both, ['loft']), login('kim', [], ['loft']))).toBe('On LOFT, all Studio logins are at your limit, so agents go on with sam.')
  expect(say(login('sam', both, both))).toBe('Your Studio login is at your limit, and agents go on with it.')
  // What cannot be used at all is not one that has room; a key is never taken for this.
  expect(say(login('sam', both, both), login('kim', [], [], { status: 'login' }), account('key', [], { kind: 'key', machines: both }))).toBe('Your Studio login is at your limit, and agents go on with it.')
})
