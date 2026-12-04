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

// The app's side, played in the page: its commands, its event channel (HELLO and CLOSED, so a
// test can drop and restore the connection) and /app/info with the features it names.
async function inApp(name: string, features: string[]) {
  const owner = await pairedDevice(hub, name)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await ctx.addInitScript(`(() => {
    const callbacks = new Map(); let next = 1, channel = null, index = 0
    window.emitApp = (t) => channel && callbacks.get(channel)?.({ index: index++, message: { t, d: null } })
    window.__TAURI_INTERNALS__ = {
      transformCallback: (cb) => { callbacks.set(next, cb); return next++ },
      unregisterCallback: (id) => callbacks.delete(id),
      invoke: async (cmd, args) => {
        if (cmd === 'events_subscribe') { channel = args.channel.id; setTimeout(() => window.emitApp('HELLO'), 0) }
        if (cmd === 'ui_pending') return 7
        if (cmd === 'ui_apply') sessionStorage.setItem('applied', String(Number(sessionStorage.getItem('applied') ?? 0) + 1))
        return null
      },
    }
  })()`)
  await ctx.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.50', platform: 'ios', paired: true, signedOut: false, origin: owner.origin, device: 'Phone', pendingLink: null, features } }))
  const page = await ctx.newPage()
  let loads = 0
  page.on('load', () => loads++)
  await visit(page, `${owner.origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').first().waitFor()
  loads = 0
  const applied = () => page.evaluate(() => Number(sessionStorage.getItem('applied') ?? 0))
  // The connection drops and comes back: the page asks the app whether a new interface is ready.
  const reconnect = async () => {
    await page.evaluate(() => { const w = window as unknown as { emitApp: (t: string) => void }; w.emitApp('CLOSED'); w.emitApp('HELLO') })
    await page.waitForTimeout(500)
  }
  const hidden = async (on: boolean) => {
    await page.evaluate((on) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (on ? 'hidden' : 'visible') })
      document.dispatchEvent(new Event('visibilitychange'))
    }, on)
    await page.waitForTimeout(300)
  }
  const resumed = async (hiddenMs = 60_000) => {
    await page.evaluate((hiddenMs) => window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs } })), hiddenMs)
    await page.waitForTimeout(500)
  }
  return { ctx, page, loads: () => loads, applied, reconnect, hidden, resumed }
}

test.skipIf(!ready)('in an app that says when it comes to the front, a new interface waits for that: not when hidden or while typing, then at once, the draft kept', async () => {
  const app = await inApp('fresh-resumed', ['resumed'])
  const { page } = app
  try {
    const box = page.locator('.composer textarea')
    // Known on reconnecting, and hidden after: it stays.
    await app.reconnect()
    await app.hidden(true)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.hidden(false)
    // Back at the front while writing in the box: not now.
    await box.tap()
    await box.fill('half a thought')
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    // Back at the front with the box put down (its text kept, focus elsewhere): not after a
    // moment away (a system menu had focus), but after a two-second switch to another app it
    // moves, once.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await app.resumed(400)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.resumed(2_000)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    expect(await app.applied()).toBe(1)
    await page.locator('.messages .message').first().waitFor()
    expect(await box.inputValue()).toBe('half a thought')
    expect(page.url()).toContain(`#/c/${demo.thread.id}`)
    // The same interface again on the next return: no second reload.
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([1, 1])
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('an app that does not say when it comes to the front keeps the browser rule: a new interface once the page is hidden', async () => {
  const app = await inApp('fresh-older-app', [])
  try {
    await app.page.mouse.click(200, 300)
    await app.reconnect()
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await app.hidden(true)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    expect(await app.applied()).toBe(1)
  } finally { await app.ctx.close() }
}, 60_000)
