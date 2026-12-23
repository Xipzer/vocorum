// Search on his iPad with its keyboard and trackpad (Xipz, 23 Dec 02:06): "back button highlight/container too
// large here and that weird thing shows in the top left whilst dismissing the search, it says skip to the
// conversation and disappears once I let go".
// The page under a dragged page goes along with it by a transform. The skip link and the notices lie beside the
// panes, and got that transform too, in place of the one that keeps the link off the screen.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, screenBars, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const SEARCH = '.app > .search-panel.whole-page'
const open = async () => {
  const p = await f.page({ width: 1376, height: 1032 }, { theme: 'dark' }, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await screenBars(p, { top: 32, bottom: 20 })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.chat-header [aria-label="Search messages"]:visible').first().click()
  await p.locator(SEARCH).waitFor()
  await atRest(p)
  return p
}
const atRest = (p: Page) => expect.poll(() => p.locator(SEARCH).evaluate((el) => `${el.style.transform}${el.getAnimations().length}`)).toBe('0')
const link = (p: Page) => p.locator('.skip-link').evaluate((el) => Math.round(el.getBoundingClientRect().bottom))
const active = (p: Page) => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))
// The same events in both engines: Playwright's WebKit has no finger that moves.
const finger = (p: Page, type: 'touchstart' | 'touchmove' | 'touchend', x: number) => p.evaluate(async ({ type, x, sel }) => {
  const w = window as unknown as { finger?: Element }
  const el = (w.finger = type === 'touchstart' ? document.querySelector(`${sel} .search-body`)! : w.finger!)
  const at = { identifier: 1, target: el, clientX: x, clientY: 600, pageX: x, pageY: 600, screenX: x, screenY: 600 }
  const e = new Event(type, { bubbles: true, cancelable: true })
  const now = type === 'touchend' ? [] : [at]
  Object.defineProperties(e, { touches: { value: now }, targetTouches: { value: now }, changedTouches: { value: [at] } })
  el.dispatchEvent(e)
  await new Promise(requestAnimationFrame)
}, { type, x, sel: SEARCH })

test.skipIf(!behaviour)('Search dragged off and let go again: nothing comes up at the top left, and the field keeps the keyboard', async () => {
  const p = await open()
  try {
    expect(await active(p)).toBe('Search messages')
    await finger(p, 'touchstart', 200)
    for (const x of [220, 260, 320, 400, 480]) {
      await finger(p, 'touchmove', x)
      expect(await link(p), `the skip link with the finger at ${x}`).toBeLessThanOrEqual(0)
    }
    expect(await p.locator(SEARCH).evaluate((el) => el.getBoundingClientRect().left), 'the page is under the finger').toBeGreaterThan(150)
    expect(await p.locator('.sidebar').evaluate((el) => el.style.transform), 'what is beneath goes along').toContain('translateX')
    expect(await active(p)).toBe('Search messages')
    await p.waitForTimeout(150)
    await finger(p, 'touchmove', 230)
    await finger(p, 'touchend', 230)
    await atRest(p)
    expect(await active(p)).toBe('Search messages')
    // A tap on Back is the same slide without a finger.
    const seen = p.evaluate(async () => {
      let low = -Infinity
      for (const end = performance.now() + 700; performance.now() < end; await new Promise(requestAnimationFrame)) low = Math.max(low, document.querySelector('.skip-link')!.getBoundingClientRect().bottom)
      return low
    })
    await p.locator(`${SEARCH} .panel-back`).click()
    expect(await seen, 'the skip link as the page slides off').toBeLessThanOrEqual(0)
    await p.locator(SEARCH).waitFor({ state: 'detached' })
    // It is there for a keyboard, below the status bar.
    await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await p.keyboard.press('Tab')
    await p.locator('.skip-link').focus()
    expect(await p.locator('.skip-link').evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(32)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the trackpad on a back arrow: a small field with air around it, no words, and a whole finger’s target', async () => {
  const p = await open()
  try {
    const back = p.locator(`${SEARCH} .panel-back`)
    await p.mouse.move(700, 700)
    await back.hover()
    await p.waitForTimeout(500)
    const seen = await back.evaluate((el) => {
      const s = getComputedStyle(el), r = el.getBoundingClientRect(), i = el.querySelector('svg')!.getBoundingClientRect()
      const pad = parseFloat(s.paddingLeft)
      return {
        lit: s.backgroundColor !== 'rgba(0, 0, 0, 0)', clip: s.backgroundClip, target: [r.width, r.height],
        field: { left: r.left + pad, right: r.right - pad, wide: r.width - 2 * pad, high: r.height - 2 * parseFloat(s.paddingTop) },
        off: [(i.left + i.right - r.left - r.right) / 2, (i.top + i.bottom - r.top - r.bottom) / 2],
      }
    })
    expect(seen.lit).toBe(true)
    expect(seen.clip).toBe('content-box')
    expect(seen.target).toEqual([44, 44])
    expect([seen.field.wide, seen.field.high]).toEqual([28, 28])
    expect(seen.off).toEqual([0, 0])
    const text = await p.locator(`${SEARCH} .search-page-field`).evaluate((el) => el.getBoundingClientRect().left)
    expect(text - seen.field.right, 'air before the search field').toBeGreaterThanOrEqual(4)
    expect(await p.locator('.tip').count(), 'no words over the tabs').toBe(0)
  } finally { await p.context().close() }
}, 60_000)
