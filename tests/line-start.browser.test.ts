// A start whose first questions fail before the app's module is there: the page closes its line before it had one, and opens it again
// as the hub answers. The app has one receiver, joined by the script in the head (web/public/theme.js); a goodbye clears it.
import fs from 'node:fs'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { executablePath } from './fold-kit.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>, browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  browser = await chromium.launch({ executablePath })
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

const shell = `(() => {
  globalThis.__name = (f) => f
  const callbacks = new Map(), places = new Map(); let next = 1, receiver, line
  const tell = (message) => {
    if (!callbacks.has(receiver)) return
    const index = places.get(receiver) ?? 0
    places.set(receiver, index + 1); callbacks.get(receiver)({ index, message })
  }
  window.calls = []
  window.connect = () => { line = new WebSocket('ws://' + location.host + '/client/events'); line.onmessage = (m) => tell(JSON.parse(m.data)) }
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { callbacks.set(next, cb); return next++ },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      if (cmd.startsWith('events_')) window.calls.push(cmd)
      if (cmd === 'events_subscribe') receiver = args.channel.id
      if (cmd === 'events_unsubscribe') receiver = undefined
      return null
    },
  }
})()`

test.skipIf(!ready)('a start that fails before the app is read has its events once the hub answers', async () => {
  const owner = await pairedDevice(t.hub)
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true, sameSite: 'Strict' }])
  await context.addInitScript(shell)
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.60', platform: 'macos', paired: true, signedOut: false, origin: owner.origin, device: 'laptop', pendingLink: null, features: [] } }))
  let away = true, read = () => {}
  const module = new Promise<void>((done) => { read = done })
  await context.route(/\/client\/(state|auth\/status)/, (route) => away ? route.fulfill({ status: 503, json: { message: 'away' } }) : route.continue())
  await context.route(/\/assets\/core-[^/]*\.js$/, async (route) => { await module; await route.continue() })
  const page = await context.newPage()
  await visit(page, `${owner.origin}/#/c/${general}`)
  await page.locator('.hub-unreachable').waitFor()
  read()
  await page.waitForTimeout(500)
  away = false
  await page.evaluate(() => (window as unknown as { connect: () => void }).connect())
  await page.locator('.composer').first().waitFor({ timeout: 30_000 })
  await owner.json(`/client/channels/${general}/messages`, { method: 'POST', body: JSON.stringify({ content: 'after the start' }) })
  await page.getByText('after the start').first().waitFor()
}, 90_000)
