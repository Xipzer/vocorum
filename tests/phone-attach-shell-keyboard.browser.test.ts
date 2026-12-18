// The + sheet in the iPhone app, whose shell ends its web view at the keyboard's top and moves it
// with the keyboard (Keyboard.swift): before each move it marks the page (data-kb, --kb-duration,
// --kb-curve) and then the window itself grows or shrinks. The keyboard and the sheet take turns
// at the room under the box: at no moment do both hold it, however fast he switches between them,
// and when the switching stops exactly one of them has it (or neither).
// The shell is stood in for: it marks the page and resizes the window in steps over 250ms.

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
const shots = process.env['HUB_SCREENSHOTS']
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const KEYBOARD = 336
const SCREEN = { width: 402, height: 874 }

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

async function open(name: string) {
  const starter = (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `about ${name}` } })).id
  const id = (await owner.json(`/client/channels/${general}/messages/${starter}/threads`, { method: 'POST', json: { name } })).id as string
  for (let i = 0; i < 14; i++) await owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: `Line ${i} of the thread, so the chat fills the screen.` } })
  const context = await browser.newContext({ viewport: SCREEN, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(turns(KEYBOARD))
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${id}`)
  await page.getByRole('textbox', { name: `Message "${name}"` }).waitFor()
  return page
}

// The shell: marks the page, then moves the window's bottom edge with the keyboard in steps, from
// where the keyboard is now (a move can turn halfway) to all the way up or down, or `upTo` part.
// (Paced by the test, so only where it ends is checked from it; the motion is read from the page.)
async function shell(page: Page, open: boolean, upTo = open ? 1 : 0) {
  await page.evaluate((open) => { const r = document.documentElement; r.style.setProperty('--kb-duration', '250ms'); r.style.setProperty('--kb-curve', 'cubic-bezier(0.38, 0.7, 0.125, 1)'); r.dataset['kb'] = open ? 'open' : 'closed' }, open)
  const from = (SCREEN.height - (page.viewportSize()?.height ?? SCREEN.height)) / KEYBOARD
  for (let i = 1; i <= 5; i++) {
    const part = from + ((upTo - from) * i) / 5
    await page.setViewportSize({ width: SCREEN.width, height: Math.round(SCREEN.height - KEYBOARD * part) })
  }
}
const plus = (page: Page) => page.getByRole('button', { name: 'Add to message' })
const box = (page: Page) => page.locator('.composer textarea')

// Each motion of the sheet's room, recorded the moment it starts, from its own timing: where the
// sheet's room is at every 16.7ms of it (a paused copy of the transition, laid over the live one
// and removed before anything is painted), beside where the keyboard is at that moment, moving as
// the shell moves it, on the curve and over the time the shell gave the page (--kb-curve,
// --kb-duration), from where it is when the motion starts to where it is going: up if the box has
// focus (the keyboard is coming), else down. A busy machine paints fewer frames; this reads the
// motion itself.
const turns = (keyboard: number) => `(() => {
  const w = window, seen = new WeakSet()
  w.__turns = []
  const bezier = (spec) => {
    const m = /cubic-bezier\\(([^,]+),([^,]+),([^,]+),([^)]+)\\)/.exec(spec)
    if (!m) return (x) => x
    const [x1, y1, x2, y2] = m.slice(1).map(Number)
    const at = (a, b, t) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3
    return (x) => { let lo = 0, hi = 1; for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (at(x1, x2, mid) < x) lo = mid; else hi = mid } return at(y1, y2, (lo + hi) / 2) }
  }
  new MutationObserver(() => {
    const sheet = document.querySelector('.attach-sheet')
    if (!sheet) return
    const fresh = sheet.getAnimations().filter((a) => a instanceof CSSTransition && a.transitionProperty === 'margin-bottom' && !seen.has(a))
    for (const a of fresh) {
      seen.add(a)
      const timing = a.effect.getTiming(), keyframes = a.effect.getKeyframes(), duration = Number(timing.duration)
      const root = getComputedStyle(document.documentElement)
      const kbCurve = bezier(root.getPropertyValue('--kb-curve').trim()), kbTime = parseFloat(root.getPropertyValue('--kb-duration')) || 250
      const kb0 = ${SCREEN.height} - innerHeight, kbTo = document.activeElement?.matches('.composer textarea') ? ${keyboard} : 0
      const room = () => Math.max(0, sheet.offsetHeight + 10 + parseFloat(getComputedStyle(sheet).marginBottom))
      const points = []
      for (let t = 0; t <= Math.max(duration, kbTime) + 1; t += 1000 / 60) {
        const copy = sheet.animate(keyframes, { duration, easing: timing.easing, fill: 'both' })
        copy.pause(); copy.currentTime = Math.min(t, duration)
        const kb = kb0 + (kbTo - kb0) * kbCurve(Math.min(1, t / kbTime))
        points.push(Math.round(room() + kb))
        copy.cancel()
      }
      w.__turns.push({ duration, easing: timing.easing, points })
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
})()`
// The motions since the last call: the most the keyboard and the sheet held together in each.
const most = (page: Page) => page.evaluate(() => (window as unknown as { __turns: Array<{ points: number[] }> }).__turns.splice(0).map((m) => Math.max(...m.points)))
// At rest: nothing on the sheet runs, the window is the size the shell left, and the box stands
// where it stood two frames before. What the keyboard, the sheet and the box hold then.
const rest = async (page: Page) => {
  for (;;) {
    const at = await page.evaluate(() => new Promise<{ kb: number; sheet: number; box: number } | null>((done) => {
      const sheet = document.querySelector('.attach-sheet'), box = () => document.querySelector('.composer-box')!.getBoundingClientRect().bottom
      const before = box()
      requestAnimationFrame(() => requestAnimationFrame(() => {
        // A sheet on its way out (still on the page until its move ends) is not at rest either.
        if (sheet !== document.querySelector('.attach-sheet') || sheet?.matches('.leaving, .yielding, .below') || sheet?.getAnimations().some((a) => a.playState === 'running') || box() !== before) return done(null)
        const r = sheet?.getBoundingClientRect()
        done({ kb: 874 - innerHeight, sheet: r ? Math.max(0, Math.round(innerHeight - r.top)) : 0, box: Math.round(before) })
      }))
    }))
    if (at) return at
  }
}
// Never more than the keyboard's room, to the pixel.
const never = async (page: Page) => {
  const tops = await most(page)
  expect(tops.length).toBeGreaterThan(0)
  for (const top of tops) expect(top).toBeLessThanOrEqual(KEYBOARD + 1)
}

test.skipIf(!ready)('the keyboard and the sheet take turns at the room under the box, never both, however fast he switches', async () => {
  const page = await open('Turns')
  try {
    await box(page).tap()
    await shell(page, true)
    const above = (await rest(page)).box
    expect(above).toBe(SCREEN.height - KEYBOARD - 10)
    // Keyboard to sheet: the keyboard goes as the sheet comes, on the keyboard's own clock.
    await plus(page).tap()
    await shell(page, false)
    let end = await rest(page)
    const motions = await page.evaluate(() => (window as unknown as { __turns: Array<{ duration: number; easing: string }> }).__turns.map((m) => [m.duration, m.easing]))
    expect(motions.at(-1)).toEqual([250, 'cubic-bezier(0.38, 0.7, 0.125, 1)'])
    await never(page)
    // With no photo grid (no library) the sheet is shorter than the keyboard: the box rests on it.
    expect(end).toMatchObject({ kb: 0, box: SCREEN.height - end.sheet - 10 })
    expect(end.sheet).toBeGreaterThan(100)
    // Sheet to keyboard, by a tap in the box: the sheet goes as the keyboard comes.
    await box(page).tap()
    await shell(page, true)
    end = await rest(page)
    if (shots) await page.screenshot({ path: path.join(shots, 'shell-sheet-to-keyboard.png') })
    await never(page)
    expect(end).toEqual({ kb: KEYBOARD, sheet: 0, box: above })
    expect(await page.locator('.attach-sheet').count()).toBe(0)
    // Fast: + and back, three times, each turned before the last move ended.
    for (let i = 0; i < 3; i++) {
      await plus(page).tap()
      await shell(page, false)
      await box(page).tap()
      await shell(page, true)
    }
    end = await rest(page)
    await never(page)
    expect(end).toEqual({ kb: KEYBOARD, sheet: 0, box: above })
    // Turned halfway: the X straight after +, with the keyboard only part of the way down.
    await plus(page).tap()
    await shell(page, false, 0.5)
    await plus(page).tap()
    await shell(page, true)
    end = await rest(page)
    await never(page)
    expect(end).toEqual({ kb: KEYBOARD, sheet: 0, box: above })
    // Opened, then put away with no keyboard (a touch on the chat): neither holds the room.
    await plus(page).tap()
    await shell(page, false)
    await rest(page)
    await page.locator('.message', { hasText: 'Line 9 of the thread' }).tap()
    await page.locator('.attach-sheet').waitFor({ state: 'detached' })
    end = await rest(page)
    await never(page)
    expect(end).toEqual({ kb: 0, sheet: 0, box: SCREEN.height - 10 })
  } finally { await page.context().close() }
}, 90_000)
