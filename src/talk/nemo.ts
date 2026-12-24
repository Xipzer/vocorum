// His words from his sound, on a graphics card: the same Nemotron model, run by NVIDIA's own program for it
// (NeMo-Speech.cpp), which talks over a local socket. It reads every 160 ms, where recognizer.ts reads every 560.

import type { Words } from './ears.ts'
import { log } from './libs.ts'

/** Sound that waits for the program longer than this is not sent any more. */
const MOST_WAITING = 10 * 16_000 * 2
const MOST_BEFORE = 10 / 0.08
/** Seconds of sound without a sign from the program: this line hangs. */
const HANGS_S = 10

export class NemoWords implements Words {
  at = 0
  private socket!: WebSocket
  private url: string
  private open = false
  private closed = false
  private before: Uint8Array<ArrayBuffer>[] = []
  private pieces: string[] = []
  private anew = true
  /** Seconds of sound given to lines before this one, and in all. */
  private from = 0
  private given = 0
  private since = 0

  constructor(url: string) {
    this.url = url
    this.connect()
  }

  // The program ends a line after some hours of sound; that it has ended itself is told elsewhere (talk-best.ts).
  private connect() {
    this.open = false
    this.anew = true
    this.since = this.given
    const socket = (this.socket = new WebSocket(this.url))
    socket.onmessage = ({ data }) => { if (socket === this.socket) this.news(JSON.parse(String(data)) as { type?: string; delta?: string; audio_processed?: number; error?: { message?: string } }) }
    socket.onclose = () => { if (socket === this.socket && !this.closed) setTimeout(() => this.closed || socket !== this.socket || this.connect(), 200) }
  }

  private news(m: { type?: string; delta?: string; audio_processed?: number; error?: { message?: string } }) {
    if (m.type === 'session.created') {
      this.socket.send(JSON.stringify({ type: 'session.update', session: { sample_rate: 16_000 } }))
      this.open = true
      this.from = this.given - this.before.reduce((n, b) => n + b.length, 0) / 32_000
      for (const sound of this.before.splice(0)) this.socket.send(sound)
    } else if (m.type === 'error') log('talk: the hearing failed:', m.error?.message ?? '')
    else {
      if (m.audio_processed) this.at = this.from + m.audio_processed
      if (m.type?.endsWith('transcription.delta') && m.delta) {
        // Where it ended what it calls an utterance, the next word comes without its space.
        this.pieces.push(...`${this.anew && !m.delta.startsWith(' ') ? ' ' : ''}${m.delta}`.split(/(?= )/))
        this.anew = false
      } else if (m.type?.endsWith('transcription.completed')) this.anew = true
    }
  }

  async read(sound: Float32Array): Promise<string[]> {
    this.given += sound.length / 16_000
    if (this.given - Math.max(this.at, this.since) > HANGS_S) {
      log('talk: the hearing gave no sign for so long that it begins anew')
      this.renew()
    }
    const bytes = new Uint8Array(Int16Array.from(sound, (v) => Math.max(-1, Math.min(1, v)) * 32767).buffer)
    if (!this.open) {
      this.before.push(bytes)
      if (this.before.length > MOST_BEFORE) this.before.shift()
    }
    else if (this.socket.bufferedAmount < MOST_WAITING) this.socket.send(bytes)
    return this.pieces.splice(0)
  }

  // On a line that has heard a turn before, every eighth "no" or "yes" said alone is missed; on a new one most of them are heard.
  reset() {
    this.pieces.length = 0
    this.renew()
  }

  private renew() {
    const { socket } = this
    this.connect()
    socket.close()
  }

  close() {
    this.closed = true
    this.socket.close()
  }
}
