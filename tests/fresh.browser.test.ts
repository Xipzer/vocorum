// An open page moves to the hub's new build by itself: after the hub is updated and the page's
// connection comes back, a page in use stays as it is, and reloads into the new build once it
// is hidden. Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, waitFor, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const built = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(built, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let webDir: string

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  // The hub serves a copy of the build, so the test can put a "new build" in its place.
  webDir = path.join(t.paths.root, 'web-under-test')
  fs.cpSync(built, webDir, { recursive: true })
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(!ready)('after the hub is updated, a page in use keeps its build until it is hidden, then loads the new one', async () => {
  const owner = await pairedDevice(hub, 'fresh-1')
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  let gate = Promise.resolve(), resume = () => {}, cut = async () => {}, connects = 0
  await page.routeWebSocket('**/client/events', async client => {
    await gate
    const server = client.connectToServer()
    cut = async () => { await Promise.all([client.close({ code: 1000 }), server.close({ code: 1000 })]) }
    server.onMessage(raw => {
      if (JSON.parse(String(raw)).t === 'HELLO') connects++
      client.send(raw)
    })
  })
  const entry = () => page.locator('script[type="module"][src^="/assets/"]').getAttribute('src')
  const reconnect = async () => {
    const before = connects
    gate = new Promise<void>(r => { resume = r })
    await cut()
    resume()
    await waitFor(() => connects > before)
  }
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').first().waitFor()
  await waitFor(() => connects > 0)
  const old = (await entry())!
  // A reconnect with the same build on the hub changes nothing, hidden or not.
  let loads = 0
  page.on('load', () => loads++)
  await reconnect()
  await page.waitForTimeout(500)
  expect(loads).toBe(0)

  // The hub gets a new build: the same script under a new name, named by its index.html.
  const fresh = old.replace(/\.js$/, '-next.js')
  fs.copyFileSync(path.join(webDir, old), path.join(webDir, fresh))
  const index = path.join(webDir, 'index.html')
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace(old, fresh))

  // In view and just used: the page learns of the build on reconnecting and stays put.
  await page.mouse.click(640, 400)
  const asked = page.waitForResponse(r => new URL(r.url()).pathname === '/' && r.request().resourceType() === 'fetch')
  await reconnect()
  await asked
  await page.waitForTimeout(500)
  expect(loads).toBe(0)
  expect(await entry()).toBe(old)

  // Hidden: it moves to the new build, and lands on the same thread.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => loads, { timeout: 10_000 }).toBe(1)
  await page.locator('.messages .message').first().waitFor()
  expect(await entry()).toBe(fresh)
  expect(page.url()).toContain(`#/c/${demo.thread.id}`)
  await ctx.close()
}, 60_000)
