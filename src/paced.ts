// What of the answers on one HTTP/2 connection is on its way at once. Unpaced, a long answer fills whatever stands
// between the hub and a device: on a weak line seconds of it wait in a queue there, and the next small answer, and every
// new connection, waits behind them until the device takes the hub for gone. Here a connection has as much on its way as
// it carries in its round trip and a little more, measured with HTTP/2 pings, and what has sent least goes first.

import type http2 from 'node:http2'

const SLICE = 16 * 1024
/** What may stand in the queue: this long, or half a round trip where that is more, or a far line would never fill. */
const QUEUE_MS = 300
/** On its way before anything is known of the line, and never less than this. */
const FIRST = 128 * 1024, LEAST = 32 * 1024
/** How many of the last measurements say how fast the line is. */
const SAMPLES = 8
/** After this long without a byte it begins small again: the device may be on another line by now. */
const REST_MS = 1000

type Ask = { sent: () => number; go: () => void }
/** A piece given to its stream and not out yet; `after` so many pings, and whether it stands behind its own reader. */
type Piece = { size: number; after: number; held: boolean }

export class Pace {
  /** Pieces given to the connection that did not leave the hub yet, the bytes of those that will as soon as the line takes
   *  them, all bytes that left, and those the device has. */
  private inside = new Set<Piece>()
  private given = 0
  private flushed = 0
  private there = 0
  /** `flushed` at the last ping, the pings that are out, and how many there were. */
  private pinged = 0
  private pings = 0
  private asked = 0
  /** The shortest round trip, in ms, and bytes a ms. */
  private base = Infinity
  private rates: number[] = []
  private waiting: Ask[] = []
  private last = 0
  /** When the limit was last cut for a line that got slower. */
  private cut = 0
  limit = FIRST

  /** `ping` says at the end whether the other side answered, and returns whether one was sent. */
  constructor(private readonly ping: (done: (answered: boolean) => void) => boolean) {}

  private get under() {
    return this.given + this.flushed - this.there
  }

  /** `go` hands over `size` bytes, now or when the line has room for them. */
  take(size: number, sent: () => number, go: (piece: Piece) => void) {
    const ask = { sent, go: () => {
      const piece = { size, after: this.asked, held: false }
      this.inside.add(piece)
      this.given += size
      this.last = performance.now()
      go(piece)
    } }
    if (!this.waiting.length && !this.pings && performance.now() - this.last > REST_MS) {
      this.there = this.flushed
      this.limit = Math.min(this.limit, FIRST)
    }
    if (!this.waiting.length && this.under < this.limit) return ask.go()
    this.waiting.push(ask)
    if (!this.pings) this.look()
  }

  /** Bytes that are out of the hub's hands: the ping sent after them comes back when the device has them. */
  out(piece: Piece) {
    this.gone(piece)
    this.flushed += piece.size
    if (!this.pings ? this.under >= SLICE * 2 : this.flushed - this.pinged >= this.limit / 4) this.look()
  }

  /** Handed over, and never sent: the stream ended first. */
  lost(piece: Piece) {
    this.gone(piece)
    this.next()
  }

  private gone(piece: Piece) {
    this.inside.delete(piece)
    if (!piece.held) this.given -= piece.size
  }

  /** What was given before a ping that is back, and is still here, waits for its own reader (a film that stands): the line
   *  is not taken by it, and nobody else waits for it. */
  private hold(pinged: number) {
    for (const piece of this.inside) if (!piece.held && piece.after < pinged) {
      piece.held = true
      this.given -= piece.size
    }
  }

  private look() {
    const [flushed, there, under, at] = [this.flushed, this.there, this.under, performance.now()]
    const nth = ++this.asked
    let out = true
    const back = () => {
      if (out) this.pings--
      out = false
    }
    this.pings++
    const asked = this.ping((answered) => {
      back()
      const ms = Math.max(performance.now() - at, 0.1)
      // Refused, as too many are out: the answers of those go on with it.
      if (!answered) return void (this.pings || this.open())
      this.there = Math.max(this.there, flushed)
      this.hold(nth)
      this.base = Math.min(this.base, ms)
      // Only a line that had enough to carry says how fast it is.
      if (this.there - there >= SLICE) {
        // Longer in the queue than was meant: the line is slower than it was, or stood still for a moment. What it carried
        // before counts no more, and half as much goes on its way, once for all that was under way together.
        // That late with the least on its way: it is no queue of ours, the line is a farther one now.
        if (under <= LEAST * 1.5 && ms > this.base + QUEUE_MS * 2) this.base = ms
        const room = Math.max(QUEUE_MS, this.base / 2)
        const late = ms > this.base + room * 2, half = late && at >= this.cut
        if (half) [this.rates, this.cut] = [[], performance.now()]
        this.rates.push((this.there - there) / ms)
        if (this.rates.length > SAMPLES) this.rates.shift()
        // Never more than twice what was tried: a short answer on a fast line says little of a long one.
        const most = Math.max(FIRST, under * 2)
        const carries = Math.min(most, Math.max(...this.rates) * (this.base + room))
        this.limit = Math.max(LEAST, carries, half ? this.limit / 2 : late ? this.limit : 0)
      }
      this.next()
      if (!this.pings && this.waiting.length) this.look()
    })
    if (asked) {
      this.pinged = flushed
      return
    }
    back()
    if (!this.pings) this.open()
  }

  private next() {
    while (this.waiting.length && this.under < this.limit) {
      let first = 0
      for (let i = 1; i < this.waiting.length; i++) if (this.waiting[i]!.sent() < this.waiting[first]!.sent()) first = i
      this.waiting.splice(first, 1)[0]!.go()
    }
  }

  /** Nothing can be measured any more (the connection ends): what is left goes as it would have without this. */
  private open() {
    this.limit = Infinity
    this.next()
  }
}

type Writes = { _write(chunk: Buffer, encoding: BufferEncoding, done: (error?: Error | null) => void): void; _writev: unknown }

/** The stream's bytes go out at `pace`. */
function carry(stream: http2.ServerHttp2Stream, pace: Pace) {
  const inner = stream as unknown as Writes
  const [write, end, out] = [stream.write.bind(stream), stream.end.bind(stream), inner._write.bind(stream)]
  let sent = 0
  // One at a time, or they would go out in one piece.
  inner._writev = null
  inner._write = (chunk, encoding, done) => pace.take(chunk.length, () => sent, (piece) => {
    if (stream.destroyed) {
      done()
      return pace.lost(piece)
    }
    sent += chunk.length
    out(chunk, encoding, (error) => {
      if (error) pace.lost(piece)
      else pace.out(piece)
      done(error)
    })
  })
  const slices = (chunk: unknown, encoding: unknown): Buffer[] | null => {
    const all = typeof chunk === 'string' ? Buffer.from(chunk, typeof encoding === 'string' ? encoding as BufferEncoding : 'utf8') : chunk instanceof Uint8Array ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength) : null
    if (!all || all.length <= SLICE) return null
    return Array.from({ length: Math.ceil(all.length / SLICE) }, (_, i) => all.subarray(i * SLICE, (i + 1) * SLICE))
  }
  const doneOf = (args: unknown[]) => args.find((a) => typeof a === 'function') as (() => void) | undefined
  stream.write = ((chunk: unknown, ...args: unknown[]) => {
    const parts = slices(chunk, args[0])
    if (!parts) return (write as (...a: unknown[]) => boolean)(chunk, ...args)
    const last = parts.pop()!
    for (const part of parts) write(part)
    return write(last, doneOf(args))
  }) as typeof stream.write
  stream.end = ((chunk?: unknown, ...args: unknown[]) => {
    const parts = slices(chunk, args[0])
    if (!parts) return (end as (...a: unknown[]) => typeof stream)(chunk, ...args)
    const last = parts.pop()!
    for (const part of parts) write(part)
    return end(last, doneOf(args))
  }) as typeof stream.end
}

/** Every HTTP/2 connection to `server` gets its own pace. */
export function paced(server: http2.Http2SecureServer | http2.Http2Server) {
  const paces = new WeakMap<object, Pace>()
  // Before the listener that makes a request and a response of it.
  ;(server as http2.Http2Server).prependListener('stream', (stream: http2.ServerHttp2Stream) => {
    const session = stream.session
    if (!session) return
    let pace = paces.get(session)
    if (!pace) {
      pace = new Pace((done) => !session.destroyed && session.ping((error) => done(!error)))
      paces.set(session, pace)
    }
    carry(stream, pace)
  })
}
