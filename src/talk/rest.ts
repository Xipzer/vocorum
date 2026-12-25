// Hearing and voice hold gigabytes. When nobody has talked for a while they are given back, and they come again at the
// first sign of the next talk: as it opens, not at his first word.

import { log } from './libs.ts'

const SOON_MS = 15 * 60_000
/** Where he would wait for longer than that for the hearing to come again. */
const SLOW_MS = 4_000
const LATER_MS = 60 * 60_000
const LOOKS_MS = 30_000

/** `always`: never. `inUse`: a talk is open, on hold and muted too, or something else needs them. `tookMs`: until it last heard. */
export function rests({ inUse, tookMs, wake, rest, always }: { always?: boolean; inUse(): boolean; tookMs(): number; wake(): Promise<unknown>; rest(): Promise<unknown> }, say = log as (line: string) => void) {
  let used = performance.now(), asleep = false
  const failed = (error: Error) => say(`talk: ${error.message}`)
  setInterval(() => {
    const now = performance.now()
    if (inUse()) used = now
    if (always || asleep || now - used < (tookMs() < SLOW_MS ? SOON_MS : LATER_MS)) return
    asleep = true
    rest().then(() => { if (asleep) say('talk: nobody has talked for a while, so the memory is given back until the next talk') }, failed)
  }, LOOKS_MS).unref()
  return {
    wake() {
      const slept = asleep
      used = performance.now()
      asleep = false
      wake().then(() => { if (slept) say(`talk: it hears again, after ${(tookMs() / 1000).toFixed(1)} s`) }, failed)
    },
  }
}
