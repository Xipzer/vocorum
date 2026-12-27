// How much of an upload may be on its way to the hub at once. With Node's 64 KB a sender stops after each 64 KB and waits a
// whole round trip for the word to go on, so a phone far away sends a film at a tenth of what its line carries. With much more
// than the line carries, the rest stands in a queue on the device, and a message sent meanwhile waits behind it. So a connection
// gets what arrives in its round trip and a little more, measured with HTTP/2 pings; the way back does the same (paced.ts).

import type http2 from 'node:http2'

/** On its way before anything is known of the line, and never less than this. */
const LEAST = 128 * 1024
/** What stands in the queue is there this long. */
const QUEUE_MS = 75
/** The word to go on leaves once half the window has come, so on a far line only half of it is on its way: it is twice as large. */
const HALVES = 2
/** How many of the last measurements say how fast the line is. */
const SAMPLES = 4
/** After this long without an upload it begins small again: the device may be on another line by now. */
const REST_MS = 1000
/** Not more pings than one in this time. */
const PAUSE_MS = 20

/** What one upload may send before the hub reads it. It fills a line of 10 MB a second at a round trip of 200 ms. What comes faster than the disk takes it lies in memory, up to this for each upload. */
export const WIDE = 2 << 20
const NARROW = 64 * 1024 - 1
/** Requests open at once on one connection; the app and a browser let the others wait. A sender may fill WIDE for each before it has heard of a smaller one. */
export const AT_ONCE = 128
/** So many uploads at once on one connection are taken wide; with more, all on it go on as with Node's own until half of them are done. */
export const WIDE_UPLOADS = 16
/** Twice what they may leave in memory, in MB. */
export const HELD_MB = 2 * WIDE_UPLOADS * WIDE / (1 << 20)

/** What all uploads of one connection may have on their way together. */
class Line {
  private window = LEAST
  /** The shortest round trip, in ms, and bytes a ms. */
  private base = Infinity
  private rates: number[] = []
  private looking = false
  private last = 0

  constructor(private readonly session: http2.ServerHttp2Session) {
    session.setLocalWindowSize(LEAST)
  }

  /** An upload begins. */
  begins(coming: () => boolean) {
    if (this.looking) return
    // Nothing stands in the queue now: the next answer says how far the line is.
    this.base = Infinity
    if (performance.now() - this.last > REST_MS) {
      this.rates = []
      this.set(LEAST)
    }
    this.look(coming)
  }

  /** Measures again and again for as long as something is `coming`. */
  private look(coming: () => boolean) {
    const { session } = this
    if (session.closed || session.destroyed) return
    const had = session.socket.bytesRead, at = performance.now()
    const again = (ms: number) => {
      this.looking = coming()
      this.last = performance.now()
      if (this.looking) setTimeout(() => this.look(coming), Math.max(0, PAUSE_MS - ms)).unref()
    }
    this.looking = true
    const asked = session.ping((error) => {
      if (error || session.destroyed) return void (this.looking = false)
      const ms = Math.max(performance.now() - at, 0.1)
      this.learn(session.socket.bytesRead - had, ms)
      again(ms)
    })
    if (!asked) again(0)
  }

  private learn(came: number, ms: number) {
    this.base = Math.min(this.base, ms)
    // It sent less than it may: that says nothing of the line.
    if (came < this.window * 0.4) return
    // Later than all that was meant to be on its way: the line is slower than it was, and what it carried before counts no more.
    if (ms > (this.base + QUEUE_MS) * HALVES * 1.5) this.rates = []
    this.rates.push(came / ms)
    if (this.rates.length > SAMPLES) this.rates.shift()
    const window = Math.round(Math.min(2 * WIDE, this.window * 2, Math.max(LEAST, Math.max(...this.rates) * (this.base + QUEUE_MS) * HALVES)))
    if (Math.abs(window - this.window) >= this.window / 8) this.set(window)
  }

  private set(window: number) {
    if (window === this.window) return
    this.window = window
    this.session.setLocalWindowSize(window)
  }
}

export function wideUploads(server: http2.Http2SecureServer) {
  server.on('session', (session) => {
    const line = new Line(session)
    let uploads = 0, narrow = false
    const set = (to: boolean) => {
      narrow = to
      if (!session.closed && !session.destroyed) session.settings({ initialWindowSize: to ? NARROW : WIDE })
    }
    session.on('stream', (stream) => {
      if (stream.endAfterHeaders) return
      if (++uploads > WIDE_UPLOADS && !narrow) set(true)
      line.begins(() => uploads > 0)
      // Until its body has come: the answer may take long, and each ping keeps the radio of a phone awake.
      let open = true
      const over = () => {
        if (!open) return
        open = false
        if (--uploads <= WIDE_UPLOADS / 2 && narrow) set(false)
      }
      stream.once('end', over).once('close', over)
    })
  })
}
