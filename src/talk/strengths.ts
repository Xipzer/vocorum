// The hearing and the voice a talk goes by, in one of two strengths: Best on the graphics card, Light on the
// processor. When Best does not start or breaks off, Light takes its place, also in the middle of a talk and of a
// sentence.

import type { EarsEvents } from './ears.ts'
import type { EarsLike, Hearing } from './hearing.ts'
import type { Voice } from './mouth.ts'

export type Strength = { hearing: Hearing; voice: Voice; end(): void }

// Best has a sentence in under a second; what takes this long does not come.
const BEST_AT_MOST_MS = 10_000

export function twoStrengths(best: () => Promise<Strength>, light: () => Promise<Strength>, standsIn: (why: string) => void, atMost = BEST_AT_MOST_MS) {
  let now: Strength | null = null
  let change: Promise<Strength> | null = null
  /** Light runs: nothing takes its place, and it has its time. */
  let last = false
  const talks = new Set<{ on: EarsEvents; ears: EarsLike | null }>()

  /** Light, once and for as long as this runs. */
  const standIn = (why: string): Promise<Strength> =>
    (change ??= (async () => {
      standsIn(why)
      const gone = now
      const next = await light()
      now = next
      last = true
      for (const talk of talks) {
        talk.ears?.close()
        talk.ears = next.hearing(talk.on)
      }
      gone?.end()
      return next
    })())

  return {
    standIn,
    /** `tried`: why that strength does not do its work here, or null. */
    async start(strength: 'best' | 'light', tried: (strength: Strength) => Promise<string | null>) {
      if (strength === 'best') {
        try {
          const started = await best()
          now ??= started
          const poor = await tried(started)
          if (poor) void standIn(poor)
          if (!change) return
        } catch (error) {
          void standIn((error as Error).message)
        }
      }
      now = await (change ?? light())
      last = true
      await tried(now).catch(() => {}) // A slow computer is told, never refused.
    },
    hearing: ((on) => {
      const talk = { on, ears: now!.hearing(on) as EarsLike | null }
      talks.add(talk)
      return {
        push: (sound) => talk.ears?.push(sound),
        finish: () => talk.ears?.finish(),
        goOn: () => talk.ears?.goOn(),
        close() {
          talks.delete(talk)
          talk.ears?.close()
        },
      }
    }) as Hearing,
    voice: (async (text, signal) => {
      const mine = now!
      if (last) return mine.voice(text, signal)
      try {
        const late = AbortSignal.timeout(atMost)
        // Also when it does not listen to being called off.
        return await Promise.race([mine.voice(text, AbortSignal.any([signal, late])), new Promise<never>((_, reject) => late.addEventListener('abort', () => reject(new Error(`no sound after ${atMost / 1000} s`)), { once: true }))])
      } catch (error) {
        if (signal.aborted) throw error
        const next = await standIn((error as Error).message)
        return next.voice(text, signal)
      }
    }) as Voice,
  }
}
