// The line of a call, which breaks where the call does not: in a lift, from Wi-Fi to mobile, under a hub that restarts
// (src/voice.ts). It is opened again by itself, and in a talk nothing is lost with it: what he said and the hub has not is
// kept here and sent after, and the hub is told how much of the voice came.

/** So long it is tried for, as the hub waits (LINE_BACK_MS there). */
export const TRIES_MS = 5 * 60_000
/** From one try to the next: the first at once, as most breaks are another network that is there already. */
export const NEXT_TRY_MS = [0, 1000, 2000]
/** One that swallows everything is given up for the next try: soon at first, as the network may only just have come. */
export const TRY_MS = [2500, 4000, 6000]
/** An open line on which nothing came for so long is asked, and is dead where nothing comes on that either. Sooner while
 *  somebody speaks: then he would notice. Seldom in silence, for the sake of a phone that would sleep. */
const ASK_MS = 1500
const ASK_STILL_MS = 15_000
const DEAD_MS = 3500
const LOOK_MS = 500

const FRAME_MS = 20
/** A minute of speech: what he says for longer to nobody is not kept. */
const MOST = 60_000 / FRAME_MS
// A pause of his sends nothing. In what is sent later it is silence, enough to hear that it was one (as src/voice.ts keeps it).
const PAUSE_FRAMES = 1000 / FRAME_MS
export const SILENCE = Uint8Array.of(0, 0xf8, 0xff, 0xfe)
/** Later it goes out so much faster than he spoke: the hearing takes no more. */
const FASTER = 5

export const lineName = () => crypto.randomUUID()

/** Ends a line on which nothing comes any more, also where neither side was told. */
export function watch(ask: () => void, dead: () => void, speaks: () => boolean) {
  let heard = performance.now(), looked = heard, asked: number | null = null, answers = false
  const timer = setInterval(() => {
    const now = performance.now()
    // This page itself stood still: what came meanwhile is not read yet.
    if (now - looked > 6 * LOOK_MS) heard = now, asked = null
    looked = now
    if (asked !== null) {
      if (answers && now - asked >= DEAD_MS) dead()
    } else if (now - heard >= (speaks() ? ASK_MS : ASK_STILL_MS)) {
      asked = now
      ask()
    }
  }, LOOK_MS)
  return {
    /** Something came; `answer`: to that question, which an older hub does not know. */
    came(answer = false) {
      heard = performance.now()
      asked = null
      answers ||= answer
    },
    /** The device has another network: whether this line is still one is to be known now. */
    doubt() {
      if (!answers) return
      asked = performance.now() - DEAD_MS / 2
      ask()
    },
    end: () => clearInterval(timer),
  }
}

/** What he said and the hub has not said it has. */
export class Kept {
  private frames: Uint8Array<ArrayBuffer>[] = []
  /** How many went before the first of these, on this line. */
  private gone = 0
  private lastAt = 0
  private flows: ReturnType<typeof setInterval> | undefined
  /** No line: what he says now is only kept. */
  waits = false
  full = false
  /** Of these, how many went out on this line. */
  private sent = 0
  get late() {
    return this.waits || this.flows !== undefined
  }

  /** A frame of his. True where it is to be sent now. */
  add(frame: Uint8Array<ArrayBuffer>): boolean {
    const now = performance.now()
    const { late } = this
    const pause = late && this.lastAt ? Math.round((now - this.lastAt) / FRAME_MS) - 1 : 0
    this.lastAt = now
    if (this.waits && (this.full ||= this.frames.length >= MOST)) return false
    if (pause > 5) for (let i = 0; i < Math.min(pause, PAUSE_FRAMES); i++) this.frames.push(SILENCE)
    this.frames.push(frame)
    if (!late) this.sent++
    if (!late && this.frames.length > MOST) this.frames.shift(), this.sent--, this.gone++
    return !late
  }

  /** The hub has so many of this line. */
  has(got: number) {
    this.sent -= this.frames.splice(0, Math.max(0, got - this.gone)).length
    this.gone = Math.max(this.gone, got)
  }

  broke() {
    if (this.waits) return
    this.stop()
    this.waits = true
  }

  /** The new line is open, and the hub has said how many it had of the last one: the rest goes out, and then `done`. One that
   *  does not know (it was started anew) had what was sent, or half a sentence would be in it twice. */
  flow(got: number | null, send: (frame: Uint8Array<ArrayBuffer>) => void, done: () => void) {
    if (got === null) this.frames.splice(0, this.sent)
    else this.has(got)
    this.waits = this.full = false
    this.gone = this.sent = 0
    const from = performance.now()
    const next = () => {
      // By the clock: in a page out of sight a timer comes late.
      const due = Math.max(FASTER, Math.floor(((performance.now() - from) / FRAME_MS) * FASTER))
      while (this.sent < this.frames.length && this.sent < due) send(this.frames[this.sent++]!)
      if (this.sent < this.frames.length) return
      clearInterval(this.flows)
      this.flows = undefined
      done()
    }
    this.flows = setInterval(next, FRAME_MS)
    next()
  }

  stop() {
    clearInterval(this.flows)
    this.flows = undefined
  }
}
