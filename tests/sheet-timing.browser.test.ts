// How fast a phone's pop-up sheet comes and goes, as the iPhone app, filmed frame by frame (every
// animation frame, read in the page). Discord's iPhone app runs its sheets (the long-press message
// sheet, action sheets, the attach hold preview) about twice as fast as its drawers: 90% of the way
// up in about 110 ms, and off the screen in about 160 ms (measured from its films, item 92).
// Ours ran on the drawers' 440 ms clock, and
// a closing sheet was taken away while still 85% of the way down: its last 81 pt went in one frame.
// The + drawer already moves as Discord's does and keeps its clock.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold, engine } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

type Frame = { t: number; top: number | null }

// Every animation frame while `act` runs and for `ms` after: the frame's time and where the top
// of what `selector` finds is drawn (null when it is not on the page).
async function film(p: Page, selector: string, act: () => Promise<void>, ms: number): Promise<Frame[]> {
  await p.evaluate((selector) => {
    const w = window as unknown as { frames_: Frame[]; filming: boolean }
    w.frames_ = []
    w.filming = true
    const look = (t: number) => {
      w.frames_.push({ t, top: document.querySelector(selector)?.getBoundingClientRect().top ?? null })
      if (w.filming) requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }, selector)
  await act()
  await p.waitForTimeout(ms)
  return p.evaluate(() => {
    const w = window as unknown as { frames_: Frame[]; filming: boolean }
    w.filming = false
    return w.frames_
  })
}

// An opening, from the first frame it is drawn in: how far of the way up it is at each frame (0
// at `from`, 1 where it rests), when it first passes 90%, and when it comes to rest for good.
const opening = (frames: Frame[], from: number) => {
  const drawn = frames.filter((r) => r.top !== null)
  const rest = drawn.at(-1)!.top!
  // Its clock runs from the last frame it still stood at its start: a busy machine draws the first one or two late,
  // and that wait is told apart (`began`) from how fast it moves.
  const t0 = drawn[Math.max(0, drawn.findIndex((r) => from - r.top! > 0.5) - 1)]!.t
  const way = drawn.map((r) => ({ at: Math.round(r.t - t0), done: +((from - r.top!) / (from - rest)).toFixed(3) }))
  const ninety = way.find((w) => w.done >= 0.9)?.at ?? Infinity
  const still = drawn.findIndex((r, i) => drawn.slice(i).every((s) => Math.abs(s.top! - rest) < 0.5))
  return { way, ninety, began: Math.round(t0 - drawn[0]!.t), rested: Math.round(drawn[still]!.t - t0) }
}

async function openMessageSheet(p: Page) {
  const r = (await p.locator('.message').last().boundingBox())!
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + 60, y: r.y + 12 }] })
  await p.locator('.sheet-layer.phone .sheet').waitFor()
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone, as the app: the message sheet comes up as fast as Discord\'s, and goes all the way down before it is taken away', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  // On a phone the sheet moves: its motion is what is measured here.
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-history .message').last().waitFor()
    await p.waitForTimeout(300)
    const view = await p.evaluate(() => innerHeight)

    // Opening: it rises from under the screen's foot, 90% of the way within 150 ms of its first
    // frame (Discord: 109 ms; it was 211), and stands still at its place by 400 ms.
    const open = opening(await film(p, '.sheet-layer.phone .sheet', () => openMessageSheet(p), 900), view)
    console.log('open', JSON.stringify(open))
    expect.soft(open.began, 'opening: it stood at its start for').toBeLessThanOrEqual(150)
    expect.soft(open.ninety, 'opening: 90% of the way up at').toBeLessThanOrEqual(150)
    expect.soft(open.rested, 'opening: at rest at').toBeLessThanOrEqual(400)
    await p.waitForTimeout(300)

    // Closing, as on a phone: there the slide down starts some 250 ms after the tap (iOS runs it
    // once the busy page has handed it over), and the sheet was taken away on a clock started at
    // the tap, at 85% of the way down. Here its motions, started by the tap, wait as long before
    // they run. The sheet still goes all the way down, its last frame at 95% of the way or further,
    // and is gone within 260 ms of its first frame going down.
    const rest = await p.locator('.sheet-layer.phone .sheet').evaluate((el) => el.getBoundingClientRect().top)
    await p.evaluate(() => window.addEventListener('pointerdown', () => {
      const late = document.querySelector('.sheet-layer.phone')?.getAnimations({ subtree: true }) ?? []
      for (const a of late) a.pause()
      setTimeout(() => { for (const a of late) a.play() }, 250)
    }, { once: true }))
    const close = await film(p, '.sheet-layer.phone .sheet', () => p.touchscreen.tap(200, 100), 900)
    const going = close.filter((r) => r.top !== null && r.top > rest + 0.5)
    const gone = close.find((r) => r.top === null)
    expect(gone, 'the sheet was taken away').toBeTruthy()
    expect(going.length).toBeGreaterThan(2)
    const last = (going.at(-1)!.top! - rest) / (view - rest)
    const way = going.map((r) => ({ at: Math.round(r.t - going[0]!.t), done: +((r.top! - rest) / (view - rest)).toFixed(3) }))
    console.log('close', JSON.stringify({ way, gone: Math.round(gone!.t - going[0]!.t) }))
    expect.soft(last, 'closing: how far down its last frame was').toBeGreaterThanOrEqual(0.95)
    expect.soft(gone!.t - going[0]!.t, 'closing: gone at').toBeLessThanOrEqual(260)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('phone, as the app: the + drawer keeps the drawers\' clock, 90% of the way up at about 210 ms as Discord\'s', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-history .message').last().waitFor()
    await p.waitForTimeout(300)
    const view = await p.evaluate(() => innerHeight)
    const open = opening(await film(p, '.attach-sheet', () => p.getByRole('button', { name: 'Add to message' }).tap(), 900), view)
    console.log('drawer', JSON.stringify(open))
    expect.soft(open.ninety, 'the drawer: 90% of the way up at').toBeGreaterThanOrEqual(180)
    expect.soft(open.ninety, 'the drawer: 90% of the way up at').toBeLessThanOrEqual(245)
  } finally {
    await p.context().close()
  }
}, 60_000)
