// When he has finished, and the sums both listening models are fed with. The models themselves are
// fetched by `vocorum talk setup` and are not here: small stand-ins take their place.

import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openHearing } from '../src/talk/hearing.ts'
import { endProgram, loadFrom } from '../src/talk/libs.ts'
import { mel, spectrum } from '../src/talk/mel.ts'
import { features, FRAME, NEW_TURN_AFTER_S, Turn, type TurnModels } from '../src/talk/turn.ts'
import { waitFor } from './helpers.ts'

let dir = ''
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-'))
  const at = path.join(dir, 'node_modules/onnxruntime-node')
  fs.mkdirSync(at, { recursive: true })
  fs.writeFileSync(path.join(at, 'index.js'), 'exports.Tensor = class { constructor(type, data, dims) { this.data = data; this.dims = dims } }')
  loadFrom(dir)
})
afterAll(() => fs.rmSync(dir, { recursive: true }))

test('ONNX Runtime is told to send nothing of its use before anything loads it', () => {
  // As the library itself reads it: from the surroundings of the program, not from what a thread has of them.
  expect(execFileSync(process.execPath, ['-p', 'process.env.ORT_DISABLE_TELEMETRY'], { encoding: 'utf8' }).trim()).toBe('1')
})

// Loud is speech.
const models = (score: number): TurnModels => ({
  vad: { run: async (feeds) => ({ output: { data: Float32Array.of(Math.abs((feeds['input'] as { data: Float32Array }).data[100]!) > 0.1 ? 0.9 : 0.1), dims: [1, 1] }, stateN: { data: new Float32Array(256), dims: [2, 1, 128] } }) },
  finished: async () => score,
})
const speech = () => new Float32Array(FRAME).fill(0.5)
const silence = () => new Float32Array(FRAME)

async function pause(turn: Turn, upTo: number) {
  for (let i = 0; i < 12; i++) expect(await turn.step(speech())).toBe(0)
  for (let i = 0; i < upTo / 0.08; i++) if ((await turn.step(silence())) > 0.7) return turn.silence
  return null
}

test('a turn that sounds finished ends soon after he stops', async () => {
  expect(await pause(new Turn(models(0.95)), 3)).toBeLessThan(0.4)
})

test('a turn that never sounds finished still ends, before it is forgotten', async () => {
  const ended = await pause(new Turn(models(0.1)), NEW_TURN_AFTER_S)
  expect(ended).toBeGreaterThan(1.5)
  expect(ended).toBeLessThan(NEW_TURN_AFTER_S - 1)
})

test('one that clearly sounds unfinished may pause for 3 s to think, and still ends before it is forgotten', async () => {
  const ended = await pause(new Turn(models(0.02)), NEW_TURN_AFTER_S)
  expect(ended).toBeGreaterThan(3.2)
  expect(ended).toBeLessThan(NEW_TURN_AFTER_S - 0.2)
})

test('a pause that does not sound finished is scored again as it goes on, and one that does is not', async () => {
  const asked: number[] = [], said = [0.2, 0.9]
  const turn: Turn = new Turn({ ...models(0), finished: async () => (asked.push(turn.silence), said[asked.length - 1]!) })
  expect(await pause(turn, 3)).toBeLessThan(1.1)
  expect(asked.map((s) => s.toFixed(1))).toEqual(['0.2', '1.0'])
  for (let i = 0; i < 20; i++) await turn.step(silence())
  expect(asked).toHaveLength(2)
  // The next turn begins anew.
  asked.length = 0
  turn.reset()
  said[0] = 0.95
  expect(await pause(turn, 3)).toBeLessThan(0.4)
  for (let i = 0; i < 20; i++) await turn.step(silence())
  expect(asked).toHaveLength(1)
})

test('silence alone is no turn', async () => {
  const turn = new Turn(models(0.95))
  for (let i = 0; i < 40; i++) expect(await turn.step(silence())).toBe(0)
})

test('what was said before is forgotten by the voice detector after a second of silence', async () => {
  // This one hears a word only when it remembers little, as the real one does.
  const vad: TurnModels['vad'] = {
    run: async (feeds) => {
      const remembers = (feeds['state'] as { data: Float32Array }).data[0]!
      const loud = Math.abs((feeds['input'] as { data: Float32Array }).data[100]!) > 0.1
      return { output: { data: Float32Array.of(loud && remembers < 50 ? 0.9 : 0.1), dims: [1, 1] }, stateN: { data: new Float32Array(256).fill(remembers + 1), dims: [2, 1, 128] } }
    },
  }
  const turn = new Turn({ vad, finished: async () => 1 })
  for (let i = 0; i < 75; i++) await turn.step(silence())
  for (let i = 0; i < 4; i++) await turn.step(speech())
  expect(turn.speaking).toBe(true)
})

// The runtime of the models: each holds up its thread for a while.
const standIn = (heldUp: number) => `
    class Tensor { constructor(type, data, dims) { this.data = data; this.dims = dims } }
    const zeros = (...dims) => new Tensor('', new Float32Array(dims.reduce((a, b) => a * b)), dims)
    const run = async (feeds) => {
      const until = Date.now() + (feeds.audio_signal ? ${heldUp} : 1)
      while (Date.now() < until);
      if (feeds.audio_signal) return { outputs: zeros(1, 1024, 1), cache_last_channel_next: zeros(1), cache_last_time_next: zeros(1), cache_last_channel_len_next: zeros(1) }
      if (feeds.input) return { output: new Tensor('', Float32Array.of(Math.abs(feeds.input.data[100]) > 0.1 ? 0.9 : 0.1), [1, 1]), stateN: zeros(2, 1, 128) }
      return { outputs: new Tensor('', Float32Array.of(0, 1), [1, 1, 1, 2]), states: zeros(1), 162: zeros(1) }
    }
    module.exports = { Tensor, InferenceSession: { create: async () => ({ run }) } }`

test('while the hearing works, the sound of the reply is not held up', async () => {
  // A slow computer.
  const programs = path.join(dir, 'slow')
  const at = path.join(programs, 'node_modules/onnxruntime-node')
  fs.mkdirSync(at, { recursive: true })
  fs.writeFileSync(path.join(at, 'index.js'), standIn(400))
  const tokens = path.join(programs, 'tokens')
  fs.writeFileSync(tokens, '\u2581No 0\n<blk> 1\n')
  const hearing = await openHearing(programs, { encoder: '', decoder: '', joiner: '', tokens, vad: '', turn: '' }, (error) => { throw error })
  let longest = 0
  const ears = hearing({ word() {}, finished() {}, speaking: (ms) => void (longest = Math.max(longest, ms)), over() {} })
  let late = 0
  let before = performance.now()
  for (let i = 0; i < 100; i++) {
    ears.push(new Float32Array(320).fill(0.5))
    await new Promise((resolve) => setTimeout(resolve, 20))
    late = Math.max(late, performance.now() - before)
    before = performance.now()
  }
  ears.close()
  expect(longest).toBeGreaterThan(300)
  expect(late).toBeLessThan(250)
})

test('sound that was kept is all heard, however much; asked to end it finishes what it computes, and one that hangs is ended', async () => {
  const programs = path.join(dir, 'kept'), at = path.join(programs, 'node_modules/onnxruntime-node')
  fs.mkdirSync(at, { recursive: true })
  fs.writeFileSync(path.join(at, 'index.js'), standIn(300))
  const tokens = path.join(programs, 'tokens')
  fs.writeFileSync(tokens, '\u2581No 0\n<blk> 1\n')
  const files = { encoder: '', decoder: '', joiner: '', tokens, vad: '', turn: '' }
  const broke: string[] = []
  const hearing = await openHearing(programs, files, (error) => void broke.push(error.message))
  let longest = 0
  const ears = hearing({ word() {}, finished() {}, speaking: (ms) => void (longest = Math.max(longest, ms)), over() {} })
  // More than what is ever let wait of a talk that goes on.
  ears.push(new Float32Array(16_000 * 15).fill(0.5))
  await waitFor(() => longest > 14_500, { timeout: 40_000 })
  // A stop of the whole service reaches it too: that is the bot's to hear.
  process.kill(hearing.pid!, 'SIGTERM')
  ears.push(new Float32Array(16_000).fill(0.5))
  await hearing.end()
  expect(() => process.kill(hearing.pid!, 0)).toThrow()
  expect(broke).toEqual([])

  const hangs = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); console.log(1); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((resolve) => hangs.stdout.once('data', resolve))
  await endProgram(hangs, () => hangs.kill(), 300)
  expect(hangs.signalCode).toBe('SIGKILL')
}, 60_000)

test('the built program, one file for all of it, starts its hearing too, and one that stops says so', async () => {
  const root = path.resolve(import.meta.dirname, '..'), file = path.join(root, `tests/.talk-built-${process.pid}.mjs`)
  const programs = path.join(dir, 'built'), at = path.join(programs, 'node_modules/onnxruntime-node')
  fs.mkdirSync(at, { recursive: true })
  fs.writeFileSync(path.join(at, 'index.js'), standIn(1))
  fs.writeFileSync(path.join(programs, 'tokens'), '\u2581No 0\n<blk> 1\n')
  const files = { encoder: '', decoder: '', joiner: '', tokens: path.join(programs, 'tokens'), vad: '', turn: '' }
  try {
    // As scripts/build.mjs does it.
    await build({ entryPoints: [path.join(root, 'src/cli.ts')], outfile: file, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'error', nodePaths: [path.join(root, 'vendor/discord-digital-twin/node_modules')],
      plugins: [{ name: 'external-packages', setup: (b) => b.onResolve({ filter: /^[^./]/ }, (args) => (args.path.startsWith('discord-digital-twin') || path.isAbsolute(args.path) ? undefined : { path: args.path, external: true })) }] })
    expect(await openHearing(programs, files, () => {}, { program: pathToFileURL(file) })).toBeTypeOf('function')
    fs.writeFileSync(file, 'process.exit(0)')
    await expect(openHearing(programs, files, () => {}, { program: pathToFileURL(file) })).rejects.toThrow('it stopped with code 0')
  } finally {
    fs.rmSync(file, { force: true })
  }
}, 30_000)

test('the spectrum is the Fourier transform', () => {
  const n = 64
  const x = Array.from({ length: n }, (_, i) => Math.sin(i * 0.7) + Math.cos(i * i))
  const re = Float64Array.from(x)
  const im = new Float64Array(n)
  spectrum(re, im)
  for (const bin of [0, 1, 7, 32, 63]) {
    expect(re[bin]).toBeCloseTo(x.reduce((sum, v, i) => sum + v * Math.cos((2 * Math.PI * bin * i) / n), 0), 6)
    expect(im[bin]).toBeCloseTo(-x.reduce((sum, v, i) => sum + v * Math.sin((2 * Math.PI * bin * i) / n), 0), 6)
  }
})

test('a tone is loudest in its own band, at any place in the 8 seconds', () => {
  const tone = Float32Array.from({ length: 16_000 * 9 }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / 16_000))
  const f = features(tone)
  expect(f).toHaveLength(80 * 800)
  const bands = mel(80, 400, 16_000)
  const own = bands.findIndex((b) => b.first <= 25 && b.first + b.weights.length > 25)
  for (const frame of [10, 400, 790]) {
    const at = (m: number) => f[m * 800 + frame]!
    const loudest = [...bands.keys()].reduce((a, b) => (at(b) > at(a) ? b : a))
    expect(Math.abs(loudest - own)).toBeLessThanOrEqual(1)
  }
})

test('a short turn stands at the end of the 8 seconds, with the silence before it, as the model learned it', () => {
  const words = Float32Array.from({ length: 16_000 * 2 }, (_, i) => 0.3 * Math.sin(i / 5) + 0.01)
  const whole = new Float32Array(16_000 * 8)
  whole.set(words, 16_000 * 6)
  const f = features(words)
  features(whole).forEach((v, i) => { if (Math.abs(v - f[i]!) > 1e-5) throw new Error(`differs at ${i}`) })
  const loud = (second: number) => Math.max(...Array.from({ length: 80 }, (_, m) => f[m * 800 + second * 100 + 50]!))
  expect(loud(7)).toBeGreaterThan(loud(1) + 0.5)
})
