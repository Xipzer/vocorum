// A recording as what a recogniser takes: 16 kHz, one channel. Opus in Ogg or WebM (what Discord sends, and what
// browsers record) is read here, so it needs no ffmpeg; anything else (an older iPhone's AAC) goes through ffmpeg.

import { spawn } from 'node:child_process'
import OpusScript from 'opusscript'

export const RATE = 16_000
export type Sound = Float32Array

/** The Opus packets of an Ogg file, its two header packets left out. */
function* oggPackets(file: Buffer): Generator<Buffer> {
  let open: Buffer[] = []
  let headers = 2
  for (let at = 0; at + 27 <= file.length && file.toString('latin1', at, at + 4) === 'OggS';) {
    const sizes = file.subarray(at + 27, at + 27 + file[at + 26]!)
    let from = at + 27 + sizes.length
    for (const size of sizes) {
      open.push(file.subarray(from, from + size))
      from += size
      // A packet goes on for as long as its pieces are full.
      if (size === 255) continue
      const packet = open.length === 1 ? open[0]! : Buffer.concat(open)
      open = []
      if (headers > 0) headers--
      else if (packet.length) yield packet
    }
    at = from
  }
}

const HOLDS_MORE = new Set([0x18538067 /* Segment */, 0x1f43b675 /* Cluster */, 0xa0 /* BlockGroup */])
/** The packets of a WebM file with one sound track. */
function* webmPackets(file: Buffer): Generator<Buffer> {
  const number = (at: number, keepMark: boolean): [value: number, next: number, unknown: boolean] => {
    const first = file[at] ?? 0
    const length = Math.clz32(first) - 23
    if (length > 8) throw new Error('not a WebM file')
    let value = keepMark ? first : first & (0xff >> length)
    let ones = (first | (0xff00 >> length) & 0xff) === 0xff
    for (let i = 1; i < length; i++) {
      value = value * 256 + (file[at + i] ?? 0)
      ones &&= file[at + i] === 0xff
    }
    return [value, at + length, ones]
  }
  for (let at = 0; at < file.length;) {
    const [id, sizeAt] = number(at, true)
    const [size, from, unknown] = number(sizeAt, false)
    // What a browser still wrote as it recorded has no size of its own: it is walked through like the others.
    if (HOLDS_MORE.has(id)) at = from
    else if (unknown) throw new Error('not a WebM file that can be read')
    else {
      if (id === 0xa3 /* SimpleBlock */ || id === 0xa1 /* Block */) {
        const [, afterTrack] = number(from, false)
        if ((file[afterTrack + 2]! & 0x06) !== 0) throw new Error('its sound is packed in a way that is not read here')
        yield file.subarray(afterTrack + 3, Math.min(file.length, from + size))
      }
      at = from + size
    }
  }
}

type How = { ffmpeg?: string; /** Seconds. */ longest?: number }
const tooLong = (longest: number) => new Error(`This recording is longer than ${Math.round(longest / 60)} minutes. Send it in parts.`)

async function decodeOpus(packets: Iterable<Buffer>, { longest = Infinity }: How): Promise<Sound> {
  const opus = new OpusScript(RATE, 1, OpusScript.Application.AUDIO)
  const parts: Sound[] = []
  let length = 0
  let bad = 0
  let read = 0
  try {
    for (const packet of packets) {
      try {
        const pcm = opus.decode(packet)
        const part = new Float32Array(pcm.length >> 1)
        for (let i = 0; i < part.length; i++) part[i] = pcm.readInt16LE(i * 2) / 32768
        parts.push(part)
        length += part.length
      } catch {
        bad++
      }
      read++
      // An hour of silence is a small file.
      if (length > longest * RATE) throw tooLong(longest)
    }
  } finally {
    opus.delete()
  }
  if (!length || bad > read / 10) throw new Error('the recording is damaged')
  const all = new Float32Array(length)
  let at = 0
  for (const part of parts) { all.set(part, at); at += part.length }
  return all
}

function throughFfmpeg(file: Buffer, { ffmpeg = 'ffmpeg', longest = 24 * 3600 }: How): Promise<Sound> {
  return new Promise((resolve, reject) => {
    const tool = spawn(ffmpeg, ['-v', 'error', '-protocol_whitelist', 'pipe', '-i', 'pipe:0', '-vn', '-t', String(longest + 1), '-ac', '1', '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const out: Buffer[] = []
    const late = setTimeout(() => tool.kill('SIGKILL'), 60_000)
    tool.stdout.on('data', (chunk: Buffer) => out.push(chunk))
    tool.stdin.on('error', () => {})
    tool.on('error', (error: NodeJS.ErrnoException) => { clearTimeout(late); reject(error.code === 'ENOENT' ? new NeedsFfmpeg() : error) })
    tool.on('close', (code) => {
      clearTimeout(late)
      const pcm = Buffer.concat(out)
      if (code !== 0 || pcm.length < 4) return reject(new Error('the recording could not be read'))
      if (pcm.length > (longest * RATE + RATE / 2) * 4) return reject(tooLong(longest))
      resolve(new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.length & ~3))))
    })
    tool.stdin.end(file)
  })
}

export class NeedsFfmpeg extends Error {
  constructor() { super('This recording needs ffmpeg to be read. Install ffmpeg on the hub\'s computer, then try again.') }
}

export async function soundOf(file: Buffer, how: How = {}): Promise<Sound> {
  if (file.toString('latin1', 0, 4) === 'OggS' && file.subarray(0, 200).includes('OpusHead')) return decodeOpus(oggPackets(file), how)
  if (file.length > 4 && file.readUInt32BE(0) === 0x1a45dfa3 && file.subarray(0, 4096).includes('A_OPUS')) return decodeOpus(webmPackets(file), how)
  return throughFfmpeg(file, how)
}

/** As a WAV file, which every recogniser reads. */
export function wav(sound: Sound): Buffer {
  const out = Buffer.alloc(44 + sound.length * 2)
  out.write('RIFF', 0, 'latin1')
  out.writeUInt32LE(36 + sound.length * 2, 4)
  out.write('WAVEfmt ', 8, 'latin1')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(RATE, 24)
  out.writeUInt32LE(RATE * 2, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36, 'latin1')
  out.writeUInt32LE(sound.length * 2, 40)
  for (let i = 0; i < sound.length; i++) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sound[i]!)) * 32767), 44 + i * 2)
  return out
}
