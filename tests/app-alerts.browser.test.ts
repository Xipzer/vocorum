// "Notifications on this device" inside the app. The app shows alerts from its own connection, so the
// hub holds no push subscription for it and its state says "off" for every app, whatever he chose. The
// app keeps the choice (apps/desktop/src-tauri/src/events.rs) and says it (command alerts_on, feature
// "alerts"): the page shows that, also after the app is started again, and an app too old to say
// leaves the page as it was.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let general = ''

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub); browser = await chromium.launch({ executablePath: chrome })
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

// The app's bridge, standing in for the Rust side. The choice is kept outside the page's memory, as
// the app keeps it in a file: it is there after the page is loaded again (the app started again).
const shell = `(() => {
  globalThis.__name = (f) => f
  const callbacks = new Map(); let next = 1
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { const id = next++; callbacks.set(id, cb); return id },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      if (cmd === 'alerts_on') return localStorage.getItem('shell:alerts-off') === null && localStorage.getItem('shell:refused') === null
      if (cmd === 'set_alerts') {
        if (args.on && localStorage.getItem('shell:refused') !== null) return 'Notifications for Vocorum are off in System Settings. Turn them on there first.'
        if (args.on) localStorage.removeItem('shell:alerts-off'); else localStorage.setItem('shell:alerts-off', '1')
        return args.on ? 'Notifications are on for this device.' : 'Notifications are off for this device.'
      }
      if (cmd === 'events_subscribe') {
        const id = args.channel.id; let i = 0
        const ws = new WebSocket('ws://' + location.host + '/client/events')
        ws.onmessage = (m) => callbacks.get(id)?.({ index: i++, message: JSON.parse(m.data) })
        return null
      }
      return null
    },
  }
})()`

async function open(features: string[]): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: 'dark', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(shell)
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.60', platform: 'macos', paired: true, signedOut: false, origin: owner.origin, device: 'laptop', pendingLink: null, features } }))
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${general}`)
  await page.locator('.system-pop').first().waitFor({ state: 'attached' })
  return page
}
// What the page says of this device's alerts (the system light's detail), and what the bell offers.
const says = (page: Page) => page.locator('.system-pop').first().evaluate((el) => /Notifications (on|off) on this device/.exec(el.textContent ?? '')?.[1] ?? null)
const press = async (page: Page, item: string) => {
  await page.getByRole('button', { name: 'Notification settings' }).first().click()
  await page.getByText(item, { exact: true }).click()
}

test.skipIf(!ready)('the page shows what the app keeps: on for a device that never chose, off once he turned them off, and still off after a restart', async () => {
  // The hub says "off" for this device, as for every app: it has no push subscription.
  expect((await owner.json('/client/state')).notifications.push_subscribed).toBe(false)
  const page = await open(['alerts'])
  await expect.poll(() => says(page)).toBe('on')
  await press(page, 'Turn off notifications on this device')
  await expect.poll(() => says(page)).toBe('off')
  // The app is started again (the page loads afresh; the app's file is as he left it): still off.
  await page.reload()
  await page.locator('.system-pop').first().waitFor({ state: 'attached' })
  await page.waitForTimeout(1500)
  expect(await says(page)).toBe('off')
  // The hub's state comes again (a reconnect): it does not put the hub's answer over the app's.
  await page.evaluate(() => fetch('/client/state'))
  expect(await says(page)).toBe('off')
  await press(page, 'Turn on notifications on this device')
  await expect.poll(() => says(page)).toBe('on')
  await page.reload()
  await page.locator('.system-pop').first().waitFor({ state: 'attached' })
  await expect.poll(() => says(page)).toBe('on')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('turning them on while the system refuses the app\'s notifications does not show them as on', async () => {
  const page = await open(['alerts'])
  await page.evaluate(() => { localStorage.setItem('shell:alerts-off', '1'); localStorage.setItem('shell:refused', '1') })
  await page.reload()
  await page.locator('.system-pop').first().waitFor({ state: 'attached' })
  await page.waitForTimeout(1000)
  expect(await says(page)).toBe('off')
  await press(page, 'Turn on notifications on this device')
  await page.getByText('Notifications for Vocorum are off in System Settings. Turn them on there first.').first().waitFor()
  expect(await says(page)).toBe('off')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('an app that cannot say leaves the page with the hub\'s answer, as before', async () => {
  const page = await open([])
  await page.waitForTimeout(1500)
  expect(await says(page)).toBe('off')
  await page.context().close()
}, 60_000)
