// Talk rests (src/talk/rest.ts, src/talk/strengths.ts): when nobody has talked for a while the hearing and the voices go,
// they come again as the next talk opens, and what he says until then is heard all the same.

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Room } from '../src/memory-room.ts'
import { cardFirst } from '../src/talk/card-first.ts'
import type { EarsEvents, Hears } from '../src/talk/ears.ts'
import { restingVoice, type Voice } from '../src/talk/mouth.ts'
import { rests } from '../src/talk/rest.ts'
import { twoStrengths, type Opens, type Strength } from '../src/talk/strengths.ts'

const MIN = 60_000
beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function rule({ tookMs = 3000, always = false, room = 'some' as Room } = {}) {
  const log: string[] = [], now = { inUse: false, tookMs, room, asked: 0 }
  const it = rests({ always, inUse: () => now.inUse, tookMs: () => now.tookMs, wake: async () => void log.push('wake'), rest: async () => void log.push('rest'), room: async () => (now.asked++, now.room) }, () => {})
  return { log, now, wake: it.wake }
}

test('with plenty of memory it stays ready for days, and gives it back within two seconds once another program needs it', async () => {
  const { log, now, wake } = rule({ room: 'plenty' })
  await vi.advanceTimersByTimeAsync(48 * 60 * MIN)
  expect(log).toEqual([])
  now.room = 'none'
  await vi.advanceTimersByTimeAsync(2000)
  expect(log).toEqual(['rest'])
  // At rest it looks at nothing, and it does not come by itself.
  const { asked } = now
  now.room = 'plenty'
  await vi.advanceTimersByTimeAsync(60 * MIN)
  expect([log, now.asked]).toEqual([['rest'], asked])
  wake()
  await vi.advanceTimersByTimeAsync(60 * MIN)
  expect(log).toEqual(['rest', 'wake'])
})

test('it is not taken away from a talk, nor from one whose line breaks for some seconds, nor from somebody who just pressed the button', async () => {
  const { log, now, wake } = rule({ room: 'none' })
  now.inUse = true
  await vi.advanceTimersByTimeAsync(5 * MIN)
  expect([log, now.asked]).toEqual([[], 0])
  now.inUse = false
  await vi.advanceTimersByTimeAsync(18_000)
  expect(log).toEqual([])
  await vi.advanceTimersByTimeAsync(4000)
  expect(log).toEqual(['rest'])
  wake()
  await vi.advanceTimersByTimeAsync(MIN - 2000)
  expect(log).toEqual(['rest', 'wake'])
  await vi.advanceTimersByTimeAsync(4000)
  expect(log).toEqual(['rest', 'wake', 'rest'])
})

test('what it took itself is told from what others took: the first look after it was in use says so', async () => {
  const said: boolean[] = [], now = { inUse: false }
  const { wake } = rests({ inUse: () => now.inUse, tookMs: () => 1000, wake: async () => {}, rest: async () => {}, room: async (used) => (said.push(used), 'plenty') }, () => {})
  await vi.advanceTimersByTimeAsync(22_000)
  expect(said.slice(0, 2)).toEqual([true, false])
  for (const use of [() => { now.inUse = true }, wake]) {
    said.length = 0
    use()
    await vi.advanceTimersByTimeAsync(2000)
    now.inUse = false
    await vi.advanceTimersByTimeAsync(MIN + 1000)
    expect([said[0], said.slice(1).includes(true)]).toEqual([true, false])
  }
})

test('a talk that opens while it still asks for the room keeps it', async () => {
  let says = (_: Room) => {}
  const log: string[] = [], now = { inUse: false }
  rests({ inUse: () => now.inUse, tookMs: () => 1000, wake: async () => {}, rest: async () => void log.push('rest'), room: () => new Promise((resolve) => (says = resolve)) }, () => {})
  await vi.advanceTimersByTimeAsync(2 * MIN)
  now.inUse = true
  says('none')
  await vi.advanceTimersByTimeAsync(4000)
  expect(log).toEqual([])
})

test('with less than plenty a quick computer rests after 15 minutes, one that needs 4 s or more to hear again after an hour', async () => {
  const quick = rule({ tookMs: 3900 }), slow = rule({ tookMs: 4000 })
  await vi.advanceTimersByTimeAsync(14 * MIN)
  expect(quick.log).toEqual([])
  await vi.advanceTimersByTimeAsync(2 * MIN)
  expect([quick.log, slow.log]).toEqual([['rest'], []])
  await vi.advanceTimersByTimeAsync(43 * MIN)
  expect(slow.log).toEqual([])
  await vi.advanceTimersByTimeAsync(2 * MIN)
  // Once, not again and again.
  expect([quick.log, slow.log]).toEqual([['rest'], ['rest']])
})

test('no rest while a talk is open, and the time counts from its end; the next talk wakes it, and it may rest again', async () => {
  const { log, now, wake } = rule()
  await vi.advanceTimersByTimeAsync(10 * MIN)
  now.inUse = true
  await vi.advanceTimersByTimeAsync(5 * 60 * MIN)
  now.inUse = false
  await vi.advanceTimersByTimeAsync(14 * MIN)
  expect(log).toEqual([])
  await vi.advanceTimersByTimeAsync(2 * MIN)
  wake()
  await vi.advanceTimersByTimeAsync(14 * MIN)
  expect(log).toEqual(['rest', 'wake'])
  await vi.advanceTimersByTimeAsync(2 * MIN)
  expect(log).toEqual(['rest', 'wake', 'rest'])
})

test('told to be ready always, it never rests', async () => {
  const { log } = rule({ always: true, room: 'none' })
  await vi.advanceTimersByTimeAsync(48 * 60 * MIN)
  expect(log).toEqual([])
})

type Made = Strength & { over(why: string): void; on: EarsEvents | null }
/** A hearing that writes down what reaches it: a word a sample, silence as a dot. `opens` waits for `ready`. */
function hears(name: string, log: string[]) {
  let ready = Promise.resolve(), now: Made | null = null, fails: string | null = null, stuck = false
  const opens: Opens = async (ended, stop) => {
    log.push(`${name} loads`)
    const letGo = new Promise<never>((_, no) => stop.addEventListener('abort', () => { if (!stuck) { log.push(`${name} is let go`); no(stop.reason as Error) } }))
    await Promise.race([ready, letGo])
    if (fails) throw new Error(fails)
    const made: Made = {
      on: null,
      over: ended,
      end: () => void log.push(`${name} ends`),
      hearing: (on) => {
        made.on = on
        return { push: (sound) => void log.push(`${name}: ${[...sound].filter((n, i) => n !== sound[i - 1]).map((n) => n || '.').join(' ')}`), finish: () => void log.push(`${name} finishes`), goOn: () => void log.push(`${name} goes on`), close() {} }
      },
    }
    return (now = made)
  }
  return {
    opens,
    get now() { return now! },
    fails: (why: string | null) => void (fails = why),
    /** The next start takes until the answer is called. */
    slow() { let go = () => {}; ready = new Promise((resolve) => (go = resolve)); return go },
    /** Nor does it end when it is told to, as with a driver that hangs. */
    stuck: () => void (stuck = true),
  }
}
const fine = async () => null
const said = (n: number, samples = 320) => new Float32Array(samples).fill(n)
const told = (states: Hears[]): EarsEvents => ({ word() {}, finished() {}, speaking() {}, over() {}, hears: (state) => void states.push(state) })
const settle = () => vi.advanceTimersByTimeAsync(0)

test('what he says while it loads again is heard whole and in order, with his pause and the end of a mute', async () => {
  const log: string[] = [], states: Hears[] = []
  const light = hears('light', log)
  const parts = twoStrengths(light.opens, light.opens, () => {})
  await parts.start('light', fine)
  await parts.rest()
  const go = light.slow()
  log.length = 0
  void parts.wake()
  const ears = parts.hearing(told(states))
  ears.push(said(1))
  await vi.advanceTimersByTimeAsync(20)
  ears.push(said(2))
  await vi.advanceTimersByTimeAsync(3000)
  ears.push(said(3))
  ears.finish()
  expect([log, states, ears.behind!()]).toEqual([['light loads'], ['soon'], true])
  go()
  await settle()
  expect(log).toEqual(['light loads', 'light: . 1 2 . 3', 'light finishes'])
  expect(states).toEqual(['soon', 'yes'])
  // Until the last of it is spelled.
  expect(ears.behind!()).toBe(true)
  light.now.on!.over()
  expect(ears.behind!()).toBe(false)
  ears.push(said(4))
  expect(log.at(-1)).toBe('light: 4')
})

test('a hearing that never comes does not fill the memory: after a minute of his words it says that it does not hear', async () => {
  const log: string[] = [], states: Hears[] = []
  const light = hears('light', log)
  const go = light.slow()
  const parts = twoStrengths(light.opens, light.opens, () => {})
  void parts.wake()
  const ears = parts.hearing(told(states))
  for (let i = 0; i < 59; i++) ears.push(said(1, 16_000))
  expect(states).toEqual(['soon'])
  for (let i = 0; i < 100; i++) ears.push(said(2, 16_000))
  expect([states, ears.behind!()]).toEqual([['soon', 'not'], false])
  go()
  await settle()
  expect([states.at(-1), log]).toEqual(['yes', ['light loads', 'light: . 1 2']])
})

test('Light breaks off in the middle of a talk: it starts anew and hears on, and is given up when it does so again and again', async () => {
  const log: string[] = [], states: Hears[] = [], lost: string[] = []
  const light = hears('light', log)
  const parts = twoStrengths(light.opens, light.opens, () => {}, (why) => void lost.push(why))
  await parts.start('light', fine)
  const ears = parts.hearing(told(states))
  light.now.over('killed')
  ears.push(said(1))
  await settle()
  expect([states, log.at(-1), lost]).toEqual([['yes', 'soon', 'yes'], 'light: . 1', []])
  for (let i = 0; i < 3; i++) {
    light.now.over('killed')
    await settle()
  }
  expect(lost).toEqual(['killed'])
})

/** Best chosen, and not to be had: Light stands in, and nobody has talked yet. */
async function standIn() {
  const log: string[] = [], why: Array<string | null> = []
  const best = hears('best', log), light = hears('light', log)
  best.fails('the card is full')
  const parts = twoStrengths(best.opens, light.opens, (w) => void why.push(w))
  await parts.start('best', fine)
  expect([log, why]).toEqual([['best loads', 'light loads'], ['the card is full']])
  log.length = why.length = 0
  /** A talk as it opens: with the first sign, and then the room. */
  const opens = () => {
    const states: Hears[] = []
    void parts.wake()
    return Object.assign(parts.hearing(told(states)), { states })
  }
  return { log, why, best, light, parts, opens }
}

test('the card was full: Light hears each talk from its first word, and Best is tried again once that has closed', async () => {
  const { log, why, best, parts, opens } = await standIn()
  const first = opens()
  first.push(said(1))
  expect([log, first.states]).toEqual([['light: 1'], ['yes']])
  // Still full: the same Light goes on.
  log.length = 0
  first.close()
  await settle()
  expect([log, why]).toEqual([['best loads'], ['the card is full']])
  best.fails(null)
  log.length = why.length = 0
  const two = [opens(), opens()]
  two[0]!.close()
  await settle()
  // Not while anybody talks.
  expect(log).toEqual([])
  two[1]!.close()
  await settle()
  expect([log, why]).toEqual([['best loads', 'light ends'], [null]])
  const third = opens()
  third.push(said(2))
  expect([log.at(-1), third.states]).toEqual(['best: 2', ['yes']])
  // And is Light's again when that breaks off.
  best.now.over('gone')
  await parts.wake()
  third.push(said(3))
  expect(log.slice(3)).toEqual(['best ends', 'light loads', 'light: 3'])
})

test('Best hangs as it is tried again: the next talk is heard at once, the try is let go, and Talk does not rest during it', async () => {
  const { log, why, best, parts, opens } = await standIn()
  best.fails(null)
  best.slow()
  opens().close()
  await settle()
  expect([log, parts.loads()]).toEqual([['best loads'], true])
  const talk = opens()
  talk.push(said(1))
  expect([log.at(-1), talk.states]).toEqual(['light: 1', ['yes']])
  await vi.advanceTimersByTimeAsync(10 * MIN)
  expect([log, why, talk.states, parts.loads()]).toEqual([['best loads', 'best is let go', 'light: 1'], [], ['yes'], false])
  // Nobody opens a talk: it has 90 s.
  talk.close()
  log.length = 0
  await vi.advanceTimersByTimeAsync(89_000)
  expect(log).toEqual(['best loads'])
  await vi.advanceTimersByTimeAsync(2000)
  expect([log, why, parts.loads()]).toEqual([['best loads', 'best is let go'], ['it was not ready after 90 seconds'], false])
})

test('Best comes while a talk is open again, and does not hear that it was let go: it ends at once, and Light hears on', async () => {
  const { log, best, opens } = await standIn()
  best.fails(null)
  best.stuck()
  const go = best.slow()
  opens().close()
  await settle()
  const talk = opens()
  talk.push(said(1))
  go()
  await settle()
  talk.push(said(2))
  expect([log, talk.states]).toEqual([['best loads', 'light: 1', 'best ends', 'light: 2'], ['yes']])
  talk.close()
  await settle()
  expect(log.slice(4)).toEqual(['best loads', 'light ends'])
})

test('after a rest Light comes where it stood in before, also while a Best hangs that cannot even be ended', async () => {
  const { log, best, parts, opens } = await standIn()
  best.fails(null)
  best.stuck()
  best.slow()
  opens().close()
  await settle()
  void parts.rest()
  log.length = 0
  const talk = opens()
  talk.push(said(1))
  await settle()
  expect([log, talk.states]).toEqual([['light loads', 'light: . 1'], ['soon', 'yes']])
  talk.close()
  await vi.advanceTimersByTimeAsync(2 * MIN)
  // One that hangs is not joined by a second.
  expect([log, parts.loads()]).toEqual([['light loads', 'light: . 1'], false])
})

test('after a rest Best has 20 s while he waits, then Light hears all he said; at the start of Talk it has 90', async () => {
  const log: string[] = [], states: Hears[] = [], why: Array<string | null> = []
  const best = hears('best', log), light = hears('light', log)
  const parts = twoStrengths(best.opens, light.opens, (w) => void why.push(w))
  const go = best.slow()
  void parts.start('best', fine)
  await vi.advanceTimersByTimeAsync(89_000)
  go()
  await settle()
  expect([log, why]).toEqual([['best loads'], []])
  await parts.rest()
  best.slow()
  log.length = 0
  void parts.wake()
  const ears = parts.hearing(told(states))
  ears.push(said(1))
  await vi.advanceTimersByTimeAsync(19_000)
  expect([log, states]).toEqual([['best loads'], ['soon']])
  await vi.advanceTimersByTimeAsync(1000)
  expect([log, states, why]).toEqual([['best loads', 'best is let go', 'light loads', 'light: . 1'], ['soon', 'yes'], ['it was not ready after 20 seconds']])
})

test('Light breaks off while Best is tried again: the try is let go, Light starts anew, and one hearing is left', async () => {
  const { log, best, light, parts, opens } = await standIn()
  best.fails(null)
  best.stuck()
  const go = best.slow()
  opens().close()
  await settle()
  log.length = 0
  light.now.over('killed')
  await settle()
  go()
  await settle()
  expect([log, parts.loads()]).toEqual([['light ends', 'light loads', 'best ends'], false])
})

test('a Best that was too slow in its trial is not tried again', async () => {
  const log: string[] = []
  const best = hears('best', log), light = hears('light', log)
  const parts = twoStrengths(best.opens, light.opens, () => {})
  await parts.start('best', async () => 'slow')
  await parts.rest()
  log.length = 0
  await parts.wake()
  await parts.wake()
  expect(log).toEqual(['light loads'])
})

test('two talks open at nearly the same time, just as it goes to rest: it starts once, after what it held is given back', async () => {
  const log: string[] = []
  const light = hears('light', log)
  const parts = twoStrengths(light.opens, light.opens, () => {})
  await parts.start('light', fine)
  let given = () => {}
  light.now.end = () => (log.push('light ends'), new Promise<void>((resolve) => (given = resolve)))
  log.length = 0
  void parts.rest()
  const both = Promise.all([parts.wake(), parts.wake()])
  await settle()
  expect(log).toEqual(['light ends'])
  given()
  await both
  expect(log).toEqual(['light ends', 'light loads'])
})

test('a sentence for a voice at rest waits for it, unless he speaks over it; the one on the card comes and goes too', async () => {
  const log: string[] = []
  const program = async () => (log.push('starts'), { voice: (async () => Float32Array.of(2)) as Voice, end: async () => void log.push('ends') })
  const voice = restingVoice(program)
  await voice.wake()
  await voice.rest()
  expect(log).toEqual(['starts', 'ends'])
  expect([...(await voice.voice('a', new AbortController().signal))]).toEqual([2])
  await voice.voice('b', new AbortController().signal)
  expect(log).toEqual(['starts', 'ends', 'starts'])
  const never = restingVoice(() => new Promise(() => {})), over = new AbortController()
  const waits = never.voice('a', over.signal)
  over.abort(new Error('he spoke'))
  await expect(waits).rejects.toThrow('he spoke')

  log.length = 0
  const card = cardFirst(async () => (log.push('card starts'), { voice: async () => Float32Array.of(1), end: () => void log.push('card ends') }), voice.voice, { say() {} })
  await card.start()
  await card.start()
  await card.rest()
  expect([...(await card.voice('a', new AbortController().signal))]).toEqual([2])
  await card.start()
  expect([...(await card.voice('a', new AbortController().signal))]).toEqual([1])
  expect(log).toEqual(['card starts', 'card ends', 'card starts'])
})

test('a card that was full is not tried every ten minutes while Talk rests', async () => {
  let tries = 0
  const card = cardFirst(async () => { tries++; throw new Error('full') }, async () => new Float32Array(), { say() {} })
  await card.start()
  await vi.advanceTimersByTimeAsync(11 * MIN)
  expect(tries).toBe(2)
  await card.rest()
  await vi.advanceTimersByTimeAsync(60 * MIN)
  expect(tries).toBe(2)
})

test('a voice that did not start once is tried again with the next sentence, and after a rest', async () => {
  vi.useRealTimers()
  let starts = 0
  const it = restingVoice(async () => {
    if (++starts % 2) throw new Error('no space left')
    return { voice: async () => Float32Array.of(starts), end: async () => {} }
  })
  const say = () => it.voice('Hello.', new AbortController().signal)
  await expect(say()).rejects.toThrow('no space left')
  expect(await say()).toEqual(Float32Array.of(2))
  await it.rest()
  const broken = it.wake().catch(() => {})
  await it.rest()
  await broken
  expect(await say()).toEqual(Float32Array.of(4))
})
