// The hearing a talk goes by, in one of two strengths: Best on the graphics card, Light on the processor. When Best does
// not start or breaks off, Light takes its place, also in the middle of a talk; when Light breaks off, it is started anew.
// It can also rest, with all it holds given back. While there is none, what he says is kept, and heard once there is.

import type { EarsEvents, Hears } from './ears.ts'
import type { EarsLike, Hearing } from './hearing.ts'
import { log } from './libs.ts'
import { RATE } from './turn.ts'

export type Strength = { hearing: Hearing; end(): unknown }
/** `ended`: it broke off after its start. */
export type Opens = (ended: (why: string) => void) => Promise<Strength>

/** Of what he says: more is not kept, so that a hearing that never comes does not fill the memory. */
const KEEPS_S = 60
/** No sound comes while he is silent. So much of a pause is put in again: enough to hear that it was one. */
const PAUSE_S = 1
const SPELLS_MS = 2500
/** So often within so long Light may break off, or not start, before it is given up. */
const TRIES = 3
const TRIES_MS = 10 * 60_000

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
    let sound: Float32Array[] = []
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

/** `standsIn`: Light in place of Best, and why. `lost`: there is no hearing to be had here. */
export function twoStrengths(best: Opens, light: Opens, standsIn: (why: string) => void, lost: (why: string) => void = () => {}) {
  let chosen: 'best' | 'light' = 'light'
  let now: Strength | null = null
  let isBest = false
  let coming: Promise<void> | null = null
  /** What is being given back: the next waits for it. */
  let going: Promise<unknown> = Promise.resolve()
  /** It does not do its work here, so it is not tried again. */
  let poor = false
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
  const open = async (opens: Opens, ended: (why: string) => void) => {
    let strength: Strength | null = null, early: string | null = null
    strength = await opens((why) => {
      early ??= why
      if (strength && now === strength) ended(why)
    })
    if (early === null) {
      isBest = opens === best
      return put(strength)
    }
    void strength.end()
    throw new Error(early)
  }
  const instead = (why: string) => {
    leave()
    standsIn(why)
    return bringLight()
  }
  /** Tried again a few times, then given up. */
  const bringLight = async (): Promise<void> => {
    try {
      await open(light, (why) => {
        log(`talk: the hearing broke off and is started anew: ${why}`)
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
    going = Promise.all([going, before.end()])
  }

  const openBest = () => open(best, (why) => void comes(instead(why)))
  const bring = async () => {
    await going
    const began = performance.now()
    if (chosen === 'best' && !poor) await openBest().catch((error: Error) => instead(error.message))
    else await bringLight()
    tookMs = performance.now() - began
  }
  /** Until it hears. */
  const wake = async () => {
    while (!over && (!now || coming)) await (coming ?? comes(bring()))
  }

  return {
    wake,
    /** It is on its way. */
    loads: () => coming !== null,
    /** How long the last start took, until it heard. */
    tookMs: () => tookMs,
    /** Until all it held is given back. */
    rest(): Promise<unknown> {
      leave()
      return going
    },
    /** `tried`: why that strength does not do its work here, or null. */
    async start(strength: 'best' | 'light', tried: (hearing: Hearing) => Promise<string | null>) {
      chosen = strength
      await wake()
      if (isBest) {
        const why = await tried(now!.hearing).catch((error: Error) => error.message)
        if (isBest && !why) return
        // It may have broken off meanwhile.
        if (isBest) {
          poor = true
          void comes(instead(why!))
        }
        await wake()
      }
      if (now) await tried(now.hearing).catch(() => {}) // A slow computer is told, never refused.
    },
    hearing: ((on) => {
      const talk = new Talk(on), { close } = talk
      talks.add(talk)
      talk.close = () => (talks.delete(talk), close.call(talk))
      talk.hears(now?.hearing ?? null)
      return talk
    }) as Hearing,
  }
}
