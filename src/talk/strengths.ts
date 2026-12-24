// The hearing and the voice a talk goes by, in one of two strengths: Best on the graphics card, Light on the
// processor. When Best does not start or breaks off, Light takes its place, also in the middle of a talk and of a
// sentence.

import type { EarsEvents } from './ears.ts'
import type { EarsLike, Hearing } from './hearing.ts'
import type { Voice } from './mouth.ts'

export type Strength = { hearing: Hearing; voice: Voice; end(): void }

export function twoStrengths(best: () => Promise<Strength>, light: () => Promise<Strength>, standsIn: (why: string) => void) {
  let now: Strength | null = null
  let change: Promise<Strength> | null = null
  const talks = new Set<{ on: EarsEvents; ears: EarsLike | null }>()

  /** Light, once and for as long as this runs. */
  const standIn = (why: string): Promise<Strength> =>
    (change ??= (async () => {
      standsIn(why)
      const gone = now
      const next = await light()
      now = next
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
      await tried(now).catch(() => {}) // A slow computer is told, never refused.
    },
    hearing: ((on) => {
      const talk = { on, ears: now!.hearing(on) as EarsLike | null }
      talks.add(talk)
      return {
        push: (sound) => talk.ears?.push(sound),
        close() {
          talks.delete(talk)
          talk.ears?.close()
        },
      }
    }) as Hearing,
    voice: (async (text, signal) => {
      const mine = now!
      try {
        return await mine.voice(text, signal)
      } catch (error) {
        // Only what Best leaves unsaid is said again: Light has no other.
        if (signal.aborted || (change && mine === (await change))) throw error
        const next = await standIn((error as Error).message)
        return next.voice(text, signal)
      }
    }) as Voice,
  }
}
