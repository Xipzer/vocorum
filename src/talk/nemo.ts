// His words from his sound, on a graphics card: the same Nemotron model, run by NVIDIA's own program for it
// (NeMo-Speech.cpp), which talks over a local socket. It reads every 160 ms, where recognizer.ts reads every 560.

import type { Words } from './ears.ts'
import { log } from './libs.ts'

/** Sound that waits for the program longer than this is not sent any more. */
const MOST_WAITING = 10 * 16_000 * 2

export class NemoWords implements Words {
  at = 0
  private socket: WebSocket
  private open = false
  private closed = false
  private before: Uint8Array<ArrayBuffer>[] = []
  private pieces: string[] = []
  private anew = true

  constructor(url: string, ended: (error: Error) => void) {
    this.socket = new WebSocket(url)
    this.socket.onmessage = ({ data }) => this.news(JSON.parse(String(data)) as { type?: string; delta?: string; audio_processed?: number; error?: { message?: string } })
    this.socket.onclose = () => !this.closed && ended(new Error('the program that hears closed the line'))
  }

  private news(m: { type?: string; delta?: string; audio_processed?: number; error?: { message?: string } }) {
    if (m.type === 'session.created') {
      this.socket.send(JSON.stringify({ type: 'session.update', session: { sample_rate: 16_000 } }))
      this.open = true
      for (const sound of this.before.splice(0)) this.socket.send(sound)
    } else if (m.type === 'error') log('talk: the hearing failed:', m.error?.message ?? '')
    else {
      if (m.audio_processed) this.at = m.audio_processed
      if (m.type?.endsWith('transcription.delta') && m.delta) {
        // Where it ended what it calls an utterance, the next word comes without its space.
        this.pieces.push(...`${this.anew && !m.delta.startsWith(' ') ? ' ' : ''}${m.delta}`.split(/(?= )/))
        this.anew = false
      } else if (m.type?.endsWith('transcription.completed')) this.anew = true
    }
  }

  async read(sound: Float32Array): Promise<string[]> {
    const bytes = new Uint8Array(Int16Array.from(sound, (v) => Math.max(-1, Math.min(1, v)) * 32767).buffer)
    if (!this.open) this.before.push(bytes)
    else if (this.socket.bufferedAmount < MOST_WAITING) this.socket.send(bytes)
    return this.pieces.splice(0)
  }

  reset() {}

  close() {
    this.closed = true
    this.socket.close()
  }
}
