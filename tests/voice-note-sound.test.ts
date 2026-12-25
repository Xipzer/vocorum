// A recording is read without ffmpeg where it is Opus: in Ogg (Discord, Firefox) and in WebM as a browser writes it
// while it records, with lengths nobody knew yet.
import { execFileSync } from 'node:child_process'
import OpusScript from 'opusscript'
import { expect, test } from 'vitest'
import { NeedsFfmpeg, RATE, soundOf, wav } from '../src/voice-note-sound.ts'

const SECONDS = 3
/** Packets of 20 ms: a tone of 440 Hz, then silence for the last second. */
function packets(): Buffer[] {
  const opus = new OpusScript(48_000, 1, OpusScript.Application.AUDIO)
  const out: Buffer[] = []
  for (let f = 0; f < SECONDS * 50; f++) {
    const pcm = Buffer.alloc(960 * 2)
    if (f < (SECONDS - 1) * 50) for (let i = 0; i < 960; i++) pcm.writeInt16LE(Math.round(12_000 * Math.sin((2 * Math.PI * 440 * (f * 960 + i)) / 48_000)), i * 2)
    out.push(Buffer.from(opus.encode(pcm, 960)))
  }
  opus.delete()
  return out
}
const HEAD = Buffer.from('OpusHead\x01\x01\x38\x01\x80\xbb\x00\x00\x00\x00\x00', 'latin1')

function ogg(all: Buffer[]): Buffer {
  const pages: Buffer[] = []
  const page = (group: Buffer[]) => {
    const sizes = group.flatMap((p) => [...Array<number>(Math.floor(p.length / 255)).fill(255), p.length % 255])
    const head = Buffer.alloc(27 + sizes.length)
    head.write('OggS', 0, 'latin1')
    head[26] = sizes.length
    Buffer.from(sizes).copy(head, 27)
    pages.push(head, ...group)
  }
  page([HEAD])
  // The comments are longer than one piece of 255 bytes.
  page([Buffer.concat([Buffer.from('OpusTags'), Buffer.alloc(600)])])
  for (let i = 0; i < all.length; i += 40) page(all.slice(i, i + 40))
  return Buffer.concat(pages)
}

function webm(all: Buffer[]): Buffer {
  const el = (id: string, body: Buffer | null) => {
    const size = Buffer.alloc(8)
    if (body) { size.writeUInt32BE(body.length, 4); size[0] = 0x01 }
    else Buffer.from('01ffffffffffffff', 'hex').copy(size)
    return Buffer.concat([Buffer.from(id, 'hex'), size, body ?? Buffer.alloc(0)])
  }
  const track = el('1654ae6b', el('ae', Buffer.concat([el('86', Buffer.from('A_OPUS')), el('63a2', HEAD)])))
  const block = (p: Buffer) => Buffer.concat([Buffer.from([0x81, 0, 0, 0x80]), p])
  const clusters: Buffer[] = []
  for (let i = 0; i < all.length; i += 50) clusters.push(el('1f43b675', null), el('e7', Buffer.from([0])), ...all.slice(i, i + 50).map((p, k) => (k % 2 ? el('a3', block(p)) : el('a0', el('a1', block(p))))))
  return Buffer.concat([el('1a45dfa3', Buffer.from('webm')), el('18538067', null), track, ...clusters])
}

const rms = (s: Float32Array) => Math.sqrt(s.reduce((a, v) => a + v * v, 0) / s.length)
/** Times it goes up through zero in a second. */
const pitch = (s: Float32Array) => s.reduce((n, v, i) => n + Number(i > 0 && v >= 0 && s[i - 1]! < 0), 0) / (s.length / RATE)

test.each([['Ogg', ogg], ['WebM from a browser', webm]])('%s: every packet, at the right speed', async (_, made) => {
  const sound = await soundOf(made(packets()), { ffmpeg: 'no-such-ffmpeg' })
  expect(sound.length).toBe(SECONDS * RATE)
  expect(pitch(sound.subarray(RATE / 2, RATE * 1.5))).toBeCloseTo(440, -1)
  expect(rms(sound.subarray(0, RATE * 1.9))).toBeGreaterThan(0.2)
  expect(rms(sound.subarray(RATE * 2.2))).toBeLessThan(0.01)
})

test('one longer than the longest is refused before all of it is unpacked', async () => {
  await expect(soundOf(ogg(packets()), { longest: 2 })).rejects.toThrow('longer than')
})

test('a recording cut off in the middle gives what is there; one that is no sound says so', async () => {
  const whole = ogg(packets())
  expect((await soundOf(whole.subarray(0, whole.length * 0.6), { ffmpeg: 'no-such-ffmpeg' })).length).toBeGreaterThan(RATE)
  await expect(soundOf(Buffer.from('OggS nothing OpusHead'), { ffmpeg: 'no-such-ffmpeg' })).rejects.toThrow('damaged')
  await expect(soundOf(Buffer.from('ID3 a song'), { ffmpeg: 'no-such-ffmpeg' })).rejects.toThrow(NeedsFfmpeg)
})

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()
test.skipIf(!hasFfmpeg)('files as ffmpeg writes them, and other kinds through ffmpeg', async () => {
  const tone = wav(Float32Array.from({ length: 2 * RATE }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / RATE)))
  for (const [kind, ...how] of [['ogg', '-c:a', 'libopus'], ['webm', '-c:a', 'libopus'], ['wav'], ['mp3']]) {
    const file = execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', ...how, '-f', kind!, 'pipe:1'], { input: tone })
    const sound = await soundOf(file, { ffmpeg: kind === 'ogg' || kind === 'webm' ? 'no-such-ffmpeg' : 'ffmpeg' })
    expect(Math.abs(sound.length / RATE - 2), kind).toBeLessThan(0.15)
    expect(pitch(sound.subarray(RATE / 2, RATE * 1.5)), kind).toBeCloseTo(440, -1)
  }
})
