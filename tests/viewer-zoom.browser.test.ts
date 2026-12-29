// Zooming into a picture on a touch screen is one thing, however it began: a second tap, two fingers or the button give the
// same picture, which either goes on with. A double tap had a zoom of its own, there at once instead of on its way, and two
// fingers then did nothing. And a zoomed picture moves as what scrolls on an iPhone does: let go of while it moves it goes on
// and comes to rest, a finger stops it where it is, past its edge it follows less, and one with room stands in the middle.
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

let f: Fold, chat = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Harbour pictures' })
  chat = t.id
  const files = await Promise.all((['#3888aa', '#994488'] as const).map(async (background, i) => ({
    name: `bay-${i}.png`, attachment: await sharp({ create: { width: 1600, height: 1000, channels: 3, background } }).png().toBuffer(),
  })))
  await t.send({ content: 'Two of the bay', files })
}, 90_000)
afterAll(async () => { await f?.stop() })

const W = 440, H = 956
// A double tap has the 1600 x 1000 of the picture fill the glass.
const FILL = H / (W * 1000 / 1600)
const open = async (reduced = false) => {
  const p = await f.page({ width: W, height: H }, {}, { touch: true, ios: true, motion: reduced ? 'reduced' : true })
  await f.go(p, `#/c/${chat}`)
  await p.locator('.chat-history .media-open').first().tap()
  const img = p.locator('.lightbox-stage img').first()
  await expect.poll(() => img.evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await rest(p)
  return p
}
/** Its size and its middle now, as it is seen. */
const seen = (p: Page) => p.locator('.lightbox-stage img').first().evaluate((e) => { const r = e.getBoundingClientRect(); return { w: r.width, x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right } })
const rest = (p: Page) => p.locator('.lightbox').evaluate(async (e) => { await Promise.allSettled(e.getAnimations({ subtree: true }).map((a) => a.finished)); await new Promise((r) => requestAnimationFrame(r)) })
type At = [number, number]
/** Fingers on the picture, one place each a step, `ms` apart by their own clock, so a slow machine makes no slow finger.
 *  With `lift: false` they stay. Resolves with where the picture is as they lift. */
const fingers = (p: Page, steps: At[][], { ms = 16, lift = true, down = true } = {}) => p.locator('.lightbox-stage img').first().evaluate(async (img, { steps, ms, lift, down }) => {
  const w = window as unknown as { __at?: number }
  let at = down ? performance.now() : w.__at!
  const list = (points: number[][]) => points.map(([x, y], i) => ({ identifier: i + 1, target: img, clientX: x!, clientY: y! }))
  const send = (type: string, touches: ReturnType<typeof list>, changed: ReturnType<typeof list>) => {
    const e = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperties(e, { touches: { value: touches }, targetTouches: { value: touches }, changedTouches: { value: changed }, timeStamp: { value: at } })
    img.dispatchEvent(e)
  }
  if (down) send('touchstart', list(steps[0]!), list(steps[0]!))
  for (const s of down ? steps.slice(1) : steps) { at += ms; send('touchmove', list(s), list(s)); await new Promise((r) => requestAnimationFrame(r)) }
  w.__at = at
  const r = img.getBoundingClientRect()
  if (lift) send('touchend', [], list(steps.at(-1)!))
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, w: r.width, lifted: getComputedStyle(img).willChange === 'transform' }
}, { steps, ms, lift, down })
const line = (from: At, to: At, n = 8): At[][] => Array.from({ length: n + 1 }, (_, i) => [[from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n]])
const apart = (x: number, y: number, from: number, to: number, n = 8): At[][] => Array.from({ length: n + 1 }, (_, i) => { const d = (from + ((to - from) * i) / n) / 2; return [[x - d, y], [x + d, y]] })
/** Two taps, 100 ms apart by the finger's own clock. */
const twice = (p: Page, x: number, y: number) => p.locator('.lightbox-stage img').first().evaluate((img, { x, y }) => {
  const from = performance.now(), point = { identifier: 1, target: img, clientX: x, clientY: y }
  for (const [ms, type] of [[0, 'touchstart'], [30, 'touchend'], [130, 'touchstart'], [160, 'touchend']] as const) {
    const e = new Event(type, { bubbles: true, cancelable: true }), touches = type === 'touchend' ? [] : [point]
    Object.defineProperties(e, { touches: { value: touches }, targetTouches: { value: touches }, changedTouches: { value: [point] }, timeStamp: { value: from + ms } })
    img.dispatchEvent(e)
  }
  // How wide it is then.
  return img.getBoundingClientRect().width
}, { x, y })

test.skipIf(!behaviour)('a button over the picture pressed twice quickly is pressed twice, and the picture stays as it is', async () => {
  const p = await open()
  try {
    const before = await seen(p), buttons = p.locator('.lightbox-bar button:visible, .lightbox-nav:visible')
    // Counted only: what the buttons do is not asked here.
    await p.evaluate(() => { const w = window as unknown as { pressed: number }; w.pressed = 0; window.addEventListener('click', (e) => { w.pressed++; e.stopImmediatePropagation(); e.preventDefault() }, true) })
    const count = await buttons.count()
    expect(count).toBeGreaterThan(1)
    for (let i = 0; i < count; i++) {
      const name = await buttons.nth(i).evaluate((e) => e.getAttribute('aria-label') ?? e.textContent), r = (await buttons.nth(i).boundingBox())!, [x, y] = [r.x + r.width / 2, r.y + r.height / 2]
      await p.evaluate(() => { (window as unknown as { pressed: number }).pressed = 0 })
      await p.touchscreen.tap(x, y); await p.touchscreen.tap(x, y)
      await expect.poll(() => p.evaluate(() => (window as unknown as { pressed: number }).pressed), { message: `presses of ${name}` }).toBe(2)
      expect((await seen(p)).w, `the picture's width after two presses of ${name}`).toBeCloseTo(before.w, 1)
    }
    // Nor is a press of a button the first half of a double tap on the picture.
    const away = await p.locator('.lightbox').evaluate((box) => { const at = { identifier: 1, target: box, clientX: 200, clientY: 400 }
      const send = (on: Element) => { const e = new Event('touchend', { bubbles: true, cancelable: true }); Object.defineProperties(e, { touches: { value: [] }, changedTouches: { value: [at] } }); on.dispatchEvent(e); return e.defaultPrevented }
      return [send(box.querySelector('.lightbox-bar button')!), send(box.querySelector('.lightbox-stage img')!)] })
    expect(away).toEqual([false, false])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a double tap zooms on the way about its place, two fingers go on from there, and another brings the fit back', async () => {
  const p = await open()
  try {
    const fit = await seen(p)
    // Its left part is what he taps, and stays under the finger.
    const early = await twice(p, 130, fit.y)
    expect(early, 'it is on its way, not there').toBeLessThan(fit.w * (FILL - 0.1))
    await rest(p)
    const near = await seen(p)
    expect(near.w / fit.w).toBeCloseTo(FILL, 1)
    expect((130 - near.left) / near.w).toBeCloseTo((130 - fit.left) / fit.w, 1)
    expect(Math.abs(near.y - H / 2), 'no taller than the screen, it stands in the middle').toBeLessThan(1.5)
    await fingers(p, apart(W / 2, H / 2, 100, 130))
    await rest(p)
    expect((await seen(p)).w / near.w, 'two fingers go on').toBeCloseTo(1.3, 1)
    // At its most it gives a little under them, and comes back.
    const most = 2 * 1600 / W, far = await fingers(p, apart(W / 2, H / 2, 100, 300))
    expect(far.w / fit.w).toBeGreaterThan(most * 1.05)
    expect(far.w / fit.w).toBeLessThan(FILL * 1.3 * 2.5)
    await rest(p)
    expect((await seen(p)).w / fit.w).toBeCloseTo(most, 1)
    await twice(p, 200, H / 2)
    await rest(p)
    expect((await seen(p)).w).toBeCloseTo(fit.w, 0)
    await twice(p, W / 2, H / 2)
    await rest(p)
    expect((await seen(p)).w / fit.w).toBeCloseTo(FILL, 1)
    await fingers(p, apart(W / 2, H / 2, 300, 75))
    await rest(p)
    expect((await seen(p)).w).toBeCloseTo(fit.w, 0)
    // At its fit a finger sideways turns to the next picture, as ever.
    await fingers(p, line([330, H / 2], [90, H / 2]))
    await expect.poll(() => p.locator('.lightbox').getAttribute('aria-label')).toBe('bay-1.png')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a zoomed picture let go of while it moves goes on and rests at its edge at the latest; a finger stops it where it is', async () => {
  const p = await open()
  try {
    await fingers(p, apart(W / 2, H / 2, 80, 320))
    await rest(p)
    const zoomed = await seen(p)
    expect(zoomed.w / W).toBeGreaterThan(3.5)
    // 0.5 px a ms: 250 px more after the finger.
    const lifted = await fingers(p, line([280, 480], [200, 480], 10))
    await rest(p)
    const after = await seen(p)
    expect(lifted.x - after.x).toBeGreaterThan(225)
    expect(lifted.x - after.x).toBeLessThan(275)
    expect(await p.locator('.lightbox').count()).toBe(1)
    // Let go of at rest, it stays.
    const still = line([200, 480], [260, 480], 6)
    const put = await fingers(p, [...still, ...Array.from({ length: 9 }, () => still.at(-1)!)])
    await rest(p)
    expect((await seen(p)).x - put.x).toBeCloseTo(0, 0)
    // A throw across its whole width ends with its edge at the glass's, and none past it.
    await fingers(p, line([60, 480], [400, 480], 6))
    await rest(p)
    expect((await seen(p)).left).toBeCloseTo(0, 0)
    // Thrown the other way and caught on the way.
    await fingers(p, line([300, 480], [180, 480], 6))
    await p.waitForTimeout(60)
    const caught = await fingers(p, [[[220, 480]]], { lift: false })
    await p.waitForTimeout(200)
    expect((await seen(p)).x, 'it stands under the finger').toBeCloseTo(caught.x, 0)
    await fingers(p, line([220, 480], [250, 480], 4).slice(1), { down: false, lift: false })
    expect((await seen(p)).x - caught.x).toBeCloseTo(30, 0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('past its edge a zoomed picture follows a finger less, and comes back; the way it has room it does not move', async () => {
  const p = await open()
  try {
    const fit = await seen(p)
    await fingers(p, apart(W / 2, H / 2, 100, 200))
    await rest(p)
    // To its left edge, then 200 more.
    await fingers(p, line([60, 480], [400, 480], 6))
    await rest(p)
    const edge = await seen(p)
    expect(edge.left).toBeCloseTo(0, 0)
    const held = await fingers(p, line([100, 480], [300, 560], 10), { lift: false })
    expect(held.left).toBeGreaterThan(60)
    expect(held.left).toBeLessThan(110)
    expect(held.y, 'it has room up and down').toBeCloseTo(edge.y, 0)
    await fingers(p, [[[300, 560]]], { down: false })
    await rest(p)
    expect((await seen(p)).left).toBeCloseTo(0, 0)
    // A turned phone: as large as it was, and still within the screen.
    await p.setViewportSize({ width: H, height: W })
    await expect.poll(async () => { const s = await seen(p); return s.left <= 1 && s.right >= H - 1 && s.w > fit.w }).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with reduced motion it zooms at once and stays where it is let go of', async () => {
  const p = await open(true)
  try {
    const fit = await seen(p)
    await twice(p, W / 2, fit.y)
    await p.waitForTimeout(50)
    expect((await seen(p)).w / fit.w).toBeCloseTo(FILL, 1)
    const lifted = await fingers(p, line([280, 480], [200, 480], 10))
    await p.waitForTimeout(200)
    expect((await seen(p)).x).toBeCloseTo(lifted.x, 0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: a click zooms the picture in one move about the pointer, and the next one takes it back', async () => {
  const p = await f.page({ width: 1280, height: 800 }, {}, { motion: true })
  try {
    await f.go(p, `#/c/${chat}`)
    await p.locator('.chat-history .media-open').first().click()
    const img = p.locator('.lightbox-stage img').first()
    await expect.poll(() => img.evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await rest(p)
    const fit = await seen(p), at = { x: Math.round(fit.x + fit.w / 5), y: Math.round(fit.y + 60) }
    /** What of the picture lies under the pointer, frame by frame, as a share of its width. */
    const under = () => img.evaluate(async (e, x) => {
      const all: Array<[number, number]> = []
      for (const t0 = performance.now(); performance.now() - t0 < 700;) { const r = e.getBoundingClientRect(); all.push([(x - r.left) / r.width, r.width]); await new Promise(requestAnimationFrame) }
      return all
    }, at.x)
    await p.mouse.move(at.x, at.y)
    for (const [what, width] of [['in', fit.w * 2], ['back', fit.w], ['in again', fit.w * 2]] as const) {
      await watchLeaps(p, '.lightbox-stage')
      const way = under()
      await p.mouse.click(at.x, at.y)
      const frames = await way, last = await seen(p)
      expect((await leaps(p)).found, what).toEqual([])
      expect(last.w, what).toBeCloseTo(width, 0)
      if (engine === 'chromium') expect(new Set(frames.map(([, w]) => Math.round(w))).size, `${what}: sizes on the way`).toBeGreaterThan(2)
      if (what !== 'back') for (const [share] of frames) expect(share, what).toBeCloseTo((at.x - fit.left) / fit.w, 1)
      else expect(Math.abs(last.x - fit.x) + Math.abs(last.y - fit.y)).toBeLessThan(1)
    }
    expect(await p.locator('.lightbox-stage > i').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

/** Whether the picture is on a layer of its own now. */
const lifted = (p: Page) => p.locator('.lightbox-stage img').first().evaluate((e) => getComputedStyle(e).willChange === 'transform')

test.skipIf(!behaviour)('a picture that moves is on a layer of its own from the first step until it rests', async () => {
  const p = await open()
  try {
    const rests = (what: string) => expect.poll(() => lifted(p), { message: what }).toBe(false)
    expect(await lifted(p), 'untouched').toBe(false)
    // One step of two fingers, which stay down longer than any rest lasts.
    await fingers(p, apart(W / 2, H / 2, 100, 130, 1), { lift: false })
    expect(await lifted(p), 'the first step').toBe(true)
    await p.waitForTimeout(400)
    expect(await lifted(p), 'held').toBe(true)
    expect((await fingers(p, apart(W / 2, H / 2, 130, 300), { down: false })).lifted, 'let go of').toBe(true)
    await rests('enlarged, at rest it is drawn at its size')
    expect((await fingers(p, line([280, 480], [200, 480], 6))).lifted, 'thrown').toBe(true)
    await p.waitForTimeout(250)
    expect(await lifted(p), 'on its way').toBe(true)
    await rests('come to rest')
    await twice(p, 200, H / 2)
    expect(await lifted(p), 'a double tap').toBe(true)
    await rests('at its fit')
    expect(await p.locator('.lightbox-stage img').first().evaluate((e) => (e as HTMLElement).style.transform)).toBe('')
  } finally { await p.context().close() }
}, 60_000)

// WebKit left the row it is drawn on past a whole px on the black, a line as wide as the picture (pinch.ts, HAIR).
test.skipIf(!behaviour)('no right or lower edge that is seen stands a hair past a whole px, at any step or at rest', async () => {
  const p = await open()
  try {
    const watch = () => p.locator('.lightbox-stage img').first().evaluate((e) => {
      const w = window as unknown as { hairs: string[]; steps: number }
      w.hairs = []; w.steps = 0
      const look = () => {
        const r = e.getBoundingClientRect()
        w.steps++
        for (const [name, at, view] of [['right', r.right, innerWidth], ['foot', r.bottom, innerHeight]] as const) if (at < view - 0.01 && at % 1 > 1 / 1024 && at % 1 < 1 / 20) w.hairs.push(`${name} ${at}`)
      }
      new MutationObserver(look).observe(e, { attributeFilter: ['style'] })
    })
    await watch()
    for (let i = 0; i < 4; i++) {
      await fingers(p, apart(W / 2 + i, H / 2 - i * 7.3, 100, 171.7 + i * 3.1, 40))
      await rest(p)
      await fingers(p, line([200, 480], [203.7, 431.3], 20))
      await rest(p)
      await fingers(p, apart(W / 2, H / 2, 200, 61.3 + i, 40))
      await rest(p)
    }
    const { hairs, steps } = await p.evaluate(() => { const { hairs, steps } = window as unknown as { hairs: string[]; steps: number }; return { hairs, steps } })
    expect(steps).toBeGreaterThan(300)
    expect(hairs, `of ${steps} steps`).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
