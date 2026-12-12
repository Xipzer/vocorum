// The + drawer tapped fast and again, in the iPhone app, as his film of 12 Dec shows him doing
// (17:16:47 to 17:16:53, item 110). Discord's drawer and keyboard take turns under a box that never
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
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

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

const app = async () => {
  const p = await f.page('phone', {}, { touch: true, ios: FEATURES })
  await p.context().addInitScript(bridge)
  await p.context().addInitScript(keyboard)
  await p.context().route('**/app/photos/thumb/**', (route) => route.fulfill({ contentType: 'image/png', body: icon }))
  // On his phone the drawer and the box move: their motion is what is filmed here.
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.composer textarea').waitFor()
  await p.locator('.chat-history .message').last().waitFor()
  return p
}
const plus = (p: Page) => p.locator('.composer .icon-button.attach')

// Every frame from now: where the + is drawn, and where the drawer is. And every press and click
// on the page, with what it landed on.
const watch = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __seen: { frames: Array<{ t: number; plus: number | null; drawer: number | null }>; hits: string[]; stop: boolean } }
  w.__seen = { frames: [], hits: [], stop: false }
  const t0 = performance.now()
  const name = (el: EventTarget | null) => (el instanceof Element ? `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}` : String(el))
  for (const type of ['pointerdown', 'click']) window.addEventListener(type, (e) => {
    const t = e.target as Element
    if (!t.closest?.('.composer .icon-button.attach, .attach-sheet')) w.__seen.hits.push(`${type} ${name(t)} at ${Math.round((e as MouseEvent).clientX)},${Math.round((e as MouseEvent).clientY)} +${Math.round(e.timeStamp - t0)}ms`)
  }, true)
  const tick = (t: number) => {
    if (w.__seen.stop) return
    w.__seen.frames.push({ t, plus: document.querySelector('.composer .icon-button.attach')?.getBoundingClientRect().top ?? null, drawer: document.querySelector('.attach-sheet')?.getBoundingClientRect().top ?? null })
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})
const seen = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __seen: { frames: Array<{ t: number; plus: number | null; drawer: number | null }>; hits: string[]; stop: boolean } }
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
    drawer: document.querySelector('.attach-sheet:not([inert])') ? 'shown' : 'none',
    keyboard: document.documentElement.dataset['kb'],
    typing: document.activeElement instanceof HTMLTextAreaElement,
    selection: getSelection()?.type ?? 'None',
    focusedMessage: Boolean(message),
  }
})

test.skipIf(!behaviour)('phone, as the app: + tapped ten times fast stays under the finger, every tap lands on it, and the drawer ends as the last tap left it', async () => {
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
