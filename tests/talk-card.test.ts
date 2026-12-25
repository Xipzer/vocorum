// Best's voice on the graphics card (src/talk-card.ts, src/talk/card-first.ts): the processor speaks whenever the card
// does not, in the middle of an answer too, and what the card needs comes out of its makers' archives.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { fetchBest, lacksOfBest } from '../src/talk-best.ts'
import { CARD_VOICE_BYTES, cardVoiceIn, fetchCardVoice, hasCardVoice, readyCardVoice, startCardVoice } from '../src/talk-card.ts'
import { lacking, roomForBest, talkTerms } from '../src/talk-setup.ts'
import { cardFirst } from '../src/talk/card-first.ts'
import { NO_TELEMETRY } from '../src/talk/libs.ts'
import { voicePort, type Voice } from '../src/talk/mouth.ts'
import { waitFor } from './helpers.ts'

const dirs: string[] = []
const folder = () => (dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), 'talk-card-'))), dirs.at(-1)!)
afterEach(() => dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true })))

const now = () => AbortSignal.timeout(5000)
const says = (n: number): Voice => async () => Float32Array.of(n)
const CARD = 1, PROCESSOR = 2

test('the card fails in the middle of an answer: that sentence and the next come from the processor, it is said once, and the card is tried again', async () => {
  const told: string[] = []
  let full = false, ended = 0
  const { start, voice } = cardFirst(async () => ({ voice: async (...a) => { if (full) throw new Error('it answered 500'); return says(CARD)(...a) }, end: () => void ended++ }), says(PROCESSOR), { againMs: 60, say: (line) => told.push(line) })
  // Until it is there the processor speaks.
  expect([...(await voice('a', now()))]).toEqual([PROCESSOR])
  await start()
  expect([...(await voice('b', now()))]).toEqual([CARD])
  full = true
  const both = await Promise.all([voice('c', now()), voice('d', now())])
  expect(both.map((s) => s[0])).toEqual([PROCESSOR, PROCESSOR])
  expect([ended, told.length, told[1]]).toEqual([1, 2, 'talk: the voice runs on the processor, not on the graphics card: it answered 500'])
  full = false
  await waitFor(async () => (await voice('e', now()))[0] === CARD)
})

test('a card that never starts is said once, however often it is tried', async () => {
  const told: string[] = []
  let tries = 0
  const none = cardFirst(async () => { tries++; throw new Error('there is none') }, says(PROCESSOR), { againMs: 10, say: (line) => told.push(line) })
  await none.start()
  await waitFor(() => tries > 3)
  expect(told).toHaveLength(1)
})

/** It answers after `ms`, or never. */
const takes = (ms: number | null): Voice => (_, signal) => new Promise((yes, no) => {
  if (ms !== null) setTimeout(() => yes(Float32Array.of(CARD)), ms)
  signal.addEventListener('abort', () => no(new Error('late')))
})

test('a card that never answers: he waits once, for the limit, and what stands in line behind it not again', async () => {
  const told: string[] = [], asked: string[] = []
  let ended = 0
  const { start, voice } = cardFirst(async () => ({ voice: (text, signal) => (asked.push(text), takes(null)(text, signal)), end: () => void ended++ }), says(PROCESSOR), { lateMs: 200, say: (line) => told.push(line) })
  await start()
  const began = performance.now()
  const three = await Promise.all(['a', 'b', 'c'].map((text) => voice(text, now())))
  expect(three.map((s) => s[0])).toEqual([PROCESSOR, PROCESSOR, PROCESSOR])
  expect(performance.now() - began).toBeLessThan(390)
  expect([asked, ended, told.length]).toEqual([['a'], 1, 2])
})

test('a sentence that waits in line for longer than the limit is still the card\'s', async () => {
  const { start, voice } = cardFirst(async () => ({ voice: takes(120), end() {} }), says(PROCESSOR), { lateMs: 300, say() {} })
  await start()
  const four = await Promise.all(['a', 'b', 'c', 'd'].map((text) => voice(text, now())))
  expect(four.map((s) => s[0])).toEqual([CARD, CARD, CARD, CARD])
})

test('he speaks over it: the card is not given up for that, and nothing is said in its place', async () => {
  let ended = 0, asked = 0
  const { start, voice } = cardFirst(async () => ({ voice: (_, signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('stopped')))), end: () => void ended++ }), async () => { asked++; return new Float32Array() }, { say() {} })
  await start()
  const stop = new AbortController()
  const said = voice('a', stop.signal)
  await new Promise((resolve) => setTimeout(resolve, 20))
  stop.abort()
  await expect(said).rejects.toThrow('stopped')
  expect([ended, asked]).toEqual([0, 0])
})

/** A zip archive, as small as it can be. */
function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [], list: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const packed = deflateRawSync(text), head = Buffer.alloc(30), entry = Buffer.alloc(46)
    head.write('PK\x03\x04', 'latin1'); head.writeUInt16LE(name.length, 26); head.writeUInt16LE(3, 28)
    entry.write('PK\x01\x02', 'latin1'); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(text.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42)
    parts.push(head, Buffer.from(name), Buffer.from('xtr'), packed)
    list.push(entry, Buffer.from(name))
    at += 33 + name.length + packed.length
  }
  const all = Buffer.concat(list), end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1'); end.writeUInt32LE(all.length, 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, all, end])
}
const LIBRARY = 'libonnxruntime_providers_cuda.so'
const INSIDE: Record<string, string> = { [`runtimes/linux-x64/native/${LIBRARY}`]: 'cuda '.repeat(500), 'runtimes/linux-x64/native/libonnxruntime_providers_tensorrt.so': 'x', 'nvidia/cu13/lib/libcublas.so.13': 'blas', 'nvidia/cu13/lib/libnvblas.so.13': 'x', 'nvidia/cu13/lib/libcudart_static.a': 'x', 'nvidia/cudnn/lib/libcudnn_ops.so.9': 'ops', 'x.dist-info/licenses/LICENSE': 'terms', '../../out.so': 'x' }

test('an installation from before gets only what the voice needs, goes on where it broke off, and keeps the licences', async () => {
  const best = folder()
  fs.writeFileSync(path.join(best, 'whole-0.3.1'), '')
  expect(lacksOfBest(best)).toBe(CARD_VOICE_BYTES)
  const asked: string[] = []
  let left = 2
  const fetchFile = async ({ name }: { name: string }, to: string) => {
    if (left-- === 0) throw new Error('broken off')
    asked.push(name)
    fs.writeFileSync(to, zip(INSIDE))
  }
  await expect(fetchBest(best, fetchFile, () => {})).rejects.toThrow('broken off')
  expect(hasCardVoice(best)).toBe(false)
  left = 99
  let got = 0
  await fetchBest(best, fetchFile, (bytes) => (got = bytes))
  expect([got, lacksOfBest(best)]).toEqual([CARD_VOICE_BYTES, 0])
  expect(new Set(asked).size).toBe(asked.length)
  const here = fs.readdirSync(cardVoiceIn(best))
  expect(here.filter((name) => !name.endsWith('LICENSE')).sort()).toEqual(['libcublas.so.13', 'libcudnn_ops.so.9', LIBRARY])
  expect(here.filter((name) => name.endsWith('LICENSE'))).toHaveLength(asked.length)
  expect(fs.readFileSync(path.join(cardVoiceIn(best), LIBRARY), 'utf8')).toBe(INSIDE[`runtimes/linux-x64/native/${LIBRARY}`])
  // Again: nothing to do.
  await fetchCardVoice(best, () => { throw new Error('not asked for') })
})

test('started on an installation from before, it asks no address and starts nothing there: he has not seen what it would fetch', async () => {
  const best = folder(), asked = vi.fn()
  fs.writeFileSync(path.join(best, 'whole-0.3.1'), '')
  vi.stubGlobal('fetch', asked)
  onTestFinished(() => void vi.unstubAllGlobals())
  await expect(startCardVoice(best, best, asked, asked)).rejects.toThrow('Setup and health offers it')
  expect([asked.mock.calls.length, lacksOfBest(best)]).toEqual([0, CARD_VOICE_BYTES])
})

test('a voice server of his own needs nothing for the card, and a Best that is here is not refused for want of room', async () => {
  const root = folder(), best = path.join(root, 'best'), env = path.join(root, 'talk.env')
  const at = { root, best, env, models: root, programs: root, ready: path.join(root, 'ready'), strength: path.join(root, 'strength'), standIn: path.join(root, 'stand-in') } as Parameters<typeof lacking>[0]
  const cards = () => lacking(at, 'best') - lacking(at, 'light')
  expect(roomForBest(at, 4e9)).toMatch(/4\.0 GB are free/)
  fs.mkdirSync(best)
  fs.writeFileSync(path.join(best, 'whole-0.3.1'), '')
  expect([cards(), roomForBest(at, 3e9), roomForBest(at, 2e9)]).toEqual([CARD_VOICE_BYTES, null, expect.stringMatching(/2\.0 GB are free/)])
  // It runs: what it lacks is an offer.
  fs.writeFileSync(at.strength, 'best')
  fs.writeFileSync(at.ready, '')
  expect(roomForBest(at, 2e9)).toBeNull()
  fs.rmSync(at.ready)
  fs.writeFileSync(env, 'VOCORUM_TALK_VOICE=http://127.0.0.1:1/speech?voice=af_heart\n')
  expect([cards(), roomForBest(at, 1e9)]).toEqual([0, null])
  await fetchBest(best, () => { throw new Error('not asked for') }, () => {}, true)
})

test('a voice program that never says it is ready is ended at the limit, and gives back what it holds', async () => {
  const program = (does: string) => {
    const child = spawn(process.execPath, ['-e', `${does};setInterval(() => {}, 1000)`], { stdio: ['pipe', 'pipe', 'inherit'] })
    onTestFinished(() => void child.kill('SIGKILL'))
    return child
  }
  const hangs = program(''), gone = new Promise((resolve) => hangs.once('exit', (_, signal) => resolve(signal)))
  await expect(voicePort(hangs, 300)).rejects.toThrow('not ready after 0.3 s')
  expect(await gone).toBe('SIGKILL')
  const speaks = program('console.log(JSON.stringify({ port: 4711 }))')
  expect(await voicePort(speaks, 5000)).toBe(4711)
  await expect(voicePort(program('process.exit(3)'), 5000)).rejects.toThrow('ended by itself (3)')
})

test('the library for the card is of the version of the runtime it is put into', () => {
  const lock = JSON.parse(fs.readFileSync('src/talk-programs/package.json', 'utf8')) as { dependencies: Record<string, string> }
  expect(path.basename(cardVoiceIn(''))).toBe(`voice-${lock.dependencies['onnxruntime-node']}`)
})

test('on the card too, ONNX Runtime is told to send nothing of its use; the voice asks for the card there, and only there', async () => {
  const dir = folder(), best = path.join(dir, 'best')
  const put = (name: string, text: string | Uint8Array) => (fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }), fs.writeFileSync(path.join(dir, name), text))
  fs.copyFileSync('src/talk-programs/voice.mjs', path.join(dir, 'voice.mjs'))
  // It writes down what the library would find in the surroundings of the program, and what it is asked for.
  put('node_modules/onnxruntime-node/index.js', `const { execFileSync } = require('node:child_process'), fs = require('node:fs')
exports.Tensor = class { constructor(type, data) { this.data = data } }
exports.InferenceSession = { create: async (model, options) => { fs.writeFileSync(process.env.HOME + '/seen', JSON.stringify([execFileSync(process.execPath, ['-p', 'process.env.ORT_DISABLE_TELEMETRY'], { encoding: 'utf8' }).trim(), options.executionProviders ?? null])); return { run: async () => ({ waveform: { data: Float32Array.of(1) } }) } } }`)
  put('node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1', '')
  put('node_modules/phonemizer/index.js', 'exports.phonemize = async (text) => [text]')
  put('sounds.json', JSON.stringify({ model: { vocab: { a: 1 } } }))
  put('voices/kokoro-af-heart.bin', new Uint8Array(522_240))
  put(`best/${path.basename(cardVoiceIn(''))}/${LIBRARY}`, 'the library')
  const forCard = readyCardVoice(best, dir)
  expect(fs.readFileSync(path.join(dir, 'node_modules/onnxruntime-node/bin/napi-v6/linux/x64', LIBRARY), 'utf8')).toBe('the library')
  expect(forCard['LD_LIBRARY_PATH']!.split(':')[0]).toBe(cardVoiceIn(best))
  for (const [more, wants] of [[forCard, ['cuda', 'cpu']], [NO_TELEMETRY, null]] as const) {
    const program = spawn(process.execPath, [path.join(dir, 'voice.mjs'), 'model', path.join(dir, 'sounds.json'), path.join(dir, 'voices')], { stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: process.env['PATH'] ?? '', HOME: dir, TALK_KEY: 'x', ...more } })
    try {
      await new Promise((resolve) => program.stdout.once('data', resolve))
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'seen'), 'utf8'))).toEqual(['1', wants])
    } finally {
      program.kill()
    }
  }
}, 30_000)

test('the licences of what the card needs are among the terms of Best, and not of Light', () => {
  for (const name of ['cuDNN', 'cuBLAS', 'ONNX Runtime for NVIDIA cards']) {
    expect(talkTerms('best')).toContain(name)
    expect(talkTerms('light')).not.toContain(name)
  }
})
