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
  await page.getByPlaceholder(`Message ${name}`).waitFor()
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
    await page.getByPlaceholder('Message Back').waitFor()
    // Opened and put away by Escape, by a touch on the chat and by the X: no step is left behind.
    for (const away of [() => page.keyboard.press('Escape'), () => page.locator('.message', { hasText: 'Line 5 of the thread' }).tap(), () => plus(page).tap()]) {
      await page.locator('.composer textarea').blur()
      await plus(page).tap()
      await sheet(page).waitFor()
      await away()
      await sheet(page).waitFor({ state: 'detached' })
      await expect.poll(() => page.evaluate(() => (history.state as { sheet?: string } | null)?.sheet ?? null)).toBe(null)
    }
    expect(page.url()).toBe(here)
    expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(steps + 1)
  } finally { await page.context().close() }
}, 60_000)
