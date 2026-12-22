// The shape of a sound file, for its small copy in the Workspace's list: the same loudness bytes a voice note has
// (waveform.ts), made once from the file and kept beside it. Not the file's `waveform`: that one says "a voice note".
import { spawn } from 'node:child_process'
import { fewer, LEVEL_SECS, levelByte } from './waveform.ts'

// The one ffmpeg reader each type may be read with, never one it guesses from the bytes: a file from any sender
// could otherwise be a playlist naming other files.
export const SOUND_FORMATS: Record<string, string> = { 'audio/ogg': 'ogg', 'audio/opus': 'ogg', 'application/ogg': 'ogg', 'audio/webm': 'webm', 'audio/mp4': 'mov', 'audio/x-m4a': 'mov', 'audio/m4a': 'mov', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mpeg3': 'mp3', 'audio/x-mpeg-3': 'mp3', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/flac': 'flac', 'audio/x-flac': 'flac' }
export const soundFormat = (contentType: string): string | undefined => {
  const type = contentType.split(';')[0]!.trim().toLowerCase()
  return Object.hasOwn(SOUND_FORMATS, type) ? SOUND_FORMATS[type] : undefined
}

const RATE = 8000
const TIMEOUT_MS = 60_000

/** Reads the file as it is decoded, a tenth of a second at a time: an hour of music never stands in memory. */
export async function soundWaves(ffmpeg: string, file: string, format: string): Promise<Uint8Array> {
  const step = Math.round(RATE * LEVEL_SECS)
  const levels: number[] = []
  let sum = 0, count = 0, odd: Buffer | null = null
  const run = spawn(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe', '-threads', '1', '-f', format, '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: TIMEOUT_MS, killSignal: 'SIGKILL' })
  const ended = new Promise<number | null>((resolve, reject) => run.on('error', reject).on('close', resolve))
  ended.catch(() => {})
  for await (const part of run.stdout) {
    const bytes: Buffer = odd ? Buffer.concat([odd, part as Buffer]) : (part as Buffer)
    const even = bytes.length - (bytes.length % 2)
    odd = even < bytes.length ? bytes.subarray(even) : null
    for (let i = 0; i < even; i += 2) {
      const v = bytes.readInt16LE(i) / 32768
      sum += v * v
      if (++count < step) continue
      levels.push(levelByte(Math.sqrt(sum / count)))
      sum = count = 0
    }
  }
  // Not 0 is a failure, and null too: ended from outside (out of time, out of memory), with only a part of it read.
  if ((await ended) !== 0) throw new Error('The sound could not be read')
  if (count && !levels.length) levels.push(levelByte(Math.sqrt(sum / count)))
  if (!levels.length) throw new Error('No sound in the file')
  return fewer(levels)
}
