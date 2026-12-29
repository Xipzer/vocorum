// The hearing a talk goes by, in one of two strengths: Best on the graphics card, Light on the processor. When Best does
// not start or breaks off, Light takes its place, also in the middle of a talk; when Light breaks off, it is started anew.
// Best is tried again once nobody talks, beside a Light that goes on hearing until Best is there: nobody waits for that.
// It can also rest, with all it holds given back. While there is none, what he says is kept, and heard once there is.

import type { EarsEvents, Hears } from './ears.ts'
import type { EarsLike, Hearing } from './hearing.ts'
import { log } from './libs.ts'
import { RATE } from './turn.ts'

export type Strength = { hearing: Hearing; end(): unknown }
/** `ended`: it broke off after its start. `stop`: it is not waited for any more, and is to end; it settles once it has. */
export type Opens = (ended: (why: string) => void, stop: AbortSignal) => Promise<Strength>

/** Of what he says: more is not kept, so that a hearing that never comes does not fill the memory. */
const KEEPS_S = 60
/** No sound comes while he is silent. So much of a pause is put in again: enough to hear that it was one. */
const PAUSE_S = 1
/** A hearing that begins in the middle of a word takes it for another ("Oh" for "Hello"): so much silence goes before what was kept. */
const BEFORE_S = 0.5
const SPELLS_MS = 2500
/** So often within so long Light may break off, or not start, before it is given up. */
const TRIES = 3
const TRIES_MS = 10 * 60_000
/** For Best to hear: where he waits for it, and where nobody does. */
const WAITS_MS = 20_000
const STARTS_MS = 90_000

class Talk implements EarsLike {
  private ears: EarsLike | null = null
  private on: EarsEvents
  private kept: Array<Float32Array | 'finish' | 'goOn'> = []
  private samples = 0
  private lastAt = 0
  /** Until then it may still spell what was kept before he muted himself. */
  private spellsUntil = 0

  constructor(on: EarsEvents) {
    this.on = { ...on, over: () => ((this.spellsUntil = 0), on.over()) }
  }

  hears(hearing: Hearing | null) {
    this.ears?.close()
    this.ears = hearing?.(this.on) ?? null
    if (!this.ears) return this.on.hears?.('soon')
    let sound: Float32Array[] = this.samples ? [new Float32Array(BEFORE_S * RATE)] : []
    const heard = () => {
      if (sound.length) this.ears!.push(joined(sound))
      sound = []
    }
    for (const one of this.kept) {
      if (typeof one !== 'string') {
        sound.push(one)
        continue
      }
      heard()
      this.ears[one]()
      this.spellsUntil = one === 'finish' ? performance.now() + SPELLS_MS + (this.samples / RATE) * 1000 : 0
    }
    heard()
    this.kept = []
    this.samples = this.lastAt = 0
    this.on.hears?.('yes')
  }

  push(sound: Float32Array) {
    if (this.ears) return this.ears.push(sound)
    const now = performance.now(), pause = (now - this.lastAt) / 1000 - sound.length / RATE
    if (this.lastAt && pause > 0.1) this.keep(new Float32Array(Math.round(Math.min(pause, PAUSE_S) * RATE)))
    this.lastAt = now
    this.keep(sound)
  }

  private keep(sound: Float32Array) {
    if (this.samples > KEEPS_S * RATE) return
    this.kept.push(sound)
    if ((this.samples += sound.length) <= KEEPS_S * RATE) return
    log(`talk: there is still no hearing after ${KEEPS_S} s of what he says, so what he says from here on is lost`)
    this.on.hears?.('not')
  }

  private order(order: 'finish' | 'goOn') {
    if (this.ears) return this.ears[order]()
    // Without a word of his there is nothing to finish.
    if (this.samples) this.kept.push(order)
  }
  finish() {
    this.order('finish')
  }
  goOn() {
    this.spellsUntil = 0
    this.order('goOn')
  }

  waits(ms?: number) {
    this.ears?.waits?.(ms)
  }

  behind() {
    return this.ears ? performance.now() < this.spellsUntil : this.samples > 0 && this.samples <= KEEPS_S * RATE
  }

  close() {
    this.ears?.close()
    this.ears = null
    this.kept = []
  }
}

function joined(parts: Float32Array[]) {
  const all = new Float32Array(parts.reduce((n, part) => n + part.length, 0))
  let at = 0
  for (const part of parts) {
    all.set(part, at)
    at += part.length
  }
  return all
}

/** `standsIn`: Light in place of Best, and why; null once Best is back. `lost`: there is no hearing to be had here. */
export function twoStrengths(best: Opens, light: Opens, standsIn: (why: string | null) => void, lost: (why: string) => void = () => {}) {
  let chosen: 'best' | 'light' = 'light'
  let now: Strength | null = null
  let isBest = false
  let coming: Promise<void> | null = null
  /** What is being given back: the next of its kind waits for it. Light never waits for Best, whose card may hang. */
  const going: Record<'best' | 'light', Promise<unknown>> = { best: Promise.resolve(), light: Promise.resolve() }
  /** It does not do its work here, so it is not tried again. */
  let poor = false
  /** Light stands in for Best, also after a rest, until Best was there again. */
  let failed = false
  /** Best, tried again while nobody talks. */
  let trying: AbortController | null = null
  let started = false
  let broke: number[] = []
  let over = false
  let tookMs = Infinity
  const talks = new Set<Talk>()

  const put = (strength: Strength | null) => {
    now = strength
    for (const talk of talks) talk.hears(strength?.hearing ?? null)
  }
  const comes = (work: Promise<void>) => {
    const mine = (coming = work.finally(() => { if (coming === mine) coming = null }))
    return mine
  }
  const giveUp = (why: string) => {
    over = true
    lost(why)
  }
  const giveBack = (kind: 'best' | 'light', end: () => unknown) => {
    going[kind] = Promise.all([going[kind], end()]).catch(() => {})
  }
  const open = async (kind: 'best' | 'light', ended: (why: string) => void, stop = new AbortController(), within?: number) => {
    let strength: Strength | null = null, early: string | null = null
    const late = within && setTimeout(() => stop.abort(new Error(`it was not ready after ${within / 1000} seconds`)), within)
    const work = going[kind].then(() => {
      stop.signal.throwIfAborted()
      return (kind === 'best' ? best : light)((why) => {
        early ??= why
        if (strength && now === strength) ended(why)
      }, stop.signal)
    })
    const stopped = new Promise<never>((_, no) => stop.signal.addEventListener('abort', () => no(stop.signal.reason as Error), { once: true }))
    try {
      strength = await Promise.race([work, stopped])
      stop.signal.throwIfAborted()
      if (early !== null) throw new Error(early)
    } catch (error) {
      // What still comes of it goes at once.
      giveBack(kind, () => work.then((late) => late.end(), () => {}))
      throw error
    } finally {
      clearTimeout(late)
    }
    isBest = kind === 'best'
    put(strength)
  }
  const instead = (why: string) => {
    leave()
    failed = true
    standsIn(why)
    return bringLight()
  }
  /** Tried again a few times, then given up. */
  const bringLight = async (): Promise<void> => {
    try {
      await open('light', (why) => {
        log(`talk: the hearing broke off and is started anew: ${why}`)
        drop()
        leave()
        again(why)
      })
    } catch (error) {
      log(`talk: the hearing did not start: ${(error as Error).message}`)
      if (tooOften()) return giveUp((error as Error).message)
      return bringLight()
    }
  }
  const tooOften = () => (broke = [...broke.filter((at) => performance.now() - at < TRIES_MS), performance.now()]).length > TRIES
  const again = (why: string) => {
    if (tooOften()) return giveUp(why)
    void comes(bringLight())
  }
  const leave = () => {
    const before = now
    if (!before) return
    put(null)
    giveBack(isBest ? 'best' : 'light', before.end)
  }

  const openBest = async (within: number, stop?: AbortController) => {
    await open('best', (why) => void comes(instead(why)), stop, within)
    if (failed) standsIn(null)
    failed = false
  }
  const bring = async (within: number) => {
    const began = performance.now()
    if (chosen === 'best' && !poor && !failed) await openBest(within).catch((error: Error) => instead(error.message))
    else await bringLight()
    tookMs = performance.now() - began
  }
  const heard = async (within: number) => {
    while (!over && (!now || coming)) await (coming ?? comes(bring(within)))
  }
  const drop = () => {
    const stop = trying
    trying = null
    stop?.abort(new Error('a talk opens'))
  }
  /** The last talk has closed. One that opens meanwhile is Light's, and Best is let go until that has closed too. */
  const bestAgain = async () => {
    while (coming) await coming
    if (!started || !failed || poor || over || trying || talks.size || !now) return
    const before = now, stop = (trying = new AbortController()), began = performance.now()
    try {
      await openBest(STARTS_MS, stop)
      giveBack('light', before.end)
      tookMs = performance.now() - began
    } catch (error) {
      if (trying === stop) standsIn((error as Error).message)
    } finally {
      if (trying === stop) trying = null
    }
  }
  /** As a talk opens: until it hears. */
  const wake = () => {
    drop()
    return heard(WAITS_MS)
  }

  return {
    wake,
    /** It is on its way. */
    loads: () => coming !== null || trying !== null,
    /** How long the last start took, until it heard. */
    tookMs: () => tookMs,
    /** Until all it held is given back. */
    rest(): Promise<unknown> {
      drop()
      leave()
      return Promise.all([going.best, going.light])
    },
    /** `tried`: why that strength does not do its work here, or null. */
    async start(strength: 'best' | 'light', tried: (hearing: Hearing) => Promise<string | null>) {
      chosen = strength
      await heard(STARTS_MS)
      if (isBest) {
        const why = await tried(now!.hearing).catch((error: Error) => error.message)
        if (isBest && !why) return void (started = true)
        // It may have broken off meanwhile.
        if (isBest) {
          poor = true
          void comes(instead(why!))
        }
        await heard(STARTS_MS)
      }
      if (now) await tried(now.hearing).catch(() => {}) // A slow computer is told, never refused.
      started = true
    },
    hearing: ((on) => {
      drop()
      const talk = new Talk(on), { close } = talk
      talks.add(talk)
      talk.close = () => {
        close.call(talk)
        if (talks.delete(talk) && !talks.size) void bestAgain()
      }
      talk.hears(now?.hearing ?? null)
      return talk
    }) as Hearing,
  }
}
