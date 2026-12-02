// Voice notes become ogg/opus on the hub (src/attachments.ts toOggOpus): a recording that is
// already Opus is moved over as it is, anything else is encoded, and both keep the whole recording.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { toOggOpus } from '../src/attachments.ts'

const ffmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-voice-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const record = (name: string, ...codec: string[]) => {
  const file = path.join(dir, name)
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=12', ...codec, file])
  return fs.readFileSync(file)
}
const probe = (data: Buffer) => {
  const file = path.join(dir, 'probe.ogg')
  fs.writeFileSync(file, data)
  const out = JSON.parse(execFileSync('ffprobe', ['-hide_banner', '-loglevel', 'error', '-show_entries', 'stream=codec_name,bit_rate:format=duration,format_name', '-of', 'json', file], { encoding: 'utf8' })) as { streams: Array<{ codec_name: string }>; format: { duration: string; format_name: string } }
  return { codec: out.streams[0]!.codec_name, container: out.format.format_name, seconds: Math.round(Number(out.format.duration)) }
}

test.skipIf(!ffmpeg)('an iPhone recording (mp4, AAC) is encoded to ogg/opus, whole', async () => {
  const made = await toOggOpus(record('phone.m4a', '-c:a', 'aac'), 'audio/mp4')
  expect(made?.contentType).toBe('audio/ogg')
  expect(probe(made!.data)).toEqual({ codec: 'opus', container: 'ogg', seconds: 12 })
})

test.skipIf(!ffmpeg)('a recording that is already Opus (webm) is moved into ogg without encoding: the same audio packets', async () => {
  const recorded = record('desk.webm', '-c:a', 'libopus', '-b:a', '96k')
  const made = await toOggOpus(recorded, 'audio/webm;codecs=opus')
  expect(probe(made!.data)).toEqual({ codec: 'opus', container: 'ogg', seconds: 12 })
  // Encoded again at the hub's 32 kbit/s it would be a third of the size; copied, it keeps its own.
  expect(made!.data.length).toBeGreaterThan(recorded.length * 0.8)
  // Named without its codec, the same file is encoded: smaller, still whole.
  const encoded = await toOggOpus(recorded, 'audio/webm')
  expect(probe(encoded!.data)).toEqual({ codec: 'opus', container: 'ogg', seconds: 12 })
  expect(encoded!.data.length).toBeLessThan(recorded.length * 0.6)
})

test.skipIf(!ffmpeg)('a file that says Opus and is not is still encoded', async () => {
  const made = await toOggOpus(record('odd.webm', '-c:a', 'libvorbis'), 'audio/webm;codecs=opus')
  expect(probe(made!.data)).toEqual({ codec: 'opus', container: 'ogg', seconds: 12 })
})
