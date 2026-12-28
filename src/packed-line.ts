// What an app hears of its hub all day is one stream of alike words: packed as one it is a fifth of its size, a frame packed
// by itself is not half. Each numbered frame goes into that stream with a line break behind it, and what comes out goes on
// the line as bytes (unpacked.rs). The greeting, and what is said out of band, stays text.
// The size of a packed line tells a little of what is alike in it: no key, token or sign-in goes over the numbered line.
import zlib from 'node:zlib'
import { WebSocket } from 'ws'

export const packs = (said: unknown) => said === 'deflate'

export class PackedLine {
  // A window of 8 KB instead of 32: 64 KB of memory for each line instead of 256, and some 5 % more bytes.
  private readonly stream = zlib.createDeflateRaw({ windowBits: 13, memLevel: 6, flush: zlib.constants.Z_SYNC_FLUSH })

  constructor(line: WebSocket) {
    this.stream.on('data', (part: Buffer) => { if (line.readyState === WebSocket.OPEN) line.send(part) })
    // Unheard, it would end the hub. The app comes back by itself, on a new one.
    this.stream.on('error', () => line.terminate())
    line.once('close', () => this.stream.destroy())
  }

  send(frame: string) {
    if (!this.stream.destroyed) this.stream.write(`${frame}\n`)
  }
}
