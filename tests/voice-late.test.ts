// In the iPhone and iPad app the app holds the voice socket and lets go of a speaker's audio that
// arrived more than a second late, telling the page once per speaker per burst. The page counts
// those in the same per-speaker playout counters as its own bound, apart from them, and never
// plays the notice as audio.
import { beforeAll, expect, test, vi } from 'vitest'

type AppChannel = { onmessage: (frame: unknown) => void }
const app: { channel: AppChannel | null } = { channel: null }

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: (frame: unknown) => void = () => {}
  },
  invoke: async (cmd: string, args?: { channel?: AppChannel }) => {
    if (cmd === 'voice_open') app.channel = args!.channel!
    return null
  },
}))

const gains: unknown[] = []
class FakeAudioContext {
  currentTime = 0
  createGain() {
    const gain = { gain: { value: 1 }, connect: () => undefined, disconnect: () => undefined }
    gains.push(gain)
    return gain
  }
  createMediaStreamDestination = () => ({ stream: {} })
  createBufferSource = () => {
    throw new Error('the notice was played as audio')
  }
  close = async () => undefined
}

let voice: typeof import('../web/src/voice.ts')

beforeAll(async () => {
  const store = new Map<string, string>()
  Object.assign(globalThis, {
    window: { __TAURI_INTERNALS__: {}, addEventListener: () => undefined },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    location: { protocol: 'https:', host: 'app.local' },
    // The page the call runs in: voice.ts resumes the call's audio when it is shown again or touched.
    document: { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined },
    // The app draws the press before it starts the sound (after-frame.ts).
    requestAnimationFrame: (draw: () => void) => setTimeout(draw, 0),
    AudioContext: FakeAudioContext,
    Audio: class {
      srcObject: unknown = null
      play = async () => undefined
      pause = () => undefined
    },
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'iPhone', mediaDevices: { getUserMedia: async () => Promise.reject(new Error('no microphone')) } } })
  voice = await import('../web/src/voice.ts')
})

test("the app's late audio notice is counted for that speaker, apart from the page's own bound, and never played", async () => {
  await voice.join('room', 'me')
  await vi.waitFor(() => expect(app.channel).not.toBeNull())
  app.channel!.onmessage({ __voice: 'open' })

  app.channel!.onmessage({ __voice: 'late', user_id: 'sam', dropped: 40, kept: 12 })
  app.channel!.onmessage({ __voice: 'late', user_id: 'sam', dropped: 7, kept: 50 })
  app.channel!.onmessage({ __voice: 'late', user_id: 'robin', dropped: 3, kept: 50 })

  expect(voice.playoutStats()).toEqual({
    sam: { dropped: 0, bursts: 0, largest: 0, appDropped: 47, appBursts: 2, eased: 0 },
    robin: { dropped: 0, bursts: 0, largest: 0, appDropped: 3, appBursts: 1, eased: 0 },
  })
  voice.leave()
})
