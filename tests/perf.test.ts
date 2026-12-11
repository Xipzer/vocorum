// The stall log times the script an event costs and keeps only names, durations and sizes.
// A test clock stands in for the page's, so machine load cannot change the result.
import { expect, test } from 'vitest'
import { eventApplied, eventSettled, framesLost, handling, listen, measured, perfLog, timed, useClock } from '../web/src/perf.ts'

let now = 0
useClock(() => now)
// The log reads the clock in the task its own message port queues. Wait for that signal, not a
// timer: a timer and a port message are not ordered, so under load a timer can run first.

test('a slow event is logged under its type with its duration; quick ones are only counted', async () => {
  eventApplied('TYPING_START')
  now += 4
  await measured()
  eventApplied('MESSAGE_CREATE')
  now += 30 // the update and its render
  eventSettled()
  eventApplied('PRESENCE_UPDATE') // same task: timed together under the first
  eventSettled()
  await Promise.resolve()
  now += 40 // then layout, paint or a delay before the next task
  await measured()
  const { totals, slow } = perfLog()
  expect(totals['TYPING_START']).toMatchObject({ n: 1, ms: 4, max: 4, slow: 0 })
  expect(totals['PRESENCE_UPDATE']).toBeUndefined()
  expect(totals['MESSAGE_CREATE']).toMatchObject({ n: 1, ms: 70, script: 30, max: 70, slow: 1 })
  expect(slow).toHaveLength(1)
  expect(slow[0]).toMatchObject({ type: 'MESSAGE_CREATE', ms: 70, script: 30, batch: 2 })
  expect(Object.keys(slow[0]!).sort()).toEqual(['at', 'batch', 'hidden', 'ms', 'nodes', 'page', 'script', 'type'])
})

test('a key, click or chat opening is counted under its name, and kept when it could be felt', () => {
  timed('keydown', 24, 3)
  timed('keydown', 88, 61)
  const { totals, slow } = perfLog()
  expect(totals['keydown']).toMatchObject({ n: 2, ms: 112, script: 64, max: 88, slow: 1 })
  expect(slow.at(-1)).toMatchObject({ type: 'keydown', ms: 88, script: 61, batch: 1 })
})

test('frames lost at 120 Hz: gaps that wander between 7 and 9 ms lose none, a 17 ms gap loses one', () => {
  const steady = [7, 9, 7.5, 8.8, 7.2, 9.1, 8, 8.4, 7.1, 9]
  expect(framesLost(steady)).toEqual({ beat: 1000 / 120, dropped: 0 })
  expect(framesLost([...steady, 11.5]).dropped).toBe(0)
  expect(framesLost([...steady, 17]).dropped).toBe(1)
  expect(framesLost([16, 17, 16.5, 17, 34]).dropped).toBe(1)
})

test('listen() adds the handler and gives back what takes it off; a handler keeps one timed form', () => {
  const target = new EventTarget()
  let calls = 0
  const fn = () => void calls++
  const off = listen(target, 'scroll', fn)
  target.dispatchEvent(new Event('scroll'))
  expect(calls).toBe(1)
  // Added twice, it is still one listener, as the browser has it for the same function.
  listen(target, 'scroll', fn)
  target.dispatchEvent(new Event('scroll'))
  expect(calls).toBe(2)
  off()
  target.dispatchEvent(new Event('scroll'))
  expect(calls).toBe(2)
  expect(handling('scroll', fn)).toBe(handling('scroll', fn))
  expect(handling('wheel', undefined)).toBeUndefined()
})
