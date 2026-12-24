// Faster speech at the same pitch (WSOLA): 24 kHz in, `rate` times faster out. The rate is asked for at
// every 15 ms step, so a change reaches all that is still queued. At rate 1 the samples pass unchanged.

const WINDOW = 720 // 30 ms
export const HOP = WINDOW / 2
/** The next window may start 10 ms either side of where the rate puts it, where the waves line up. */
const SEEK = 240
const FADE = Float32Array.from({ length: HOP }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / HOP))

export class Stretch {
  private buf = new Float32Array(0)
  private len = 0
  /** Where the sound played last goes on in the input. */
  private next = 0
  /** Where the rate says to be; never behind the start of the input. */
  private at = 0

  push(sound: Float32Array) {
    if (this.len + sound.length > this.buf.length) {
      const drop = Math.max(0, Math.min(this.next, Math.floor(this.at) - SEEK))
      const keep = this.len - drop
      const buf = new Float32Array(Math.max(keep + sound.length, 2 * keep, 24_000))
      buf.set(this.buf.subarray(drop, this.len))
      this.buf = buf
      this.len = keep
      this.next -= drop
      this.at -= drop
    }
    this.buf.set(sound, this.len)
    this.len += sound.length
  }

  /** The next step of sound, or null when it needs more input first. */
  pull(rate: number): Float32Array | null {
    if (rate <= 1) {
      if (this.next + HOP > this.len) return null
      const out = this.buf.slice(this.next, this.next + HOP)
      this.next += HOP
      this.at = this.next
      return out
    }
    const at = Math.round(this.at)
    if (Math.max(this.next, at + SEEK) + HOP > this.len) return null
    const from = this.best(Math.max(0, at - SEEK), at + SEEK)
    const out = new Float32Array(HOP)
    for (let i = 0; i < HOP; i++) out[i] = this.buf[this.next + i]! * (1 - FADE[i]!) + this.buf[from + i]! * FADE[i]!
    this.next = from + HOP
    this.at += HOP * rate
    return out
  }

  /** Samples pushed and not played yet. */
  get waiting() {
    return this.len - this.next
  }

  /** What pull() could not take, as it is: the end of a sentence, at most about 50 ms. */
  flush(): Float32Array | null {
    const out = this.next < this.len ? this.buf.slice(this.next, this.len) : null
    this.clear()
    return out
  }

  clear() {
    this.len = this.next = this.at = 0
  }

  // The start in [lo, hi] whose sound is most like what would have played next: every fourth start on
  // every second sample, then those around the best.
  private best(lo: number, hi: number): number {
    let top = -Infinity
    let best = lo
    const look = (from: number) => {
      let dot = 0
      let power = 1e-9
      for (let i = 0; i < HOP; i += 2) {
        const x = this.buf[from + i]!
        dot += x * this.buf[this.next + i]!
        power += x * x
      }
      const score = dot / Math.sqrt(power)
      if (score > top) {
        top = score
        best = from
      }
    }
    for (let from = lo; from <= hi; from += 4) look(from)
    const near = best
    for (let from = Math.max(lo, near - 3); from <= Math.min(hi, near + 3); from++) look(from)
    return best
  }
}
