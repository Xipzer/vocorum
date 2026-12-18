// Touches around the phone's + sheet, as on Discord's iPhone app: a touch on the chat above puts
// the sheet away (and goes on to what it landed on), and a sideways drag on the thumbnails or on
// the sheet never takes the page back to the list.
// Screenshots go to $HUB_SCREENSHOTS.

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
const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))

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
  for (let i = 0; i < 10; i++) await owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: `Line ${i} of the thread, so the chat fills the screen.` } })
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${id}`)
  await page.getByRole('textbox', { name: `Message "${name}"` }).waitFor()
  return page
}
// One finger dragged from `from` to `to` as touch events, paced like a slow swipe.
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const send = (type: string, x: number, y: number) => page.evaluate(([type, x, y]) => {
    const w = window as unknown as { finger?: Element }
    if (type === 'touchstart') w.finger = document.elementFromPoint(x as number, y as number)!
    const touch = new Touch({ identifier: 1, target: w.finger!, clientX: x as number, clientY: y as number })
    const down = type === 'touchend' ? [] : [touch]
    w.finger!.dispatchEvent(new TouchEvent(type as string, { bubbles: true, cancelable: true, composed: true, touches: down, targetTouches: down, changedTouches: [touch] }))
  }, [type, x, y] as const)
  await send('touchstart', ...from)
  for (let i = 1; i <= 12; i++) { await page.waitForTimeout(40); await send('touchmove', from[0] + ((to[0] - from[0]) * i) / 12, from[1] + ((to[1] - from[1]) * i) / 12) }
  await send('touchend', ...to)
  await page.waitForTimeout(400)
}
const plus = (page: Page) => page.getByRole('button', { name: 'Add to message' })
const sheet = (page: Page) => page.locator('.attach-sheet')
const still = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' }) }

test.skipIf(!ready)('a touch on the chat above puts the sheet away, and the box comes back down', async () => {
  const page = await open('Away')
  try {
    const low = await page.locator('.composer-box').evaluate((el) => el.getBoundingClientRect().bottom)
    await plus(page).tap()
    await sheet(page).waitFor()
    const line = page.locator('.message', { hasText: 'Line 8 of the thread' })
    await line.tap()
    await page.waitForTimeout(400)
    await still(page, 'attach-away-after-tap')
    await sheet(page).waitFor({ state: 'detached' })
    expect(await page.locator('.composer-box').evaluate((el) => el.getBoundingClientRect().bottom)).toBe(low)
    expect(await plus(page).getAttribute('aria-expanded')).toBe('false')
    // The keyboard is not called up, and a touch inside the sheet does not put it away.
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('TEXTAREA')
    await plus(page).tap()
    await sheet(page).locator('.attach-grab').tap()
    expect(await sheet(page).count()).toBe(1)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('a sideways drag on the thumbnails or on the sheet stays in the chat', async () => {
  const page = await open('Sideways')
  try {
    await page.locator('.composer > input[type=file]').setInputFiles(['a', 'b'].map((n) => ({ name: `${n}.png`, mimeType: 'image/png', buffer: icon })))
    await expect.poll(() => page.locator('.upload-thumb:not(.busy)').count()).toBe(2)
    // Two thumbnails do not fill the row, so the row itself does not scroll: still not a way back.
    const row = (await page.locator('.upload-row').boundingBox())!
    expect(await page.locator('.upload-row').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false)
    await drag(page, [30, row.y + row.height / 2], [330, row.y + row.height / 2])
    await still(page, 'attach-swipe-row-after')
    expect(await page.locator('.sidebar.open').count()).toBe(0)
    await plus(page).tap()
    const bar = (await page.locator('.attach-bar').boundingBox())!
    await drag(page, [bar.x + 10, bar.y + bar.height / 2], [bar.x + 300, bar.y + bar.height / 2])
    expect(await page.locator('.sidebar.open').count()).toBe(0)
    expect(await sheet(page).count()).toBe(1)
    // On the chat itself the swipe still goes back.
    await page.keyboard.press('Escape')
    const line = (await page.locator('.message', { hasText: 'Line 6 of the thread' }).boundingBox())!
    await drag(page, [40, line.y + 10], [330, line.y + 10])
    await page.locator('.sidebar.open').waitFor()
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('Back puts the sheet away and stays in the chat; closed any other way, it leaves no step in the history', async () => {
  const page = await open('Back')
  try {
    const here = page.url()
    const steps = await page.evaluate(() => history.length)
    await plus(page).tap()
    await sheet(page).waitFor()
    await page.goBack()
    await sheet(page).waitFor({ state: 'detached' })
    await still(page, 'attach-back-after')
    expect(page.url()).toBe(here)
    await page.getByRole('textbox', { name: 'Message "Back"' }).waitFor()
    // Opened and put away by Escape, by a touch on the chat and by the X: no step is left behind.
    for (const away of [() => page.keyboard.press('Escape'), () => page.locator('.message', { hasText: 'Line 5 of the thread' }).tap(), () => plus(page).tap()]) {
      await page.locator('.composer textarea').blur()
      await plus(page).tap()
      await sheet(page).waitFor()
      await away()
      await sheet(page).waitFor({ state: 'detached' })
      await expect.poll(() => page.evaluate(() => (history.state as { layers?: string[] } | null)?.layers?.at(-1) ?? null)).toBe(null)
    }
    expect(page.url()).toBe(here)
    expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(steps + 1)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('the thumbnails scroll sideways under a finger, with momentum and the bounce at their ends, and never take the page back', async () => {
  const page = await open('Strip')
  try {
    await page.locator('.composer > input[type=file]').setInputFiles(Array.from({ length: 9 }, (_, i) => ({ name: `shot-${i}.png`, mimeType: 'image/png', buffer: icon })))
    await expect.poll(() => page.locator('.upload-thumb:not(.busy)').count()).toBe(9)
    const strip = page.locator('.upload-row')
    // iOS scrolls only a scroller a finger can land on: the row takes touches itself, scrolls
    // only sideways, and keeps its bounce (contain, not none).
    expect(await strip.evaluate((el) => { const s = getComputedStyle(el); return [s.pointerEvents, s.overflowX, s.touchAction, s.overscrollBehaviorX, el.scrollWidth > el.clientWidth] })).toEqual(['auto', 'auto', 'pan-x', 'contain', true])
    // A finger's flick along it, on a thumbnail and in the space above them: it scrolls on after
    // the finger lifts, and the chat stays.
    const r = (await strip.boundingBox())!
    const cdp = await page.context().newCDPSession(page)
    const flick = async (x: number, y: number, dx: number) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 8, y }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    for (const y of [r.y + r.height - 30, r.y + 10]) {
      await strip.evaluate((el) => el.scrollTo({ left: 0 }))
      await flick(Math.round(r.x + r.width - 60), Math.round(y), -200)
      await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(150)
    }
    // And back the other way, past its start: the page is not taken back to the list.
    await flick(Math.round(r.x + 60), Math.round(r.y + r.height - 30), 300)
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBe(0)
    expect(await page.locator('.sidebar.open').count()).toBe(0)
    await drag(page, [r.x + 40, r.y + r.height - 14], [r.x + 340, r.y + r.height - 14])
    expect(await page.locator('.sidebar.open').count()).toBe(0)
  } finally { await page.context().close() }
}, 60_000)


test.skipIf(!ready)('the thumbnails fade into the background at an end only while more of them lie past it', async () => {
  const page = await open('Fades')
  try {
    await page.locator('.composer > input[type=file]').setInputFiles(Array.from({ length: 9 }, (_, i) => ({ name: `shot-${i}.png`, mimeType: 'image/png', buffer: icon })))
    await expect.poll(() => page.locator('.upload-thumb:not(.busy)').count()).toBe(9)
    const strip = page.locator('.upload-row')
    // How far in from each end the row is faded (0 where it is whole), read from its mask.
    const ends = () => strip.evaluate((el) => {
      const s = getComputedStyle(el), mask = s.maskImage || s.getPropertyValue('-webkit-mask-image')
      if (!mask || mask === 'none') return [0, 0]
      return [parseFloat(s.getPropertyValue('--fade-start')), parseFloat(s.getPropertyValue('--fade-end'))]
    })
    const to = async (where: 'start' | 'middle' | 'end') => {
      await strip.evaluate((el, where) => el.scrollTo({ left: where === 'start' ? 0 : where === 'end' ? el.scrollWidth : (el.scrollWidth - el.clientWidth) / 2 }), where)
      await expect.poll(() => strip.evaluate((el) => [el.scrollLeft, el.scrollWidth - el.clientWidth])).toSatisfy(([at, most]: number[]) => (where === 'start' ? at === 0 : where === 'end' ? Math.abs(at! - most!) <= 1 : at! > 0 && at! < most!))
    }
    // Files just added leave the row at its end (they are brought into view). Back at the start,
    // more lies past the right end only.
    await to('start')
    await expect.poll(ends).toEqual([0, 32])
    const shot = async (name: string) => { if (shots) await page.screenshot({ path: path.join(shots, `strip-fade-${name}.png`) }) }
    await shot('start')
    await to('middle')
    await expect.poll(ends).toEqual([32, 32])
    await shot('middle')
    await to('end')
    await expect.poll(ends).toEqual([32, 0])
    await shot('end')
    // Down to a few that fit: no fade at either end.
    for (let i = 0; i < 6; i++) {
      await page.locator('.upload-thumb').last().getByRole('button', { name: /^Remove/ }).tap()
      await expect.poll(() => page.locator('.upload-thumb').count()).toBe(8 - i)
    }
    await expect.poll(ends).toEqual([0, 0])
  } finally { await page.context().close() }
}, 60_000)
