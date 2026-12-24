// Best and Light (src/talk/strengths.ts, src/talk-best.ts): Light takes the place of Best in the middle of a talk and of
// a sentence, once, and a card that cannot do it is said in plain words.

import { expect, test } from 'vitest'
import { bestObstacle, readCards } from '../src/talk-best.ts'
import type { EarsEvents } from '../src/talk/ears.ts'
import { twoStrengths, type Strength } from '../src/talk/strengths.ts'

function made(name: string, log: string[], voice?: Strength['voice']): Strength & { say(word: string): void } {
  const talks = new Set<EarsEvents>()
  return {
    hearing(on) {
      talks.add(on)
      return { push: () => void log.push(`${name} hears`), finish: () => void log.push(`${name} finishes`), goOn() {}, close: () => void talks.delete(on) }
    },
    voice: voice ?? (async (text) => (log.push(`${name}: ${text}`), new Float32Array(1))),
    end: () => void log.push(`${name} ends`),
    say: (word) => talks.forEach((on) => on.word(word)),
  }
}
const listen = (words: string[]): EarsEvents => ({ word: (w) => void words.push(w), finished() {}, speaking() {}, over() {} })
const fine = async () => null
const signal = new AbortController().signal

test('Best breaks off in the middle of a sentence: Light says it, and hears on in the same talk', async () => {
  const log: string[] = [], words: string[] = [], why: string[] = []
  let broken = false
  const best = made('best', log, async (text) => {
    if (broken) throw new Error('it is gone')
    log.push(`best: ${text}`)
    return new Float32Array(1)
  })
  const light = made('light', log)
  const parts = twoStrengths(async () => best, async () => light, (w) => void why.push(w))
  await parts.start('best', fine)
  const ears = parts.hearing(listen(words))
  best.say('one')
  await parts.voice('First.', signal)
  broken = true
  // Two sentences at once and the end of the program itself: one change.
  await Promise.all([parts.voice('Second.', signal), parts.voice('Third.', signal), parts.standIn('it ended')])
  ears.push(new Float32Array(1))
  light.say('two')
  best.say('lost')
  expect(words).toEqual(['one', 'two'])
  expect(log).toEqual(['best: First.', 'best ends', 'light: Second.', 'light: Third.', 'light hears'])
  expect(why).toHaveLength(1)
  ears.close()
  light.say('three')
  expect(words).toHaveLength(2)
})

test('Best that does not start, or is too slow in the trial, is Light from the start; a slow Light runs all the same', async () => {
  const log: string[] = []
  for (const [start, tried] of [[async () => { throw new Error('no card') }, fine], [async () => made('best', []), async (s: Strength) => (await s.voice('x', signal), log.length ? null : 'slow')]] as const) {
    log.length = 0
    const why: string[] = []
    const parts = twoStrengths(start as () => Promise<Strength>, async () => made('light', log), (w) => void why.push(w))
    await parts.start('best', tried)
    log.length = 0
    await parts.voice('Hello.', signal)
    expect(log).toEqual(['light: Hello.'])
    expect(why).toHaveLength(1)
  }
  const said: string[] = []
  const parts = twoStrengths(async () => { throw new Error('not asked for') }, async () => made('light', said), () => said.push('stands in'))
  await parts.start('light', async () => 'slow')
  await parts.voice('Hello.', signal)
  expect(said).toEqual(['light: Hello.'])
})

test('a sentence he spoke over, and one Light cannot say, bring no change', async () => {
  const why: string[] = []
  const cut = new AbortController()
  const parts = twoStrengths(async () => made('best', [], async () => { cut.abort(); throw new Error('aborted') }), async () => made('light', [], async () => { throw new Error('light failed') }), (w) => void why.push(w))
  await parts.start('best', fine)
  await expect(parts.voice('Hello.', cut.signal)).rejects.toThrow('aborted')
  expect(why).toEqual([])
  await parts.standIn('gone')
  await expect(parts.voice('Hello.', signal)).rejects.toThrow('light failed')
  expect(why).toEqual(['gone'])
})

test('Best that takes a sentence and never answers: Light says it; one he spoke over in the meantime changes nothing', async () => {
  const log: string[] = [], why: string[] = []
  const parts = twoStrengths(async () => made('best', log, () => new Promise(() => {})), async () => made('light', log), (w) => void why.push(w), 80)
  await parts.start('best', fine)
  const cut = new AbortController()
  const over = parts.voice('Zero.', cut.signal)
  cut.abort()
  await expect(over).rejects.toThrow()
  expect(why).toEqual([])
  await Promise.all([parts.voice('One.', signal), parts.voice('Two.', signal)])
  expect(log).toEqual(['best ends', 'light: One.', 'light: Two.'])
  expect(why).toHaveLength(1)
})

test('Light that fails is not started a second time', async () => {
  let started = 0
  const parts = twoStrengths(async () => { throw new Error('not asked for') }, async () => (started++, made('light', [], async () => { throw new Error('light failed') })), () => {})
  await parts.start('light', fine)
  await expect(parts.voice('Hello.', signal)).rejects.toThrow('light failed')
  expect(started).toBe(1)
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
