// A phone's message sheet (a long press on a message), as Discord's iPhone app: it opens at a half
// height, its top 40% down the screen with the chat in view above; a drag up shows the rest; a
// drag down puts it away; a tap on a row at half height is that row's action.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold, engine } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

type Touch = { send: (type: string, points: { x: number; y: number }[]) => Promise<unknown> }
const touch = async (p: Page): Promise<Touch> => {
  const cdp = await p.context().newCDPSession(p)
  return { send: (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints }) }
}
async function openSheet(p: Page): Promise<Touch> {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const r = (await p.locator('.message').last().boundingBox())!
  const t = await touch(p)
  await t.send('touchStart', [{ x: r.x + 60, y: r.y + 12 }])
  await p.waitForTimeout(700)
  await t.send('touchEnd', [])
  await p.locator('.sheet-layer.phone .sheet').waitFor()
  await p.waitForTimeout(400)
  return t
}
const box = (p: Page) => p.locator('.sheet-layer.phone .sheet').evaluate((el) => { const r = el.getBoundingClientRect(); const rows = [...el.querySelectorAll('.sheet-item')]; return { top: r.top, bottom: r.bottom, view: innerHeight, half: el.classList.contains('half'), last: rows[rows.length - 1]!.getBoundingClientRect().bottom } })
const drag = async (t: Touch, p: Page, x: number, from: number, to: number) => {
  await t.send('touchStart', [{ x, y: from }])
  for (let i = 1; i <= 8; i++) { await t.send('touchMove', [{ x, y: from + ((to - from) * i) / 8 }]); await p.waitForTimeout(16) }
  await t.send('touchEnd', [])
  await p.waitForTimeout(450)
}

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone: the message sheet opens with its top 40% down the screen and the chat in view above; a drag up from a row shows the rest and presses nothing', async () => {
  const p = await f.page('phone')
  try {
    const t = await openSheet(p)
    const at = await box(p)
    expect(at.half).toBe(true)
    expect(Math.abs(at.top - at.view * 0.4)).toBeLessThanOrEqual(1)
    // Its last rows are below the foot of the screen until it is drawn up.
    expect(at.last).toBeGreaterThan(at.view)
    // The chat above is the chat: what is at a point over the sheet is the layer over it, not the sheet.
    expect(await p.evaluate(() => document.elementFromPoint(200, 200)?.closest('.sheet') === null)).toBe(true)
    const row = (await p.locator('.sheet-layer.phone .sheet-item').first().boundingBox())!
    await drag(t, p, row.x + 80, row.y + row.height / 2, row.y + row.height / 2 - 180)
    const up = await box(p)
    expect(up.half).toBe(false)
    expect(up.bottom).toBeLessThanOrEqual(up.view + 1)
    expect(up.top).toBeLessThan(at.top - 100)
    expect(await p.locator('.sheet-layer.phone .sheet').count()).toBe(1)
    // At its whole height it scrolls: the last row is reached.
    await p.locator('.sheet-layer.phone .sheet-item').last().scrollIntoViewIfNeeded()
    expect((await box(p)).last).toBeLessThanOrEqual(up.view)
  } finally { await p.context().close() }
}, 60_000)

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone: at half height a tap on a row is its action, and a drag down puts the sheet away', async () => {
  const p = await f.page('phone')
  try {
    let t = await openSheet(p)
    await p.locator('.sheet-layer.phone .sheet-item', { hasText: 'Reply' }).tap()
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    await p.getByText('Replying to').waitFor()
    t = await openSheet(p)
    const row = (await p.locator('.sheet-layer.phone .sheet-item').first().boundingBox())!
    await drag(t, p, row.x + 80, row.y + 20, row.y + 220)
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone: a row below the screen that takes the focus draws the sheet up', async () => {
  const p = await f.page('phone')
  try {
    await openSheet(p)
    await p.locator('.sheet-layer.phone .sheet-item').last().evaluate((el) => (el as HTMLElement).focus())
    await p.waitForTimeout(450)
    const up = await box(p)
    expect(up.half).toBe(false)
    expect(up.last).toBeLessThanOrEqual(up.view)
  } finally { await p.context().close() }
}, 60_000)

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone, motion allowed: the sheet comes up over the height it shows, and only transform, translate and opacity move it', async () => {
  const p = await f.page('phone')
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.evaluate(() => new MutationObserver(() => { for (const a of document.getAnimations()) a.pause() }).observe(document.body, { childList: true, subtree: true }))
    const r = (await p.locator('.message').last().boundingBox())!
    const t = await touch(p)
    await t.send('touchStart', [{ x: r.x + 60, y: r.y + 12 }])
    await p.locator('.sheet-layer.phone .sheet').waitFor()
    const at = (ms: number) => p.evaluate((ms) => {
      for (const a of document.getAnimations()) { a.pause(); a.currentTime = ms }
      return document.querySelector('.sheet-layer.phone .sheet')!.getBoundingClientRect().top / innerHeight
    }, ms)
    // From the foot of the screen (40% + the 60% it shows) to its place, with no slide of its own
    // between its two heights on the way in.
    expect(await p.evaluate(() => [...new Set(document.querySelector('.sheet-layer')!.getAnimations({ subtree: true }).flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k))))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).sort())).toEqual(['opacity', 'transform'])
    expect(await at(0)).toBeCloseTo(1, 2)
    expect(await at(440)).toBeCloseTo(0.4, 2)
    await t.send('touchEnd', [])
    // Drawn up, it is slid: the move to its whole height is one of translate and transform, on one clock.
    await p.evaluate(() => { for (const a of document.getAnimations()) a.finish() })
    const row = (await p.locator('.sheet-layer.phone .sheet-item').first().boundingBox())!
    await t.send('touchStart', [{ x: row.x + 80, y: row.y + 20 }])
    for (let i = 1; i <= 6; i++) await t.send('touchMove', [{ x: row.x + 80, y: row.y + 20 - i * 30 }])
    await t.send('touchEnd', [])
    const moving = await p.evaluate(() => document.querySelector('.sheet-layer.phone .sheet')!.getAnimations().map((a) => {
      const keys = (a.effect as KeyframeEffect).getKeyframes(), { duration, easing } = a.effect!.getTiming()
      return { moves: Object.keys(keys[0]!).filter((k) => k === 'transform' || k === 'translate').join(), duration, easing: easing === 'linear' ? keys[0]!.easing : easing }
    }).sort((a, b) => a.moves.localeCompare(b.moves)))
    expect(moving.map((m) => m.moves)).toEqual(['transform', 'translate'])
    expect({ ...moving[0], moves: '' }).toEqual({ ...moving[1], moves: '' })
  } finally { await p.context().close() }
}, 60_000)
