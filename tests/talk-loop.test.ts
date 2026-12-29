// One talk's loop alone (src/talk/loop.ts, ears.ts): when a turn ends, and that no reply gets lost before his
// first sound. No hub; hearing and voice are stand-ins.

import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { createAudioPlayer, NoSubscriberBehavior } from '@discordjs/voice'
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { Ears, type EarsEvents } from '../src/talk/ears.ts'
import { loadFrom } from '../src/talk/libs.ts'
import { TalkLoop, type LoopParts } from '../src/talk/loop.ts'
import { lightVoice } from '../src/talk/mouth.ts'
import { Recognizer } from '../src/talk/recognizer.ts'
import { waitFor } from './helpers.ts'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
let voice: http.Server
let dir: string
let parts: Pick<LoopParts, 'voice'>

beforeAll(async () => {
  // Two seconds of a tone for every sentence.
  const tone = Buffer.from(Float32Array.from({ length: 48_000 }, (_, i) => 0.3 * Math.sin(i / 10)).buffer)
  voice = http.createServer((req, res) => void req.resume().on('end', () => res.end(tone)))
  await new Promise<void>((resolve) => voice.listen(0, '127.0.0.1', resolve))
  parts = { voice: lightVoice({ url: `http://127.0.0.1:${(voice.address() as AddressInfo).port}`, key: 'x' }) }
  // The models' library is not among the hub's packages: only its Tensor is needed here.
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-loop-'))
  const put = (name: string) => path.join(dir, 'node_modules', name)
  fs.mkdirSync(put('onnxruntime-node'), { recursive: true })
  fs.mkdirSync(put('@discordjs'))
  fs.writeFileSync(put('onnxruntime-node/index.js'), 'exports.Tensor = class { constructor(type, data, dims) { this.data = data; this.dims = dims } }')
  for (const name of ['@discordjs/voice', 'opusscript']) fs.symlinkSync(fs.realpathSync(path.resolve('node_modules', name)), put(name))
  loadFrom(dir)
})
afterAll(() => {
  voice?.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const connection = () => ({ receiver: { speaking: new EventEmitter(), subscriptions: new Map(), subscribe: () => new PassThrough({ objectMode: true }) } }) as never
const player = () => createAudioPlayer({ behaviors: { maxMissedFrames: 750, noSubscriber: NoSubscriberBehavior.Play } })

test('a sentence that is unfinished and sounds so ends all the same, within 5 s', async () => {
  const turns: string[] = []
  let ears: Ears
  const vad = { run: async (f: Record<string, { data: Float32Array }>) => ({ output: { data: Float32Array.of(Math.abs(f['input']!.data[100]!) > 0.1 ? 0.9 : 0.1), dims: [1, 1] }, stateN: { data: new Float32Array(256), dims: [2, 1, 128] } }) }
  const hearing = (on: EarsEvents) => {
    ears = new Ears({ words: () => new Recognizer({ encoder: null, decoder: null, joiner: null, pieces: [] } as never), turn: { vad: vad as never, finished: async () => 0.1 } }, on)
    let told = false
    const recognizer = {
      close() {},
      at: 0,
      reset() {},
      async read() {
        this.at += 0.08
        if (told || this.at < 0.8) return []
        told = true
        return [' put', ' it', ' on', ' the']
      },
    }
    Object.assign(ears, { recognizer })
    return ears
  }
  const loop = new TalkLoop(connection(), player(), 'me', { onTurn: (text) => void turns.push(text), onSound() {}, onCutIn() {} }, { ...parts, hearing })
  loop.start()
  for (let i = 0; i < 12; i++) {
    ears!.push(new Float32Array(1280).fill(0.5))
    await wait(80)
  }
  const quiet = performance.now()
  await waitFor(() => turns.length, { timeout: 12_000 })
  expect(performance.now() - quiet).toBeLessThan(5000)
  expect(turns).toEqual(['put it on the'])
  loop.stop()
}, 30_000)

test('after a word that asks for more he may think for 3 s, each time anew; after one that can end a sentence he need not wait', async () => {
  // Its clock is the test's: a busy computer would make the pauses longer.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  onTestFinished(() => void vi.useRealTimers())
  const turns: string[] = []
  let ears: EarsEvents
  const loop = new TalkLoop(connection(), player(), 'me', { onTurn: (text) => void turns.push(text), onSound() {}, onCutIn() {} }, { ...parts, hearing: (on) => ((ears = on), { push() {}, finish() {}, goOn() {}, close() {} }) })
  loop.start()
  // As sure as can be from the sound alone.
  const says = (text: string) => {
    ears.speaking(80)
    ears.finished(0)
    for (const word of text.split(' ')) ears.word(word)
    ears.speaking(0)
    for (let i = 0; i < 5; i++) ears.finished(1)
  }
  says('Put it on the')
  await vi.advanceTimersByTimeAsync(3200)
  says('front of the')
  await vi.advanceTimersByTimeAsync(3200)
  says('page.')
  await vi.advanceTimersByTimeAsync(700)
  expect(turns).toEqual(['Put it on the front of the page.'])
  says('I am fine with that')
  await vi.advanceTimersByTimeAsync(700)
  expect(turns[1]).toBe('I am fine with that')
  says('Put it on the')
  await vi.advanceTimersByTimeAsync(4500)
  loop.stop()
  expect(turns[2]).toBe('Put it on the')
}, 30_000)

test('"yeah", "mhm, okay" and the like do not stop the reply, or for a moment only; what is more than that does', async () => {
  const told: string[] = [], turns: string[] = []
  let cutIns = 0
  let ears: EarsEvents
  const loop = new TalkLoop(connection(), player(), 'me', { onTurn: (text) => void turns.push(text), onSound() {}, onCutIn: () => void cutIns++, onVoice: (v) => void told.push(v) }, { ...parts, hearing: (on) => ((ears = on), { push() {}, finish() {}, goOn() {}, close() {} }) })
  loop.start()
  const heard = loop as unknown as { loudest: number }
  // His voice for so long, a word at a time of it, and silence.
  const speaks = async (ms: number, words: Record<number, string> = {}, silence = 800) => {
    for (let at = 80; at <= ms + silence; at += 80) {
      await wait(80)
      if (at <= ms) heard.loudest = 5000
      ears.speaking(at <= ms ? at : 0)
      const word = words[at]
      if (word) ears.word(word)
      if (at > ms) ears.finished(1)
      else ears.finished(0)
    }
  }
  for (let i = 0; i < 12; i++) loop.say(`Thing ${i} is done.`)
  await waitFor(() => (loop as unknown as { sounds: boolean }).sounds, { timeout: 10_000 })
  ears!.finished(0)
  await speaks(480, { 480: 'Yeah' })
  expect(told).toEqual(['low', 'full'])
  // The second word comes when it is long over the first.
  told.length = 0
  await speaks(1200, { 560: 'Mm-hmm,', 1040: 'okay.' })
  expect(told).toEqual(['low', 'cut', 'full'])
  await speaks(640, { 640: 'Alright', 960: 'yeah.' })
  expect([cutIns, turns]).toEqual([0, []])
  await speaks(400, { 240: 'But', 320: 'wait' }, 0)
  expect(cutIns).toBe(1)
  loop.stop()
}, 30_000)

test('the full stop of the turn before, heard as he speaks again, does not begin his next one', async () => {
  const turns: string[] = []
  let ears: EarsEvents
  const loop = new TalkLoop(connection(), player(), 'me', { onTurn: (text) => void turns.push(text), onSound() {}, onCutIn() {} }, { ...parts, hearing: (on) => ((ears = on), { push() {}, finish() {}, goOn() {}, close() {} }) })
  loop.start()
  for (const word of ['.', 'Yes', ',', 'please', '.']) ears!.word(word)
  for (let i = 0; i < 5; i++) ears!.finished(1)
  await wait(900)
  loop.stop()
  expect(turns).toEqual(['Yes, please.'])
})

test('two short replies before his first sound are both heard', async () => {
  const out = player()
  let ms = 0
  let since = 0
  out.on('stateChange', (_, now) => {
    if (now.status === 'playing') since ||= performance.now()
    else if (since) {
      ms += performance.now() - since
      since = 0
    }
  })
  const loop = new TalkLoop(connection(), out, 'me', { onTurn() {}, onSound() {}, onCutIn() {} }, { ...parts, hearing: () => ({ push() {}, finish() {}, goOn() {}, close() {} }) })
  loop.start()
  loop.say('First.')
  await loop.endReply()
  await wait(100)
  loop.say('Second.')
  await loop.endReply()
  await waitFor(() => ms > 4000, { timeout: 12_000 })
  loop.stop()
}, 30_000)

// Of a "no" on its own the hearing stays in doubt: "nothing" (the last score) is a little likelier than the word.
const doubtful = (nothing: number) => {
  let spelled = 0
  const tensor = { data: new Float32Array(1), dims: [1] }
  const encoder = { run: async () => ({ outputs: { data: new Float32Array(1024), dims: [1, 1024, 1] }, cache_last_channel_next: tensor, cache_last_time_next: tensor, cache_last_channel_len_next: tensor }) }
  const decoder = { run: async (f: Record<string, { data: Int32Array }>) => ((spelled = f['targets']!.data[0]!), { outputs: tensor, states: tensor, '162': tensor }) }
  const joiner = { run: async () => ({ outputs: { data: Float32Array.of(spelled === 0 ? -20 : 0, nothing), dims: [1, 1, 1, 2] } }) }
  return { encoder, decoder, joiner, pieces: ['\u2581No', '<blk>'] } as never
}

test('his sound stops in the middle of a word and comes late: no silence is put into it; without that it is after a quarter of a second', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  onTestFinished(() => void vi.useRealTimers())
  const ears = new Ears({ words: () => ({ at: 0, close() {}, reset() {}, read: async () => [] }) as never, turn: { vad: null as never, finished: async () => 0 } }, { word() {}, finished() {}, speaking() {}, over() {} })
  const inside = ears as unknown as { listen(): Promise<void>; frames: Float32Array[] }
  inside.listen = async () => {}
  const loud = () => ears.push(new Float32Array(1280).fill(0.5)), heard = () => inside.frames.splice(0).map((f) => (f[0] ? 'x' : '.')).join('')
  loud()
  ears.waits(2000)
  vi.advanceTimersByTime(1500)
  loud()
  loud()
  vi.advanceTimersByTime(80)
  expect(heard()).toBe('xxx')
  // It never comes: he is silent after all.
  vi.advanceTimersByTime(2400)
  expect(heard()).toMatch(/^\.{3,6}$/)
  loud()
  ears.waits()
  vi.advanceTimersByTime(480)
  expect(heard()).toMatch(/^x\.{2,4}$/)
  ears.close()
})

test('a word he said on its own is heard, also when the hearing is in doubt; in silence nothing is', async () => {
  const second = new Float32Array(16_000)
  expect(await new Recognizer(doubtful(0.5)).read(second)).toEqual([])
  expect(await new Recognizer(doubtful(0.5)).read(second, true)).toEqual([' No'])
  // As unsure as this it is of coughs and laughs.
  expect(await new Recognizer(doubtful(2)).read(second, true)).toEqual([])
})

test('a word spelled again after his turn is forgotten does not begin his next one', async () => {
  const heard: string[] = []
  const vad = { run: async (f: Record<string, { data: Float32Array }>) => ({ output: { data: Float32Array.of(Math.abs(f['input']!.data[100]!) > 0.1 ? 0.9 : 0.1), dims: [1, 1] }, stateN: { data: new Float32Array(256), dims: [2, 1, 128] } }) }
  const ears = new Ears({ words: () => new Recognizer({ encoder: null, decoder: null, joiner: null, pieces: [] } as never), turn: { vad: vad as never, finished: async () => 1 } }, { word: (w) => void heard.push(w), finished() {}, speaking() {}, over() {} })
  ears.close()
  // Voice until 0.8 s, silence until 6 s, voice again. "No" is spelled at 1.6 s, and once more at 5.6 s.
  const spells: Record<number, string[]> = { 20: [' No'], 70: [' No'], 85: [' Go'], 88: [' on'] }
  let frame = 0
  Object.assign(ears, { recognizer: { at: 0, reset() {}, close() {}, read: async function (this: { at: number }) { return (this.at += 0.08), spells[frame] ?? [] } } })
  const step = (ears as unknown as { step(f: Float32Array): Promise<void> }).step.bind(ears)
  for (; frame < 120; frame++) await step(new Float32Array(1280).fill(frame < 10 || (frame >= 75 && frame < 90) ? 0.5 : 0))
  expect(heard).toEqual(['No', 'Go', 'on'])
})

test('while nobody speaks no words are looked for, and what he says is read from before its first sound on', async () => {
  const vad = { run: async (f: Record<string, { data: Float32Array }>) => ({ output: { data: Float32Array.of(Math.abs(f['input']!.data[100]!) > 0.1 ? 0.9 : 0.1), dims: [1, 1] }, stateN: { data: new Float32Array(256), dims: [2, 1, 128] } }) }
  // Each frame carries its own number, so that what is read is known: under 0.1 is silence.
  const read: number[] = []
  const left: Array<[number, number]> = []
  const words = {
    at: 0, close() {}, reset() {},
    skipTo(at: number) { left.push([this.at, at]), (this.at = at) },
    async read(sound: Float32Array) {
      for (let i = 0; i < sound.length; i += 1280) read.push(Math.round((sound[i]! % 0.5) * 10_000))
      this.at += sound.length / 16_000
      return read.length === 20 ? [' Yes'] : []
    },
  }
  const ears = new Ears({ words: () => words, turn: { vad: vad as never, finished: async () => 1 } }, { word() {}, finished() {}, speaking() {}, over() {} })
  ears.close()
  const step = (ears as unknown as { step(f: Float32Array): Promise<void> }).step.bind(ears)
  // 8 s of nothing, 0.8 s of voice, 16 s of nothing, voice again.
  const speaks = (n: number) => (n >= 100 && n < 110) || n >= 310
  for (let n = 0; n < 320; n++) await step(new Float32Array(1280).fill((speaks(n) ? 0.5 : 0) + n / 10_000))
  const run = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i)
  const first = read.slice(0, read.indexOf(304))
  expect(first).toEqual(run(94, 94 + first.length))
  // A soft last word is spelled only a second later.
  expect(first.at(-1)! - 109).toBeGreaterThanOrEqual(12)
  expect(first.at(-1)! - 109).toBeLessThan(20)
  expect(read.slice(first.length)).toEqual(run(304, 320))
  expect(left.map(([, to]) => Math.round(to / 0.08))).toEqual([94, 304])
  expect(words.at).toBeCloseTo(320 * 0.08, 5)
})

test('a word said alone after a pause is read for as long as it is in doubt, though he had said others before', async () => {
  const vad = { run: async (f: Record<string, { data: Float32Array }>) => ({ output: { data: Float32Array.of(Math.abs(f['input']!.data[100]!) > 0.1 ? 0.9 : 0.1), dims: [1, 1] }, stateN: { data: new Float32Array(256), dims: [2, 1, 128] } }) }
  let n = 0
  // Spelled 2.4 s after it was said; the first ones at once.
  const words = {
    at: 0, close() {}, reset() {}, skipTo(at: number) { this.at = at },
    async read(sound: Float32Array) { this.at += sound.length / 16_000; return n === 8 ? [' Lights'] : n === 20 ? [' on'] : n === 80 ? [' Right'] : [] },
  }
  const heard: string[] = []
  const ears = new Ears({ words: () => words, turn: { vad: vad as never, finished: async () => 0 } }, { word: (w) => void heard.push(w), finished() {}, speaking() {}, over() {} })
  ears.close()
  const step = (ears as unknown as { step(f: Float32Array): Promise<void> }).step.bind(ears)
  for (; n < 100; n++) await step(new Float32Array(1280).fill(n < 15 || (n >= 45 && n < 50) ? 0.5 : 0))
  expect(heard).toEqual(['Lights', 'on', 'Right'])
})

test('where the words hang, or a cough has none, his turn is forgotten all the same and the words begin anew', async () => {
  const vad = { run: async (f: Record<string, { data: Float32Array }>) => ({ output: { data: Float32Array.of(Math.abs(f['input']!.data[100]!) > 0.1 ? 0.9 : 0.1), dims: [1, 1] }, stateN: { data: new Float32Array(256), dims: [2, 1, 128] } }) }
  const words = { at: 0, close() {}, reset: () => void anew.push(frame), read: async () => [] }
  const anew: number[] = []
  let frame = 0
  const ears = new Ears({ words: () => words, turn: { vad: vad as never, finished: async () => 1 } }, { word() {}, finished() {}, speaking() {}, over() {} })
  ears.close()
  const step = (ears as unknown as { step(f: Float32Array): Promise<void> }).step.bind(ears)
  for (; frame < 400; frame++) await step(new Float32Array(1280).fill(frame < 10 ? 0.5 : 0))
  expect(anew).toHaveLength(1)
  expect(anew[0]! * 0.08).toBeCloseTo(11, 0)
})

// Words come from the sound they stand at, some time after it, as from both hearings.
function muting(late: number, spells: Array<[number, string]> = [[0.4, ' turn'], [0.8, ' it'], [1.1, ' o'], [1.2, 'ff']], sure: number[] = [], slow = 0) {
  const heard: string[] = []
  const vad = { run: async (f: Record<string, { data: Float32Array }>) => ({ output: { data: Float32Array.of(Math.abs(f['input']!.data[100]!) > 0.1 ? 0.9 : 0.1), dims: [1, 1] }, stateN: { data: new Float32Array(256), dims: [2, 1, 128] } }) }
  let given = 0
  const words = {
    at: 0, close() {}, reset() {},
    async read(this: { at: number }) {
      if (slow) await wait(slow)
      given += 0.08
      const was = this.at
      this.at = Math.max(0, given - late)
      return spells.flatMap(([at, piece]) => (at > was && at <= this.at ? [piece] : []))
    },
  }
  let over = 0
  const ears = new Ears({ words: () => words, turn: { vad: vad as never, finished: async () => 0 } }, { word: (w) => void heard.push(w), finished: (p) => void sure.push(p), speaking() {}, over: () => void over++ })
  return { ears, heard, isOver: () => over }
}

test('muted in the middle of the last word: it is spelled whole, and at once', async () => {
  for (const late of [0.16, 0.6]) {
    const { ears, heard, isOver } = muting(late)
    // 1.2 s of voice and a rest that is no whole frame.
    ears.push(new Float32Array(1.2 * 16_000 + 500).fill(0.5))
    const at = performance.now()
    ears.finish()
    await waitFor(() => isOver())
    expect(performance.now() - at).toBeLessThan(400)
    expect(heard).toEqual(['turn', 'it', 'off'])
    ears.close()
  }
})

test('muted right after a soft last word, or a word said alone: it is waited for, though it is spelled only after a second of silence, or more', async () => {
  for (const spells of [[[0.4, ' light'], [0.8, ' on'], [2.1, ' at']], [[3.6, ' Right']]] as Array<Array<[number, string]>>) {
    for (const late of [0.16, 0.6]) {
      const { ears, heard, isOver } = muting(late, spells)
      ears.push(new Float32Array(1.2 * 16_000).fill(0.5))
      const at = performance.now()
      ears.finish()
      await waitFor(() => isOver())
      expect(performance.now() - at).toBeLessThan(400)
      expect(heard).toEqual(spells.map(([, piece]) => piece.trim()))
      ears.close()
    }
  }
})

test('muted on a slow computer: with his words spelled, the turn does not wait for a whole second more to be read', async () => {
  const { ears, heard, isOver } = muting(0.16, undefined, [], 40)
  ears.push(new Float32Array(1.2 * 16_000).fill(0.5))
  ears.finish()
  await waitFor(() => isOver())
  expect(heard).toEqual(['turn', 'it', 'off'])
  expect((ears as unknown as { recognizer: { at: number } }).recognizer.at).toBeLessThan(1.2 + 0.6)
  ears.close()
})

test('on again at once, the silence put in for the mute does not count as his pause', async () => {
  const sure: number[] = []
  // The hearing hangs behind, as on a slow computer: it is not through when he goes on.
  const { ears, isOver } = muting(5, undefined, sure)
  ears.push(new Float32Array(1.2 * 16_000).fill(0.5))
  ears.finish()
  await wait(100)
  Object.assign((ears as unknown as { recognizer: object }).recognizer, { at: 60 })
  ears.goOn()
  sure.length = 0
  await wait(700)
  expect(isOver()).toBe(0)
  expect(sure.length).toBeGreaterThan(3)
  expect(Math.max(...sure)).toBe(0)
  ears.close()
})

test('muted after a cough or in silence it is through as well, without a word, and once; on again before that it goes on', async () => {
  const { ears, heard, isOver } = muting(5)
  ears.finish()
  await waitFor(() => isOver())
  await wait(300)
  expect(isOver()).toBe(1)
  ears.push(new Float32Array(1.2 * 16_000).fill(0.5))
  ears.finish()
  ears.goOn()
  await wait(500)
  expect([isOver(), heard]).toEqual([1, []])
  ears.close()
})

test('muted while the hearing is still on its way: his turn waits for his words, however long that takes', async () => {
  const turns: string[] = []
  let on: EarsEvents, behind = true
  const loop = new TalkLoop(connection(), player(), 'me', { onTurn: (text) => void turns.push(text), onSound() {}, onCutIn() {} }, { ...parts, hearing: (events) => ((on = events), { push() {}, finish() {}, goOn() {}, close() {}, behind: () => behind }) })
  loop.start()
  loop.mute(true)
  await wait(3500)
  expect(turns).toEqual([])
  for (const word of ['put', 'it', 'off']) on!.word(word)
  behind = false
  on!.over()
  await waitFor(() => turns.length)
  expect(turns).toEqual(['put it off'])
  loop.stop()
}, 20_000)
