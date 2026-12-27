// A phone's message sheet (a long press on a message), as Discord's iPhone app: it opens at a half
// height, its top 40% down the screen with the chat in view above; a drag up shows the rest; a
// drag down puts it away; a tap on a row at half height is that row's action.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold, engine } from './fold-kit.ts'
import { frames, liftOff, moveOn, settle, springAt, stroke } from './touch-kit.ts'

let f: Fold, choices: { thread: string; id: string }

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  const many = { type: 3, custom_id: 'parts', min_values: 0, max_values: 3, options: Array.from({ length: 22 }, (_, i) => ({ label: `Part ${i}`, value: `p${i}` })) }
  const t = await f.demo.kimaki.threads.create({ name: 'Parts' })
  choices = { thread: t.id, id: (await t.send({ content: 'Which parts go out?', components: [{ type: 1, components: [many] }] })).id }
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

// Let go of, it goes on by two things at once: the rest of the finger's way, and the step between its heights. A finger that came
// down on it then was not heeded until both were over, and the sheet leapt to it; or it slid on under a finger that lay still.
// What it keeps at the foot of the screen stands there all the while. In both engines: the touches are made in the page.
const AT_REST = (d: number) => [[d * 0.3, 40], [d * 0.7, 80], [d, 120], [d, 300]] as const
const HEIGHTS: Record<string, { open: (p: Page) => Promise<unknown>; /** What it keeps at the foot of the screen. */ foot?: string }> = {
  'the message sheet': { async open(p) {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const r = (await p.locator('.message').last().boundingBox())!
    await stroke(p, { x: r.x + 60, y: r.y + 12 }, 'down', [[0, 1]], true)
    await p.locator('.sheet-layer.phone .sheet').waitFor()
    await liftOff(p)
  } },
  'a menu of many choices': { foot: '.choice-foot', async open(p) {
    await f.go(p, `#/c/${choices.thread}`)
    await p.locator(`#m-${choices.id} .select-trigger`).tap()
    await p.locator('.choice-foot').waitFor()
  } },
  'the emoji picker': { foot: '.emoji-rail', async open(p) {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.message').last().focus()
    await p.keyboard.press('=')
    await p.locator('.sheet-layer.phone .emoji-rail').waitFor()
  } },
}
for (const [what, { open, foot }] of Object.entries(HEIGHTS)) test.skipIf(!behaviour)(`phone, motion allowed: ${what}, touched on its way back or on to its other height, stops under the finger, follows it, and goes where that draws it`, async () => {
  const p = await f.page('phone'), it = '.sheet-layer.phone .sheet'
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await open(p)
    await settle(p)
    const at = () => p.evaluate(([it, foot]) => ({ top: document.querySelector(it)!.getBoundingClientRect().top, foot: foot ? document.querySelector(foot)!.getBoundingClientRect().bottom : 0 }), [it, foot] as const)
    const rest = await at(), half = Math.round(rest.top)
    /** At every frame from here until it rests: how far what it keeps at the foot of the screen stands from there. (Drawn down
     *  below its half height, it takes that along. And not in the frame in which a move ends: WebKit tells an earlier place
     *  then.) */
    const watch = () => p.evaluate(([it, foot, rest]) => {
      const el = document.querySelector(it)!, low = foot ? document.querySelector(foot) : null, off = new Set<number>(), w = window as unknown as { off: Set<number> }
      const ends = (a: Animation) => Number(a.currentTime) > Number(a.effect?.getComputedTiming().endTime) - 5
      w.off = off
      const look = () => {
        if (low && ![el, low].some((e) => e.getAnimations().some(ends))) {
          off.add(Math.round(low.getBoundingClientRect().bottom - rest.foot - Math.max(0, el.getBoundingClientRect().top - rest.top)))
        }
        if (el.isConnected && w.off === off) requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    }, [it, foot, rest] as const)
    const watched = () => p.evaluate(() => { const w = window as unknown as { off?: Set<number> }, off = [...w.off!]; delete w.off; return off.every((by) => Math.abs(by) <= 1) ? 'stays' : `off by ${off.join(', ')}` })
    const { x, grip } = await p.locator(`${it} .grab`).first().evaluate((el, top) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, grip: r.y + r.height / 2 - top } }, rest.top)
    /** Drawn by `by` and let go of; stopped a moment later by a finger that lies still, then goes `on`, and lifts. */
    const stopped = async (by: number, on: number) => {
      const from = { x, y: (await at()).top + grip }
      await watch()
      const back = await springAt(p, it, 50, foot)
      await stroke(p, from, by < 0 ? 'up' : 'down', AT_REST(Math.abs(by)))
      await back()
      const seen = (await at()).top
      await stroke(p, { x, y: seen + grip }, on < 0 ? 'up' : 'down', [[0, 1]], true)
      await p.waitForTimeout(300)
      const still = (await at()).top - seen
      await moveOn(p, Math.abs(on), 300)
      await frames(p)
      const follows = (await at()).top - seen
      await moveOn(p, Math.abs(on), 130)
      await liftOff(p)
      await frames(p)
      await settle(p)
      return { still: Math.round(still), follows: Math.round(follows), rests: Math.round((await at()).top), foot: await watched() }
    }
    /** Drawn by `way` from `from` and let go of, and left alone. */
    const alone = async (from: number, dir: 'up' | 'down', way: ReadonlyArray<readonly [number, number]>) => {
      await watch()
      await stroke(p, { x, y: from + grip }, dir, way)
      await frames(p)
      await settle(p)
      return { rests: Math.round((await at()).top), foot: await watched() }
    }
    expect(await alone(half, 'up', AT_REST(40)), 'drawn up a little and let go of').toEqual({ rests: half, foot: 'stays' })
    expect(await stopped(-40, 38), 'drawn up a little: on its way back to half').toEqual({ still: 0, follows: 38, rests: half, foot: 'stays' })
    const { rests: full, ...up } = await stopped(-120, -38)
    expect(up, 'on its way up to its whole height, and pushed on').toEqual({ still: 0, follows: -38, foot: 'stays' })
    expect(full).toBeLessThan(half - 100)
    expect(await stopped(120, -38), 'on its way down to half, and pushed up a little: on to half').toEqual({ still: 0, follows: -38, rests: half, foot: 'stays' })
    expect(await stopped(-120, 38), 'on its way up, and drawn down: back to half').toEqual({ still: 0, follows: 38, rests: half, foot: 'stays' })
    expect(await alone(half, 'up', AT_REST(120)), 'drawn up to its whole height').toEqual({ rests: full, foot: 'stays' })
    // Back up there it goes on a quicker clock than between its two heights.
    expect(await alone(full, 'down', [[40, 40], [80, 80], [120, 120], [105, 136], [90, 152], [75, 168]]), 'drawn down, and thrown back up to its whole height').toEqual({ rests: full, foot: 'stays' })
    expect(await alone(full, 'down', AT_REST(120)), 'drawn down to half').toEqual({ rests: half, foot: 'stays' })
  } finally { await p.context().close() }
}, 60_000)
