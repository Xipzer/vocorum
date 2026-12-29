// What the line over the message box says next (web/src/line-state.ts): whatever becomes true, in any order, a run is seen
// to end before what comes after it.
import { expect, test } from 'vitest'
import { ENDING_MS, MARK_LEAST_MS, MARK_MS, nextLine, runEnd, type LineState, type Now, type Rest, type Says } from '../web/src/line-state.ts'

const idle = (rest: Rest = null): Now => ({ work: false, end: undefined, rest })
const RESTS: Rest[] = [null, 'typing', 'unsent', 'sleep', 'scheduled']
/** What a line that said "work" says over time, and from when: told these things at these times, and asked again when it asks to be. */
function play(told: [at: number, what: Now][]) {
  const said: [Says, number][] = []
  let state: LineState = { says: 'work', at: 0 }, now = told[0]![1], asked = 0
  for (let t = 0; t <= 5000; t++) {
    const news = told.find(([at]) => at === t)
    if (news) now = news[1]
    else if (state.wait === undefined || t < asked + state.wait) continue
    const next = nextLine(state, now, t)
    if (next.says !== state.says) said.push([next.says, t])
    state = next
    asked = t
  }
  return said
}

test('a run that ends shows its mark for its time, whatever is true by then', () => {
  for (const rest of RESTS) for (const end of ['done', 'failed'] as const) {
    expect(play([[0, { work: false, end, rest }]])).toEqual([[end, 0], [rest, MARK_MS]])
    // What comes after it is known only while the mark stands, or the other way round.
    expect(play([[0, { work: false, end, rest: null }], [300, { work: false, end, rest }]])).toEqual([[end, 0], [rest, MARK_MS]])
  }
})
test('how it ended may be known a moment after the end, with the agent asleep already', () => {
  for (const rest of RESTS) {
    expect(play([[0, idle(rest)], [590, { work: false, end: 'done', rest }]])).toEqual([['ending', 0], ['done', 590], [rest, 590 + MARK_MS]])
    // Never told: stopped by him, or its machine is gone.
    expect(play([[0, idle(rest)]])).toEqual([['ending', 0], [rest, ENDING_MS]])
    // It asks him something: no mark, and no wait.
    expect(play([[0, { work: false, end: 'unmarked', rest }]])).toEqual([[rest, 0]])
  }
})
test('an interrupt is one run after another with nothing between; the next run waits for the least of a mark', () => {
  const work = (rest: Rest = null): Now => ({ work: true, end: undefined, rest })
  expect(play([[0, idle()], [200, work()]])).toEqual([['ending', 0], ['work', 200]])
  expect(play([[0, { work: false, end: 'done', rest: null }], [100, work()]])).toEqual([['done', 0], ['work', MARK_LEAST_MS]])
  expect(play([[0, { work: false, end: 'done', rest: null }], [900, work()]])).toEqual([['done', 0], ['work', 900]])
  // The next run is over before the mark is: its own end is not told twice.
  expect(play([[0, { work: false, end: 'done', rest: 'sleep' }], [100, work()], [300, { work: false, end: 'done', rest: 'sleep' }]])).toEqual([['done', 0], ['sleep', MARK_MS]])
})
test('beside a run it says at once what is true, and work before all else', () => {
  for (const was of RESTS) for (const rest of RESTS) {
    const from: LineState = { says: was, at: 0 }
    expect(nextLine(from, idle(rest), 50).says).toBe(rest)
    // Done long ago is no end of a run seen here.
    expect(nextLine(from, { work: false, end: 'done', rest }, 50).says).toBe(rest)
    expect(nextLine(from, { work: true, end: 'done', rest }, 50).says).toBe('work')
  }
})
test('with nobody looking it is where it would have come to', () => {
  for (const rest of RESTS) for (const says of ['work', 'ending', 'done'] as const) expect(nextLine({ says, at: 0 }, { work: false, end: 'done', rest, hidden: true }, 10)).toEqual({ says: rest, at: 10 })
})
test('how a run ended is what its machine says, in the event that ends it; without that, what the last message tells', () => {
  const told = (how: string | undefined, state: 'done' | 'failed' | 'waiting' | 'idle') => runEnd({ state, activity: { ...(how && { ended: { how: how as 'finished' } }) } })
  for (const state of ['done', 'failed', 'waiting', 'idle'] as const) {
    expect(['finished', 'failed', 'stopped', 'waiting'].map((how) => told(how, state))).toEqual(['done', 'failed', 'unmarked', 'unmarked'])
    // Nobody knows, or a word of a newer hub: never a guess of its own.
    for (const how of [undefined, 'napping']) expect(told(how, state)).toBe({ done: 'done', failed: 'failed', waiting: 'unmarked', idle: undefined }[state])
  }
  expect(runEnd(undefined)).toBeUndefined()
})

test('a run nobody can say of whether it goes on is not said to have ended: the line says so at once, and work again as soon', () => {
  const summary = { state: 'done', activity: { outOfReach: true as const, ended: { how: 'finished' as const } } }
  expect(runEnd(summary)).toBe('unmarked')
  expect(nextLine({ says: 'work', at: 0 }, { work: false, end: runEnd(summary), rest: 'unheard' }, 5_000)).toEqual({ says: 'unheard', at: 5_000 })
  // The line to the hub went in the midst of it, or while its end was being shown.
  expect(play([[0, idle('unheard')], [400, { work: true, end: undefined, rest: null }]])).toEqual([['unheard', 0], ['work', 400]])
  expect(play([[0, idle()], [100, idle('unheard')]]).at(-1)).toEqual(['unheard', 100])
})

test('work it leaves running is no end: the dots go straight to it, with no tick and no wait; a failure is still said', () => {
  expect(play([[0, { work: false, end: 'done', rest: 'background' }], [400, { work: true, end: undefined, rest: 'background' }]])).toEqual([['background', 0], ['work', 400]])
  expect(play([[0, { work: false, end: undefined, rest: 'background' }]])).toEqual([['background', 0]])
  expect(play([[0, { work: false, end: 'failed', rest: 'background' }]])).toEqual([['failed', 0], ['background', MARK_MS]])
})
