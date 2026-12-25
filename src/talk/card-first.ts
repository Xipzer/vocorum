// Best's voice: made on the graphics card, and by the program on the processor, which is always there, while the card
// does not do it (full, gone, too slow, or what it needs is still on its way). It is the same voice, so he hears no more
// of that than a later start.

import { log } from './libs.ts'
import type { Voice } from './mouth.ts'

const AGAIN_MS = 10 * 60_000
const LATE_MS = 10_000

export function cardFirst(open: () => Promise<{ voice: Voice; end(): void }>, processor: Voice, { againMs = AGAIN_MS, lateMs = LATE_MS, say = log as (line: string) => void } = {}) {
  let card: Awaited<ReturnType<typeof open>> | null = null
  let told = false
  const without = (why: string) => {
    card?.end()
    card = null
    if (!told) say(`talk: the voice runs on the processor, not on the graphics card: ${why}`)
    told = true
    setTimeout(() => void start(), againMs).unref()
  }
  const start = async () => {
    try {
      card = await open()
      say('talk: the voice runs on the graphics card')
      told = false
    } catch (error) {
      without((error as Error).message)
    }
  }
  const voice: Voice = async (text, signal) => {
    const on = card
    if (on) {
      try {
        return await on.voice(text, AbortSignal.any([signal, AbortSignal.timeout(lateMs)]))
      } catch (error) {
        if (signal.aborted) throw error
        if (card === on) without((error as Error).message)
      }
    }
    return processor(text, signal)
  }
  return { start, voice }
}
