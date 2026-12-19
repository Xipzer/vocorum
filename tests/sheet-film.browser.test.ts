// The long-press message sheet against Discord's, frame by frame from film 1 (12 Dec,
// evidence/astra-film-01-2026-12-12: both apps on the same iPhone, four opens and closes of
// Discord's message sheet, five of ours; rows X073 X074 X075 X076 X077).
// - Coming up, Discord's drawn frames are 26/43/59/72/80/88/95/98% of the way, then it passes its
//   place by about 2.3% and settles back. Ours were a frame ahead (37/52/65/76%: on the iPhone the
//   first frame drawn is the curve's second) and passed by 1.2%.
// - Going, Discord's are 3/15/30/45/59/70/80%, off the screen at about 150 ms; ours started 8-20%
//   down, with no ease in.
// - A finger held on a message: Discord lights its row about 270 ms before the sheet comes; ours
//   showed nothing until the sheet.
// - A finger on the dim: the sheet goes as it lifts, not as it comes down.
// What is proved where (batch380 F1):
// - The curve tests read the animations paused at chosen times: they check the timing curves
//   (--popsheet-in-ease, --popsheet-out-ease) against the film's numbers, which the curves were
//   fitted to, at an ideal 60 Hz. The iPhone's first drawn frame being the curve's second is taken
//   from the film, not measured here. They say nothing of what a busy page draws.
// - The drawn-frame tests let the motion run and read the sheet in every frame the page draws
//   (drawn-frames.ts): how many it draws, the gaps between them, how soon after the finger, and
//   each one's place against its curve. A page that stalls must fail them, and its case says so.
// Neither is the iPhone: the touches are the page's own events, not the browser's touch pipeline.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { judge, stall, startFilm, stopFilm } from './drawn-frames.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const FRAME = 1000 / 60

async function phone(): Promise<{ p: Page }> {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-history .message').last().waitFor()
  await p.waitForTimeout(300)
  return { p }
}

// A finger, sent from the page as a phone's events (pointer, then touch), so it runs in WebKit, the
// iPhone's engine, as in Chromium. It lifts where it came down: a touch's events keep its first target.
// WebKit has no Touch constructor off a real touch screen: the event carries its points as a TouchEvent would.
const touch = (p: Page, type: 'touchStart' | 'touchEnd', x = 0, y = 0) => p.evaluate(({ type, x, y }) => {
  const w = window as unknown as { finger?: { el: Element; x: number; y: number } }
  const down = type === 'touchStart'
  if (down) w.finger = { el: document.elementFromPoint(x, y)!, x, y }
  const { el, x: fx, y: fy } = w.finger!
  const point = { identifier: 1, target: el, clientX: fx, clientY: fy, pageX: fx, pageY: fy, screenX: fx, screenY: fy }
  el.dispatchEvent(new PointerEvent(down ? 'pointerdown' : 'pointerup', { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: fx, clientY: fy, button: 0, buttons: down ? 1 : 0 }))
  const t = new Event(down ? 'touchstart' : 'touchend', { bubbles: true, cancelable: true, composed: true })
  Object.assign(t, { touches: down ? [point] : [], targetTouches: down ? [point] : [], changedTouches: [point] })
  el.dispatchEvent(t)
}, { type, x, y })

// Where the sheet's top is drawn with every animation on the layer at `t` ms.
const sheetAt = (p: Page, t: number) => p.evaluate((t) => {
  const layer = document.querySelector('.sheet-layer.phone')
  for (const a of layer?.getAnimations({ subtree: true }) ?? []) { a.pause(); a.currentTime = t }
  return layer?.querySelector('.sheet')?.getBoundingClientRect().top ?? null
}, t)

test.skipIf(!behaviour)('phone, as the app, the curve: the message sheet\'s rise gives Discord\'s drawn frames from its second, and passes its place as far', async () => {
  const { p } = await phone()
  try {
    // Every animation is held at its start as the sheet is drawn, then read at each frame's time.
    await p.evaluate(() => new MutationObserver(() => { for (const a of document.getAnimations()) a.pause() }).observe(document.body, { childList: true, subtree: true }))
    const r = (await p.locator('.message').last().boundingBox())!
    await touch(p, 'touchStart', r.x + 60, r.y + 12)
    await p.locator('.sheet-layer.phone .sheet').waitFor()
    // Where it rests: its curve's end (the animation is still there to be read: past its end it is not).
    const from = (await sheetAt(p, 0))!, rest = (await sheetAt(p, 359.9))!
    const way = async (t: number) => +((from - (await sheetAt(p, t))!) / (from - rest)).toFixed(3)
    // The iPhone draws the curve's second frame first: Discord's first eight drawn frames.
    const discord = [0.26, 0.43, 0.59, 0.72, 0.80, 0.88, 0.95, 0.98]
    const ours: number[] = []
    for (let k = 0; k < discord.length; k++) ours.push(await way((k + 2) * FRAME))
    console.log('open', JSON.stringify({ ours, discord }))
    for (let k = 0; k < discord.length; k++) expect(Math.abs(ours[k]! - discord[k]!), `drawn frame ${k + 1}`).toBeLessThanOrEqual(0.04)
    let past = 0
    for (let t = 150; t <= 350; t += 10) past = Math.max(past, await way(t))
    expect(past, 'how far past its place').toBeGreaterThanOrEqual(1.018)
    expect(past, 'how far past its place').toBeLessThanOrEqual(1.03)
    expect(await way(350)).toBeCloseTo(1, 2)
    await touch(p, 'touchEnd')
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('phone, as the app, the curve: a finger on the dim closes the message sheet as it lifts, easing in as Discord\'s', async () => {
  const { p } = await phone()
  try {
    const r = (await p.locator('.message').last().boundingBox())!
    await touch(p, 'touchStart', r.x + 60, r.y + 12)
    await p.locator('.sheet-layer.phone .sheet').waitFor()
    await touch(p, 'touchEnd')
    await expect.poll(() => p.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0)
    const rest = (await p.locator('.sheet-layer.phone .sheet').evaluate((el) => el.getBoundingClientRect().top))
    const view = await p.evaluate(() => innerHeight)
    // Down on the dim, and held: the sheet stays where it is.
    await touch(p, 'touchStart', 200, 100)
    await p.waitForTimeout(250)
    expect(await p.locator('.sheet-layer.phone').evaluate((el) => (el as HTMLElement).dataset['leaving'] ?? null)).toBeNull()
    expect(await p.locator('.sheet-layer.phone .sheet').evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(rest, 0)
    // Every animation it starts is held at its start, then read at each frame's time.
    await p.evaluate(() => {
      const hold = () => { for (const a of document.querySelector('.sheet-layer.phone')?.getAnimations({ subtree: true }) ?? []) a.pause() }
      window.addEventListener('pointerup', () => { hold(); requestAnimationFrame(hold) }, { once: true })
    })
    await touch(p, 'touchEnd')
    await expect.poll(() => p.locator('.sheet-layer.phone').evaluate((el) => (el as HTMLElement).dataset['leaving'] ?? null)).not.toBeNull()
    await expect.poll(() => p.evaluate(() => document.querySelector('.sheet-layer.phone')?.getAnimations({ subtree: true }).length ?? 0)).toBeGreaterThan(0)
    const down = async (t: number) => +(((await sheetAt(p, t))! - rest) / (view - rest)).toFixed(3)
    const discord = [0.03, 0.15, 0.30, 0.45, 0.59, 0.70, 0.80]
    const ours: number[] = []
    for (let k = 0; k < discord.length; k++) ours.push(await down((k + 1) * FRAME))
    console.log('close', JSON.stringify({ ours, discord }))
    for (let k = 0; k < discord.length; k++) expect(Math.abs(ours[k]! - discord[k]!), `drawn frame ${k + 1}`).toBeLessThanOrEqual(0.04)
    expect(await down(160), 'off the screen by').toBeGreaterThanOrEqual(0.98)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('phone, as the app: a finger held on a message lights its row before the sheet comes, and a tap never does', async () => {
  const { p } = await phone()
  try {
    const row = p.locator('.chat-history .message:not(.needs)').last()
    // On its words: its author's name opens their profile.
    const b = (await row.locator('.markdown').first().boundingBox())!
    const r = { x: b.x + b.width / 2 - 60, y: b.y + b.height / 2 - 12 }
    const lit = () => row.evaluate((el) => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)')
    // A tap: down and up within 120 ms.
    await touch(p, 'touchStart', r.x + 60, r.y + 12)
    await p.waitForTimeout(100)
    expect(await lit(), 'a tap, held 100 ms').toBe(false)
    await touch(p, 'touchEnd')
    await p.waitForTimeout(300)
    expect(await lit(), 'after a tap').toBe(false)
    expect(await p.locator('.sheet-layer').count(), 'a tap on its words opens nothing').toBe(0)
    // A hold: lit by 320 ms, before the sheet at 500 ms.
    await touch(p, 'touchStart', r.x + 60, r.y + 12)
    await p.waitForTimeout(150)
    expect(await lit(), 'held 150 ms').toBe(false)
    await p.waitForTimeout(170)
    expect(await p.locator('.sheet-layer.phone').count()).toBe(0)
    expect(await lit(), 'held 320 ms').toBe(true)
    await p.locator('.sheet-layer.phone .sheet').waitFor()
    await touch(p, 'touchEnd')
    await expect.poll(lit).toBe(false)
  } finally {
    await p.context().close()
  }
}, 60_000)

for (const slow of [false, true]) test.skipIf(!behaviour)(`phone, as the app, drawn frames: the message sheet's rise and fall are drawn frame by frame where the curve says${slow ? ', and a page that stalls fails it' : ''}`, async () => {
  const { p } = await phone()
  try {
    const r = (await p.locator('.message').last().boundingBox())!
    if (slow) await stall(p)
    const sheet = '.sheet-layer.phone .sheet'
    // The rise, from the hold to its rest. It is set off by the hold, not by an input.
    await startFilm(p, sheet)
    await touch(p, 'touchStart', r.x + 60, r.y + 12)
    await p.locator(sheet).waitFor()
    await touch(p, 'touchEnd')
    await p.waitForTimeout(700)
    const upFilm = await stopFilm(p)
    const box = await p.locator(sheet).evaluate((el) => { const b = el.getBoundingClientRect(); return { top: b.top, height: b.height, travel: innerHeight - b.top } })
    // The fall, from a finger on the dim.
    await startFilm(p, sheet)
    await touch(p, 'touchStart', 200, 100)
    await touch(p, 'touchEnd')
    await p.locator(sheet).waitFor({ state: 'detached' })
    const downFilm = await stopFilm(p)
    // Both move the sheet over the height it shows, from the screen's foot to its rest (--half-rise):
    // 0 at the foot, 1 at rest, and the other way going.
    const rise = judge(upFilm.map((d) => ({ ...d, input: null })), 360, (d) => 1 - (d.rect!.top - box.top) / box.travel)
    const fall = judge(downFilm, 160, (d) => (d.rect!.top - box.top) / box.travel)
    console.log(slow ? 'stalled' : 'drawn', JSON.stringify({ rise, fall }))
    if (slow) {
      expect(rise.ok, 'a stalled rise is caught').toBe(false)
      expect(fall.ok, 'a stalled fall is caught').toBe(false)
    } else {
      expect(rise).toMatchObject({ ok: true })
      expect(fall).toMatchObject({ ok: true })
    }
  } finally {
    await p.context().close()
  }
}, 60_000)
