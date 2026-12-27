// Hearing and voice hold memory, and in Best a part of the graphics card. While nobody talks they stay as long as there is
// plenty of both, and go at once when another program needs it. Where there is less, or the computer runs on its battery,
// they go after a while. They come again at the first sign of the next talk: as he presses the button, not at his first word.

import type { Room } from '../memory-room.ts'
import { log } from './libs.ts'

const SOON_MS = 15 * 60_000
/** Where he would wait for longer than that for the hearing to come again. */
const SLOW_MS = 4_000
const LATER_MS = 60 * 60_000
/** So long after a press it is kept whoever wants it: his device may still ask him for the microphone. */
const KEPT_MS = 60_000
/** And so long after a talk: a line that broke is there again by then. */
const BACK_MS = 20_000

/** `always`: never. `inUse`: a talk is open, on hold and muted too, or something else needs them. `tookMs`: until it last
 *  heard. `room`: of memory and card, whichever has less; asked only while it holds them and nobody talks;
 *  `used`: it was not asked since they were in use, or came. */
export function rests({ inUse, tookMs, wake, rest, room, always, looksMs = 1_000 }: { always?: boolean; inUse(): boolean; tookMs(): number; wake(): Promise<unknown>; rest(): Promise<unknown>; room(used: boolean): Promise<Room>; looksMs?: number }, say = log as (line: string) => void) {
  let used = performance.now(), pressed = -Infinity, asleep = false, looking = false, anew = true
  const failed = (error: Error) => say(`talk: ${error.message}`)
  const look = async () => {
    const kept = () => {
      if (inUse()) [used, pressed] = [performance.now(), -Infinity]
      return inUse() || performance.now() - pressed < KEPT_MS || performance.now() - used < BACK_MS
    }
    if (kept()) return void (anew = true)
    const first = anew
    anew = false
    const there = await room(first), idle = performance.now() - used
    // A talk may have opened meanwhile.
    if (asleep || kept() || there === 'plenty' || (there === 'some' && idle < (tookMs() < SLOW_MS ? SOON_MS : LATER_MS))) return
    asleep = true
    await rest()
    if (asleep) say(`talk: ${there === 'none' ? 'another program needs the memory' : 'nobody has talked for a while'}, so it is given back until the next talk`)
  }
  if (!always) setInterval(() => {
    if (asleep || looking) return
    looking = true
    look().catch(failed).finally(() => { looking = false })
  }, looksMs).unref()
  return {
    wake() {
      const slept = asleep
      used = pressed = performance.now()
      asleep = false
      wake().then(() => { if (slept) say(`talk: it hears again, after ${(tookMs() / 1000).toFixed(1)} s`) }, failed)
    },
  }
}
