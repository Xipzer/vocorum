// Jump to present, as Discord does it: the view is put a little before the newest message, and then
// scrolls smoothly from there to the newest. Measured on Discord's own films. On a computer
// (60 fps) from far back: one frame to 2020 px above the newest message in a pane of 842, then a glide of
// about 550 ms that slows into place. On an iPhone: from far, one frame to 62 pt above it and a glide of
// 300 ms, eased in and out; from 2 screens or so, the whole way in the same 300 ms. His hand stops it at once.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let long = '', steps = '', newest = '', newestStep = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const a = await f.demo.kimaki.threads.create({ name: 'A long talk' }), b = await f.demo.kimaki.threads.create({ name: 'A long run of steps' })
  long = a.id
  steps = b.id
  for (let i = 0; i < 420; i++) newest = (await a.send(`Line ${i}\nThe second line of ${i}.`)).id
  for (let i = 0; i < 420; i++) newestStep = (await b.send(i % 12 === 11 ? `Answer ${i}\nWhat the last steps found.` : `-# ┣ shell _step ${i}_`)).id
}, 240_000)
afterAll(async () => { await f?.stop() })

const pane = (p: Page) => p.locator('.app > .chat .chat-history')
const fromEnd = (p: Page) => pane(p).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
const control = (p: Page) => p.locator('.present-button:visible, .present-bar button:visible').first()
const rest = (p: Page) => pane(p).evaluate((el) => new Promise<void>((done) => {
  let last = el.scrollTop, still = 0
  const tick = () => { still = el.scrollTop === last ? still + 1 : 0; last = el.scrollTop; if (still > 15) done(); else requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
}))
// Up by this many panes of his own scrolling.
async function up(p: Page, panes: number) {
  for (let left = panes; left > 0; left -= 0.8) {
    await pane(p).evaluate((el, by) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); el.scrollTop -= el.clientHeight * by }, Math.min(0.8, left))
    await p.waitForTimeout(60)
    // On a busy computer the older messages come after the next step: at the very top each page that comes calls for one more.
    await expect.poll(() => pane(p).evaluate((el) => el.scrollTop > el.clientHeight || !!el.querySelector('.channel-start')), { timeout: 15_000 }).toBe(true)
  }
  await rest(p)
}
type Frame = { t: number; left: number; empty: number; newest: boolean }
// Every frame from the press until the list has been still for a while: how far from its end, the most of the
// view with nothing drawn in it (messages and loading outlines both count as drawn), and whether the newest is in view.
const press = async (p: Page, last: string, touch: boolean, stopAt?: number) => {
  await pane(p).evaluate((el, { last, stopAt, touch }) => {
    const w = window as unknown as { filmed: Promise<Frame[]> }
    w.filmed = new Promise((resolve) => {
      const frames: Frame[] = []
      const height = el.scrollHeight
      let still = 0, moved = false, stopped = false
      const t0 = performance.now()
      const tick = () => {
        const view = el.getBoundingClientRect(), left = el.scrollHeight - el.clientHeight - el.scrollTop
        const drawn = [...el.querySelectorAll('[id^="m-"], .run, .history-skeleton, .day-divider, .history-edge, .channel-start')].map((n) => n.getBoundingClientRect()).filter((b) => b.height && b.bottom > view.top && b.top < view.bottom).sort((a, b) => a.top - b.top)
        let at = view.top, empty = 0
        for (const b of drawn) { empty = Math.max(empty, b.top - at); at = Math.max(at, b.bottom) }
        const row = document.getElementById(`m-${last}`)?.getBoundingClientRect()
        const before = frames.at(-1)
        moved ||= Boolean(before && (Math.abs(before.left - left) > 1 || el.scrollHeight !== height))
        still = before && moved && Math.abs(before.left - left) < 0.5 ? still + 1 : 0
        frames.push({ t: Math.round(performance.now() - t0), left: Math.round(left), empty: Math.round(empty), newest: Boolean(row && row.bottom <= view.bottom + 1 && row.top < view.bottom) })
        // His hand, once the glide has this far to go.
        if (stopAt !== undefined && !stopped && moved && left < stopAt && left > 4) {
          stopped = true
          if (touch) {
            // Drawn down by 40 px; one that does not move the list only holds the glide up (jump-finger).
            const target = el.querySelector('.message')!, pointer = (type: string) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: 400 }))
            const finger = (type: string, dy: number) => {
              const point = { identifier: 1, target, clientX: 200, clientY: 400 + dy }, on = type === 'touchend' ? [] : [point]
              target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: on, targetTouches: on, changedTouches: [point] }))
            }
            pointer('pointerdown'); finger('touchstart', 0); finger('touchmove', 40)
            el.scrollTop -= 40
            finger('touchend', 40); pointer('pointerup')
          } else el.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, bubbles: true, cancelable: true }))
        }
        if (still > 40 || performance.now() - t0 > 6000) resolve(frames)
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  }, { last, stopAt, touch })
  await (touch ? control(p).tap() : control(p).click())
  return p.evaluate(() => (window as unknown as { filmed: Promise<Frame[]> }).filmed)
}
// The glide alone: from the first frame after the press's own move (one frame, however far) to the end.
const glideOf = (frames: Frame[], far: boolean) => {
  const first = frames.findIndex((x, i) => i > 0 && Math.abs(x.left - frames[i - 1]!.left) > 1)
  const start = far ? first : first - 1
  return frames.slice(start, frames.findIndex((x, i) => i >= first && x.left <= 1) + 1)
}

const modes = [
  ['desktop', false, () => f.page('desktop')],
  ['phone app', true, () => f.page('phone', {}, { touch: true, ios: true })],
] as const
for (const [mode, touch, open] of modes) {
  const visit = async (id: string, last: string) => {
    const p = await open()
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${id}`)
    await pane(p).locator(`#m-${last}`).waitFor({ state: 'attached' })
    await expect.poll(() => pane(p).locator('.history-skeleton').count(), { timeout: 15_000 }).toBe(0)
    await rest(p)
    return p
  }
  test.skipIf(!behaviour)(`${mode}: from far back it lands a little before the newest message and glides the last of the way`, async () => {
    const p = await visit(long, newest)
    try {
      const height = await pane(p).evaluate((el) => el.clientHeight)
      for (let i = 0; i < 12 && await pane(p).locator('[id^="m-"]').count() < 280; i++) await up(p, 6)
      expect(await pane(p).locator('[id^="m-"]').count()).toBeGreaterThan(200)
      const frames = await press(p, newest, touch), glide = glideOf(frames, true)
      console.log('ARRIVE', JSON.stringify({ engine, mode, height, glide: glide.map((x) => [x.t - glide[0]!.t, x.left]), empty: Math.max(...frames.map((x) => x.empty)) }))
      // One frame takes him there, within what Discord leaves to go.
      const most = touch ? 62 : 2.4 * height
      expect(glide[0]!.left).toBeGreaterThan(most * 0.6)
      expect(glide[0]!.left).toBeLessThanOrEqual(Math.ceil(most) + 1)
      // Then only ever nearer, in steps, and at the end he is at the newest message and stays.
      for (const [i, x] of glide.entries()) if (i) expect(x.left).toBeLessThanOrEqual(glide[i - 1]!.left)
      expect(glide.length).toBeGreaterThan(4)
      expect(glide.at(-1)!.t - glide[0]!.t).toBeGreaterThan(touch ? 180 : 330)
      expect(glide.at(-1)!.t - glide[0]!.t).toBeLessThan(touch ? 480 : 800)
      expect(frames.at(-1)).toMatchObject({ newest: true })
      expect(frames.at(-1)!.left).toBeLessThanOrEqual(1)
      expect(await control(p).count()).toBe(0)
    } finally { await p.context().close() }
  }, 120_000)

  test.skipIf(!behaviour)(`${mode}: from a screen or two above it glides all the way; from many loaded screens it lands short too`, async () => {
    const p = await visit(long, newest)
    try {
      const height = await pane(p).evaluate((el) => el.clientHeight)
      await up(p, 1.6)
      const from = await fromEnd(p), near = glideOf(await press(p, newest, touch), false)
      console.log('NEAR', JSON.stringify({ engine, mode, height, from, glide: near.map((x) => [x.t - near[0]!.t, x.left]) }))
      expect(Math.abs(near[0]!.left - from)).toBeLessThanOrEqual(1)
      expect(Math.max(...near.slice(1).map((x, i) => near[i]!.left - x.left)), 'no frame that skips most of the way').toBeLessThan(from * 0.6)
      if (touch) expect(near.at(-1)!.t - near[0]!.t).toBeLessThan(480)
      await up(p, 6)
      expect(await pane(p).locator('[id^="m-"]').count()).toBeLessThanOrEqual(200)
      const far = glideOf(await press(p, newest, touch), true)
      expect(far[0]!.left).toBeLessThanOrEqual(Math.ceil(touch ? 62 : 2.4 * height) + 1)
      expect(far.length).toBeGreaterThan(4)
      expect(await fromEnd(p)).toBeLessThanOrEqual(1)
    } finally { await p.context().close() }
  }, 120_000)

  test.skipIf(!behaviour)(`${mode}: his hand on the list stops it where it is`, async () => {
    const p = await visit(long, newest)
    try {
      await up(p, 1.6)
      const from = await fromEnd(p)
      const frames = await press(p, newest, touch, from * 0.7), held = await fromEnd(p)
      expect(held).toBeGreaterThan(20)
      expect(held).toBeLessThan(from)
      await p.waitForTimeout(500)
      expect(Math.abs(await fromEnd(p) - held)).toBeLessThanOrEqual(1)
      expect(frames.at(-1)!.left).toBe(held)
    } finally { await p.context().close() }
  }, 120_000)

  test.skipIf(!behaviour)(`${mode}: over an agent's folded steps it is never blank on the way`, async () => {
    const p = await visit(steps, newestStep)
    try {
      for (let i = 0; i < 20 && await pane(p).evaluate((el) => el.scrollTop > 0 || !el.querySelector('.channel-start')); i++) await up(p, 3)
      const frames = await press(p, newestStep, touch)
      console.log('STEPS', JSON.stringify({ engine, mode, frames: frames.filter((_, i) => i % 3 === 0).map((x) => [x.t, x.left, x.empty]) }))
      expect(frames.filter((x) => x.empty > 120)).toEqual([])
      await expect.poll(() => fromEnd(p)).toBeLessThanOrEqual(1)
      expect(await control(p).count()).toBe(0)
    } finally { await p.context().close() }
  }, 120_000)
}
