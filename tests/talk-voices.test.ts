// The voices Talk offers (src/talk/voices.ts): each has a sample that sounds as its label says, and the voice program
// (src/talk-programs/voice.mjs) says a sentence in the one it is asked for, at that voice's own pace.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { expect, test } from 'vitest'
import { lightVoice } from '../src/talk/mouth.ts'
import { FIRST_VOICE, VOICES } from '../src/talk/voices.ts'
import { executablePath } from './fold-kit.ts'

const SAMPLES = path.resolve(import.meta.dirname, '../web/src/talk-voices')

/** How high a voice is, in Hz: the middle of all its voiced moments, each by the shift at which its wave repeats. */
export function pitchOf(sound: Float32Array, rate: number): number {
  const span = Math.round(rate / 20), heard: number[] = []
  for (let at = 0; at + 2 * span <= sound.length; at += Math.round(rate / 100)) {
    const x = sound.subarray(at, at + 2 * span)
    const power = (from: number) => { let sum = 1e-9; for (let i = 0; i < span; i++) sum += x[from + i]! ** 2; return sum }
    const own = power(0)
    if (own / span < 0.02 ** 2) continue
    const alike: number[] = [], shortest = Math.floor(rate / 400)
    for (let shift = shortest; shift < rate / 60; shift++) {
      let sum = 0
      for (let i = 0; i < span; i++) sum += x[i]! * x[shift + i]!
      alike.push(sum / Math.sqrt(own * power(shift)))
    }
    const most = Math.max(...alike)
    // The first peak that is nearly as good as the best: twice the shift fits as well.
    const first = alike.findIndex((v, i) => i > 0 && v >= 0.9 * most && v >= alike[i - 1]! && v >= (alike[i + 1] ?? -1))
    if (most > 0.8 && first > 0) heard.push(rate / (shortest + first))
  }
  return heard.sort((a, b) => a - b)[heard.length >> 1] ?? 0
}
const fits = (sex: 'female' | 'male', hz: number) => (sex === 'female' ? hz > 160 : hz > 60 && hz < 150)

test('the measure finds the pitch of a voice-like sound', () => {
  for (const hz of [100, 130, 180, 220]) {
    const sound = Float32Array.from({ length: 24_000 }, (_, i) => [1, 2, 3, 4].reduce((sum, n) => sum + (0.2 / n) * Math.sin((2 * Math.PI * hz * n * i) / 24_000), 0))
    expect(Math.abs(pitchOf(sound, 24_000) - hz)).toBeLessThan(2)
  }
})

test('every voice has its name, its file named by its hash, and a small sample; the first is Wendy', () => {
  expect(VOICES[0]).toMatchObject({ id: 'af_heart', name: 'Wendy', sex: 'female' })
  expect(new Set(VOICES.map((v) => v.name)).size).toBe(VOICES.length)
  for (const { id, sex, sha256 } of VOICES) {
    // Kokoro's own sign: a for American, then f or m.
    expect(id.slice(0, 3)).toBe(sex === 'female' ? 'af_' : 'am_')
    expect(sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(fs.statSync(path.join(SAMPLES, `${id}.mp3`)).size).toBeLessThan(24_000)
  }
  expect(fs.readdirSync(SAMPLES).sort()).toEqual(VOICES.map((v) => `${v.id}.mp3`).sort())
})

test.skipIf(!executablePath)('each sample is as high as its label says', async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    const found: Record<string, number> = {}
    for (const { id } of VOICES) {
      const bytes = fs.readFileSync(path.join(SAMPLES, `${id}.mp3`)).toString('base64')
      const sound = await page.evaluate<number[]>(`new OfflineAudioContext(1, 1, 24000).decodeAudioData(Uint8Array.from(atob('${bytes}'), (c) => c.charCodeAt(0)).buffer).then((sound) => [...sound.getChannelData(0)])`)
      found[id] = Math.round(pitchOf(Float32Array.from(sound), 24_000))
    }
    expect(VOICES.filter(({ id, sex }) => !fits(sex, found[id]!)).map(({ name, sex, id }) => `${name}, ${sex}, speaks at ${found[id]} Hz`)).toEqual([])
  } finally {
    await browser.close()
  }
}, 60_000)

test('the voice program, also where the twin of its model does not open: the voice each sentence asks for, at its own pace, and no file by another name', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-voice-'))
  const put = (name: string, text: string | Uint8Array) => (fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }), fs.writeFileSync(path.join(dir, name), text))
  fs.copyFileSync(path.resolve('src/talk-programs/voice.mjs'), path.join(dir, 'voice.mjs'))
  // The model answers with what it was given: the voice's own number, and the pace.
  put('node_modules/onnxruntime-node/index.js', `exports.Tensor = class { constructor(type, data) { this.data = data } }
exports.InferenceSession = { create: async (file) => { if (file.endsWith('.aside')) throw new Error('no graph in it'); return { run: async ({ style, speed }) => ({ waveform: { data: Float32Array.of(style.data[0], speed.data[0]) } }) } } }`)
  put('model.aside', '')
  put('node_modules/phonemizer/index.js', 'exports.phonemize = async (text) => [text]')
  put('sounds.json', JSON.stringify({ model: { vocab: { a: 1, '.': 2 } } }))
  const styles = (n: number) => new Uint8Array(new Float32Array(130_560).fill(n).buffer)
  VOICES.forEach(({ id }, n) => put(`voices/kokoro-${id.replace('_', '-')}.bin`, styles(n + 1)))
  put('kokoro-af-other.bin', styles(9))
  const program = spawn(process.execPath, [path.join(dir, 'voice.mjs'), path.join(dir, 'model.aside'), path.join(dir, 'sounds.json'), path.join(dir, 'voices')], { stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: process.env['PATH'] ?? '', TALK_KEY: 'x' } })
  try {
    const { port } = await new Promise<{ port: number }>((resolve) => program.stdout.once('data', (text) => resolve(JSON.parse(String(text)))))
    expect(fs.existsSync(path.join(dir, 'model.aside'))).toBe(false)
    let voice = FIRST_VOICE
    const say = lightVoice({ url: `http://127.0.0.1:${port}`, key: 'x' }, () => voice)
    for (const [n, { id }] of VOICES.entries()) {
      voice = id
      expect([...(await say('a.', AbortSignal.timeout(5000)))]).toEqual([n + 1, 1])
    }
    for (voice of ['af_none', '../kokoro-af-other', 'af_../af_other']) await expect(say('a.', AbortSignal.timeout(5000))).rejects.toThrow('500')
    voice = 'am_puck'
    expect((await say('a.', AbortSignal.timeout(5000)))[0]).toBe(VOICES.findIndex((v) => v.id === voice) + 1)
  } finally {
    program.kill()
    fs.rmSync(dir, { recursive: true })
  }
}, 30_000)

test('nobody is given a pace that he did not choose: only the text and the voice are asked for', async () => {
  let asked: unknown
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += String(chunk)
    asked = JSON.parse(body)
    res.end(Buffer.from(Float32Array.of(0.5).buffer))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    await lightVoice({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key: 'x' })('Hello.', AbortSignal.timeout(5000))
    expect(asked).toEqual({ text: 'Hello.', voice: 'af_heart' })
  } finally {
    server.close()
  }
})
