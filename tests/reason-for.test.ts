// A failure's reason on his line is ours or none (reviewer R1, errors E1): a cause we know is said our one way,
// anything else (an engine's network string, a server's sentence) gives only what failed, never the raw words.
import { expect, test } from 'vitest'
import { MOVED } from '../src/charge.ts'
import { reasonFor } from '../web/src/failure.ts'

test("WebKit's and Chromium's network strings say only that the hub was not reached", () => {
  for (const raw of ['Load failed', 'The network connection was lost.', 'An SSL error has occurred and a secure connection to the server cannot be made.',
    'The Internet connection appears to be offline.', 'The request timed out.', 'Failed to fetch', 'NetworkError when attempting to fetch resource.', 'ECONNRESET'])
    expect(reasonFor(raw), raw).toBe('Couldn’t connect to the hub.')
})

test('a reason no one has listed reaches no line', () => {
  for (const raw of ['Bad multipart body', 'Internal Server Error', 'HTTP 500', 'cancelled', 'TypeError: undefined is not an object', 'The hub could not take it', 'Unexpected token < in JSON'])
    expect(reasonFor(raw), raw).toBeUndefined()
  expect(reasonFor(undefined)).toBeUndefined()
})

test('a cause we know is said our way', () => {
  expect(reasonFor('You cannot send messages here')).toBe('You can’t post here.')
  expect(reasonFor('Missing Permissions')).toBe('You can’t post here.')
  expect(reasonFor('You cannot send here')).toBe('You can’t post here.')
  expect(reasonFor('Request entity too large')).toBe('The file is too large.')
  expect(reasonFor('You are being rate limited.')).toBe('Too many at once. Wait a moment.')
  expect(reasonFor(MOVED), 'as the hub says it').toBe(MOVED)
  expect(reasonFor('The microphone stopped.')).toBe('The microphone stopped.')
})
