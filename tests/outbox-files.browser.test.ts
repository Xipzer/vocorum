// Files with no connection are not lost either: a file that cannot reach the hub waits (not
// failed) and goes up by itself when the hub can be reached, and Retry tries at once; a message
// sent while one of its files waits goes when the file is up. The outbox then keeps the message
// and its files until the hub answers (panels: a slow send). Desktop tiles and
// the phone's row both say it is waiting.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page, type Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, visit, type TestDevice } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const built = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(built, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  const { Hub } = await import('../src/hub.ts')
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: built })
  await t.hub.start()
  demo = await startDemoBot(t.hub)
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await t?.cleanup()
})

async function open(name: string, phone = false, theme?: 'dark') {
  const owner = await pairedDevice(t.hub, name)
  const ctx = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    ...(phone && { isMobile: true, hasTouch: true }),
    extraHTTPHeaders: { 'tailscale-user-login': LOGIN },
    serviceWorkers: 'block',
  })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  if (theme) await ctx.addInitScript((v) => localStorage.setItem('theme', v), theme)
  const page = await ctx.newPage()
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').first().waitFor()
  return { ctx, page, owner }
}

// His messages on the hub with these words, oldest first, with their files' names.
const onHub = async (owner: TestDevice, mark: string) =>
  ((await owner.json<{ messages: Array<{ content: string; attachments: Array<{ filename: string }> }> }>(`/client/channels/${demo.thread.id}/messages?limit=50`)).messages)
    .filter((m) => m.content.startsWith(mark)).reverse().map((m) => `${m.content} [${m.attachments.map((a) => a.filename).join(', ')}]`)
const png = (name: string) => ({ name, mimeType: 'image/png', buffer: fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png')) })
const attach = (page: Page, name: string) => page.locator('.composer input[type=file]').first().setInputFiles(png(name))
const uploads = (page: Page, handle: (route: Route) => Promise<void>) => page.route('**/client/uploads', (route) => (route.request().method() === 'POST' ? handle(route) : route.fallback()))
const sends = (page: Page, handle: (route: Route) => Promise<void>) => page.route('**/client/channels/*/messages', (route) => (route.request().method() === 'POST' ? handle(route) : route.fallback()))
const back = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')))

test.skipIf(!ready)('a file that cannot reach the hub waits, not failed, and goes up by itself when the hub is back; Retry tries at once', async () => {
  const { ctx, page } = await open('files-wait')
  try {
    // The 1s label lives for just one tick. A loaded test runner can miss it
    // entirely between polls, so advance the page clock one tick at a time.
    const now = Date.now()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 5_000)
    let tries = 0
    await uploads(page, async (route) => { tries++; await route.abort('internetdisconnected') })
    await attach(page, 'chart.png')
    const tile = page.locator('.upload-tile', { hasText: 'chart.png' })
    await tile.getByText('Waiting for connection').waitFor()
    expect(await tile.getAttribute('class')).toMatch(/\bwaiting\b/)
    expect(await tile.getAttribute('class')).not.toMatch(/\bfailed\b/)
    expect(await tile.getByText('Upload failed').count()).toBe(0)
    // No second attempt before the three-second deadline.
    const timer = tile.getByRole('timer')
    for (const seconds of [3, 2, 1]) {
      await expect.poll(() => timer.textContent()).toBe(`Trying again in ${seconds}s`)
      expect(tries).toBe(1)
      await page.clock.runFor(1_000)
    }
    await expect.poll(() => tries).toBe(2)
    await expect.poll(() => timer.textContent()).toBe('Trying again in 10s')
    // Retry must start a third upload even with the clock still paused.
    await tile.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => tries).toBe(3)
    await expect.poll(() => timer.textContent()).toBe('Trying again in 30s')
    // The connection is back: it goes up with no click, and is an ordinary file in the box.
    await page.unroute('**/client/uploads')
    const uploaded = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/client/uploads') && r.ok())
    await back(page)
    await uploaded
    await expect.poll(() => tile.getAttribute('class')).not.toMatch(/\b(waiting|failed|busy)\b/)
    // Let the confirmation finish on the paused clock.
    await page.clock.runFor(1000)
    await expect.poll(() => tile.locator('.upload-progress').count()).toBe(0)
    expect(await tile.getByText('Waiting for connection').count()).toBe(0)
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('sent while its file waits: the message goes, once, with the file, when the hub is back', async () => {
  const { ctx, page, owner } = await open('files-send-waiting')
  try {
    await uploads(page, (route) => route.abort('internetdisconnected'))
    await attach(page, 'waited.png')
    await page.locator('.upload-tile', { hasText: 'waited.png' }).getByText('Waiting for connection').waitFor()
    const box = page.locator('.composer textarea')
    await box.fill('zz-wait here is the chart')
    await box.press('Enter')
    // Nothing goes while the file cannot: the error for a failed file is not said.
    await page.waitForTimeout(800)
    expect(await onHub(owner, 'zz-wait')).toEqual([])
    expect(await page.locator('.composer-error, .error-note', { hasText: 'failed to upload' }).count()).toBe(0)
    await page.unroute('**/client/uploads')
    await back(page)
    await expect.poll(() => onHub(owner, 'zz-wait'), { timeout: 15_000 }).toEqual(['zz-wait here is the chart [waited.png]'])
    await expect.poll(() => page.locator('.upload-tile').count()).toBe(0)
    expect(await box.inputValue()).toBe('')
    await page.waitForTimeout(1_500)
    expect(await onHub(owner, 'zz-wait')).toEqual(['zz-wait here is the chart [waited.png]'])
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a phone: a waiting file is dimmed under a clock and the word Waiting, no red; a tap tries again', async () => {
  const { ctx, page } = await open('files-phone', true)
  try {
    let tries = 0
    await uploads(page, async (route) => { tries++; await route.abort('internetdisconnected') })
    await attach(page, 'phone.png')
    const thumb = page.locator('.upload-thumb', { hasText: '' }).filter({ has: page.locator('.upload-thumb-retry', { hasText: 'Waiting' }) })
    await thumb.waitFor()
    expect(await thumb.getAttribute('class')).not.toMatch(/\bfailed\b/)
    expect(await page.locator('.upload-reasons').count()).toBe(0)
    const before = tries
    await thumb.getByRole('button', { name: /is waiting for connection\. Retry now$/ }).click()
    await expect.poll(() => tries).toBeGreaterThan(before)
    await page.locator('.upload-thumb.waiting').waitFor()
    await page.unroute('**/client/uploads')
    await back(page)
    await expect.poll(() => page.locator('.upload-thumb.waiting').count(), { timeout: 2_000 }).toBe(0)
  } finally { await ctx.close() }
}, 60_000)

// Stills of the countdown: the tile on a desktop and the phone's thumbnail, Vocorum and Dark.
test.skipIf(!ready || !process.env['HUB_SCREENSHOTS'])('stills: a waiting file counts down to its next try', async () => {
  for (const theme of [undefined, 'dark'] as const)
    for (const phone of [false, true]) {
      const { ctx, page } = await open(`files-still-${theme ?? 'vocorum'}-${phone}`, phone, theme)
      try {
        await uploads(page, (route) => route.abort('internetdisconnected'))
        await attach(page, 'chart.png')
        await page.getByRole('timer').first().waitFor()
        await page.locator('.composer, .footer').first().screenshot({ path: path.join(process.env['HUB_SCREENSHOTS']!, `upload-wait-${phone ? 'phone' : 'desktop'}-${theme ?? 'vocorum'}.png`) })
      } finally { await ctx.close() }
    }
}, 60_000)
