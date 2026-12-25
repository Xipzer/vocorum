// The hub restarts under a talk (an update): the room stays on his screen for those seconds and is opened again. A press
// on the speed in between, or one the line took with it, holds: the new hub is told as soon as it knows of a speed.
import { beforeAll, expect, test, vi } from 'vitest'

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useSyncExternalStore: (_: unknown, now: () => unknown) => now() }))

class Line {
  static OPEN = 1
  static all: Line[] = []
  readyState = 0
  sent: Array<{ op: string; rate?: number }> = []
  onopen: () => void = () => {}
  onclose: (e: { code: number; reason: string }) => void = () => {}
  onmessage: (e: { data: string }) => void = () => {}
  constructor() { Line.all.push(this) }
  send(data: string) { this.sent.push(JSON.parse(data)) }
  close() { this.readyState = 3 }
  open() { this.readyState = 1; this.onopen() }
  breaks() { this.readyState = 3; this.onclose({ code: 1012, reason: '' }) }
  says(rate: number) { this.onmessage({ data: JSON.stringify({ op: 'speed', rate, hold_rate: rate * 1.5, hold: false }) }) }
  get rates() { return this.sent.filter((m) => m.op === 'speed').map((m) => m.rate) }
}

let voice: typeof import('../web/src/voice.ts')
const shown = () => voice.useVoice().speed?.rate

beforeAll(async () => {
  const store = new Map<string, string>()
  Object.assign(globalThis, {
    window: { addEventListener: () => undefined, setTimeout, clearTimeout },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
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

async function inTheRoom() {
  await voice.join('room', 'me')
  const line = await vi.waitFor(() => { const at = Line.all.at(-1); if (!at || at.readyState) throw new Error('no line yet'); return at })
  line.open()
  line.says(1)
  expect(shown()).toBe(1)
  return line
}
function comesBack() {
  voice.hubIsBack()
  const line = Line.all.at(-1)!
  line.open()
  return line
}

test('pressed while the hub restarts: shown at once, told to the new hub, and its old word does not bring the old speed back', async () => {
  const first = await inTheRoom()
  voice.hubRestarts(5000)
  first.breaks()
  voice.setSpeed(1.25)
  voice.setSpeed(1.5)
  expect(shown()).toBe(1.5)
  const second = comesBack()
  expect(second).not.toBe(first)
  // Until an agent is there the hub takes no speed.
  expect(second.rates).toEqual([])
  second.says(1)
  expect(shown()).toBe(1.5)
  expect(second.rates).toEqual([1.5])
  second.says(1.5)
  voice.setSpeed(1.75)
  expect(second.rates).toEqual([1.5, 1.75])
  voice.leave()
})

test('pressed just before the line went, and unanswered: told again; one that had arrived is not', async () => {
  const first = await inTheRoom()
  voice.hubRestarts(5000)
  voice.setSpeed(1.25)
  first.breaks()
  const second = comesBack()
  second.says(1)
  expect([shown(), second.rates]).toEqual([1.25, [1.25]])
  second.says(1.25)
  voice.hubRestarts(5000)
  voice.setSpeed(1.5)
  second.breaks()
  const third = comesBack()
  third.says(1.5)
  expect([shown(), third.rates]).toEqual([1.5, []])
  voice.leave()
})

test('a press the call ended before anybody heard it is not carried into the next call', async () => {
  const first = await inTheRoom()
  voice.hubRestarts(5000)
  first.breaks()
  voice.setSpeed(2)
  voice.leave()
  const next = await inTheRoom()
  expect(next.rates).toEqual([])
  voice.leave()
})
