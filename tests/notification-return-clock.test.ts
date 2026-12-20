// The row an Undo brings back takes focus only within 10 s of the Undo (focus-return.ts, used by Notifications.tsx). Those 10 s
// are counted on the page's monotonic clock: a wall clock that steps (a time sync, a timezone change on
// his phone) neither ends them early nor stretches them (Date.now sweep, 20 Dec).
import { afterEach, expect, test, vi } from 'vitest'
import { focusWhenBack, takeReturn } from '../web/src/focus-return.ts'

afterEach(() => { vi.restoreAllMocks() })

test('a wall clock stepping forward does not end the 10 s', () => {
  focusWhenBack('row')
  const wall = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(wall + 20_000)
  expect(takeReturn('row')).toBe(true)
})

test('a wall clock stepping back does not stretch the 10 s', () => {
  const mono = performance.now()
  focusWhenBack('row')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 20_000)
  vi.spyOn(performance, 'now').mockReturnValue(mono + 11_000)
  expect(takeReturn('row')).toBe(false)
})

test('within the 10 s the row takes focus once, and only that row', () => {
  focusWhenBack('row')
  expect(takeReturn('other')).toBe(false)
  expect(takeReturn('row')).toBe(true)
  expect(takeReturn('row')).toBe(false)
})
