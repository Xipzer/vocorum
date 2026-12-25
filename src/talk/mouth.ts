// The voice: sentences go to it one after another, and come back as 24 kHz sound.

import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { VOICE_RATE } from './audio.ts'
import { log } from './libs.ts'
import { FIRST_VOICE } from './voices.ts'

/** A sentence as sound, VOICE_RATE. */
export type Voice = (text: string, signal: AbortSignal) => Promise<Float32Array>

/** A voice whose program comes and goes: asked while it is on its way, it answers once it is there. */
export function restingVoice(open: () => Promise<{ voice: Voice; end(): Promise<unknown> }>) {
  let on: ReturnType<typeof open> | null = null
  let going: Promise<unknown> = Promise.resolve()
  const wake = () => {
    if (on) return on
    const mine = (on = going.then(open))
    // It did not start (a full disk): the next sentence tries again.
    mine.catch(() => { if (on === mine) on = null })
    return mine
  }
  return {
    wake,
    rest(): Promise<unknown> {
      const before = on
      on = null
      return (going = Promise.all([going, before?.then((program) => program.end(), () => {})]))
    },
    voice: (async (text, signal) => {
      const late = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }))
      const { voice } = await Promise.race([wake(), late])
      return voice(text, signal)
    }) as Voice,
  }
}

/** Talk's own: the voice program (talk-programs/voice.mjs). `chosen`: asked for each sentence. */
export const lightVoice = ({ url, key }: { url: string; key: string }, chosen: () => string = () => FIRST_VOICE): Voice => async (text, signal) => {
  const response = await fetch(`${url}/speak`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ text, voice: chosen() }), signal })
  if (!response.ok) throw new Error(`it answered ${response.status}`)
  return new Float32Array(await response.arrayBuffer())
}

/** The port the voice program says once it can speak. `within`: then it is ended, as one on a card that hangs would keep
 *  its part of the card for ever. */
export const voicePort = (program: ChildProcessByStdio<Writable, Readable, null>, within?: number) => new Promise<number>((resolve, reject) => {
  const late = within && setTimeout(() => {
    reject(new Error(`the voice was not ready after ${within / 1000} s`))
    program.kill('SIGKILL')
  }, within)
  const over = (why: string) => (clearTimeout(late), reject(new Error(why)))
  program.once('error', (error) => over(`the voice could not be started: ${error.message}`))
  program.once('exit', (code, signal) => over(`the voice ended by itself (${signal ?? code})`))
  let said = ''
  program.stdout.on('data', (chunk) => {
    const line = /^\{"port":(\d+)\}$/m.exec((said += String(chunk)))
    if (!line) return
    clearTimeout(late)
    resolve(Number(line[1]))
  })
})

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
    const sound = await this.voice(text, AbortSignal.any([this.stop.signal, AbortSignal.timeout(60_000)]))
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
