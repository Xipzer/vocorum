// Best's voice: made on the graphics card, and by the program on the processor, which is always there, while the card
// does not do it (full, gone, too slow, or what it needs is still on its way). It is the same voice, so he hears no more
// of that than a later start.

import { log } from './libs.ts'
import type { Voice } from './mouth.ts'

const AGAIN_MS = 10 * 60_000
/** A card that hangs is silence for him, so no longer than a healthy one needs: under a load of 90 a very long sentence
 *  took it 1.1 s at the most, and 15% more with another program on the card. The processor then needs about 0.7 s. */
const LATE_MS = 3_000

export function cardFirst(open: () => Promise<{ voice: Voice; end(): unknown }>, processor: Voice, { againMs = AGAIN_MS, lateMs = LATE_MS, say = log as (line: string) => void } = {}) {
  let card: Awaited<ReturnType<typeof open>> | null = null
  let told = false, loading = false
  let again: NodeJS.Timeout | undefined
  /** One after the other: started, given back. */
  let turns: Promise<unknown> = Promise.resolve()
  const without = (why: string) => {
    void card?.end()
    card = null
    if (!told) say(`talk: the voice runs on the processor, not on the graphics card: ${why}`)
    told = true
    clearTimeout(again)
    again = setTimeout(() => void start(), againMs).unref()
  }
  const start = () => (turns = turns.then(async () => {
    if (card) return
    loading = true
    try {
      card = await open()
      say('talk: the voice runs on the graphics card')
      told = false
    } catch (error) {
      without((error as Error).message)
    } finally {
      loading = false
    }
  }))
  const rest = () => (turns = turns.then(() => {
    clearTimeout(again)
    const before = card
    card = null
    told = false
    return before?.end()
  }))
  // One after another, so that a sentence has its time from its own turn on.
  let line: Promise<unknown> = Promise.resolve()
  const byCard = (text: string, signal: AbortSignal): Promise<Float32Array | null> => {
    const turn = line.then(async () => {
      const on = card
      if (!on) return null
      signal.throwIfAborted()
      try {
        return await on.voice(text, AbortSignal.any([signal, AbortSignal.timeout(lateMs)]))
      } catch (error) {
        if (signal.aborted) throw error
        if (card === on) without((error as Error).message)
        return null
      }
    })
    line = turn.catch(() => {})
    return turn
  }
  const voice: Voice = async (text, signal) => (card && (await byCard(text, signal))) || processor(text, signal)
  return { start, rest, voice, loads: () => loading }
}
