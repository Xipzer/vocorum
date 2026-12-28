// What a press in a chat brings (a card that grows, a menu that opens by itself, an answer under the buttons it leaves) comes in
// one way: the rows go to their new place steadily, never back, never by a leap, and an open menu keeps its distance to its field.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Fold } from './fold-kit.ts'
import { behaviour, holdDate } from './fold-kit.ts'
import { foldsWithScenes, NOW, SIZES, type Seed } from './scenes-kit.ts'

let fold: { f: Fold; s: Seed }
beforeAll(async () => { fold = (await foldsWithScenes(1))[0]! }, 120_000)
afterAll(async () => { await fold?.f.stop(); vi.useRealTimers() })

type Frame = { ms: number; row: number; menu: number | null; field: number | null }
// Read once a frame is laid out, as it is about to be drawn, by the clock its motions go by.
const film = (p: Page, el: Locator) => el.evaluate((from) => {
  const w = window as unknown as { film: Frame[]; ends?: boolean }, row = from.closest('.message')!, t0 = Number(document.timeline.currentTime)
  type Frame = { ms: number; row: number; menu: number | null; field: number | null }
  w.film = []
  const top = (at: Element | null | undefined) => (at ? at.getBoundingClientRect().top : null)
  const look = () => {
    const laid = new ResizeObserver(() => {
      laid.disconnect()
      const menu = document.querySelector('.sheet-layer:not(.phone) .choice-sheet')
      w.film.push({ ms: Number(document.timeline.currentTime) - t0, row: top(row)!, menu: menu && getComputedStyle(menu).opacity !== '0' ? top(menu) : null, field: top([...document.querySelectorAll('.app > .chat .select-trigger')].at(-1)) })
    })
    laid.observe(document.documentElement)
    if (!w.ends) requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
})
const frames = (p: Page) => p.evaluate(() => { const w = window as unknown as { film: Frame[]; ends?: boolean }; w.ends = true; return w.film })
/** One way: always on in the one direction, no frame further than a glide of 300 ms goes in the time since the one before. */
function oneWay(frames: Frame[], y: (f: Frame) => number) {
  const all = frames.filter((f, i) => f.ms !== frames[i + 1]?.ms)
  const start = y(all[0]!), end = y(all.at(-1)!), far = Math.abs(end - start), to = Math.sign(end - start), wrong: string[] = []
  for (const [i, f] of all.entries()) {
    const was = all[i - 1]
    if (!was) continue
    // A busy computer can skip a frame's motion and show it with the next.
    const step = (y(f) - y(was)) * to, most = far * Math.min(1, ((f.ms - (all[i - 2] ?? was).ms) / 300) * 2.5) + 3
    if (step < -3) wrong.push(`${Math.round(f.ms)} ms: back by ${Math.round(-step)} px`)
    if (step > most) wrong.push(`${Math.round(f.ms)} ms: ${Math.round(step)} px in one frame of ${Math.round(f.ms - was.ms)} ms`)
  }
  return { far, wrong }
}

for (const id of ['desktop', 'tablet', 'phone-390']) for (const late of [0, 450]) {
  const open = async (channel: string) => {
    const size = SIZES.find((x) => x.id === id)!, { f } = fold
    const p = await f.page({ width: size.width, height: size.height }, {}, { touch: size.touch, motion: true })
    await holdDate(p, NOW)
    // The hub's answers after its events, as over a slow line, and before them.
    if (late) await p.route('**/client/**', async (r) => { await new Promise((done) => setTimeout(done, late)); await r.fallback().catch(() => {}) })
    await f.go(p, `#/c/${channel}`)
    await p.waitForTimeout(2500)
    return { p, press: (b: Locator) => (size.touch ? b.tap() : b.click()) }
  }
  test.skipIf(!behaviour)(`the model under an answer: its card, then its menu, one way (${id}, answers ${late} ms late)`, async () => {
    const { p, press } = await open(fold.f.demo.thread.id)
    try {
      const b = p.locator('.app > .chat .message button.model-name').last()
      // On a phone it stands further up than the newest message: the answer takes him there.
      await b.scrollIntoViewIfNeeded()
      await p.waitForTimeout(500)
      await film(p, b)
      await press(b)
      await p.locator('.choice-sheet').waitFor()
      await p.waitForTimeout(900)
      const all = await frames(p), { far, wrong } = oneWay(all, (x) => x.row)
      expect(wrong, JSON.stringify(all.map((x) => [Math.round(x.ms), Math.round(x.row)]))).toEqual([])
      expect(far).toBeGreaterThan(100)
      // In its very first frame WebKit can draw it one behind the rows.
      const gaps = all.filter((x) => x.menu !== null && x.field !== null).slice(1).map((x) => Math.round(x.field! - x.menu!))
      const rest = gaps.at(-1)!
      if (id !== 'phone-390') expect(rest, 'the menu ends where it opens over a chat at rest').toBeLessThanOrEqual(341)
      if (id !== 'phone-390') expect(Math.max(...gaps) - Math.min(...gaps), gaps.join(' ')).toBeLessThanOrEqual(3)
    } finally { await p.context().close() }
  }, 60_000)
  test.skipIf(!behaviour)(`Retry: the button leaves and the answer comes, one way (${id}, answers ${late} ms late)`, async () => {
    const { p, press } = await open(fold.s.formats.id)
    try {
      const b = p.locator('.app > .chat .message button.button:has-text("Retry")').last()
      if (!await b.count()) return
      await film(p, b)
      await press(b)
      await p.waitForTimeout(1600)
      const all = await frames(p), { wrong } = oneWay(all, (x) => x.row)
      expect(wrong, JSON.stringify(all.map((x) => [Math.round(x.ms), Math.round(x.row)]))).toEqual([])
    } finally { await p.context().close() }
  }, 60_000)
}
