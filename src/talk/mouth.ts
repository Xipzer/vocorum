// The voice: sentences go to the voice program (talk-programs/voice.mjs) one after another, and come back
// as 24 kHz sound.

import { VOICE_RATE } from './audio.ts'
import { log } from './libs.ts'

export type Voice = { url: string; key: string }

const PIECE = VOICE_RATE * 0.08

export class Mouth {
  cancelled = false
  private stop = new AbortController()
  private running: Promise<void> = Promise.resolve()

  private voice: Voice
  private play: (sound: Float32Array) => void

  constructor(voice: Voice, play: (sound: Float32Array) => void) {
    this.voice = voice
    this.play = play
  }

  /** `made`: all of its sound was handed over. */
  say(sentence: string, made?: () => void) {
    this.running = this.running.then(() => this.speak(sentence, made)).catch((error: Error) => {
      if (!this.cancelled) log('talk: the voice failed:', error.message)
    })
  }

  private async speak(text: string, made?: () => void) {
    if (this.cancelled) return
    const response = await fetch(`${this.voice.url}/speak`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.voice.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(60_000)]),
    })
    if (!response.ok) throw new Error(`it answered ${response.status}`)
    const sound = new Float32Array(await response.arrayBuffer())
    if (this.cancelled) return
    for (let i = 0; i < sound.length; i += PIECE) this.play(sound.subarray(i, i + PIECE))
    made?.()
  }

  /** Until all of it is made, with what is still added meanwhile. */
  async end() {
    for (let last: Promise<void> | null = null; last !== this.running; ) await (last = this.running)
  }

  cancel() {
    this.cancelled = true
    this.stop.abort()
  }
}
