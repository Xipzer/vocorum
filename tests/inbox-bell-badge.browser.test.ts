// The inbox bell's red count sits on the same lower-right corner as the other user panel counts
// on desktop web and on a phone: it covers the glyph's lower-right quarter, and neither the bell
// nor anything else in the user panel moves or changes size when the count comes and goes.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { readSecret } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, type TestDevice, NO_CHAT } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser
let owner: TestDevice
let asked = 0

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub, 'desktop')
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => {
  await browser?.close()
  await t?.cleanup()
})

// Pending requests from an agent: each one adds one to the bell.
async function ask(n: number) {
  const token = readSecret(t.paths.adminToken)
  for (let i = 0; i < n; i++, asked++) {
    const res = await fetch(`http://127.0.0.1:${t.hub.port}/admin/requests`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ method: 'POST', route: `/client/guilds/${t.config.guildId}/invites`, body: { username: `guest${asked}` }, reason: 'A guest for the badge', origin: 'badge test' }) })
    expect(res.status).toBeLessThan(300)
  }
}

check('the bell\'s count overlaps the bell\'s lower-right and moves nothing, on a desktop and a phone', async () => {
  const pages = await Promise.all((['desktop', 'phone'] as const).map(async (name) => {
    const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce', ...(name === 'phone' ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } }) })
    const k = owner.cookie!.indexOf('=')
    await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const p = await context.newPage()
    p.setDefaultTimeout(8000)
    await p.goto(`${owner.origin}/${NO_CHAT}`)
    // On a phone the user panel is in the channel drawer.
    if (name === 'phone') await p.getByRole('button', { name: 'Channels' }).first().click()
    const bell = p.locator('.user-panel > .inbox-button')
    await bell.waitFor()
    await expect.poll(() => bell.evaluate((el) => { const r = el.getBoundingClientRect(); return r.x >= 0 && r.right <= innerWidth })).toBe(true)
    const layout = () => p.evaluate(() => [...document.querySelectorAll('.user-panel > *')].filter((el) => el.getClientRects().length).map((el) => { const r = el.getBoundingClientRect(); return [el.className, r.x, r.y, r.width, r.height] }))
    expect(await bell.locator('.num').count()).toBe(0)
    return { name, context, bell, layout, before: { bell: await bell.boundingBox(), layout: await layout() } }
  }))
  for (const [more, text] of [[1, '1'], [8, '9'], [14, '23'], [77, '99+']] as const) {
    await ask(more)
    for (const { name, bell, layout, before } of pages) {
      await expect.poll(() => bell.locator('.num').textContent(), { timeout: 15_000 }).toBe(text)
      const badge = (await bell.locator('.num').boundingBox())!
      const glyph = (await bell.locator('svg').boundingBox())!
      const quarter = { x: glyph.x + glyph.width / 2, y: glyph.y + glyph.height / 2, right: glyph.x + glyph.width, bottom: glyph.y + glyph.height }
      expect(badge.x < quarter.right && badge.x + badge.width > quarter.x && badge.y < quarter.bottom && badge.y + badge.height > quarter.y, `${name} ${text} over the lower-right quarter`).toBe(true)
      expect(await bell.getAttribute('aria-label')).toBe(`Inbox: ${asked} waiting for you`)
      if (text.length === 1) {
        expect(Math.abs(badge.x + badge.width / 2 - (glyph.x + glyph.width * 0.9)), `${name} ${text} across`).toBeLessThan(1.5)
        expect(Math.abs(badge.y + badge.height / 2 - quarter.bottom), `${name} ${text} down`).toBeLessThan(1.5)
      }
      const panel = (await bell.locator('xpath=..').boundingBox())!
      // How much of the glyph's box the badge covers. A wide count may cover no more than 21%, what
      // "23" covered when it was centred on the corner and judged right; the bell stays readable.
      const covered = (Math.max(0, Math.min(badge.x + badge.width, glyph.x + glyph.width) - Math.max(badge.x, glyph.x)) * Math.max(0, Math.min(badge.y + badge.height, glyph.y + glyph.height) - Math.max(badge.y, glyph.y))) / (glyph.width * glyph.height)
      if (text.length > 1) expect(covered, `${name} ${text} covers ${(covered * 100).toFixed(1)}% of the bell`).toBeLessThanOrEqual(0.21)
      expect(badge.x + badge.width, `${name} ${text} inside the panel`).toBeLessThanOrEqual(panel.x + panel.width - 3)
      expect(badge.height).toBeGreaterThanOrEqual(16)
      // A click on the badge is a click on the bell.
      expect(await bell.evaluate((el) => { const r = el.querySelector('.num')!.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })).toBe(true)
      // The bell and everything beside it stay where they were without a count.
      expect(await bell.boundingBox(), `${name} ${text} bell`).toEqual(before.bell)
      expect(await layout(), `${name} ${text} panel`).toEqual(before.layout)
    }
  }
  for (const { context } of pages) await context.close()
}, 120_000)

// Discord's Inbox button swells once to 1.35 over 600 ms when something is added (motion index MOT022).
check('the bell swells once when something new needs him: not for what was there, not when it goes, not with less motion', async () => {
  const open = async (reducedMotion: 'reduce' | 'no-preference') => {
    const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion })
    const k = owner.cookie!.indexOf('=')
    await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const p = await context.newPage()
    p.setDefaultTimeout(8000)
    await p.addInitScript(() => {
      const seen: unknown[] = [], animate = Element.prototype.animate
      Object.assign(window, { swells: seen })
      Element.prototype.animate = function (frames, options) {
        if (typeof options === 'object' && options.id === 'inbox-swell') seen.push([(this as HTMLElement).classList.contains('inbox-button'), (frames as { scale: number[] }).scale, options.duration])
        return animate.call(this, frames, options)
      }
    })
    await p.goto(`${owner.origin}/${NO_CHAT}`)
    const count = p.locator('.user-panel > .inbox-button .num')
    return { context, count, swells: () => p.evaluate(() => (window as unknown as { swells: unknown[] }).swells) }
  }
  await ask(1)
  const calm = await open('reduce'), page = await open('no-preference')
  const shown = asked > 99 ? '99+' : String(asked)
  for (const { count } of [calm, page]) await expect.poll(() => count.textContent(), { timeout: 15_000 }).toBe(shown)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  expect(await page.swells()).toEqual([])
  await ask(1)
  await expect.poll(page.swells).toEqual([[true, [1, 1.35, 1], 600]])
  const token = readSecret(t.paths.adminToken)
  const { requests } = await (await fetch(`http://127.0.0.1:${t.hub.port}/admin/requests`, { headers: { authorization: `Bearer ${token}` } })).json() as { requests: Array<{ id: string; status: string }> }
  await owner.json(`/client/requests/${requests.find((r) => r.status === 'pending')!.id}/deny`, { method: 'POST' })
  await new Promise((resolve) => setTimeout(resolve, 1000))
  expect(await page.swells()).toHaveLength(1)
  expect(await calm.swells()).toEqual([])
  for (const { context } of [calm, page]) await context.close()
}, 60_000)
