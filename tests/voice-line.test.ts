// The page's side of a call whose line breaks (web/src/voice-line.ts, voice.ts): it is opened again by itself, what he said
// meanwhile is kept and sent after, and what the hub had already is not sent twice.
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { Kept, watch } from '../web/src/voice-line.ts'

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useSyncExternalStore: (_: unknown, now: () => unknown) => now() }))

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }))
afterEach(() => void vi.useRealTimers())

const frame = (n: number) => Uint8Array.of(0, n)
const speaks = (kept: Kept, from: number, to: number, sent: number[]) => {
  for (let n = from; n <= to; n++) {
    vi.advanceTimersByTime(20)
    if (kept.add(frame(n))) sent.push(n)
  }
}
const numbers = (frames: Uint8Array[]) => frames.map((f) => (f.length === 2 ? f[1]! : 0))

test('what the hub had is not sent again, what it had not is, five times as fast, and what he says meanwhile behind it', () => {
  const kept = new Kept(), first: number[] = [], second: Uint8Array[] = []
  speaks(kept, 1, 50, first)
  expect(first).toHaveLength(50)
  kept.has(30)
  kept.broke()
  speaks(kept, 51, 150, first)
  expect(first).toHaveLength(50)
  let done = 0
  // It had 40 of the 50 that went.
  kept.flow(40, (f) => second.push(f), () => done++)
  vi.advanceTimersByTime(200)
  expect(second.length).toBeGreaterThanOrEqual(45)
  expect(second.length).toBeLessThanOrEqual(60)
  speaks(kept, 151, 160, [])
  vi.advanceTimersByTime(1000)
  expect(done).toBe(1)
  // And between them his pause.
  expect(numbers(second).filter(Boolean)).toEqual(Array.from({ length: 120 }, (_, i) => i + 41))
  // On the open line again, and once more broken in the middle of nothing.
  const live: number[] = []
  speaks(kept, 161, 165, live)
  expect(live).toEqual([161, 162, 163, 164, 165])
  kept.broke()
  const third: Uint8Array[] = []
  kept.flow(second.length + live.length, (f) => third.push(f), () => {})
  expect(numbers(third)).toEqual([])
})

test('it breaks again while that goes out: the third line gets the rest, once', () => {
  const kept = new Kept(), out: Uint8Array[] = []
  kept.broke()
  speaks(kept, 1, 100, [])
  kept.flow(0, (f) => out.push(f), () => {})
  vi.advanceTimersByTime(100)
  const went = out.length
  expect(went).toBeLessThan(40)
  kept.broke()
  kept.flow(went - 3, (f) => out.push(f), () => {})
  vi.advanceTimersByTime(1000)
  expect(numbers(out.slice(went))).toEqual(Array.from({ length: 103 - went }, (_, i) => went - 2 + i))
})

test('a hub that was started anew had what went to the old one: only what was kept goes out', () => {
  const kept = new Kept(), out: Uint8Array[] = []
  speaks(kept, 1, 20, [])
  kept.broke()
  speaks(kept, 21, 30, [])
  kept.flow(null, (f) => out.push(f), () => {})
  vi.advanceTimersByTime(200)
  expect(numbers(out)).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29, 30])
})

test('his pause meanwhile is a pause in it, a minute of speech is the most, and that is its beginning', () => {
  const kept = new Kept(), out: Uint8Array[] = []
  kept.broke()
  speaks(kept, 1, 2, [])
  vi.advanceTimersByTime(30_000)
  speaks(kept, 3, 3, [])
  kept.flow(0, (f) => out.push(f), () => {})
  vi.advanceTimersByTime(1000)
  expect(numbers(out)).toEqual([1, 2, ...Array(50).fill(0), 3])
  const long = new Kept(), all: Uint8Array[] = []
  long.broke()
  for (let i = 0; i < 4000; i++) long.add(frame(i % 200))
  expect(long.full).toBe(true)
  long.flow(0, (f) => all.push(f), () => {})
  vi.advanceTimersByTime(20_000)
  expect(all).toHaveLength(3000)
  expect(all[0]![1]).toBe(0)
})

test('a line on which nothing comes is asked, seldom in silence, and is dead where no answer comes; one to an older hub is left alone', () => {
  let asked = 0, dead = 0, speaks = true
  const line = watch(() => asked++, () => (dead++, line.end()), () => speaks)
  vi.advanceTimersByTime(2000)
  expect(asked).toBe(1)
  line.came(true)
  speaks = false
  vi.advanceTimersByTime(14_000)
  expect(asked).toBe(1)
  vi.advanceTimersByTime(1000)
  expect(asked).toBe(2)
  line.came(true)
  speaks = true
  vi.advanceTimersByTime(4500)
  expect([asked, dead]).toEqual([3, 0])
  vi.advanceTimersByTime(1000)
  expect(dead).toBe(1)
  const old = watch(() => asked++, () => dead++, () => true)
  vi.advanceTimersByTime(60_000)
  expect(dead).toBe(1)
  old.end()
  // Another network: it is known sooner.
  const moved = watch(() => asked++, () => (dead++, moved.end()), () => false)
  moved.came(true)
  moved.doubt()
  vi.advanceTimersByTime(1000)
  expect(dead).toBe(1)
  vi.advanceTimersByTime(1000)
  expect(dead).toBe(2)
})

class Line {
  static OPEN = 1
  static all: Line[] = []
  readyState = 0
  sent: Array<{ op: string }> = []
  onopen: () => void = () => {}
  onclose: ((e: { code: number; reason: string }) => void) | null = () => {}
  onmessage: (e: { data: string }) => void = () => {}
  url: string
  constructor(url: string) { this.url = url; Line.all.push(this) }
  get query() { return new URL(this.url).searchParams }
  send(data: string) { this.sent.push(JSON.parse(data)) }
  close() { this.readyState = 3 }
  open(got: number | null = 0, back = this.query.has('back')) { this.readyState = 1; this.onopen(); this.says({ op: 'here', got, ...(back && { back }) }) }
  breaks(code = 1006) { this.readyState = 3; this.onclose?.({ code, reason: '' }) }
  says(message: object) { this.onmessage({ data: JSON.stringify(message) }) }
}

let voice: typeof import('../web/src/voice.ts')
let online: () => void = () => {}
beforeAll(async () => {
  const store = new Map<string, string>()
  Object.assign(globalThis, {
    window: { addEventListener: (what: string, does: () => void) => { if (what === 'online') online = does }, setTimeout: (f: () => void, ms: number) => setTimeout(f, ms), clearTimeout: (id: never) => clearTimeout(id) },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
    location: { protocol: 'https:', host: 'hub.local' },
    document: { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined },
    WebSocket: Line,
    AudioContext: class {
      currentTime = 0
      createGain = () => ({ gain: { value: 1 }, connect: () => undefined, disconnect: () => undefined })
      createMediaStreamDestination = () => ({ stream: {} })
      createAnalyser = () => ({ connect: () => undefined })
      close = async () => undefined
    },
    Audio: class {
      play = async () => undefined
      pause = () => undefined
    },
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Chrome', mediaDevices: { getUserMedia: async () => Promise.reject(new Error('no microphone')) } } })
  voice = await import('../web/src/voice.ts')
})

async function talks() {
  const before = Line.all.length
  void voice.join('thread', 'me', { title: 'Plans', live: true } as never)
  for (let i = 0; i < 50 && Line.all.length === before; i++) await vi.advanceTimersByTimeAsync(10)
  const line = Line.all.at(-1)!
  line.open()
  expect(voice.useVoice().status).toBe('connected')
  return line
}

test('it breaks: the talk stays, says that it connects again, and does so by itself until it is there, telling the hub which one it was', async () => {
  const first = await talks(), { since } = voice.useVoice()
  first.breaks()
  // It is mostly back at once, and then nothing was shown.
  expect(voice.useVoice()).toMatchObject({ status: 'connected', channelId: 'thread', since, talkEnded: null })
  await vi.advanceTimersByTimeAsync(10)
  const second = Line.all.at(-1)!
  expect(second).not.toBe(first)
  expect(second.query.get('back')).toBe(first.query.get('line'))
  // No network yet: each next one still comes back to the one he had.
  second.breaks()
  await vi.advanceTimersByTimeAsync(1100)
  const third = Line.all.at(-1)!
  expect(third).not.toBe(second)
  expect(third.query.get('back')).toBe(first.query.get('line'))
  await vi.advanceTimersByTimeAsync(1000)
  expect(voice.useVoice()).toMatchObject({ status: 'connecting', channelId: 'thread', since, talkEnded: null })
  // One that swallows everything is given up, and a network that comes back is used at once.
  await vi.advanceTimersByTimeAsync(5100)
  expect(third.readyState).toBe(3)
  online()
  const fourth = Line.all.at(-1)!
  expect(fourth).not.toBe(third)
  fourth.open(12)
  expect(voice.useVoice()).toMatchObject({ status: 'connected', since })
  await vi.advanceTimersByTimeAsync(6000)
  fourth.breaks()
  await vi.advanceTimersByTimeAsync(10)
  expect(Line.all.at(-1)!.query.get('back')).toBe(fourth.query.get('line'))
  voice.leave()
  const lines = Line.all.length
  await vi.advanceTimersByTimeAsync(20_000)
  expect(Line.all).toHaveLength(lines)
})

test('not there for five minutes: the talk ends and says so, and what he had said is in his box', async () => {
  const first = await talks()
  first.says({ op: 'open', text: 'Paint the gate' })
  first.breaks()
  for (let s = 0; s < 320 && voice.useVoice().channelId; s++) {
    await vi.advanceTimersByTimeAsync(1000)
    if (Line.all.at(-1)!.readyState === 0) Line.all.at(-1)!.breaks()
  }
  expect(voice.useVoice()).toMatchObject({ channelId: null, talkEnded: 'The connection to the hub was lost, so the talk ended.' })
  expect(await voice.heldWords()).toEqual({ channelId: 'thread', text: 'Paint the gate' })
})

test('the hub, the app or he ends it: it is over', async () => {
  for (const code of [1000, 1008, 4000, 4003]) {
    const line = await talks()
    const lines = Line.all.length
    line.breaks(code)
    await vi.advanceTimersByTimeAsync(5000)
    expect([code, voice.useVoice().channelId, Line.all.length]).toEqual([code, null, lines])
  }
})

test('Hold pressed while the line is away stands, and so does letting go of it: the hub is told once it is back', async () => {
  const first = await talks(), kept = (line: Line) => line.sent.filter(({ op }) => op === 'keep')
  first.says({ op: 'open', text: 'Paint the' })
  first.breaks()
  voice.setHold(true)
  expect(voice.useVoice()).toMatchObject({ mute: true, open: { text: 'Paint the', held: true } })
  await vi.advanceTimersByTimeAsync(10)
  const second = Line.all.at(-1)!
  second.open(0)
  expect(kept(second)).toEqual([{ op: 'keep', on: true }])
  second.breaks()
  voice.setHold(false)
  await vi.advanceTimersByTimeAsync(1100)
  const third = Line.all.at(-1)!
  third.open(0)
  expect(kept(third)).toEqual([{ op: 'keep', on: false }])
  voice.leave()
})
