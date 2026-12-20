// The live strip while a voice note is recorded, as Discord iPhone draws it (his 12 Dec screen
// film; web/src/waveform.ts liveHeight): a level for each 100ms of sound, a 2px dot up to -45 dBFS,
// then up to 19px by -20 dBFS, in a 22px strip, in whole device pixels. The row glides left one bar
// over each 100ms, and a new bar rises past its height and settles; with reduced motion it stands
// still. The microphone here is a tone whose loudness the test sets.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

// The test machine's WebKit has no MediaRecorder (nor mediaDevices), so nothing records there: the
// strip is the same component in every engine and is run here in Chromium.
const runs = behaviour && engine !== 'webkit'
let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// The microphone: a 440 Hz tone at a set RMS in dBFS (null: silence).
function tone() {
  const Context = window.AudioContext
  let gain: GainNode | undefined
  const make = async () => {
    const context = new Context()
    const out = context.createMediaStreamDestination()
    const osc = context.createOscillator()
    const g = (gain = context.createGain())
    g.gain.value = 0
    osc.frequency.value = 440
    osc.connect(g).connect(out)
    osc.start()
    await context.resume()
    return out.stream
  }
  navigator.mediaDevices.getUserMedia = () => make()
  // A sine's RMS is its peak over the square root of two.
  ;(window as unknown as { level: (dbfs: number | null) => void }).level = (dbfs) => { if (gain) gain.gain.value = dbfs === null ? 0 : Math.SQRT2 * 10 ** (dbfs / 20) }
}

async function open(view: 'desktop' | 'phone', reduce = false) {
  const page = view === 'phone' ? await f.page('phone', {}, { touch: true }) : await f.page('desktop')
  // An iPhone's 3x screen, where Chromium can be told so (WebKit draws at the machine's own).
  if (view === 'phone' && engine === 'chromium') await (await page.context().newCDPSession(page)).send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
  // The kit's windows ask for reduced motion; this one asks as the person's settings say.
  await page.emulateMedia({ reducedMotion: reduce ? 'reduce' : 'no-preference' })
  await page.addInitScript(tone)
  await f.go(page, `#/c/${f.demo.thread.id}`)
  await page.locator('.composer textarea').first().waitFor()
  return { ctx: page.context(), page }
}
const setLevel = (page: Page, dbfs: number | null) => page.evaluate((d) => (window as unknown as { level: (d: number | null) => void }).level(d), dbfs)
// Locked recording: on a computer a click; on a phone the lock is reached by a hold, so the
// computer's way is used for both (the strip is the same component).
async function record(page: Page) {
  await page.getByRole('button', { name: 'Record a voice message' }).click()
  await page.locator('.rec-wave').waitFor()
}
// The heights the bars are drawn at (their own, not the rise's passing scale), oldest first.
const heights = (page: Page) => page.locator('.rec-wave i').evaluateAll((bars) => bars.map((b) => parseFloat(getComputedStyle(b).height)))
const settled = async (page: Page, ms = 1200) => { await page.evaluate((ms) => new Promise((r) => setTimeout(r, ms)), ms); return (await heights(page)).slice(-10, -6) }

test.skipIf(!runs)('desktop: the strip is 22px, a level is a dot below -45 dBFS and up to 19px by -20 dBFS', async () => {
  const { ctx, page } = await open('desktop')
  try {
    await record(page)
    expect(await page.locator('.rec-wave').evaluate((el) => el.getBoundingClientRect().height)).toBe(22)
    await setLevel(page, null)
    expect(await settled(page)).toEqual([2, 2, 2, 2])
    await setLevel(page, -50)
    expect(await settled(page)).toEqual([2, 2, 2, 2])
    // -30 dBFS: 216 - 90 = byte 126, (126 - 81) / 75 = 0.6 of 17px, over the 2px dot.
    await setLevel(page, -30)
    for (const h of await settled(page)) expect(h).toBeCloseTo(12, 0)
    await setLevel(page, -15)
    expect(await settled(page)).toEqual([19, 19, 19, 19])
    await page.keyboard.press('Escape')
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!runs)('phone: heights are whole device pixels', async () => {
  const { ctx, page } = await open('phone')
  try {
    await record(page)
    await setLevel(page, -31)
    const scale = await page.evaluate(() => window.devicePixelRatio)
    // 216 - 93 = 123, 0.56 of 17 = 9.52, + 2 = 11.52px: on a 3x screen 34.56 device pixels, drawn as 35.
    for (const h of await settled(page)) {
      // Layout keeps lengths in 64ths of a CSS pixel: within that of a device pixel.
      expect(Math.abs(h * scale - Math.round(h * scale))).toBeLessThan(scale / 64)
      expect(h).toBeGreaterThan(11)
      expect(h).toBeLessThan(12.1)
    }
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!runs)('desktop: the row glides one bar over each 100ms, and a new bar rises past its height and settles', async () => {
  const { ctx, page } = await open('desktop')
  try {
    await record(page)
    await setLevel(page, -25)
    await page.evaluate(() => new Promise((r) => setTimeout(r, 800)))
    // Over a few frames, the row stands at several places between one bar right and home.
    const at = await page.evaluate(() => new Promise<number[]>((done) => {
      const seen: number[] = []
      const row = document.querySelector<HTMLElement>('.rec-wave-row')!
      const step = () => {
        seen.push(new DOMMatrix(getComputedStyle(row).transform).m41)
        if (seen.length < 12) requestAnimationFrame(step); else done(seen)
      }
      requestAnimationFrame(step)
    }))
    expect(Math.min(...at)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...at)).toBeLessThanOrEqual(6)
    expect(new Set(at.map((x) => Math.round(x))).size).toBeGreaterThanOrEqual(3)
    // The newest bar is rising; the ones from a second ago are done (held at their end).
    const running = await page.locator('.rec-wave i').evaluateAll((bars) => bars.map((b) => b.getAnimations().filter((a) => a.playState === 'running').length))
    expect(running.at(-1)).toBe(1)
    expect(running.slice(-15, -8).every((n) => n === 0)).toBe(true)
    await page.keyboard.press('Escape')
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!runs)('desktop with reduced motion: the strip stands still and only its end follows the level', async () => {
  const { ctx, page } = await open('desktop', true)
  try {
    await record(page)
    await setLevel(page, -20)
    await page.evaluate(() => new Promise((r) => setTimeout(r, 600)))
    const row = page.locator('.rec-wave-row')
    expect(await row.evaluate((el) => getComputedStyle(el).transform)).toBe('none')
    expect(await page.locator('.rec-wave i').evaluateAll((bars) => bars.every((b) => b.getAnimations().length === 0))).toBe(true)
    const h = await heights(page)
    expect(h.at(-3)).toBe(19)
    expect(h.slice(0, -5).every((x) => x === 2)).toBe(true)
    await page.keyboard.press('Escape')
  } finally { await ctx.close() }
}, 60_000)

// 20 s and more of a changing voice, frame by frame: every bar keeps the height it was drawn at,
// and the row only ever goes left, a bar's pitch per 100ms. A bar that stepped right for a frame and
// back (the row reset before its new bar was drawn), or took another's height, is the jitter seen
// on his iPhone (20 Dec). The page is kept as busy as a phone's: a few ms of work every frame or two.
test.skipIf(!runs)('desktop: over 22 s of changing sound, no bar steps right and none changes height', async () => {
  const { ctx, page } = await open('desktop')
  try {
    await record(page)
    const levels = [-40, -22, -30, -26, -35, -18, -28, -32, -24]
    let k = 0
    const changing = setInterval(() => { void setLevel(page, levels[k++ % levels.length]!).catch(() => {}) }, 230)
    const seen = await page.evaluate(() => new Promise<{ frames: number; right: Array<[number, number]>; regrown: string[] }>((done) => {
      const ids = new WeakMap<Element, number>()
      const last = new Map<number, { x: number; h: string }>()
      const right: Array<[number, number]> = [], regrown: string[] = []
      let next = 0, frames = 0
      const busy = setInterval(() => { const t = performance.now(); while (performance.now() - t < 6) { /* a phone's other work */ } }, 23)
      const start = performance.now()
      const frame = () => {
        frames++
        for (const bar of document.querySelectorAll<HTMLElement>('.rec-wave i')) {
          let id = ids.get(bar)
          if (id === undefined) ids.set(bar, (id = next++))
          const x = bar.getBoundingClientRect().left, h = bar.style.height
          const was = last.get(id)
          if (was && x > was.x + 0.75) right.push([id, Math.round((x - was.x) * 100) / 100])
          if (was && h !== was.h) regrown.push(`${was.h} -> ${h}`)
          last.set(id, { x, h })
        }
        if (performance.now() - start < 22_000) requestAnimationFrame(frame)
        else { clearInterval(busy); done({ frames, right, regrown }) }
      }
      requestAnimationFrame(frame)
    }))
    clearInterval(changing)
    expect(seen.frames).toBeGreaterThan(300)
    expect(seen.regrown.slice(0, 5)).toEqual([])
    expect({ steps: seen.right.length, first: seen.right.slice(0, 5) }).toEqual({ steps: 0, first: [] })
    await page.keyboard.press('Escape')
  } finally { await ctx.close() }
}, 90_000)
