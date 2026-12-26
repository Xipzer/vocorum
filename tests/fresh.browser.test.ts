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
async function inApp(name: string, features: string[], refuseFirst = false) {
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
        if (cmd === 'ui_apply') {
          const attempt = Number(sessionStorage.getItem('applied') ?? 0) + 1
          sessionStorage.setItem('applied', String(attempt))
          if (${refuseFirst} && attempt === 1) throw new Error('could not read the ready bundle')
        }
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
  return { ctx, page, owner, loads: () => loads, applied, reconnect, hidden, resumed }
}

test.skipIf(!ready)('a safe interface switch preserves a draft and two undelivered rows in order', async () => {
  const app = await inApp('fresh-pending', ['resumed'])
  const { page, owner } = app
  const pattern = '**/client/channels/*/messages'
  const box = page.locator('.composer textarea')
  const queued = () => page.locator('.messages .message.sending .markdown').allInnerTexts()
  const onHub = async () => (await owner.json<{ messages: Array<{ content: string }> }>(`/client/channels/${demo.thread.id}/messages?limit=50`))
    .messages.map((m) => m.content).filter((t) => t.startsWith('switch-test '))
  const rows = ['switch-test first', 'switch-test second']
  let refused = 0
  try {
    await page.route(pattern, (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      refused++
      return route.abort('internetdisconnected')
    })
    for (const text of rows) {
      await box.fill(text)
      await box.press('Enter')
      await expect.poll(() => box.inputValue()).toBe('')
    }
    await expect.poll(queued).toEqual(rows)
    await expect.poll(() => refused).toBeGreaterThan(0)
    await box.fill('a separate unsent draft')
    await app.resumed(2000)
    expect(await app.applied()).toBe(0)
    await box.blur()
    await app.resumed(2000)
    await expect.poll(app.loads).toBe(1)
    await expect.poll(queued).toEqual(rows)
    expect(await app.applied()).toBe(1)
    expect(await box.inputValue()).toBe('a separate unsent draft')
    expect(await onHub()).toEqual([])
    await page.unroute(pattern)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(onHub).toEqual(rows)
    await expect.poll(queued).toEqual([])
    await app.reconnect()
    expect(await onHub()).toEqual(rows)
    expect(await box.inputValue()).toBe('a separate unsent draft')
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('tapping a notice for a gone destination cannot substitute a different chat', async () => {
  const app = await inApp('gone-destination', ['resumed'])
  const { page } = app
  try {
    await page.locator('.composer textarea').fill('keep this thought')
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {
      data: { type: 'notification-click', channel_id: '999999999999999999', message_id: '888888888888888888' },
    })))
    await page.getByText('Channel unavailable', { exact: true }).first().waitFor({ timeout: 7500 })
    expect(await page.locator('.messages .message').count()).toBe(0)
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, demo.thread.id)
    await expect.poll(() => page.locator('.composer textarea').inputValue()).toBe('keep this thought')
  } finally { await app.ctx.close() }
}, 30_000)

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

test.skipIf(!ready)('on an iPhone a new interface comes as the page is shown again, before the app says he is back', async () => {
  const app = await inApp('fresh-shown', ['resumed'])
  const { page } = app
  try {
    const box = page.locator('.composer textarea')
    await box.tap()
    await box.fill('half a thought')
    await app.hidden(true)
    await page.waitForTimeout(1_000)
    // Writing: not now.
    await app.hidden(false)
    expect([await app.applied(), app.loads()]).toEqual([0, 0])
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await app.hidden(true)
    await page.waitForTimeout(1_000)
    await app.hidden(false)
    await expect.poll(() => app.loads(), { timeout: 10_000 }).toBe(1)
    await page.locator('.messages .message').first().waitFor()
    // The app's word after it changes nothing.
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([1, 1])
    expect(await box.inputValue()).toBe('half a thought')
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('a refused interface switch can be retried on the next safe return without a reload loop', async () => {
  const app = await inApp('fresh-refused', ['resumed'], true)
  try {
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([1, 0])
    await app.reconnect()
    await app.resumed(400)
    expect([await app.applied(), app.loads()]).toEqual([1, 0])
    await app.resumed(2_000)
    await expect.poll(() => app.loads()).toBe(1)
    await app.page.locator('.messages .message').first().waitFor()
    await app.resumed()
    expect([await app.applied(), app.loads()]).toEqual([2, 1])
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
