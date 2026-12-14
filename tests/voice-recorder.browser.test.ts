// The recorder's lifecycle by itself, in a real browser with Chromium's fake microphone:
// the page mounts only useRecorder (web/src/recorder.ts), bundled here from the tree, so the
// test can read what the app keeps to itself: the busy signal that makes an automatic update
// wait. A recording is busy from the press, with the microphone still opening, until it has
// been let go, whichever way it ends: cancel, send, the composer leaving the page, or the
// microphone going away.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { build } from 'vite'
import { afterAll, beforeAll, expect, test } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((s) => fs.existsSync(s)) : undefined)

type Seen = { phase: string; busy: string[]; live: number; bytes: number; events: string[] }
type Rig = { mount: () => void; unmount: () => void; start: () => void; send: () => void; cancel: () => void; other: { start: () => void; cancel: () => void }; hold: () => void; open: () => void; unplug: () => void; read: () => Seen; finger: () => void; view: () => { phase: string; held: boolean; zone: string } }
declare global {
  interface Window { rig: Rig }
}

// The page: one component that holds a recorder, and what the page has opened.
const RIG = `
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Recorder, useRecorder } from ${JSON.stringify(path.join(root, 'web/src/recorder.ts'))}
import { busy } from ${JSON.stringify(path.join(root, 'web/src/busy.ts'))}

const events = [], streams = []
let bytes = 0, gate = null, open = () => {}
const handlers = {
  onNote: (audio) => events.push('note ' + (audio.size > 1024 ? 'with sound' : 'empty')),
  onLost: (audio, reason) => events.push('lost: ' + reason),
  onDiscard: () => events.push('discard'),
  onTap: () => events.push('tap'),
  onEmpty: () => events.push('empty'),
  onError: (message) => events.push('error: ' + message),
  bin: () => undefined,
}
const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
navigator.mediaDevices.getUserMedia = async (constraints) => {
  const wait = gate, stream = await get(constraints)
  streams.push(stream)
  await wait
  return stream
}
window.MediaRecorder = class extends MediaRecorder {
  constructor(stream, options) { super(stream, options); this.addEventListener('dataavailable', (e) => { bytes += e.data.size }) }
}
let recorder, mounted
function Mic() {
  recorder = useRecorder(handlers)[0]
  return null
}
// A second recorder, as another split chat has.
const other = new Recorder(() => handlers)
window.rig = {
  mount() { mounted = createRoot(document.getElementById('root')); flushSync(() => mounted.render(createElement(Mic))) },
  unmount() { flushSync(() => mounted.unmount()) },
  start() { bytes = 0; recorder.start() },
  send: () => recorder.send(),
  cancel: () => recorder.cancel(),
  other: { start: () => other.start(), cancel: () => other.cancel() },
  hold() { gate = new Promise((done) => { open = () => { gate = null; done() } }) },
  open: () => open(),
  unplug() { for (const stream of streams) for (const track of stream.getTracks()) { track.stop(); track.dispatchEvent(new Event('ended')) } },
  // A mic a finger holds (CDP touches), its moves and lift to the recorder.
  finger() {
    const mic = document.createElement('div')
    mic.id = 'mic'
    mic.style.cssText = 'position:fixed;left:300px;top:500px;width:44px;height:44px;touch-action:none;background:#888'
    mic.addEventListener('pointerdown', (e) => recorder.press(e))
    mic.addEventListener('pointermove', (e) => recorder.move(e))
    mic.addEventListener('pointerup', (e) => recorder.lift(e))
    document.body.append(mic)
  },
  view: () => { const v = recorder.read(); return { phase: v.phase, held: v.held, zone: v.zone } },
  read: () => ({ phase: recorder.read().phase, busy: [...busy], live: streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length, bytes, events: [...events] }),
}
`

let browser: Browser, page: Page

beforeAll(async () => {
  if (!executablePath) return
  const built = await build({
    configFile: false, root, logLevel: 'silent',
    plugins: [{ name: 'rig', resolveId: (id) => (id === 'rig' ? '\0rig.js' : null), load: (id) => (id === '\0rig.js' ? RIG : null) }],
    build: { write: false, minify: false, target: 'es2022', rollupOptions: { input: 'rig', output: { format: 'iife' } } },
  })
  const { output } = (Array.isArray(built) ? built[0]! : built) as { output: Array<{ type: string; code?: string }> }
  const code = output.find((o) => o.type === 'chunk')!.code!
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  page = await browser.newPage()
  page.setDefaultTimeout(8000)
  // Served from localhost, where the browser allows a microphone.
  await page.route('http://localhost/**', (route) => new URL(route.request().url()).pathname === '/rig.js'
    ? route.fulfill({ contentType: 'text/javascript', body: code })
    : route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div><script src="/rig.js"></script>' }))
  await page.goto('http://localhost/')
  await page.waitForFunction(() => 'rig' in window)
}, 120_000)

afterAll(async () => { await browser?.close() })

const read = () => page.evaluate(() => window.rig.read())
// Each wait is for the page's own state, for as long as a busy machine may need. The recorder
// hands its sound over about every 310 ms and is past 2 kB on the third time: 0.9 s in on a
// quiet machine, which the default wait of one second only just allowed.
const WAIT = { timeout: 15_000 }
const reaches = (phase: string) => expect.poll(async () => (await read()).phase, WAIT).toBe(phase)
// Recording, with enough of it to be a note.
const record = async () => {
  await page.evaluate(() => window.rig.start())
  await reaches('locked')
  await expect.poll(async () => (await read()).bytes, WAIT).toBeGreaterThan(2048)
  expect(await read()).toMatchObject({ busy: ['recording'], live: 1 })
}
const FREE = { phase: 'idle', busy: [], live: 0 }
// A take ended as asked: not busy at once; the microphone stays open a moment (WARM_MS) for a
// press that follows, then is let go.
const IDLE = { phase: 'idle', busy: [] }
const letGo = () => expect.poll(async () => (await read()).live, WAIT).toBe(0)

test.skipIf(!executablePath)('a recording is busy from the press until it is let go: cancel, send, leaving the page, the microphone going away', async () => {
  await page.evaluate(() => window.rig.mount())
  expect(await read()).toMatchObject(FREE)

  // Busy at once, with the microphone still opening; cancelled there, the late microphone is closed.
  expect(await page.evaluate(() => { window.rig.hold(); window.rig.start(); return window.rig.read() })).toMatchObject({ phase: 'starting', busy: ['recording'] })
  await expect.poll(async () => (await read()).live, WAIT).toBe(1)
  expect(await page.evaluate(() => { window.rig.cancel(); return window.rig.read() })).toMatchObject({ phase: 'idle', busy: [] })
  await page.evaluate(() => window.rig.open())
  await expect.poll(read, WAIT).toMatchObject(FREE)

  // Cancel.
  await record()
  expect(await page.evaluate(() => { window.rig.cancel(); return window.rig.read() })).toMatchObject({ ...IDLE, live: 1, events: ['discard'] })
  // A press while it is still open records from the press itself, on the same microphone.
  expect(await page.evaluate(() => { window.rig.start(); return window.rig.read() })).toMatchObject({ phase: 'locked', busy: ['recording'], live: 1 })
  expect(await page.evaluate(() => { window.rig.cancel(); return window.rig.read() })).toMatchObject({ ...IDLE, events: ['discard', 'discard'] })
  await letGo()

  // Send: the microphone is let go at once, and it stays busy until the last of the audio is in.
  await record()
  expect(await page.evaluate(() => { window.rig.send(); return window.rig.read() })).toMatchObject({ phase: 'stopping', busy: ['recording'] })
  await reaches('idle')
  expect(await read()).toMatchObject({ ...IDLE, events: ['discard', 'discard', 'note with sound'] })
  await letGo()

  // The composer leaves the page: while recording, and while the microphone is still opening.
  await record()
  expect(await page.evaluate(() => { window.rig.unmount(); return window.rig.read() })).toMatchObject(FREE)
  await page.evaluate(() => { window.rig.mount(); window.rig.hold(); window.rig.start() })
  expect(await read()).toMatchObject({ phase: 'starting', busy: ['recording'] })
  expect(await page.evaluate(() => { window.rig.unmount(); return window.rig.read() })).toMatchObject({ phase: 'idle', busy: [] })
  await page.evaluate(() => window.rig.open())
  await expect.poll(read, WAIT).toMatchObject(FREE)

  // The microphone goes away: not a send, and not busy once the partial note is handed back.
  await page.evaluate(() => window.rig.mount())
  await record()
  await page.evaluate(() => window.rig.unplug())
  await reaches('idle')
  expect(await read()).toMatchObject({ ...FREE, events: ['discard', 'discard', 'note with sound', 'discard', 'lost: The microphone stopped.'] })

  // Two chats recording at once: busy until both have ended.
  await record()
  await page.evaluate(() => window.rig.other.start())
  await expect.poll(async () => (await read()).live, WAIT).toBe(2)
  expect(await page.evaluate(() => { window.rig.cancel(); return window.rig.read() })).toMatchObject({ phase: 'idle', busy: ['recording'] })
  expect(await page.evaluate(() => { window.rig.other.cancel(); return window.rig.read() })).toMatchObject(IDLE)
  await letGo()
}, 60_000)

test.skipIf(!executablePath)('a held finger has the lock and the bin from the hold itself, before the microphone opens, and the slide counts from its first point (item 39)', async () => {
  await page.evaluate(() => { window.rig.mount(); window.rig.finger(); window.rig.hold() })
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  await touch('touchStart', 322, 522)
  // Under the hold time: a tap so far, nothing shown.
  expect(await page.evaluate(() => window.rig.view())).toMatchObject({ phase: 'starting', held: true })
  // Held: the microphone still opening, the hold is shown.
  await expect.poll(() => page.evaluate(() => window.rig.view()), WAIT).toMatchObject({ phase: 'starting', held: true, zone: 'hold' })
  // Up onto the lock while it opens, and let go there: it records hands-free once it has opened.
  for (const y of [510, 490, 470, 440]) await touch('touchMove', 322, y)
  // Moves reach the page with its next frame.
  await expect.poll(() => page.evaluate(() => window.rig.view()), WAIT).toMatchObject({ held: true, zone: 'lock' })
  await touch('touchEnd', 322, 440)
  await page.evaluate(() => window.rig.open())
  await reaches('locked')
  await page.evaluate(() => window.rig.cancel())
  await reaches('idle')
  await page.evaluate(() => { document.getElementById('mic')?.remove(); window.rig.unmount() })
})
