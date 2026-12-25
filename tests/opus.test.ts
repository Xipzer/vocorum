import { expect, test } from 'vitest'
import OpusScript from 'opusscript'
import { newOpus, type Opus } from '../src/opus.ts'

test('people come and go in several calls: nobody hears another one, and the encoder does not break', () => {
  let seed = 1
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const pcm = Buffer.alloc(1920)
  type Call = { in: Opus; out: Opus; pitch: number; at: number }
  const calls: Call[] = []
  const loudness = (c: Call) => {
    for (let i = 0; i < 960; i++) pcm.writeInt16LE(Math.round(9000 * Math.sin(c.at++ * c.pitch)), i * 2)
    const heard = c.out.decode(c.in.encode(pcm, 960))
    let sum = 0
    for (let i = 0; i < 320; i++) sum += heard.readInt16LE(i * 2) ** 2
    return Math.sqrt(sum / 320)
  }
  for (let step = 0; step < 4000; step++) {
    const r = random()
    if (r < 0.02 && calls.length < 8) calls.push({ in: newOpus(OpusScript, 48_000, 2048), out: newOpus(OpusScript, 16_000), pitch: 0.02 + 0.05 * random(), at: 0 })
    else if (r < 0.035 && calls.length) for (const c of calls.splice(Math.floor(random() * calls.length), 1)) for (const o of [c.in, c.out]) o.delete()
    else if (calls.length) {
      const c = calls[Math.floor(random() * calls.length)]!
      const heard = loudness(c)
      if (c.at > 5 * 960) expect(Math.abs(heard - 6364)).toBeLessThan(900)
    }
  }
})

test('one that is given back twice, as when he moves to another device, is given back once', () => {
  let times = 0
  const opus = newOpus(class extends OpusScript { override delete() { times++; super.delete() } }, 48_000, 2048)
  opus.delete()
  opus.delete()
  expect(times).toBe(1)
})
