// How the phone's + sheet and the files above the box move. The box never jumps: in the
// keyboard's place the sheet takes the keyboard's room at once and rises inside it, and when the
// keyboard comes back it keeps the room until the keyboard has it. With no keyboard up the box
// rides on the sheet's top edge as it rises and falls. A thumbnail grows in and shrinks away, the
// others closing over its place. With reduced motion everything is where it ends at once.
// The phone's keyboard is stood in for: it rises over 250ms when a text field takes focus and
// tells the page its new size as it settles, as iOS does; it is drawn as a grey block.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
const KEYBOARD = 336

/** The keyboard, for a page: `window.__kb.settle` (when set to a function) is called instead of
 *  telling the page the new size after 250ms, so a test can step it by hand. */
const keyboard = (height: number) => `(() => {
  let down = true
  const vv = new EventTarget()
  for (const [k, v] of Object.entries({ height: () => (down ? innerHeight : innerHeight - ${height}), width: () => innerWidth, offsetTop: () => 0, offsetLeft: () => 0, pageTop: () => 0, pageLeft: () => 0, scale: () => 1 })) Object.defineProperty(vv, k, { get: v })
  Object.defineProperty(window, 'visualViewport', { get: () => vv })
  const field = (el) => Boolean(el && el.matches && el.matches('textarea, input:not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file]), [contenteditable=true]'))
  const kb = (window.__kb = { up: false, settle: null, block: null })
  const draw = (up) => {
    if (!kb.block) {
      kb.block = document.createElement('div')
      kb.block.style.cssText = 'position:fixed;left:0;right:0;bottom:0;height:${height}px;z-index:99999;background:#3a3a40;color:#9a9aa2;font:600 15px system-ui;display:grid;place-items:center;pointer-events:none;transform:translateY(100%);transition:transform 250ms cubic-bezier(0.32,0.72,0,1)'
      kb.block.textContent = 'keyboard'
      document.body.append(kb.block)
      kb.block.getBoundingClientRect()
    }
    kb.block.style.transform = up ? 'translateY(0)' : 'translateY(100%)'
  }
  const tell = () => vv.dispatchEvent(new Event('resize'))
  document.addEventListener('focusin', (e) => {
    if (!field(e.target) || kb.up) return
    kb.up = true
    draw(true)
    const done = () => { if (kb.up) { down = false; tell() } }
    if (typeof kb.settle === 'function') kb.settle = done
    else setTimeout(done, 250)
  })
  document.addEventListener('focusout', (e) => {
    if (!kb.up || field(e.relatedTarget)) return
    kb.up = false
    down = true
    draw(false)
    tell()
  })
})()`

// What the app starts, recorded the moment React has put it on the page, whatever the frame rate:
// a busy machine can paint a 250 ms motion in one or two frames, or end it before anything looks.
// The animations a new thumbnail starts with, by name. For each motion of the + sheet, where the
// box's bottom edge is at every frame a 60 fps screen paints during it: read in that same task
// from a paused copy of each of the sheet's new animations and transitions at that time, laid over the live
// one and removed again before anything is painted.
const motionRecorder = `(() => {
  const w = window, seen = new WeakSet(), left = new WeakSet()
  w.__motion = { thumbs: [], leaving: [], sheet: [] }
  new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n instanceof Element) for (const el of [n, ...n.querySelectorAll('.upload-thumb')]) if (el.matches('.upload-thumb') && !seen.has(el)) { seen.add(el); w.__motion.thumbs.push(el.getAnimations().map((a) => a.animationName)) }
    for (const r of records) if (r.type === 'attributes' && r.target.matches('.upload-thumb.leaving') && !left.has(r.target)) {
      left.add(r.target)
      const el = r.target
      w.__motion.leaving.push([el.getAttribute('aria-hidden'), el.hasAttribute('inert'), el.getAttribute('data-was'), el.querySelector('img').naturalWidth > 0, el.getAnimations().map((a) => a.animationName)])
    }
    const sheet = document.querySelector('.attach-sheet'), box = document.querySelector('.composer-box')
    if (!sheet || !box) return
    const fresh = sheet.getAnimations().filter((a) => (a instanceof CSSAnimation || a instanceof CSSTransition) && !seen.has(a))
    if (!fresh.length) return
    for (const a of fresh) seen.add(a)
    const parts = fresh.map((a) => ({ keyframes: a.effect.getKeyframes(), duration: Number(a.effect.getTiming().duration) }))
    const end = Math.max(...parts.map((p) => p.duration)), points = []
    for (let at = 1000 / 60; at < end; at += 1000 / 60) {
      const copies = parts.map(({ keyframes, duration }) => { const c = sheet.animate(keyframes, { duration, fill: 'both' }); c.pause(); c.currentTime = Math.min(at, duration); return c })
      points.push(Math.round(box.getBoundingClientRect().bottom))
      for (const c of copies) c.cancel()
    }
    w.__motion.sheet.push({ names: fresh.map((a) => a.animationName ?? a.transitionProperty), points })
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'inert', 'aria-hidden'] })
})()`
// The sheet's motions recorded since the last call: [names, the box's bottom at each 60 fps frame].
const sheetMotions = (page: Page) => page.evaluate(() => (window as unknown as { __motion: { sheet: Array<{ names: string[]; points: number[] }> } }).__motion.sheet.splice(0))

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let general: string

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub); browser = await chromium.launch({ executablePath: chrome })
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

async function open(name: string, reduced = false) {
  const starter = (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `about ${name}` } })).id
  const id = (await owner.json(`/client/channels/${general}/messages/${starter}/threads`, { method: 'POST', json: { name } })).id as string
  for (let i = 0; i < 14; i++) await owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: `Line ${i} of the thread, so the chat fills the screen.` } })
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: reduced ? 'reduce' : 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(keyboard(KEYBOARD))
  await context.addInitScript(motionRecorder)
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${id}`)
  await page.getByRole('textbox', { name: `Message "${name}"` }).waitFor()
  return page
}
// Where the box's bottom edge is, every frame, while `act` runs and for `ms` after.
async function track(page: Page, act: () => Promise<unknown>, ms = 600) {
  await page.evaluate(() => {
    const w = window as unknown as { seen: number[]; watching: boolean }
    w.seen = []; w.watching = true
    const look = () => { if (!w.watching) return; const box = document.querySelector('.composer-box'); if (box) w.seen.push(Math.round(box.getBoundingClientRect().bottom)); requestAnimationFrame(look) }
    requestAnimationFrame(look)
  })
  await act()
  await page.waitForTimeout(ms)
  return page.evaluate(() => { const w = window as unknown as { seen: number[]; watching: boolean }; w.watching = false; return w.seen })
}
const plus = (page: Page) => page.getByRole('button', { name: 'Add to message' })
const sheet = (page: Page) => page.locator('.attach-sheet')
const rest = (page: Page) => page.locator('.composer-box').evaluate((el) => Math.round(el.getBoundingClientRect().bottom))

test.skipIf(!ready)('with the keyboard up, the sheet takes its place and gives it back, the box never jumping', async () => {
  const page = await open('Swap')
  try {
    await page.locator('.composer textarea').tap()
    await page.waitForFunction(() => document.documentElement.dataset['keyboard'] === 'open')
    const above = await rest(page)
    expect(above).toBe(874 - KEYBOARD - 10)
    // Keyboard to sheet. With no photo grid (a browser) the sheet is shorter than the keyboard:
    // from where it was, the box comes down to the sheet's top as the keyboard goes, by small steps.
    await sheetMotions(page)
    let seen = await track(page, () => plus(page).tap())
    const low = await rest(page)
    expect(await sheet(page).evaluate((el) => el.classList.contains('swap'))).toBe(true)
    expect(low).toBeGreaterThan(above + 100)
    // Every frame painted lies between the two places and never goes back...
    expect(seen.every((y) => y >= above && y <= low)).toBe(true)
    expect(seen.slice(1).every((y, i) => y >= seen[i]!)).toBe(true)
    // ...and the motion, frame by frame at 60 fps, goes by small steps.
    let [motion] = await sheetMotions(page)
    expect(motion!.names).toContain('attach-settle')
    let at = motion!.points
    expect(at.find((y) => y !== above) ?? low).toBeLessThan(above + 60)
    expect(at.every((y) => y >= above && y <= low)).toBe(true)
    expect(at.slice(1).every((y, i) => y >= at[i]!)).toBe(true)
    expect(new Set(at.filter((y) => y > above && y < low)).size).toBeGreaterThanOrEqual(3)
    // Sheet to keyboard, by a tap in the box: the box goes back up as the keyboard comes, and the
    // sheet goes in the frame the keyboard takes its room.
    seen = await track(page, () => page.locator('.composer textarea').tap())
    await sheet(page).waitFor({ state: 'detached' })
    expect(await rest(page)).toBe(above)
    expect(seen.every((y) => y >= above && y <= low)).toBe(true)
    expect(seen.slice(1).every((y, i) => y <= seen[i]!)).toBe(true)
    ;[motion] = await sheetMotions(page)
    expect(motion!.names).toContain('attach-unsettle')
    at = motion!.points
    expect(at.every((y) => y >= above && y <= low)).toBe(true)
    expect(at.slice(1).every((y, i) => y <= at[i]!)).toBe(true)
    expect(new Set(at.filter((y) => y > above && y < low)).size).toBeGreaterThanOrEqual(3)
    // And by the X, the same.
    await plus(page).tap()
    await sheet(page).waitFor()
    // Once it has come to rest (--sheet-move, 440 ms).
    await page.waitForTimeout(600)
    seen = await track(page, () => plus(page).tap())
    await sheet(page).waitFor({ state: 'detached' })
    expect(seen.every((y) => y >= above && y <= low)).toBe(true)
    expect(seen.slice(1).every((y, i) => y <= seen[i]!)).toBe(true)
    expect(await rest(page)).toBe(above)
    expect(await page.evaluate(() => document.documentElement.dataset['keyboard'])).toBe('open')
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('with no keyboard, the box rides up on the sheet and down with it; the + turns with it', async () => {
  const page = await open('Lift')
  try {
    const low = await rest(page)
    await sheetMotions(page)
    let seen = await track(page, () => plus(page).tap())
    const high = await rest(page)
    expect(high).toBeLessThan(low - 80)
    // From where it rested to where it ends, by small steps (at 60 fps), never past either end.
    expect(seen.every((y) => y >= high && y <= low)).toBe(true)
    expect(seen.slice(1).every((y, i) => y <= seen[i]!)).toBe(true)
    let [motion] = await sheetMotions(page)
    // Its room, as a transition: a turn halfway carries on from where it is.
    expect(motion!.names).toEqual(['margin-bottom'])
    let at = motion!.points
    expect(at.every((y) => y >= high && y <= low)).toBe(true)
    expect(new Set(at.filter((y) => y > high && y < low)).size).toBeGreaterThanOrEqual(3)
    expect(at.slice(1).every((y, i) => y <= at[i]!)).toBe(true)
    // The page itself never scrolls while the sheet is below the screen.
    expect(await page.evaluate(() => [document.scrollingElement!.scrollTop, document.scrollingElement!.scrollHeight <= innerHeight])).toEqual([0, true])
    const angle = () => plus(page).evaluate(el => {
      const m = new DOMMatrix(getComputedStyle(el.querySelector('svg')!).transform)
      return Math.atan2(m.b, m.a) * 180 / Math.PI
    })
    expect(await angle()).toBeCloseTo(45)
    // Going (Escape here), the box comes down the same way and the sheet goes once it has.
    seen = await track(page, () => page.keyboard.press('Escape'))
    await sheet(page).waitFor({ state: 'detached' })
    expect(await angle()).toBeCloseTo(0)
    expect(seen.every((y) => y >= high && y <= low)).toBe(true)
    expect(seen.slice(1).every((y, i) => y >= seen[i]!)).toBe(true)
    ;[motion] = await sheetMotions(page)
    expect(motion!.names).toEqual(['margin-bottom'])
    at = motion!.points
    expect(at.every((y) => y >= high && y <= low)).toBe(true)
    expect(new Set(at.filter((y) => y > high && y < low)).size).toBeGreaterThanOrEqual(3)
    expect(at.slice(1).every((y, i) => y >= at[i]!)).toBe(true)
    expect(await rest(page)).toBe(low)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('a thumbnail grows in, and shrinks away with the row closing over its place', async () => {
  const page = await open('Thumbs')
  try {
    await page.locator('.composer > input[type=file]').setInputFiles(['a', 'b', 'c'].map((n) => ({ name: `${n}.png`, mimeType: 'image/png', buffer: icon })))
    const thumbs = page.locator('.upload-row > .upload-thumb')
    await thumbs.nth(2).waitFor()
    const grew = await page.evaluate(() => (window as unknown as { __motion: { thumbs: string[][] } }).__motion.thumbs)
    expect(grew.length).toBe(3)
    for (const names of grew) expect(names).toContain('thumb-in')
    await expect.poll(() => page.locator('.upload-thumb:not(.busy)').count()).toBe(3)
    await page.waitForFunction(() => document.querySelectorAll('.upload-row img').length === 3 && !document.getAnimations().some((a) => a.playState === 'running'))
    const third = await thumbs.nth(2).evaluate((el) => el.getBoundingClientRect().x)
    await thumbs.first().evaluate((el) => el.setAttribute('data-was', 'first'))
    await page.getByRole('button', { name: 'Remove a.png' }).tap()
    // For a moment it is still there, shrinking, and takes no taps; the others move over. It is
    // the same element with its picture still drawn, though the file's preview is let go. Read as
    // it starts to leave: on a busy machine it can be gone before anything here looks.
    await expect.poll(() => page.evaluate(() => (window as unknown as { __motion: { leaving: unknown[] } }).__motion.leaving.length)).toBe(1)
    const [leaving] = await page.evaluate(() => (window as unknown as { __motion: { leaving: unknown[][] } }).__motion.leaving)
    expect(leaving!.slice(0, 4)).toEqual(['true', true, 'first', true])
    await expect.poll(() => page.locator('.upload-thumb.leaving').count()).toBe(0)
    expect(await thumbs.count()).toBe(2)
    expect(await thumbs.nth(1).evaluate((el) => el.getBoundingClientRect().x)).toBe(third - 68)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('with reduced motion, the sheet and the thumbnails are where they end at once', async () => {
  const page = await open('Still', true)
  try {
    const low = await rest(page)
    await plus(page).tap()
    await sheet(page).waitFor()
    expect(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0)
    expect(await rest(page)).toBeLessThan(low - 80)
    await page.keyboard.press('Escape')
    expect(await sheet(page).count()).toBe(0)
    expect(await rest(page)).toBe(low)
    await page.locator('.composer > input[type=file]').setInputFiles([{ name: 'a.png', mimeType: 'image/png', buffer: icon }])
    await page.getByRole('button', { name: 'Remove a.png' }).tap()
    expect(await page.locator('.upload-thumb').count()).toBe(0)
  } finally { await page.context().close() }
}, 60_000)
