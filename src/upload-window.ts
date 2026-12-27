// How much of an upload may be on its way to the hub at once. With Node's 64 KB a sender stops after each 64 KB and waits a
// whole round trip for the word to go on, so a phone far away sends a film at a tenth of what its line carries. With much more
// than the line carries, the rest stands in a queue on the device, and a message sent meanwhile waits behind it. So a connection
// gets what arrives in its round trip and a little more, measured with HTTP/2 pings; the way back does the same (paced.ts).

import type http2 from 'node:http2'

/** On its way before anything is known of the line, and never less than this: Node's own. */
const LEAST = 96 * 1024
/** What stands in the queue is there about this long. */
const QUEUE_MS = 75
/** The word to go on leaves once half the window has come, so on a far line only half of it is on its way: it is twice as large. */
const HALVES = 2
/** How many of the last measurements say how fast the line is. */
const SAMPLES = 4
/** After this long without an upload it begins small again: the device may be on another line by now. */
const REST_MS = 1000
/** So often at most it is asked whether late answers mean a farther line or a slow one. */
const TRY_MS = 10_000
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
export class Line {
  private window = LEAST
  /** A round trip with nothing in the queue, in ms: asked when the connection begins and when its last upload has come. */
  private base = Infinity
  /** What came and in how long, of the last pings. */
  private samples: Array<[bytes: number, ms: number]> = []
  private looking = false
  private last = 0
  private tried = 0
  /** So many pings in a row were late for what was on its way. */
  private late = 0
  /** The pings with LEAST on its way and then with twice that, while it tries whether the line is a farther one. */
  private tries: Array<[came: number, ms: number]> | null = null

  constructor(private readonly session: http2.ServerHttp2Session) {
    session.setLocalWindowSize(LEAST)
    this.empty()
  }

  /** Nothing is in the queue now. */
  empty() {
    this.ping((ms) => { this.base = ms })
  }

  /** An upload begins. */
  begins(coming: () => boolean) {
    if (this.looking) return
    if (performance.now() - this.last > REST_MS) {
      this.samples = []
      this.tried = 0
      this.set(LEAST)
    }
    this.look(coming)
  }

  private ping(back: (ms: number) => void, failed = () => {}) {
    const { session } = this, at = performance.now()
    if (session.closed || session.destroyed) return failed()
    // One it does not take, with ten unanswered, comes back as an error too.
    session.ping((error) => (error || session.destroyed ? failed() : back(Math.max(performance.now() - at, 0.1))))
  }

  /** Measures again and again for as long as something is `coming`. */
  private look(coming: () => boolean) {
    const had = this.session.socket?.bytesRead ?? 0
    const again = (ms: number) => {
      this.last = performance.now()
      this.looking = coming()
      if (this.looking) setTimeout(() => this.look(coming), Math.max(0, PAUSE_MS - ms)).unref()
    }
    this.looking = true
    this.ping((ms) => {
      this.learn(this.session.socket.bytesRead - had, ms)
      again(ms)
    }, () => {
      this.looking = false
      if (!this.session.closed && !this.session.destroyed) again(0)
    })
  }

  private learn(came: number, ms: number) {
    this.base = Math.min(this.base, ms)
    if (this.tries) return this.try(came, ms)
    // Late for what is on its way: a slow line, or one that is farther than it was.
    this.late = ms > this.base * 1.5 + QUEUE_MS ? this.late + 1 : 0
    if (this.late >= SAMPLES && performance.now() - this.tried > TRY_MS) {
      this.tries = []
      return this.set(LEAST)
    }
    // It sent less than it may: that says nothing of the line.
    if (came < this.window * 0.4) return
    // Later than all that was meant to be on its way: the line is slower than it was, and what it carried before counts no more.
    if (ms > (this.base + QUEUE_MS) * HALVES * 1.5) this.samples = this.samples.slice(-1)
    this.samples.push([came, ms])
    if (this.samples.length > SAMPLES) this.samples.shift()
    if (this.samples.length < 2) return
    // Two together: what comes in one round trip alone may be a heap that stood somewhere.
    const rates = this.samples.slice(1).map(([bytes, took], i) => (bytes + this.samples[i]![0]) / (took + this.samples[i]![1]))
    const window = Math.round(Math.min(2 * WIDE, this.window * 2, Math.max(LEAST, Math.max(...rates) * (this.base + QUEUE_MS) * HALVES)))
    if (Math.abs(window - this.window) >= this.window / 8) this.set(window)
  }

  /** On a slow line twice as much on its way brings nothing more, on a far one nearly twice as much. */
  private try(came: number, ms: number) {
    const tries = this.tries!
    // The first of each three still has what was on its way before.
    if (tries.push([came, ms]) === 3) this.set(2 * LEAST)
    if (tries.length < 6) return
    const best = (from: number) => Math.max(...tries.slice(from, from + 2).map(([bytes, took]) => bytes / took))
    if (best(4) > best(1) * 1.5) this.base = Math.min(tries[1]![1], tries[2]![1])
    this.tries = null
    this.samples = []
    this.late = 0
    this.tried = performance.now()
    this.set(LEAST)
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
        if (!uploads) line.empty()
      }
      stream.once('end', over).once('close', over)
    })
  })
}
