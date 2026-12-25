// A note is written out whole: no piece is skipped for being quiet, and speech the recogniser leaves out is asked
// again or said. The recogniser here is made up; "words" are syllables, each with its place in the note.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { writeOut, NOT_HEARD } from '../src/voice-note-text.ts'

const RATE = 16000
const quietNoise = (s: number, level: number) => Float32Array.from({ length: s * RATE }, (_, i) => level * Math.sin(i * 12.9898) * Math.cos(i * 4.1414))
/** A voice from..to: half-second syllables whose pitch slides from 110 to 150 Hz, a tenth of a second between them. */
function say(note: Float32Array, from: number, to: number, level: number) {
  let turn = 0
  for (let i = from * RATE; i < to * RATE; i++) {
    const t = (i / RATE) % 0.6
    turn += (2 * Math.PI * (110 + 80 * t)) / RATE
    if (t < 0.5) note[i] = level * (Math.sin(turn) + 0.5 * Math.sin(2 * turn))
  }
}
const rms = (s: Float32Array) => Math.sqrt(s.reduce((a, v) => a + v * v, 0) / Math.max(1, s.length))

test('a quiet first half is given to the recogniser, not taken for silence', async () => {
  const note = quietNoise(50, 0.00005)
  say(note, 0, 24, 0.0008)
  say(note, 25, 50, 0.2)
  const asked: number[] = []
  const text = await writeOut(note, async (s) => { asked.push(s.length / RATE); return { text: asked.length === 1 ? 'quiet' : 'loud' } })
  assert.equal(text, 'quiet loud')
  assert.equal(Math.round(asked.reduce((a, b) => a + b, 0)), 50)
})

test('speech without a pause in even noise is asked for too', async () => {
  assert.equal(await writeOut(quietNoise(10, 0.1), async () => ({ text: 'words in the wind' })), 'words in the wind')
})

test('a sentence left out in the middle is asked for alone, louder, and stands in its place', async () => {
  const note = quietNoise(20, 0.0002)
  say(note, 0, 6, 0.2)
  say(note, 8, 13, 0.004)
  say(note, 15, 20, 0.2)
  const asked: Float32Array[] = []
  const text = await writeOut(note, async (s) => {
    asked.push(s)
    if (asked.length > 1) return { text: 'The middle.' }
    return { text: 'First. Last.', words: [{ word: 'First.', start: 0, end: 6 }, { word: 'Last.', start: 15, end: 20 }] }
  })
  assert.equal(text, 'First. The middle. Last.')
  assert.equal(asked.length, 2)
  assert.ok(asked[1]!.length === 9 * RATE && rms(asked[1]!) > 0.03, `${asked[1]!.length / RATE} s at ${rms(asked[1]!)}`)
})

test('a recogniser that invents text on noise gets only the pieces with speech in them', async () => {
  const note = quietNoise(60, 0.0002)
  say(note, 0, 20, 0.1)
  const asked: number[] = []
  assert.equal(await writeOut(note, async (s) => (asked.push(s.length), { text: 'speech' }), true), 'speech')
  assert.equal(asked.length, 1)
  assert.equal(await writeOut(quietNoise(20, 0.1), async () => ({ text: 'Thank you for watching!' }), true), '')
})

test('a voice that stays empty is said, once; wind, a pause or a short knock is not', async () => {
  const lost = quietNoise(40, 0.0002)
  say(lost, 1, 39, 0.1)
  assert.equal(await writeOut(lost, async () => ({ text: '' })), NOT_HEARD)
  // Words in square brackets are how a program marks what is not the person's own.
  assert.ok(!NOT_HEARD.startsWith('['))
  const gusts = quietNoise(40, 0.1).map((v, i) => v * Math.abs(Math.sin(i / RATE)))
  assert.equal(await writeOut(gusts, async () => ({ text: '' })), '')
  // Noise that is not asked for a second time, louder: that is where words are invented.
  let times = 0
  await writeOut(gusts, async () => (times++, { text: '' }))
  assert.equal(times, 2)
  const knock = quietNoise(12, 0.0002)
  say(knock, 5, 5.5, 0.3)
  assert.equal(await writeOut(knock, async () => ({ text: '' })), '')
  const paused = quietNoise(12, 0.0002)
  say(paused, 0, 3, 0.1)
  say(paused, 9, 12, 0.1)
  let asked = 0
  assert.equal(await writeOut(paused, async () => (asked++, { text: 'One, two.', words: [{ word: 'One,', start: 0, end: 3 }, { word: 'two.', start: 9, end: 12 }] })), 'One, two.')
  assert.equal(asked, 1)
})

test('a failure of any part fails the note, so that the next recogniser gets all of it', async () => {
  const note = quietNoise(40, 0.0002)
  say(note, 0, 40, 0.1)
  let asked = 0
  assert.ok(await writeOut(note, async () => (asked++ ? new Error('busy') : { text: 'one' })) instanceof Error)
})

test('a whisper has no pitch and is asked for, however quiet; an even hiss as quiet is not', async () => {
  const noise = (s: number, level: number) => Float32Array.from({ length: s * RATE }, () => (Math.random() * 2 - 1) * level)
  const note = noise(20, 0.00005)
  const breath = noise(20, 0.0005)
  for (let i = 0; i < note.length; i++) if ((i / RATE) % 0.6 < 0.4) note[i] = breath[i]!
  let asked = 0
  const ask = async () => (asked++, { text: 'psst' })
  assert.equal(await writeOut(note, ask), 'psst')
  assert.equal(await writeOut(noise(20, 0.0005), ask), '')
  assert.equal(asked, 1)
})
