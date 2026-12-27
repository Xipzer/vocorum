// What the voice notes' browser tests stand on: a hub, and a page that can see each microphone stream, recorder and audio
// context it opened.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { startTestHub } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOICE_TEST_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
export const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')

function findChromium(): string | undefined {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  for (const dir of dirs) {
    const bin = path.join(cache, dir, 'chrome-linux64/chrome')
    if (fs.existsSync(bin)) return bin
  }
  return undefined
}

const executablePath = findChromium()
export const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

export let t: Awaited<ReturnType<typeof startTestHub>>
export let hub: Hub
export let demo: Awaited<ReturnType<typeof startDemoBot>>
export let browser: Browser
export let origin: string

export async function pair(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing(`chromium-${Math.random()}`))
  await page.getByText('Pair this device').click()
  await page.locator('.channel').first().waitFor()
  return cdp
}

export const voiceBrowser = () => chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })

/** One hub, its demo bot and a browser with a made-up microphone, for a whole test file. */
export function voiceHub() {
  beforeAll(async () => {
    if (!ready) return
    fs.mkdirSync(shots, { recursive: true })
    t = await startTestHub()
    await t.hub.stop()
    hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
    await hub.start()
    demo = await startDemoBot(hub)
    browser = await voiceBrowser()
    origin = `http://localhost:${hub.port}`
  }, 90_000)

  afterAll(async () => {
    if (!ready) return
    await browser?.close()
    await demo?.stop()
    await hub?.stop()
    fs.rmSync(t.paths.root, { recursive: true, force: true })
  })
}

export type MediaSeen = { asked: number; tracks: MediaStreamTrackState[]; recorders: RecordingState[]; contexts: AudioContextState[] }
declare global {
  interface Window {
    mediaWatch: { hold: () => void; open: () => void; unplug: () => void; read: () => MediaSeen; heard: () => number }
  }
}

// Every microphone stream, MediaRecorder and AudioContext the page opens, so a test can see
// each one let go. `hold` keeps the next microphone from opening until `open`; `unplug` ends
// the tracks the way a pulled headset does.
export function watchMedia(localTrack = false) {
  if (!navigator.mediaDevices) return
  const streams: MediaStream[] = [], recorders: MediaRecorder[] = [], contexts: AudioContext[] = []
  let asked = 0, gate: Promise<void> | null = null, open = () => {}
  const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  // The rapid Escape/reopen case tests the input sequence. Give each open a
  // new track without reopening Chromium's shared fake device three times.
  // Keep the test source separate from the recorder's measured contexts.
  const SourceContext = window.AudioContext
  let source: MediaStreamAudioDestinationNode | undefined
  const local = async () => {
    if (!source) {
      const context = new SourceContext()
      source = context.createMediaStreamDestination()
      const tone = context.createOscillator()
      tone.connect(source)
      tone.start()
      await context.resume()
    }
    return source.stream.clone()
  }
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    asked++
    const wait = gate, stream = await (localTrack ? local() : get(constraints))
    streams.push(stream)
    await wait
    return stream
  }
  window.AudioContext = class extends AudioContext { constructor(options?: AudioContextOptions) { super(options); contexts.push(this) } }
  let heard = 0
  window.MediaRecorder = class extends MediaRecorder { constructor(stream: MediaStream, options?: MediaRecorderOptions) { super(stream, options); recorders.push(this); this.addEventListener('dataavailable', (e) => { heard += e.data.size }) } }
  window.mediaWatch = {
    hold: () => { gate = new Promise((done) => { open = () => { gate = null; done() } }) },
    open: () => open(),
    unplug: () => { for (const stream of streams) for (const track of stream.getTracks()) { track.stop(); track.dispatchEvent(new Event('ended')) } },
    // Bytes of audio the recorders have handed over so far.
    heard: () => heard,
    read: () => ({ asked, tracks: streams.flatMap((s) => s.getTracks().map((t) => t.readyState)), recorders: recorders.map((r) => r.state), contexts: contexts.map((c) => c.state) }),
  }
}

export const media = (page: Page) => page.evaluate(() => window.mediaWatch.read())
// Nothing of a recording is left open: no live track, no running recorder, no open audio context.
export const released = (page: Page) => expect.poll(async () => {
  const m = await media(page)
  return [...m.tracks.filter((s) => s !== 'ended'), ...m.recorders.filter((s) => s !== 'inactive'), ...m.contexts.filter((s) => s !== 'closed')]
}, SLOW).toEqual([])

// The hub's voice notes: a note still on its way shows sending in the chat, and is not counted.
export const voiceNotes = (page: Page) => page.locator('.message:not(.sending) .voice-message')
// Waits are on the page's own state and clock, so they hold however busy the machine is.
export const SLOW = { timeout: 30_000 }
// Until the n-th voice note (0-based) is in the chat.
export const noteArrives = (page: Page, n: number) => voiceNotes(page).nth(n).waitFor(SLOW)
// Until an audio element in the row is playing.
export const playing = (row: import('playwright-core').Locator) => row.locator('audio').evaluate((a: HTMLAudioElement) => new Promise<void>((done) => { const ok = () => a.currentTime > 0 && done(); a.addEventListener('timeupdate', ok); ok() }))
// Time on the page's own timers.
export const pageWait = (page: Page, ms: number) => page.evaluate((ms) => new Promise<void>((done) => setTimeout(done, ms)), ms)
export const frames = (page: Page, n: number) => page.evaluate((n) => new Promise<void>((done) => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step() }), n)
// The controls appear at pointer down, even if the microphone is still opening. Wait for
// actual capture separately so a slow device cannot use up the clock's observation window.
export async function timerAt(page: Page, seconds: number) {
  await page.locator('.recording-label[aria-busy="false"]').waitFor(SLOW)
  await page.waitForFunction((s) => {
    const label = document.querySelector('.recording-label .num')?.textContent
    if (!label) return false
    const [minutes, seconds] = label.split(':').map(Number)
    return minutes! * 60 + seconds! >= s
  }, seconds, { polling: 'raf', ...SLOW })
}

// The recording timer against the page's clock. Armed before the input that starts it: stamps
// the input and the first frame of capture, then reads the timer on every animation frame until
// checked. The timer is never ahead of the time since the input, never goes back, and, wherever
// frames have been flowing for the last 1.2 s (no gap over 250 ms), is at most a second behind
// the time since capture began. The opening frames must stay at zero.
// Pointer down precedes touchstart. The latter can target an already detached
// mic when the first frame replaces it with the recording controls.
export async function watchTimer(page: Page, input: 'pointerdown') {
  await page.evaluate((input) => {
    type Watch = { inputAt: number; liveAt: number; samples: Array<[number, string, number]>; stop: boolean }
    const w = { inputAt: 0, liveAt: 0, samples: [], stop: false } as Watch
    ;(window as unknown as { timerWatch: Watch }).timerWatch = w
    addEventListener(input, () => { w.inputAt ||= performance.now() }, { capture: true, once: true })
    let last = 0, flowing = 0
    const tick = () => {
      const now = performance.now()
      flowing = last && now - last <= 250 ? flowing + (now - last) : 0
      last = now
      const bar = document.querySelector('.recording-label')
      const label = bar?.querySelector('.num')?.textContent
      if (label) {
        if (bar!.getAttribute('aria-busy') === 'false') w.liveAt ||= now
        w.samples.push([now, label, flowing])
      }
      if (!w.stop) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, input)
  return async () => {
    const w = await page.evaluate(() => { const w = (window as unknown as { timerWatch: { inputAt: number; liveAt: number; samples: Array<[number, string, number]>; stop: boolean } }).timerWatch; w.stop = true; return w })
    expect(w.inputAt).toBeGreaterThan(0)
    expect(w.liveAt).toBeGreaterThanOrEqual(w.inputAt)
    expect(w.samples.length).toBeGreaterThan(0)
    let before = 0
    for (const [t, label, flowing] of w.samples) {
      expect(label).toMatch(/^0:\d\d$/)
      const shown = Number(label.slice(2))
      expect(shown).toBeLessThanOrEqual(Math.floor((t - w.inputAt) / 1000))
      expect(shown).toBeGreaterThanOrEqual(before)
      if (t < w.liveAt) expect(shown).toBe(0)
      else if (flowing >= 1200) expect(shown).toBeGreaterThanOrEqual(Math.floor((t - w.liveAt) / 1000) - 1)
      before = shown
    }
    return before
  }
}
