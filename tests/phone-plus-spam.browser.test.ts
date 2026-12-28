// The + drawer tapped fast and again, in the iPhone app
// (item 110). Discord's drawer and keyboard take turns under a box that never
// moves: however fast + is tapped, it stays under the finger, each tap lands on it, and the drawer
// ends open or closed by the last tap. Ours let the box fall to the foot of the screen when + was
// tapped again while the drawer was still on its way out, the drawer open under it, off the screen:
// the next tap, aimed at the +, landed on a message, which took the focus and lit up.
// The app's keyboard is stood in for: it comes up when the box takes the focus and goes down when
// the box lets it go, each announced as the app does (fold-kit appKeyboard), a little after.

import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// Fast real taps are Chromium's own (a CDP session): WebKit runs what the page itself shows.
const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
const FEATURES = ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos', 'photos-pick']
const KEYBOARD = 336
const film = process.env['SPAM_FILM']

// The photo bridge, as in phone-attach-drawer: a library that answers after a moment.
const bridge = `(() => {
  const base = window.__TAURI_INTERNALS__.invoke
  const newest = Date.UTC(2026, 11, 12, 3)
  const all = Array.from({ length: 40 }, (_, i) => ({ id: 'P' + String(i).padStart(3, '0'), kind: 'image', width: 3024, height: 4032, created: newest - i * 600000, name: 'IMG_' + (4150 - i) + '.jpg' }))
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'photos_status') return 'granted'
    if (cmd === 'photos_recent') { await new Promise((r) => setTimeout(r, 150)); return all.filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit) }
    return base(cmd, args)
  }
})()`

// The app's keyboard: up about 90 ms after a field takes the focus, down about 50 ms after it lets
// it go (his telemetry: focus 17:16:47.583, keyboard up 47.684; tap 47.739, keyboard down 47.796).
const keyboard = `(() => {
  const say = (h) => { const r = document.documentElement; r.dataset.kbAt = String(Date.now()); r.style.setProperty('--kb-duration', '250ms'); r.style.setProperty('--kb-height', h + 'px'); r.style.setProperty('--kb-cover', h + 'px'); r.dataset.kb = h ? 'open' : 'closed'; window.dispatchEvent(new Event('vocorum:viewport')) }
  const field = (t) => t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement
  document.addEventListener('focusin', (e) => { if (field(e.target)) setTimeout(() => say(${KEYBOARD}), 90) })
  document.addEventListener('focusout', (e) => { if (field(e.target)) setTimeout(() => say(0), 50) })
})()`

const app = async (theme = 'vocorum') => {
  const p = await f.page('phone', { theme }, { touch: true, ios: FEATURES })
  await p.context().addInitScript(bridge)
  await p.context().addInitScript(keyboard)
  await p.context().route('**/app/photos/thumb/**', (route) => route.fulfill({ contentType: 'image/png', body: icon }))
  // On a phone the drawer and the box move: their motion is what is filmed here.
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.composer textarea').waitFor()
  await p.locator('.chat-history .message').last().waitFor()
  return p
}
const plus = (p: Page) => p.locator('.composer .icon-button.attach')

for (const theme of ['vocorum', 'dark']) test.skipIf(!behaviour)(`phone app: attachment glyph redirects continuously across keyboard and emoji (${theme})`, async (ctx) => {
  const p = await app(theme)
  try {
    await p.locator('.composer textarea').tap()
    await p.waitForTimeout(600)
    const trace = await p.evaluate(async () => {
      const button = document.querySelector<HTMLButtonElement>('.composer .attach')!
      const emoji = document.querySelector<HTMLButtonElement>('.composer .emoji-button')!
      const rows: Array<{ t: number; angle: number; open: boolean; top: number; keyboard?: string; emoji: boolean; drawer?: number }> = []
      const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
      await frame()
      // On the page's own clock, by which it turns, and also as a tap lands: WebKit has turned on since the frame before.
      const read = () => {
        const glyph = button.querySelector('svg')!
        const m = new DOMMatrix(getComputedStyle(glyph).transform)
        const angle = Math.atan2(m.b, m.a) * 180 / Math.PI
        rows.push({ t: Number(document.timeline.currentTime), angle, open: button.classList.contains('on'), top: button.getBoundingClientRect().top, keyboard: document.documentElement.dataset['kb'], emoji: emoji.getAttribute('aria-expanded') === 'true', drawer: document.querySelector('.attach-sheet')?.getBoundingClientRect().top })
      }
      for (const [target, ms] of [[button, 520], [button, 520], [button, 100], [button, 80], [button, 160], [emoji, 100], [button, 500], [button, 520]] as const) {
        read()
        target.click()
        const at = performance.now()
        do {
          await frame()
          read()
        } while (performance.now() - at < ms)
      }
      return rows
    })
    if (film) { fs.mkdirSync(film, { recursive: true }); fs.writeFileSync(path.join(film, `${theme}.json`), JSON.stringify(trace)) }
    expect(Math.max(...trace.map(r => r.top)) - Math.min(...trace.map(r => r.top))).toBeLessThan(2)
    expect(trace.some(r => r.emoji)).toBe(true)
    expect(Math.max(...trace.map(r => r.angle))).toBeCloseTo(45)
    // What it draws on its way is read where it is drawn: a computer too busy for thirty pictures a second shows two or three of a turn.
    const gaps = trace.slice(1).map((r, i) => r.t - trace[i]!.t).filter((gap) => gap > 0).sort((a, b) => a - b)
    if (gaps[Math.floor(gaps.length * 0.9)]! > 33) return ctx.skip('no thirty pictures a second')
    // Both directions draw intermediate positions. The reference clock is design
    // evidence, not a requirement on a particular browser's frame schedule.
    for (const open of [true, false]) {
      const middle = trace.filter(r => r.open === open && r.angle > 5 && r.angle < 40)
      expect(new Set(middle.map(r => Math.round(r.angle))).size).toBeGreaterThan(2)
    }
    // A 45 degree turn should never cover a tenth of the arc in one 60 Hz frame.
    let turned = 0
    for (const [i, row] of trace.entries()) {
      const prev = trace[i - 1]
      if (!prev) continue
      const delta = (row.angle - prev.angle) * (row.open ? 1 : -1)
      expect(delta).toBeGreaterThanOrEqual(-0.05)
      expect(delta / Math.max(1, (row.t - prev.t) * 0.06)).toBeLessThan(4.5)
      // It has moved, in the newly requested direction, by the first frame 80 ms on: a turn is asked for in one frame and begins in the next.
      if (row.open !== prev.open) {
        const next = trace.slice(i + 1), end = next.findIndex((r) => r.open !== row.open)
        const soon = next.slice(0, end < 0 ? undefined : end).find((r) => r.t - row.t >= 80)
        if (soon) { turned++; expect((soon.angle - row.angle) * (row.open ? 1 : -1)).toBeGreaterThan(0) }
      }
    }
    expect(turned).toBeGreaterThanOrEqual(3)
    expect(trace.at(-1)!.angle).toBeCloseTo(0)
    await p.emulateMedia({ reducedMotion: 'reduce' })
    for (const end of [45, 0]) {
      await plus(p).tap()
      expect(await plus(p).locator('svg').evaluate(el => {
        const m = new DOMMatrix(getComputedStyle(el).transform)
        return Math.atan2(m.b, m.a) * 180 / Math.PI
      })).toBeCloseTo(end)
    }
  } finally { await p.context().close() }
})

// Every frame from now: where the + is drawn, and where the drawer is. And every press and click
// that reached the page's own handlers (heard as it bubbles to the window: one the app swallowed
// on its way down did nothing), with what it landed on.
const watch = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __seen: { frames: Array<{ t: number; plus: number | null; drawer: number | null; angle: number }>; hits: string[]; stop: boolean } }
  w.__seen = { frames: [], hits: [], stop: false }
  const t0 = performance.now()
  const name = (el: EventTarget | null) => (el instanceof Element ? `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}` : String(el))
  for (const type of ['pointerdown', 'click']) window.addEventListener(type, (e) => {
    const t = e.target as Element
    if (!t.closest?.('.composer .icon-button.attach, .attach-sheet')) w.__seen.hits.push(`${type} ${name(t)} at ${Math.round((e as MouseEvent).clientX)},${Math.round((e as MouseEvent).clientY)} +${Math.round(e.timeStamp - t0)}ms`)
  })
  const tick = (t: number) => {
    if (w.__seen.stop) return
    const svg = document.querySelector('.composer .attach > svg')!
    const m = new DOMMatrix(getComputedStyle(svg).transform)
    const angle = Math.atan2(m.b, m.a) * 180 / Math.PI
    w.__seen.frames.push({ t, angle, plus: svg.parentElement!.getBoundingClientRect().top, drawer: document.querySelector('.attach-sheet')?.getBoundingClientRect().top ?? null })
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})
const seen = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __seen: { frames: Array<{ t: number; plus: number | null; drawer: number | null; angle: number }>; hits: string[]; stop: boolean } }
  w.__seen.stop = true
  return w.__seen
})

// Taps of one finger at (x, y), each `gaps[i]` ms after the last, as a real touch (down, up).
async function spam(p: Page, x: number, y: number, gaps: number[]) {
  const cdp = await p.context().newCDPSession(p)
  for (const gap of [0, ...gaps]) {
    if (gap) await p.waitForTimeout(gap)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
}

// The state the page is in once it has settled, read from what the person sees.
const settled = (p: Page) => p.evaluate(() => {
  const b = document.querySelector('.composer .icon-button.attach')!
  const message = document.activeElement?.closest('.message')
  return {
    open: b.getAttribute('aria-expanded') === 'true',
    drawer: document.querySelector('.attach-sheet:not([data-away])') ? 'shown' : 'none',
    keyboard: document.documentElement.dataset['kb'],
    typing: document.activeElement instanceof HTMLTextAreaElement,
    selection: getSelection()?.type ?? 'None',
    focusedMessage: Boolean(message),
  }
})

test.skipIf(!behaviour || engine === 'webkit')('phone, as the app: + tapped ten times fast stays under the finger, every tap lands on it, and the drawer ends as the last tap left it', async () => {
  const p = await app()
  try {
    // The keyboard is up for the box, as when he started tapping.
    await p.locator('.composer textarea').tap()
    await expect.poll(() => p.evaluate(() => document.documentElement.dataset['kb'])).toBe('open')
    await p.waitForTimeout(600)
    const r = (await plus(p).boundingBox())!
    const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2)
    if (film) fs.mkdirSync(film, { recursive: true })

    for (const [round, gaps, open] of [
      // Ten taps, 60 to 120 ms apart: open, close, open ... the tenth closes it.
      ['ten', [60, 120, 80, 100, 70, 110, 90, 60, 120], false],
      // Five more: it ends open.
      ['five', [90, 70, 120, 60], true],
    ] as const) {
      await watch(p)
      const shots: Promise<unknown>[] = []
      const tapping = spam(p, x, y, [...gaps])
      if (film) for (let i = 0; i < 12; i++) { shots.push(p.screenshot({ path: path.join(film, `${round}-${String(i).padStart(2, '0')}.png`) }).catch(() => {})); await p.waitForTimeout(80) }
      await tapping
      await Promise.all(shots)
      await p.waitForTimeout(1200)
      const { frames, hits } = await seen(p)
      if (film) fs.writeFileSync(path.join(film, `${round}.json`), JSON.stringify(frames))
      for (const [i, row] of frames.entries()) {
        const prev = frames[i - 1]
        if (prev) expect(Math.abs(row.angle - prev.angle) / Math.max(1, (row.t - prev.t) * 0.06)).toBeLessThan(4.5)
      }
      // Nothing but the + (and the drawer) was pressed or clicked.
      expect.soft(hits, `${round}: presses and clicks off the +`).toEqual([])
      // The + stood where the finger is in every frame: the box never left it.
      const off = frames.filter((fr) => fr.plus === null || Math.abs(fr.plus - r.y) > 2)
      expect.soft(off.map((fr) => Math.round(fr.plus ?? -1)), `${round}: frames with the + away from the finger (of ${frames.length})`).toEqual([])
      const { selection, ...end } = await settled(p)
      expect(end, `${round}: where it ended`).toEqual({ open, drawer: open ? 'shown' : 'none', keyboard: open ? 'closed' : 'open', typing: !open, focusedMessage: false })
      expect(selection, `${round}: nothing selected`).not.toBe('Range')
      // Open, the drawer stands where the keyboard was, under the box, in view.
      if (open) expect(Math.round(await p.locator('.attach-sheet').evaluate((el) => el.getBoundingClientRect().top))).toBeLessThan(Math.round(await p.evaluate(() => innerHeight)) - 100)
    }
  } finally { await p.context().close() }
}, 90_000)

// Devices' frame reader on the same film (199.92 to 200.57, 202.30 to 202.95, 204.45 to 204.65):
// a tap while the drawer was on its way out sent the keyboard down and brought no drawer; the box
// fell with the X still shown. The drawer comes back instead, from where it is, in the same frames.
test.skipIf(!behaviour || engine === 'webkit')('phone, as the app: + tapped while the drawer goes to the keyboard brings it back from where it is, the box still', async () => {
  const p = await app()
  try {
    await plus(p).tap()
    await p.locator('.attach-sheet').waitFor()
    await p.waitForTimeout(700)
    const r = (await plus(p).boundingBox())!
    const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2)
    const drawerAt = await p.locator('.attach-sheet').evaluate((el) => el.getBoundingClientRect().top)
    await watch(p)
    // Closed to the keyboard, then opened again 140 ms later: the keyboard is on its way up.
    await spam(p, x, y, [140])
    await p.waitForTimeout(1200)
    const { frames, hits } = await seen(p)
    expect(hits, 'presses and clicks off the +').toEqual([])
    expect(frames.filter((fr) => fr.plus === null || Math.abs(fr.plus - r.y) > 2).length, 'frames with the + away from the finger').toBe(0)
    // The drawer never left the page, and is back where it stood, open.
    expect(frames.filter((fr) => fr.drawer === null).length, 'frames with no drawer').toBe(0)
    expect(Math.round(await p.locator('.attach-sheet').evaluate((el) => el.getBoundingClientRect().top))).toBe(Math.round(drawerAt))
    expect(await plus(p).getAttribute('aria-expanded')).toBe('true')
    expect(await p.evaluate(() => document.documentElement.dataset['kb'])).toBe('closed')
  } finally { await p.context().close() }
}, 60_000)

// Before, a double tap meant for a layer that had just closed reacted to the message
// behind it. A layer on its way out still holds a finger that comes down on what is drawn of it.
test.skipIf(!behaviour || engine === 'webkit')('phone, as the app: a double tap on a sheet sliding away does not react to the message behind it', async () => {
  for (let i = 0; i < 14; i++) await f.demo.kimaki.send(`Line ${i} of a chat long enough to fill the screen behind the sheet.`)
  const p = await app()
  try {
    await p.waitForTimeout(500)
    const view = await p.evaluate(() => innerHeight)
    // A message low on the screen, which the sheet will cover as it slides away.
    const aim = async () => (await p.locator('.chat-history .message:not(:has(.reaction.me))').evaluateAll((els, view) => els.map((el) => el.getBoundingClientRect()).filter((b) => b.top > view * 0.55 && b.bottom < view * 0.85).map((b) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 })), view))[0]!
    let low = await aim()
    expect(low, 'a message low on the screen').toBeTruthy()
    const high = (await p.locator('.chat-history .message').evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).filter((b) => b.top > 120).map((b) => ({ x: b.left + 60, y: b.top + 12 }))))[0]!
    const cdp = await p.context().newCDPSession(p)
    const touch = async (pt: { x: number; y: number }, ms = 0) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pt.x, y: pt.y }] })
      if (ms) await p.waitForTimeout(ms)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    const reacted = () => p.locator('.chat-history .reaction.me').count()
    await p.evaluate(() => window.addEventListener('pointerdown', () => ((window as unknown as { under: boolean[] }).under ??= []).push(!document.querySelector('.sheet-layer')), true))
    // A busy computer may bring a tap only once the sheet is gone, and then it is the message's: tried again.
    let late = true
    for (let i = 0; i < 6 && late; i++) {
      low = await aim()
      await touch(high, 700)
      await p.locator('.sheet-layer.phone .sheet').waitFor()
      await p.waitForTimeout(500)
      const before = await reacted()
      await p.evaluate(() => { (window as unknown as { under: boolean[] }).under = [] })
      await watch(p)
      // Tapped away over the backdrop, then a double tap where the sheet still is, sliding down.
      await touch({ x: 200, y: 60 })
      await p.waitForTimeout(20)
      await touch(low)
      await p.waitForTimeout(60)
      await touch(low)
      await p.waitForTimeout(1000)
      const { hits } = await seen(p)
      expect(await p.locator('.sheet-layer').count()).toBe(0)
      late = await p.evaluate(() => (window as unknown as { under: boolean[] }).under.some(Boolean))
      if (late) continue
      expect(hits.filter((h) => h.includes('message')), 'presses and clicks on the messages behind').toEqual([])
      expect(await reacted(), 'reactions given').toBe(before)
    }
    expect(late, 'every tap came late').toBe(false)
    const before = await reacted()
    // With nothing over it, the same double tap reacts, as it should.
    await touch(low)
    await p.waitForTimeout(60)
    await touch(low)
    await expect.poll(reacted).toBe(before + 1)
  } finally { await p.context().close() }
}, 60_000)
