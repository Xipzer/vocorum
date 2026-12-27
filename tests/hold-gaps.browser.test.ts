// A finger that comes down beside a row, in the gap before the next one, is given to the nearest row by the browser, as its tap
// is (Chromium; in WebKit it is the list's own, and nothing happens). Held there, that row is lit and opens, or neither: lit
// with nothing to follow, he waited for a menu that never came. Every kind of row that takes a hold, on every surface of the
// phone and the iPad. A round before a release takes one of the two.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { fillSurfaces, walkSurfaces, type Filled } from './surfaces-kit.ts'

const touches = behaviour && engine !== 'webkit'
let f: Fold, s: Filled
beforeAll(async () => { if (!touches) return; f = await startFold(); s = await fillSurfaces(f) }, 240_000)
afterAll(async () => { await f?.stop() })

/** Beside each row that takes a hold and shows, a place that is no such row's: some px on, or half way to the next. */
const gaps = (p: Page) => p.evaluate(() => {
  const at = (x: number, y: number) => document.elementFromPoint(x, y), out: Array<{ x: number; y: number; kind: string }> = []
  for (const el of document.querySelectorAll<HTMLElement>('[data-press]')) {
    const r = el.getBoundingClientRect(), x = Math.round(r.left + Math.min(r.width / 2, 150))
    if (r.width < 8 || r.height < 8 || r.bottom < 0 || r.top > innerHeight || !el.contains(at(x, r.top + r.height / 2))) continue
    for (const way of [1, -1]) {
      const edge = way > 0 ? r.bottom : r.top
      let n = 0
      while (n < 24 && at(x, edge + way * (n + 0.5)) && !at(x, edge + way * (n + 0.5))!.closest('[data-press]')) n++
      const y = Math.round(edge + way * Math.min(n / 2, 5))
      if (n >= 2 && y >= 4 && y <= innerHeight - 4 && !at(x, y)?.closest('[data-press]')) out.push({ x, y, kind: `${el.tagName.toLowerCase()}${[...el.classList].map((c) => `.${c}`).join('')}, ${way > 0 ? 'under' : 'over'} it, ${n < 24 ? n : 'much'} room` })
    }
  }
  return out
})
type Held = { down: number; lit: boolean; opened: boolean }
/** What a hold does to the page, from the finger's coming down: a row is lit, and the app gives the hand its tick as it opens it. */
const listens = (p: Page) => p.evaluate(() => {
  if ('held' in window) return
  const held: Held = { down: 0, lit: false, opened: false }
  Object.assign(window, { held })
  addEventListener('pointerdown', () => { Object.assign(held, { down: performance.now(), lit: false, opened: false }) }, true)
  new MutationObserver((all) => { if (all.some((m) => (m.target as Element).hasAttribute('data-pressing'))) held.lit = true }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-pressing'] })
  Object.defineProperty(navigator, 'vibrate', { configurable: true, value: () => { held.opened = true; return true } })
})

for (const screen of inTurn(['phone', 'iPad'] as const, 1)) test.skipIf(!touches)(`${screen}: a finger held between two rows lights the one it opens, or none`, async () => {
  const tried = new Set<string>(), both: string[] = [], other: string[] = []
  await walkSurfaces(f, s, screen, async (p, where) => {
    const cdp = await p.context().newCDPSession(p), layers = () => p.locator('.sheet-layer, .overlay').count()
    await listens(p)
    const hold = async (gap: { x: number; y: number }) => {
      const before = await layers()
      await p.evaluate(() => { (window as unknown as { held: Held }).held.down = 0 })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: gap.x, y: gap.y, radiusX: 11, radiusY: 11 }] })
      const held = await p.waitForFunction(() => { const { held } = window as unknown as { held: Held }; return held.down > 0 && performance.now() - held.down > 900 && held }, null, { timeout: 5000 }).then((h) => h.jsonValue() as Promise<Held>, () => null)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      if (held?.opened) { await p.keyboard.press('Escape'); await expect.poll(layers).toBeLessThanOrEqual(before) }
      return held
    }
    for (const gap of await gaps(p)) {
      if (tried.has(gap.kind)) continue
      tried.add(gap.kind)
      let held = await hold(gap)
      // A row that moved on under the finger (its page still took in what the hub sent) goes dark, and rightly: once more, where it is now.
      if (!held || held.lit !== held.opened) { const now = (await gaps(p)).find((one) => one.kind === gap.kind); held = now ? await hold(now) : held }
      if (!held || held.lit !== held.opened) other.push(`${where}: ${gap.kind}: ${held ? (held.lit ? 'lit, and nothing opened' : 'opened, and was not lit') : 'heard nothing'}`)
      else if (held.lit) both.push(gap.kind)
    }
    await cdp.detach().catch(() => {})
  })
  expect(other).toEqual([])
  expect(both.length, 'rows that opened from beside them').toBeGreaterThan(9)
}, 900_000)
