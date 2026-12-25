// Best and Light (src/talk/strengths.ts, src/talk-best.ts): Light's hearing takes the place of Best's in the middle of a
// talk, once, and a card that cannot do it is said in plain words.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { writePid } from '../src/folder-owner.ts'
import { bestObstacle, readCards, startBest } from '../src/talk-best.ts'
import type { EarsEvents } from '../src/talk/ears.ts'
import { twoStrengths, type Strength } from '../src/talk/strengths.ts'
import { waitFor } from './helpers.ts'

function made(name: string, log: string[]): Strength & { say(word: string): void } {
  const talks = new Set<EarsEvents>()
  return {
    hearing(on) {
      talks.add(on)
      return { push: () => void log.push(`${name} hears`), finish: () => void log.push(`${name} finishes`), goOn() {}, close: () => void talks.delete(on) }
    },
    end: () => void log.push(`${name} ends`),
    say: (word) => talks.forEach((on) => on.word(word)),
  }
}
const listen = (words: string[]): EarsEvents => ({ word: (w) => void words.push(w), finished() {}, speaking() {}, over() {} })
const fine = async () => null

test('Best breaks off in the middle of a talk: Light hears on in the same talk, and is put in its place once', async () => {
  const log: string[] = [], words: string[] = [], why: string[] = []
  const best = made('best', log), light = made('light', log)
  let over = (_: string) => {}
  const parts = twoStrengths(async (ended) => ((over = ended), best), async () => light, (w) => void why.push(w!))
  await parts.start('best', fine)
  const ears = parts.hearing(listen(words))
  best.say('one')
  ears.push(new Float32Array(1))
  // Its hearing and the program itself both say that it is over.
  over('it is gone')
  over('it ended')
  await parts.wake()
  ears.push(new Float32Array(1))
  light.say('two')
  best.say('lost')
  expect(words).toEqual(['one', 'two'])
  expect(log).toEqual(['best hears', 'best ends', 'light hears'])
  expect(why).toEqual(['it is gone'])
  ears.close()
  light.say('three')
  expect(words).toHaveLength(2)
})

test('Best that does not start, or hears too late in the trial, is Light from the start; a slow Light runs all the same', async () => {
  for (const [start, tried] of [[async () => { throw new Error('no card') }, fine], [async () => made('best', []), async () => 'slow']] as Array<[() => Promise<Strength>, () => Promise<string | null>]>) {
    const log: string[] = [], why: string[] = []
    const parts = twoStrengths(start, async () => made('light', log), (w) => void why.push(w!))
    await parts.start('best', tried)
    parts.hearing(listen([])).push(new Float32Array(1))
    expect(log).toEqual(['light hears'])
    expect(why).toHaveLength(1)
  }
  const log: string[] = []
  const parts = twoStrengths(async () => { throw new Error('not asked for') }, async () => made('light', log), () => log.push('stands in'))
  await parts.start('light', async () => 'slow')
  parts.hearing(listen([])).push(new Float32Array(1))
  expect(log).toEqual(['light hears'])
})

test("the voice Best had before is cleared away as it starts, and only that", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-best-'))
  try {
    const models = path.join(dir, 'models/nvidia')
    for (const name of ['nemotron-speech-streaming-en-0.6b', 'magpie_tts_multilingual_357m', 'nemo-nano-codec-22khz-1.89kbps-21.5fps']) {
      fs.mkdirSync(path.join(models, name), { recursive: true })
      fs.writeFileSync(path.join(models, name, 'x.gguf'), 'x')
    }
    // There is no program here to start.
    await expect(startBest(dir, () => {})).rejects.toThrow()
    expect(fs.readdirSync(models)).toEqual(['nemotron-speech-streaming-en-0.6b'])
  } finally {
    fs.rmSync(dir, { recursive: true })
  }
})

test('Best does not start on a card that others have filled, and does where one of its own was left on it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-best-')), full = async () => ({ name: 'B', totalMb: 12282, freeMb: 300 })
  const left = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  try {
    await expect(startBest(dir, () => {}, { look: full })).rejects.toThrow('other programs leave 300 MB of the graphics card')
    writePid(path.join(dir, 'program.pid'), left.pid!)
    const gone = new Promise((resolve) => left.once('exit', resolve))
    // As far as the program, which is not here.
    await expect(startBest(dir, () => {}, { look: full })).rejects.toThrow('ENOENT')
    await gone
  } finally {
    left.kill()
    fs.rmSync(dir, { recursive: true })
  }
})

test('Best that hangs as it starts is ended when it is not waited for any more, and holds nothing then', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-best-')), program = path.join(dir, 'nemo-speech-0.3.1-linux-x86_64-cuda/bin/nemo-speech')
  fs.mkdirSync(path.dirname(program), { recursive: true })
  fs.writeFileSync(program, '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 })
  const stop = new AbortController(), ended: string[] = []
  try {
    const starts = startBest(dir, (why) => void ended.push(why), { look: async () => null, stop: stop.signal })
    const pid = await waitFor(() => (fs.existsSync(path.join(dir, 'program.pid')) ? Number.parseInt(fs.readFileSync(path.join(dir, 'program.pid'), 'utf8')) : undefined))
    process.kill(pid, 0)
    stop.abort(new Error('a talk opens'))
    await expect(starts).rejects.toThrow('a talk opens')
    expect(() => process.kill(pid, 0)).toThrow()
    expect(ended).toEqual([])
  } finally {
    fs.rmSync(dir, { recursive: true })
  }
})

test('what the card lacks is said', () => {
  const cards = readCards('Example A, 4096, 3900\nExample B, 12282, 9000\n')
  expect(cards).toEqual({ name: 'Example B', totalMb: 12282, freeMb: 9000 })
  expect(bestObstacle(cards)).toBeNull()
  expect(bestObstacle(null)).toMatch(/none, or its driver is missing/)
  expect(bestObstacle(readCards('Example A, 2048, 1900'))).toMatch(/This one has 2\./)
  expect(bestObstacle({ name: 'B', totalMb: 12282, freeMb: 1024 })).toMatch(/leave 1\.0 GB now/)
  expect(bestObstacle({ name: 'B', totalMb: 12282, freeMb: 1024 }, true)).toBeNull()
})
