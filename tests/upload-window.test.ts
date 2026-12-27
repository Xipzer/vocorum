// What an app may have on its way to the hub follows the line: a line made here, with what stands in its queue.

import type http2 from 'node:http2'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Line } from '../src/upload-window.ts'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** A connection over a line of `rate` bytes a ms and `trip` ms there and back, whose sender always has more to send. */
function connection(rate: number, trip: number) {
  let window = 0, sends = false
  const line = { rate, trip }
  const session = {
    closed: false, destroyed: false, socket: { bytesRead: 0 },
    setLocalWindowSize: (size: number) => { window = size },
    ping(back: (error: Error | null) => void) {
      // The answer waits behind all that is on its way; on a line that is not full, half of the window is.
      const came = sends ? Math.min(line.rate * Math.max(line.trip, window / line.rate), Math.max(window / 2, line.rate * line.trip) , window) : 0
      const ms = sends ? Math.max(line.trip, window / line.rate) : line.trip
      setTimeout(() => { session.socket.bytesRead += came; back(null) }, ms)
      return true
    },
  }
  return {
    line,
    /** How long a message sent now waits. */
    waits: () => Math.max(line.trip, window / line.rate),
    window: () => window,
    session: session as unknown as http2.ServerHttp2Session,
    begins(at: Line) { sends = true; at.begins(() => sends) },
  }
}

test('on a slow line little is on its way, on a good one far away much', async () => {
  for (const [rate, trip, least, most] of [[340, 60, 0, 600], [5000, 190, 190, 600]] as const) {
    const c = connection(rate, trip), line = new Line(c.session)
    await vi.advanceTimersByTimeAsync(1000)
    c.begins(line)
    let longest = 0
    for (let i = 0; i < 300; i++) { await vi.advanceTimersByTimeAsync(100); longest = Math.max(longest, c.waits()) }
    expect(longest).toBeLessThan(most)
    // Beside the short tries whether the line is a farther one, a message waits less than that.
    if (!least) expect(c.waits()).toBeLessThan(400)
    // All of the line is used: a round trip of it is on its way at least.
    if (least) expect(c.window()).toBeGreaterThan(rate * trip)
  }
})

test('a line that gets farther in the middle of an upload is used again', async () => {
  const c = connection(10_000, 10), line = new Line(c.session)
  await vi.advanceTimersByTimeAsync(1000)
  c.begins(line)
  await vi.advanceTimersByTimeAsync(3000)
  const near = c.window()
  c.line.trip = 300
  await vi.advanceTimersByTimeAsync(25_000)
  expect(near).toBeLessThan(2_000_000)
  expect(c.window()).toBeGreaterThan(10_000 * 300)
})

test('a line that gets slow is not taken for a farther one', async () => {
  const c = connection(5000, 60), line = new Line(c.session)
  await vi.advanceTimersByTimeAsync(1000)
  c.begins(line)
  await vi.advanceTimersByTimeAsync(3000)
  c.line.rate = 340
  await vi.advanceTimersByTimeAsync(25_000)
  expect(c.waits()).toBeLessThan(400)
})

test('a line that answers no more is asked once at a time', async () => {
  let asked = 0
  // Node's own answer once ten pings are unanswered.
  const ping = (back: (error: Error | null) => void) => { asked++; back(new Error('ERR_HTTP2_PING_CANCEL')); return false }
  const line = new Line({ closed: false, destroyed: false, socket: { bytesRead: 0 }, setLocalWindowSize() {}, ping } as unknown as http2.ServerHttp2Session)
  line.begins(() => asked < 1000)
  await vi.advanceTimersByTimeAsync(400)
  expect(asked).toBeLessThan(30)
})
