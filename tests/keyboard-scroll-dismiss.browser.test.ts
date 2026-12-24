// Item 66: with the keyboard up, a drag of the chat by his finger that scrolls the list sends the
// keyboard down, as Discord's iPhone and iPad apps do (their list's keyboard dismissal is on drag):
// in either direction, from the first frame the list scrolls, without waiting for the finger to
// reach the keyboard, and the keyboard then goes by itself, so lifting the finger early changes
// nothing. Where the list cannot scroll the finger's way (at the newest message, a drag up), a
// drag up or down past the gesture slop does the same; a sideways swipe never does. The message
// box lets go of its focus (the app's shell takes the keyboard down with it), and the drag is
// timed as a kb-dismiss-scroll gesture (web/src/perf.ts). A tap on the list is no drag and sets
// nothing off; a drag inside the box, a wheel on a desktop and a drag with a hardware keyboard (no
// keyboard on the screen) keep the box's focus. The phone and the iPad run as the app (fold-kit's
// ios page, the keyboard faked as the app reports it), in Chromium: WebKit has no touch to drive here.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { CDPSession, Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  thread = await f.demo.kimaki.threads.create({ name: 'A long chat to scroll with the keyboard up' })
  for (let i = 0; i < 40; i++) await thread.send(`Entry ${i}\nThe second line of entry ${i}.\nAnd a third line, so the chat runs several screens.`)
}, 240_000)
afterAll(async () => { if (ready) await f.stop() })

const IPAD = { width: 1376, height: 1032 }
const sizes = [['phone', 'phone'], ['iPad', IPAD]] as const

async function open(size: 'phone' | typeof IPAD | 'desktop') {
  const p = size === 'desktop' ? await f.page('desktop') : await f.page(size, {}, { touch: true, ios: true })
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.app .chat .chat-history .message').last().waitFor()
  if (size !== 'desktop') await p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
  await p.waitForTimeout(300)
  return p
}
// What the app says before a keyboard move: its height on the screen (0: down, or a hardware keyboard).
const say = (p: Page, keyboard: number) => p.evaluate((k) => { const r = document.documentElement; r.dataset['kbAt'] = String(Date.now()); r.style.setProperty('--kb-duration', '60ms'); r.style.setProperty('--kb-height', `${k}px`); r.style.setProperty('--kb-cover', `${k}px`); r.dataset['kb'] = k ? 'open' : 'closed'; window.dispatchEvent(new Event('vocorum:viewport')) }, keyboard)
const frames = (p: Page, n: number) => p.evaluate((n) => new Promise<void>((done) => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step() }), n)
const focusBox = async (p: Page, keyboard: number) => {
  await p.locator('.app .chat .composer textarea').evaluate((el: HTMLTextAreaElement) => el.focus())
  await say(p, keyboard)
  await p.waitForTimeout(300)
}
const boxFocused = (p: Page) => p.evaluate(() => document.activeElement === document.querySelector('.app .chat .composer textarea'))
const dismissals = (p: Page) => p.evaluate(() => (window as unknown as { perfLog(): { feel: Array<{ kind: string }> } }).perfLog().feel.filter((r) => r.kind === 'kb-dismiss-scroll').length)
// What he sees of the list: kept at its end it stays as the keyboard lifted it, its top under the header.
const list = async (p: Page) => {
  const box = (await p.locator('.app .chat .chat-history').boundingBox())!, header = (await p.locator('.app .chat .chat-header').boundingBox())!, y = Math.max(box.y, header.y + header.height)
  return { ...box, y, height: box.y + box.height - y }
}

// One finger along the points, a frame between moves (none for a flick). After each move: the list's
// scroll and whether the box still has the focus, all before the finger lifts.
async function drag(p: Page, cdp: CDPSession, points: Array<{ x: number; y: number }>, flick = false) {
  const read = () => p.evaluate(() => ({ top: document.querySelector('.app .chat .chat-history')!.scrollTop, focused: document.activeElement === document.querySelector('.app .chat .composer textarea') }))
  const steps = [await read()]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [points[0]!] })
  for (const point of points.slice(1)) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] })
    if (!flick) {
      await frames(p, 1)
      steps.push(await read())
    }
  }
  // The finger is still down: three frames more, then what it left.
  for (let i = 0; i < 3; i++) {
    await frames(p, 1)
    steps.push(await read())
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  return steps
}
const line = (x: number, from: number, to: number, n = 12) => Array.from({ length: n + 1 }, (_, k) => ({ x, y: from + ((to - from) * k) / n }))

// The box lets go within the keyboard's lead (keyboard.ts keyboardLeads: the box sets off, the blur
// two frames later) of the first frame the list scrolled, while the finger is still down.
function letGoOnFirstScroll(steps: Array<{ top: number; focused: boolean }>) {
  const seen = JSON.stringify(steps)
  expect(steps[0]!.focused, 'focused before the drag' + seen).toBe(true)
  const scrolled = steps.findIndex((s) => Math.abs(s.top - steps[0]!.top) > 0.5)
  const gone = steps.findIndex((s) => !s.focused)
  expect(scrolled, 'the list scrolled' + seen).toBeGreaterThan(0)
  expect(gone, 'the box let go before the finger lifted' + seen).toBeGreaterThan(0)
  expect(gone, 'not before the list scrolled' + seen).toBeGreaterThanOrEqual(scrolled)
  expect(gone - scrolled, 'frames from the first scroll to the box letting go' + seen).toBeLessThanOrEqual(2)
}

for (const [name, size] of sizes) {
  test.skipIf(!behaviour || engine === 'webkit')(`${name} app: a drag up through history with the keyboard up sends it down from the first scrolled frame`, async () => {
    const p = await open(size)
    try {
      const cdp = await p.context().newCDPSession(p)
      await focusBox(p, 300)
      const r = await list(p)
      const before = await dismissals(p)
      letGoOnFirstScroll(await drag(p, cdp, line(r.x + r.width / 2, r.y + 60, r.y + 260)))
      await expect.poll(() => dismissals(p)).toBe(before + 1)
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!behaviour || engine === 'webkit')(`${name} app: at the newest message the list goes down with the box under his finger, never at once`, async () => {
    const p = await open(size)
    try {
      const cdp = await p.context().newCDPSession(p)
      await focusBox(p, 300)
      const r = await list(p), x = r.x + r.width / 2, at = () => p.locator('.app .chat .chat-history').evaluate((el) => ({ scroll: el.scrollTop, left: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) }))
      const before = await at()
      // Every way the keyboard's move gives a part of the page, as it is given.
      await p.evaluate(() => { const w = window as unknown as { ways: string[][] }, given = Element.prototype.animate; w.ways = []
        Element.prototype.animate = function (frames, how) { if (typeof how === 'object' && how.id === 'kb-move') w.ways.push([this.classList.contains('chat-foot') ? 'box' : 'list', [...new Set((frames as Keyframe[]).map((k) => k['translate']))].join(' to ')]); return given.call(this, frames, how) } })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: r.y + 60 }] })
      for (let y = 70; y <= 100; y += 10) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: r.y + y }] }); await frames(p, 1) }
      await expect.poll(() => boxFocused(p)).toBe(false)
      const ways = await p.evaluate(() => (window as unknown as { ways: string[][] }).ways.slice(0, 2))
      expect(ways.map(([part]) => part)).toEqual(['box', 'list'])
      expect(ways[0]![1]).toMatch(/^0 -[23]\d\d(\.\d+)?px to 0 -?0px$/)
      expect(ways[1]![1]).toBe(ways[0]![1])
      const now = await at()
      expect(before.scroll - now.scroll).toBeLessThan(60)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!behaviour || engine === 'webkit')(`${name} app: a drag down towards the newest, and a flick, each send the keyboard down`, async () => {
    const p = await open(size)
    try {
      const cdp = await p.context().newCDPSession(p)
      const r = await list(p)
      const x = r.x + r.width / 2
      // Up in history first, with no keyboard.
      for (let i = 0; i < 2; i++) { await drag(p, cdp, line(x, r.y + 40, r.y + 340)); await p.waitForTimeout(400) }
      await focusBox(p, 300)
      const down = await list(p)
      letGoOnFirstScroll(await drag(p, cdp, line(x, down.y + 220, down.y + 40)))
      await expect.poll(() => dismissals(p)).toBe(1)
      await p.waitForTimeout(500)
      // A flick through history: three long moves with no frame between them, the finger lifted at once.
      await focusBox(p, 300)
      const flick = await list(p)
      const steps = await drag(p, cdp, line(x, flick.y + 40, flick.y + 280, 3), true)
      expect(steps.at(-1)!.focused, 'the box let go before the finger lifted').toBe(false)
      await expect.poll(() => dismissals(p)).toBe(2)
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!behaviour || engine === 'webkit')(`${name} app: at the newest message, a 20 pt drag up that cannot scroll sends the keyboard down; a 60 pt sideways swipe does not`, async () => {
    const p = await open(size)
    try {
      const cdp = await p.context().newCDPSession(p)
      await focusBox(p, 300)
      const r = await list(p)
      const x = r.x + r.width / 2
      // Sideways first, each way: a swipe is no drag of the list.
      for (const dx of [60, -60]) {
        await drag(p, cdp, Array.from({ length: 7 }, (_, k) => ({ x: x + (dx * k) / 6, y: r.y + 160 })))
        await p.waitForTimeout(400)
        expect(await boxFocused(p), `a ${dx} sideways swipe`).toBe(true)
      }
      expect(await dismissals(p)).toBe(0)
      const end = await p.evaluate(() => { const el = document.querySelector('.app .chat .chat-history')!; return el.scrollHeight - el.clientHeight - el.scrollTop })
      expect(end, 'at the newest message').toBeLessThan(1)
      const steps = await drag(p, cdp, line(x, r.y + 160, r.y + 140, 5))
      // The finger never scrolled it: unmoved up to the box letting go (after that the list takes back
      // the keyboard's room, and its scroll position with it).
      const gone = steps.findIndex((s) => !s.focused)
      expect(steps.slice(0, gone).every((s) => Math.abs(s.top - steps[0]!.top) < 0.5), 'the list did not scroll' + JSON.stringify(steps)).toBe(true)
      expect(steps[0]!.focused).toBe(true)
      // Gone before the finger lifted: at the move past the slop, and the keyboard's two-frame lead.
      expect(steps.at(-1)!.focused, 'the box let go before the finger lifted' + JSON.stringify(steps)).toBe(false)
      await expect.poll(() => dismissals(p)).toBe(1)
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!behaviour || engine === 'webkit')(`${name} app: a tap on the list is no drag; a drag in the box and a drag with a hardware keyboard keep the box's focus`, async () => {
    const p = await open(size)
    try {
      const cdp = await p.context().newCDPSession(p)
      const r = await list(p)
      const x = r.x + r.width / 2
      await focusBox(p, 300)
      // A tap on the list is not a drag: the rule does not fire. (The tap itself gives the message
      // under it the focus, as on main: the browser's own focus, as Discord's list lets the keyboard
      // go on a tap. That is not this rule's to decide; the box is focused again after it.)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: r.y + 120 }] })
      await frames(p, 2)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await p.waitForTimeout(300)
      expect(await dismissals(p), 'a tap on the list').toBe(0)
      await focusBox(p, 300)
      // A drag inside the box.
      const box = (await p.locator('.app .chat .composer textarea').boundingBox())!
      await drag(p, cdp, line(box.x + box.width / 2, box.y + 4, box.y + box.height + 120))
      await p.waitForTimeout(300)
      expect(await boxFocused(p), 'a drag inside the box').toBe(true)
      // A hardware keyboard: the box has the focus with no keyboard on the screen.
      await say(p, 0)
      await p.waitForTimeout(300)
      const steps = await drag(p, cdp, line(x, r.y + 60, r.y + 360))
      expect(steps.some((s) => Math.abs(s.top - steps[0]!.top) > 0.5), 'the list scrolled').toBe(true)
      await p.waitForTimeout(300)
      expect(await boxFocused(p), 'a drag with a hardware keyboard').toBe(true)
      expect(await dismissals(p)).toBe(0)
    } finally { await p.context().close() }
  }, 90_000)
}

test.skipIf(!behaviour)('desktop: the wheel on the list keeps the box\'s focus', async () => {
  const p = await open('desktop')
  try {
    await p.locator('.app .chat .composer textarea').click()
    const r = await list(p)
    await p.mouse.move(r.x + r.width / 2, r.y + r.height / 2)
    const top = await p.evaluate(() => document.querySelector('.app .chat .chat-history')!.scrollTop)
    for (let i = 0; i < 4; i++) { await p.mouse.wheel(0, -300); await frames(p, 2) }
    await p.waitForTimeout(300)
    expect(await p.evaluate(() => document.querySelector('.app .chat .chat-history')!.scrollTop)).toBeLessThan(top)
    expect(await boxFocused(p)).toBe(true)
  } finally { await p.context().close() }
}, 60_000)
