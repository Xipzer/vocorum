// Swipe to reply, as Discord's iPhone app has it, on the iPhone and iPad apps and a
// phone's browser: a finger drawn right to left on a message moves the row with it and uncovers a
// reply arrow at its end; past the catch point a haptic and the arrow fills; let go, the row springs
// back and the message box is a reply to that message, its bar shown and the box focused. Short of
// the point it springs back and nothing else. A leftward swipe on a chat never pulls in the member
// list (Members only from the header). It does not fight the list's scroll, a held press (the
// message menu) or a selection.
// FOLD_ENGINE=webkit runs it in WebKit; FOLD_WEB=<dist> against another build.
// REPLY_FILM=<dir> keeps a picture of every 50 ms of one swipe and its return.

import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold, type Size } from './fold-kit.ts'
import { longer } from './painted-frames.ts'

let f: Fold
let chat: string
const FILM = process.env['REPLY_FILM']
const MODES: ReadonlyArray<readonly [string, Size, boolean]> = [['iPhone app', 'phone', true], ['a phone browser', 'phone', false], ['iPad app', { width: 1024, height: 768 }, true]]

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  const ch = await f.demo.kimaki.threads.create({ name: 'Swipe replies' })
  for (let i = 0; i < 10; i++) await ch.send(`Note ${i}\nA second line, so the chat fills the screen.`)
  await ch.send('Reply to this one, please.')
  await ch.send('The last note.')
  chat = ch.id
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// One finger on the row, as the page's own touch events (WebKit makes its touches the old way, as
// lists): down at `from` px in from its right, moved by dx, dy over `steps` moves, lifted or not.
const swipe = (row: Locator, { dx, dy = 0, from = 40, steps = 12, ms = 240, lift = true, at: put }: { at?: { x: number; y: number }; dx: number; dy?: number; from?: number; steps?: number; ms?: number; lift?: boolean }) => row.evaluate(async (r, { dx, dy, from, steps, ms, lift, put }) => {
  const b = r.getBoundingClientRect(), x = put?.x ?? b.right - from, y = put?.y ?? b.top + Math.min(b.height / 2, 24)
  const target = document.elementFromPoint(x, y)!
  const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
  const old = (() => { try { new Touch({ identifier: 1, target, clientX: 0, clientY: 0 }); return false } catch { return true } })()
  const touch = (cx: number, cy: number) => old ? doc.createTouch!(window, target, 1, cx, cy, cx, cy) : new Touch({ identifier: 1, target, clientX: cx, clientY: cy })
  const list = (t: Touch[]) => (old ? doc.createTouchList!(...t) : t) as unknown as Touch[]
  const fire = (type: string, t: Touch[], c: Touch[]) => target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list(t), targetTouches: list(t), changedTouches: list(c) }))
  const point = (type: string, cx: number, cy: number) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 41, pointerType: 'touch', isPrimary: true, clientX: cx, clientY: cy }))
  point('pointerdown', x, y)
  fire('touchstart', [touch(x, y)], [touch(x, y)])
  let at = touch(x, y), ax = x, ay = y
  for (let i = 1; i <= steps; i++) {
    await new Promise(res => setTimeout(res, ms / steps))
    ax = x + (dx * i) / steps; ay = y + (dy * i) / steps
    at = touch(ax, ay)
    point('pointermove', ax, ay)
    fire('touchmove', [at], [at])
  }
  const end = () => { point('pointerup', ax, ay); fire('touchend', [], [at]) }
  if (lift) end()
  else (window as unknown as { __lift?: () => void }).__lift = end
}, { dx, dy, from, steps, ms, lift, put })
const liftFinger = (p: Page) => p.evaluate(() => { const w = window as unknown as { __lift?: () => void }; w.__lift?.(); delete w.__lift })

async function open(size: Size, ios: boolean) {
  const p = await f.page(size, { theme: 'dark' }, { touch: true, ios })
  await p.addInitScript(() => {
    const w = window as unknown as { __buzz: unknown[] }
    w.__buzz = []
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (pattern: unknown) => { w.__buzz.push(pattern); return true } })
  })
  await f.go(p, `#/c/${chat}`)
  const row = p.locator('.chat-history .message', { hasText: 'Reply to this one' })
  await row.waitFor()
  await row.scrollIntoViewIfNeeded()
  await p.waitForTimeout(300)
  return { p, row }
}
const shift = (row: Locator) => row.evaluate(r => Math.round(r.getBoundingClientRect().left - (r.parentElement?.getBoundingClientRect().left ?? 0)))
const buzzes = (p: Page) => p.evaluate(() => (window as unknown as { __buzz: unknown[] }).__buzz.length)
const replying = (p: Page) => p.locator('.footer-line', { hasText: 'Replying to' })
const members = (p: Page) => p.locator('.members-panel')

for (const [mode, size, ios] of MODES) {
  test.skipIf(!ready)(`${mode}: a swipe past the point follows the finger, uncovers the arrow with a haptic, and on the lift springs back into a reply`, async () => {
    const { p, row } = await open(size, ios)
    try {
      const rest = await shift(row)
      // Held mid-swipe: the row is where the finger has it, the arrow full at its end, felt once.
      await swipe(row, { dx: -110, lift: false })
      await p.waitForTimeout(100)
      const mid = await row.evaluate(r => {
        const arrow = r.querySelector('.reply-swipe')
        return { armed: r.hasAttribute('data-reply-armed'), arrow: arrow ? Number(getComputedStyle(arrow).opacity) : null, right: arrow ? Math.round(innerWidth - arrow.getBoundingClientRect().right) : null }
      })
      expect.soft({ moved: rest - (await shift(row)) >= 64, armed: mid.armed, arrowShown: (mid.arrow ?? 0) > 0.9 }, JSON.stringify(mid)).toEqual({ moved: true, armed: true, arrowShown: true })
      expect.soft(await buzzes(p), 'one haptic at the catch point').toBe(1)
      expect.soft(await members(p).count(), 'no member list').toBe(0)
      // The lift: the same touch ends where it is.
      await liftFinger(p)
      await replying(p).waitFor({ timeout: 3000 }).catch(() => {})
      expect.soft(await replying(p).innerText().catch(() => ''), 'the reply bar').toMatch(/Replying to/)
      expect.soft(await p.evaluate(() => document.activeElement?.matches('.chat textarea') ?? false), 'the box focused').toBe(true)
      await expect.poll(() => shift(row), { timeout: 2000 }).toBe(rest)
      await expect.poll(() => row.locator('.reply-swipe').count(), { timeout: 2000 }).toBe(0)
      expect.soft({ menus: await p.locator('.sheet[role=menu]').count(), members: await members(p).count() }).toEqual({ menus: 0, members: 0 })
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${mode}: the knob of what is selected in the box keeps its finger, over a message too`, async () => {
    const { p } = await open(size, ios)
    try {
      const box = p.locator('.composer textarea').first()
      // Scrolled up a little, words of a message reach down to the box.
      await p.locator('.chat-history').evaluate((el) => el.scrollBy({ top: -60, behavior: 'instant' }))
      await p.waitForTimeout(300)
      await box.fill('Words to select')
      await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 10))
      const at = await box.evaluate((el) => {
        const line = el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop), list = document.querySelector('.chat-history')!.getBoundingClientRect()
        return { x: el.getBoundingClientRect().left + 100, y: Math.max(line - 42, list.bottom - 6), top: line }
      })
      expect(at.top - at.y, 'it lies at the knob').toBeLessThanOrEqual(44)
      const under = await p.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.message[data-reply]')?.id, at)
      expect(under, 'and on a message').toBeTruthy()
      const last = p.locator(`#${under}`)
      const rest = await shift(last)
      await swipe(last, { at, dx: -90, lift: false })
      expect.soft(await shift(last)).toBe(rest)
      await liftFinger(p)
      // Held still there it opens no menu either.
      await swipe(last, { at, dx: 0, ms: 700 })
      expect.soft(await p.locator('.sheet[role=menu]').count()).toBe(0)
      expect.soft(await replying(p).count()).toBe(0)
      // Nothing selected, it is the message's again.
      await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3))
      await swipe(last, { at, dx: -110 })
      await replying(p).waitFor({ timeout: 3000 })
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${mode}: short of the point it springs back and nothing else; up and down is the list's; a selection keeps its touch`, async () => {
    const { p, row } = await open(size, ios)
    try {
      const rest = await shift(row)
      await swipe(row, { dx: -40 })
      await expect.poll(() => shift(row), { timeout: 2000 }).toBe(rest)
      expect.soft({ reply: await replying(p).count(), buzz: await buzzes(p), members: await members(p).count() }, 'short').toEqual({ reply: 0, buzz: 0, members: 0 })
      // Mostly down, a little left: the list's scroll, the row stays put.
      await swipe(row, { dx: -60, dy: 140, lift: false })
      expect.soft(await shift(row), 'a scroll moves no row sideways').toBe(rest)
      await liftFinger(p)
      await row.scrollIntoViewIfNeeded()
      // A selection on the screen: the touch is the selection's.
      await row.evaluate(r => { const range = document.createRange(); range.selectNodeContents(r.querySelector('.content, .markdown, p') ?? r); const s = getSelection()!; s.removeAllRanges(); s.addRange(range) })
      await swipe(row, { dx: -120 })
      await p.waitForTimeout(300)
      expect.soft({ reply: await replying(p).count(), moved: (await shift(row)) !== rest }, 'with a selection').toEqual({ reply: 0, moved: false })
      await p.evaluate(() => getSelection()?.removeAllRanges())
      // A leftward swipe on the chat, between and on messages, never pulls the member list in.
      await swipe(p.locator('.chat-history'), { dx: -260, from: 30 })
      await p.waitForTimeout(500)
      expect.soft(await members(p).count(), 'no member list from a swipe').toBe(0)
    } finally { await p.context().close() }
  }, 60_000)
}

// Its way back is the browser's own move, which on a busy page begins late. A timer of its length put the row back in one
// frame there, and the arrow went in one frame everywhere.
test.skipIf(!ready)('let go, the row and its arrow go back together, a busy page or not, and a finger takes the row on its way', async () => {
  const { p, row } = await open('phone', true)
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    const rest = await shift(row)
    await swipe(row, { dx: -50, lift: false })
    // Chromium begins the way back at the next frame it draws, so a page held up shows all of it, late. WebKit's clock runs on
    // meanwhile and the row is home when the page is free again: there it is read on a page that is not held up.
    const seen = await row.evaluate(async (r, held) => {
      const w = window as unknown as { __lift: () => void }, home = r.parentElement!.getBoundingClientRect().left, frames: Array<{ x: number; arrow: number }> = []
      w.__lift()
      const busy = performance.now() + held
      while (performance.now() < busy) { /* what a phone does as a chat comes in */ }
      for (let i = 0; i < 40; i++) {
        await new Promise(requestAnimationFrame)
        const arrow = r.querySelector('.reply-swipe')
        frames.push({ x: r.getBoundingClientRect().left - home, arrow: arrow ? Number(getComputedStyle(arrow).opacity) : -1 })
      }
      return frames
    }, engine === 'chromium' ? 330 : 0)
    const way = seen.filter((s) => s.x < rest - 3 && s.x > rest - 47)
    expect(way.length, `on its way back: ${JSON.stringify(seen.slice(0, 12))}`).toBeGreaterThan(2)
    expect(way.some((s) => s.arrow > 0.1 && s.arrow < 0.7), `the arrow goes with it: ${JSON.stringify(seen.slice(0, 12))}`).toBe(true)
    await expect.poll(() => row.locator('.reply-swipe').count()).toBe(0)
    // Caught a quarter of its time into the way back, whatever that time is.
    await swipe(row, { dx: -60, lift: false })
    const half = await row.evaluate((r) => {
      (window as unknown as { __lift: () => void }).__lift()
      for (const a of r.getAnimations({ subtree: true })) { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().duration) / 4 }
      return Math.round(r.getBoundingClientRect().left - r.parentElement!.getBoundingClientRect().left)
    })
    expect(half).toBeLessThan(rest - 8)
    await swipe(row, { dx: -30, steps: 3, ms: 30, lift: false })
    expect(Math.abs((await shift(row)) - (half - 30)), `from ${half}`).toBeLessThanOrEqual(2)
    await liftFinger(p)
    await expect.poll(() => shift(row)).toBe(rest)
  } finally { await p.context().close() }
}, 60_000)

// The chat goes up by the bar of the reply as the row he swiped springs back: the row has both ways at once.
test.skipIf(!ready)('past the point it springs back while the chat goes up with the bar of the reply', async () => {
  const { p, row } = await open('phone', true)
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.waitForTimeout(1500)
    // Slow enough to be seen on a machine that is busy.
    await p.addStyleTag({ content: ':root { --move: 1200ms !important }' })
    await longer(p, 8)
    await swipe(row, { dx: -110, lift: false })
    const seen = await row.evaluate(async (r) => {
      const at = () => { const { left, top } = r.getBoundingClientRect(); return { x: Math.round(left), y: Math.round(top) } }, frames = [at()], over = performance.now() + 2500
      ;(window as unknown as { __lift: () => void }).__lift()
      while (performance.now() < over) { await new Promise(requestAnimationFrame); frames.push(at()) }
      return frames
    })
    const from = seen[0]!, to = seen.at(-1)!, told = JSON.stringify(seen.filter((_, i) => i % 6 === 0))
    expect(to.y, told).toBeLessThan(from.y - 20)
    expect(seen.filter(({ x }) => x > from.x + 3 && x < to.x - 3).length, told).toBeGreaterThan(2)
    expect(seen.filter(({ y }) => y < from.y - 1 && y > to.y + 1).length, told).toBeGreaterThan(2)
  } finally { await p.context().close() }
}, 60_000)

// A picture every 50 ms of one swipe past the point and its return, for the film beside Discord's.
test.skipIf(!ready || !FILM || engine !== 'chromium')('film: one swipe to reply, every 50 ms', async () => {
  const { p, row } = await open('phone', true)
  try {
    fs.mkdirSync(FILM!, { recursive: true })
    const b = (await row.boundingBox())!
    const clip = { x: 0, y: Math.max(0, b.y - 40), width: 390, height: b.height + 80 }
    const c = await p.context().newCDPSession(p)
    let n = 0
    const snap = async () => {
      const { data } = await c.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } })
      fs.writeFileSync(path.join(FILM!, `reply-${String(n++).padStart(3, '0')}.png`), Buffer.from(data, 'base64'))
    }
    const moving = swipe(row, { dx: -120, steps: 16, ms: 400 })
    for (let t = 0; t < 1000; t += 50) { await snap(); await p.waitForTimeout(50) }
    await moving
    await c.detach()
  } finally { await p.context().close() }
}, 60_000)

// The lift's own click is not a tap on the row, but the next tap is his: for 0.4 s after a swipe the app
// ate it, so a tap on the reply bar's Cancel right after swiping by mistake did nothing.
test.skipIf(!ready)('a tap straight after a swipe is heard', async () => {
  const { p, row } = await open('phone', true)
  try {
    await swipe(row, { dx: -110 })
    const cancel = p.locator('.footer-line', { hasText: 'Replying to' }).getByRole('button').last()
    await cancel.waitFor({ timeout: 3000 })
    const at = await cancel.evaluate((b) => {
      // Up where it goes: on its way there it is in another place by the time the finger is down.
      for (const way of b.closest('.chat-foot')!.getAnimations({ subtree: true })) if (Number.isFinite(way.effect!.getComputedTiming().endTime)) way.finish()
      const r = b.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    await p.touchscreen.tap(at.x, at.y)
    await expect.poll(() => replying(p).count(), { timeout: 1500 }).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
