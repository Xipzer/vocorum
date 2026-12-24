// Clock corrections must leave short waits and gestures alone. Run the real modules on a local
// page and step Date.now while performance.now and the input event timestamps keep advancing.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const useWebKit = process.env['FOLD_ENGINE'] === 'webkit'
const wk = path.join(cache, 'webkit-2248/pw_run.sh')
const executablePath = useWebKit ? (fs.existsSync(wk) ? wk : undefined) : process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)))
const check = test.runIf(!!executablePath)
const url = 'http://127.0.0.1:9879/'
let browser: Browser, script: string, p: Page

beforeAll(async () => {
  if (!executablePath) return
  const assets = await build({ bundle: true, write: false, outdir: 'fixture', jsx: 'automatic', minify: true,
    plugins: [{ name: 'local-only', setup(b) {
      // Mount the actual timers without opening a call.
      b.onLoad({ filter: /\/Voice\.tsx$/ }, ({ path: file }) => ({
        contents: fs.readFileSync(file, 'utf8') + `\nexport { Elapsed, Strip, Pill }`,
        loader: 'tsx',
      }))
      b.onLoad({ filter: /\/Composer\.tsx$/ }, ({ path: file }) => ({ contents: fs.readFileSync(file, 'utf8') + `\nexport { RetryIn }`, loader: 'tsx' }))
      b.onLoad({ filter: /\/extensions\.tsx$/ }, () => ({ contents: 'export const extensions = []' }))
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
      b.onResolve({ filter: /.*/ }, args => args.kind === 'url-token' ? { path: args.path, external: true } : undefined)
    } }],
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { useState } from 'react'
      import { installPinch, plainListen } from './pinch.ts'
      import { HoldTip } from './SendChoices.tsx'
      import { followFork, forkToOpen } from './queue.ts'
      import { store } from './store.ts'
      import { useWork } from './working.ts'
      import { released, feltSince } from './perf.ts'
      import { createDraftFiles } from './draft.ts'
      import { RetryIn } from './Composer.tsx'
      import { Elapsed, Strip, Pill } from './Voice.tsx'
      import { join, leave, useVoice } from './voice.ts'
      const w = window
      function Call() {
        w.voice = useVoice()
        return <><Strip state={{guild:{name:'Test'}}} on /><Pill id="room" /></>
      }
      w.call = async () => {
        // No service, microphone or audio output. Open and close the socket by hand.
        Object.defineProperty(navigator, 'mediaDevices', { value: undefined })
        w.AudioContext = class {
          createGain() { return { gain: {}, connect() {} } }
          createMediaStreamDestination() { return { stream: {} } }
          async close() {}
        }
        w.Audio = class { async play() {} pause() {} }
        w.WebSocket = class {
          constructor() { w.socket = this }
          close() {}
          send() {}
        }
        w.join = () => join('room', 'me')
        w.leave = leave
        createRoot(document.body.appendChild(document.createElement('section'))).render(<Call />)
        await w.join()
      }
      w.timers = () => {
        const now = performance.now()
        createRoot(document.body.appendChild(document.createElement('section'))).render(
          <Elapsed start={now - 60000} />
        )
      }
      w.t = { installPinch, plainListen, followFork, forkToOpen, store, released, feltSince }
      // A file whose try did not reach the hub, waiting for the next one.
      w.waits = async () => {
        const files = createDraftFiles({ upload: () => Promise.reject(new Error('unreached')), unreached: () => true, fetchBack: async () => null, keep: { load: async () => undefined, save: async () => undefined } })
        files.add('box', [new File(['x'], 'a.txt', { type: 'text/plain' })])
        files.begin('box')
        while (!files.list('box')[0]?.retryAt) await new Promise(done => setTimeout(done, 10))
        createRoot(document.body.appendChild(document.createElement('section'))).render(<RetryIn at={files.list('box')[0].retryAt} />)
      }
      function Host() {
        const [hint, setHint] = useState(null)
        w.setHint = setHint
        const work = useWork('c1')
        w.work = work
        return <><div className="hint-host">{hint !== null && <HoldTip held={!hint} />}</div><div className="typers">{[...work.names, ...work.typing].join(',')}</div></>
      }
      createRoot(document.querySelector('#root')).render(<Host />)
    ` } })
  script = assets.outputFiles.find(f => f.path.endsWith('.js'))!.text
  browser = (useWebKit ? await webkit.launch({ executablePath }) : await chromium.launch({ executablePath })) as Browser
}, 120_000)
afterAll(async () => { await browser?.close() })

async function open() {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 } })
  p = await context.newPage()
  // The wall clock, stepped by `step(ms)`; performance.now() and event times go on as they were.
  await p.addInitScript(() => {
    const real = Date.now.bind(Date), w = window as unknown as { wall: number; step: (ms: number) => void }
    w.wall = 0
    w.step = (ms) => { w.wall += ms }
    Date.now = () => real() + w.wall
  })
  await p.route(url, (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta name="viewport" content="width=device-width">
    <div id="root"></div><script>${script.replace(/<\/script/g, '<\\/script')}</script>` }))
  await p.goto(url)
  await p.waitForFunction(() => 'setHint' in window)
}
afterEach(async () => { await p?.context().close() })
const wait = (ms: number) => p.evaluate((ms) => new Promise<void>((done) => setTimeout(done, ms)), ms)

// A picture that zooms: 400 x 400 px drawn in 200 x 200, so a double tap zooms it twice.
const PICTURE = `(() => {
  const layer = document.createElement('div'), img = document.createElement('img')
  layer.style.cssText = 'position:fixed;inset:0'
  img.style.cssText = 'width:200px;height:200px'
  img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"/>')
  layer.append(img); document.body.append(layer)
  return new Promise((done) => img.decode().then(() => done(window.pz = window.t.installPinch(layer, () => img, () => false, window.t.plainListen, { doubleTap: true, mouse: true }))))
})()`
// WebKit does not expose a constructible Touch. Use real event timestamps and supply the contact lists.
const tap = (x: number, y: number) => p.evaluate(({ x, y }) => {
  const layer = document.querySelector('img')!.parentElement!
  const send = (start: boolean, clientY: number) => {
    const point = { identifier: 1, target: layer, clientX: x, clientY }
    layer.dispatchEvent(Object.assign(new Event(start ? 'touchstart' : 'touchend', { bubbles: true, cancelable: true }),
      { touches: start ? [point] : [], changedTouches: [point] }))
  }
  send(true, y)
  send(false, y)
}, { x, y })
const scale = () => p.evaluate(() => (window as unknown as { pz: { scale(): number } }).pz.scale())

check('pinch.ts: a double tap across a step of the wall clock still zooms', async () => {
  await open()
  await p.evaluate(PICTURE)
  await tap(100, 100)
  await p.evaluate(() => (window as unknown as { step(ms: number): void }).step(2000))
  await tap(100, 100)
  expect(await scale()).toBeGreaterThan(1.5)
})

check('pinch.ts: the browser\'s dblclick after a touch is still the touch\'s, the wall clock stepped between', async () => {
  await open()
  await p.evaluate(PICTURE)
  await tap(100, 100)
  await p.evaluate(() => {
    (window as unknown as { step(ms: number): void }).step(2000)
    document.querySelector('img')!.parentElement!.dispatchEvent(new MouseEvent('dblclick', { clientX: 100, clientY: 100, bubbles: true, cancelable: true }))
  })
  expect(await scale()).toBe(1)
})

check('pinch.ts: a click straight after a mouse drag is the drag\'s, the wall clock stepped between', async () => {
  await open()
  await p.evaluate(PICTURE)
  expect(await p.evaluate(() => {
    const w = window as unknown as { pz: { zoomBy(f: number): void; justDragged(): boolean }; step(ms: number): void }
    const layer = document.querySelector('img')!.parentElement!
    w.pz.zoomBy(2)
    const at = (type: string, x: number) => layer.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: 100, bubbles: true, cancelable: true }))
    at('pointerdown', 100); at('pointermove', 140); at('pointerup', 140)
    w.step(2000)
    return w.pz.justDragged()
  })).toBe(true)
})

check('call time advances normally after a wall clock jump', async () => {
  await open()
  await p.evaluate(() => (window as unknown as { timers(): void }).timers())
  const call = p.getByRole('timer', { name: 'Call time' })
  await call.waitFor()
  await p.evaluate(() => (window as unknown as { step(ms: number): void }).step(120_000))
  await wait(1250)
  expect.soft(await call.textContent()).toMatch(/^1:0[1-9]$/)
})

check('a file that waits for the hub counts down its wait, the wall clock stepped in the middle of it', async () => {
  await open()
  await p.evaluate(() => (window as unknown as { waits(): Promise<void> }).waits())
  const said = p.locator('.upload-retry-in')
  await said.getByText('Trying again in 3s').waitFor()
  await p.evaluate(() => (window as unknown as { step(ms: number): void }).step(-60_000))
  await wait(1250)
  expect(await said.textContent()).toMatch(/^Trying again in [12]s$/)
})

check('voice history keeps an epoch boundary while both timers survive clock corrections and a rejoin', async () => {
  await open()
  const epoch = 1_800_000_000_000
  await p.evaluate('call()')
  const read = () => p.evaluate(() => {
    const { voice } = window as unknown as { voice: import('../web/src/voice.ts').VoiceUi }
    const timers = Array.from(document.querySelectorAll('[role=timer]'), el => el.textContent)
    return { status: voice.status, since: voice.since, elapsed: voice.elapsedSince, timers }
  })
  const empty = { since: null, timers: [] }
  await expect.poll(read).toMatchObject({ status: 'connecting', since: null, timers: [] })
  await p.evaluate((at) => {
    Date.now = () => at
    Object.defineProperty(performance, 'now', { configurable: true, value: () => 0 })
  }, epoch)
  await p.evaluate('window.first = socket; first.onopen()')
  await expect.poll(async () => (await read()).status).toBe('connected')
  const boundary = (await read()).since
  if (boundary === null) throw new Error('Connected without a history boundary')
  expect([epoch - 1, epoch].filter(at => at >= boundary)).toEqual([epoch])
  const first = { status: 'connected', since: epoch, elapsed: 0 }
  await expect.poll(read).toEqual({ ...first, timers: ['0:00', '0:00'] })
  for (const [wall, elapsed, time] of [[epoch + 3600000, 63000, '1:03'], [epoch - 3600000, 65000, '1:05']] as const) {
    await p.evaluate(({ wall, elapsed }) => {
      Date.now = () => wall
      Object.defineProperty(performance, 'now', { value: () => elapsed })
    }, { wall, elapsed })
    await expect.poll(read).toEqual({ ...first, timers: [time, time] })
  }
  await p.evaluate('first.onclose({ code: 1006 })')
  await expect.poll(read).toMatchObject({ status: 'idle', ...empty })
  await p.evaluate('join()')
  await expect.poll(read).toMatchObject({ status: 'connecting', ...empty })
  await p.evaluate((at) => { Date.now = () => at }, epoch + 70000)
  await p.evaluate('socket.onopen()')
  await p.evaluate((at) => { Date.now = () => at }, epoch + 71000)
  await p.evaluate('first.onopen()')
  await expect.poll(read).toEqual({ status: 'connected', since: epoch + 70000, elapsed: 65000, timers: ['0:00', '0:00'] })
  await p.evaluate('leave()')
  await expect.poll(read).toMatchObject({ status: 'idle', ...empty })
})

// A person to whom no tip was shown yet.
const untold = () => p.evaluate(() => { (window as unknown as { t: { store: { set(d: unknown): void } } }).t.store.set({ state: { me: { id: 'me' }, bot: { id: 'bot' }, users: [], channels: [], threads: [], tips: {} } }) })

check('SendChoices.tsx: "Hold Send" keeps its time when the wall clock steps', async () => {
  await open()
  await untold()
  const shown = () => p.locator('.hint-host .tip-line').count()
  await p.evaluate(() => (window as unknown as { setHint(on: boolean): void }).setHint(true))
  await expect.poll(shown).toBe(1)
  await p.evaluate(() => (window as unknown as { step(ms: number): void }).step(5000))
  await wait(100)
  expect(await shown()).toBe(1)
})

check('SendChoices.tsx: "Hold Send" does not come up under a finger, and fades as it goes', async () => {
  await open()
  await untold()
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  const shown = () => p.locator('.hint-host .tip-line').count()
  const finger = (type: string) => p.evaluate((type) => void window.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', isPrimary: true })), type)
  await p.evaluate(() => (window as unknown as { setHint(on: boolean): void }).setHint(true))
  await wait(100)
  await finger('pointerdown')
  await wait(900)
  expect(await shown(), 'while the finger is down').toBe(0)
  await finger('pointerup')
  await wait(100)
  expect(await shown(), 'as it lifts').toBe(0)
  await expect.poll(shown).toBe(1)
  await p.evaluate(() => (window as unknown as { setHint(on: boolean): void }).setHint(false))
  await expect.poll(shown).toBe(0)
})

check('queue.ts: a fork is still followed when the wall clock steps past its minute', async () => {
  await open()
  expect(await p.evaluate(() => {
    const w = window as unknown as { t: { followFork(c: string, m: string): void; forkToOpen(c: string, m: string, h: string): boolean }; step(ms: number): void }
    w.t.followFork('c1', 'm1')
    w.step(61_000)
    return w.t.forkToOpen('c1', 'm1', 'c1')
  })).toBe(true)
})

check('store.ts and working.ts: someone typing stays typing when the wall clock steps past their ten seconds', async () => {
  await open()
  await p.evaluate(() => (window as unknown as { t: { store: { applyEvent(t: string, d: object): void } } }).t.store.applyEvent('TYPING_START', { channel_id: 'c1', user_id: 'u1', expires_in_ms: 10_000 }))
  await expect.poll(() => p.locator('.typers').textContent()).not.toBe('')
  await p.evaluate(() => (window as unknown as { step(ms: number): void }).step(11_000))
  await wait(1300) // the line's own re-check, once a second
  expect(await p.locator('.typers').textContent()).not.toBe('')
})

check('working.ts: a run first seen on this device has gone on for as long as it has, the wall clock stepped back', async () => {
  await open()
  await p.evaluate(() => (window as unknown as { t: { store: { set(d: object): void } } }).t.store.set({ sessions: { c1: { state: 'busy', lastStep: 'step', since: new Date().toISOString() } } }))
  await expect.poll(() => p.evaluate(() => (window as unknown as { work: { busy: boolean } }).work.busy)).toBe(true)
  await wait(400)
  const elapsed = await p.evaluate(() => {
    const w = window as unknown as { work: { elapsed(): number }; step(ms: number): void }
    w.step(-5000)
    return w.work.elapsed()
  })
  expect(elapsed).toBeGreaterThanOrEqual(300)
  expect(elapsed).toBeLessThan(5000)
})

check('perf.ts: a gesture felt a moment ago is in the window sent, the wall clock stepped forward', async () => {
  await open()
  expect(await p.evaluate(() => {
    const w = window as unknown as { t: { released(r: object): void; feltSince(ms: number): unknown[] }; step(ms: number): void }
    w.t.released({ dy: 10, v: 0, gap: 0, moves: 2, out: 'back' })
    w.step(20_000)
    return w.t.feltSince(10_000).length
  })).toBe(1)
})
