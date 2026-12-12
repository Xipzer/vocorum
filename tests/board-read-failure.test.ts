// A reconnect is not an error. After a hub switch (an update) every open Board read its thread
// again while the hub was away, the read failed, and the Board dropped what it showed for "The
// board could not be loaded." with Retry, until the hub was back. What a failed read means is one
// rule: gone (the hub says so), away (the hub is not there: keep what is shown, say nothing, read
// again when it is back), or an error (the hub is there and refused).

import { expect, test } from 'vitest'
import { boardReadFailure } from '../web/src/board-document.ts'

test('a board read that fails while the hub is away is a reconnect: no error line, nothing dropped', () => {
  // The request never reached the hub (no status), or the hub answered as it closed, while the app is off it.
  expect(boardReadFailure(null, false)).toBe('away')
  expect(boardReadFailure(503, false)).toBe('away')
  expect(boardReadFailure(500, false)).toBe('away')
})

test('a board the hub says is gone, or not his to see, is gone without an error', () => {
  expect(boardReadFailure(404, true)).toBe('gone')
  expect(boardReadFailure(403, true)).toBe('gone')
  expect(boardReadFailure(404, false)).toBe('gone')
})

test('a read the hub refuses while it is there is an error', () => {
  expect(boardReadFailure(500, true)).toBe('error')
  expect(boardReadFailure(null, true)).toBe('error')
})
