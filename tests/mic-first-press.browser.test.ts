// The first hold of the mic after a pause (his iPhone, 19 Dec 12:17): the page froze for one frame
// of 753 ms with no script of ours in it (his device's stall log, "mic-hold"), and holds right after
// were smooth. On a phone the system opens a closed microphone on the page's main thread; the
// recorder asked for it in the press's own task, so the frame that shows the press (the recording
// bar) waited for the microphone. A microphone kept warm from the last take (recorder.ts WARM_MS)
// needs no opening, so holds right after were not touched by it.
// Here the microphone's opening holds the main thread as his did (700 ms, only when no microphone is
// open). The bar must be drawn within a frame or two of the press, on a first hold after a pause
// and on a hold right after; the recording then starts, and the device's own log times both.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const runnable = ready && engine === 'chromium'
beforeAll(async () => {
  if (runnable) f = await startFold({ motion: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const OPENING_MS = 700
const BUDGET_MS = 120

type Seen = { down: number; drawn: number | null; live: number | null }
declare global { interface Window { seen: Seen; opened: number } }

async function microphoneAsOnAPhone(p: Page) {
  await p.addInitScript((opening: number) => {
    window.opened = 0
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    const live = new Set<MediaStreamTrack>()
    navigator.mediaDevices.getUserMedia = (c) => {
      // A closed microphone opens on the main thread: nothing is drawn meanwhile.
      if (![...live].some((t) => t.readyState === 'live')) {
        window.opened++
        const until = performance.now() + opening
        while (performance.now() < until) { /* the system opening the microphone */ }
      }
      return open(c).then((s) => { for (const t of s.getTracks()) live.add(t); return s })
    }
    // When the press came, and the first frame drawn with the bar, then with the recording live.
    window.seen = { down: 0, drawn: null, live: null }
    addEventListener('pointerdown', (e) => {
      if (!(e.target as Element).closest?.('.composer .mic')) return
      window.seen = { down: e.timeStamp, drawn: null, live: null }
      // The time the frame is drawn, not the frame's start (a press is handled inside the frame it came in).
      const frame = () => {
        const t = performance.now()
        const bar = document.querySelector('.recording-label')
        if (bar && window.seen.drawn === null) window.seen.drawn = t
        if (bar?.getAttribute('aria-busy') === 'false' && window.seen.live === null) window.seen.live = t
        if (window.seen.live === null && performance.now() - window.seen.down < 5000) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }, true)
  }, OPENING_MS)
}

async function holdAndDrop(p: Page) {
  const mic = p.getByRole('button', { name: 'Record a voice message' })
  const b = (await mic.boundingBox())!
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
  await p.locator('.recording-label[aria-busy=false]').waitFor({ timeout: 8000 })
  await p.waitForFunction(() => window.seen.live !== null)
  await p.waitForTimeout(400)
  const bin = (await p.getByRole('button', { name: 'Discard voice message' }).boundingBox())!
  for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x + ((bin.x + bin.width / 2 - at.x) * i) / 6, y: at.y }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await p.locator('.recording-label').waitFor({ state: 'detached' })
  await mic.waitFor()
  const s = await p.evaluate(() => window.seen)
  return { drawn: Math.round(s.drawn! - s.down), live: Math.round(s.live! - s.down) }
}

test.skipIf(!runnable)('phone, as the app: the press shows the recording at once on a first hold after a pause and on a hold right after', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { ios: true, touch: true })
  await p.context().grantPermissions(['microphone'])
  await microphoneAsOnAPhone(p)
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
    // A pause longer than the microphone is kept warm: the first hold opens it.
    const first = await holdAndDrop(p)
    expect(await p.evaluate(() => window.opened)).toBe(1)
    // Right after: still open, nothing to wait for.
    const again = await holdAndDrop(p)
    expect(await p.evaluate(() => window.opened)).toBe(1)
    // After the warm moment: opened again, and again the press is drawn at once.
    await p.waitForTimeout(3200)
    const later = await holdAndDrop(p)
    expect(await p.evaluate(() => window.opened)).toBe(2)
    expect.soft(first.drawn, `first hold: bar drawn ${first.drawn} ms after the press`).toBeLessThan(BUDGET_MS)
    expect.soft(again.drawn, `hold right after: bar drawn ${again.drawn} ms after the press`).toBeLessThan(BUDGET_MS)
    expect.soft(later.drawn, `hold after a pause: bar drawn ${later.drawn} ms after the press`).toBeLessThan(BUDGET_MS)
    // Warm, the recording itself starts at once too.
    expect.soft(again.live, `hold right after: live ${again.live} ms after the press`).toBeLessThan(BUDGET_MS)
    // The device's own log (sent to its hub) times the microphone's opening and the press to recording, cold and warm.
    const log = await p.evaluate(() => (window as unknown as { perfLog: () => { totals: Record<string, { n: number; max: number }> } }).perfLog().totals)
    expect.soft(log['mic-open']?.n, 'mic-open timed').toBe(2)
    expect.soft(log['mic-open']?.max ?? 0, 'mic-open includes the opening').toBeGreaterThanOrEqual(OPENING_MS)
    expect.soft(log['mic-open-busy']?.max ?? 0, 'the page held while it opened').toBeGreaterThanOrEqual(OPENING_MS - 50)
    expect.soft(log['mic-live-cold']?.n, 'mic-live-cold timed').toBe(2)
    expect.soft(log['mic-live-warm']?.n, 'mic-live-warm timed').toBe(1)
  } finally { await p.context().close() }
}, 60_000)
