// What a call's line says of it: how long, and whether he missed it (web/src/friends/call-words.ts).
import { expect, test } from 'vitest'
import { lasted, missed } from '../web/src/friends/call-words.ts'

test('how long a call was, in Discord’s words', () => {
  const at = Date.UTC(2026, 0, 1)
  const after = (s: number) => lasted(new Date(at).toISOString(), new Date(at + s * 1000).toISOString())
  expect([5, 44, 50, 80, 100, 3540, 3600, 7300].map(after)).toEqual(['a few seconds', 'a few seconds', 'a minute', 'a minute', '2 minutes', '59 minutes', 'an hour', '2 hours'])
})

test('missed: over, and he was never in it', () => {
  const over = '2026-01-01T00:00:00.000Z'
  expect(missed({ participants: ['1'], ended_timestamp: over }, '2')).toBe(true)
  expect(missed({ participants: ['1', '2'], ended_timestamp: over }, '2')).toBe(false)
  expect(missed({ participants: ['1'], ended_timestamp: null }, '2')).toBe(false)
  expect(missed(undefined, '2')).toBe(false)
})
