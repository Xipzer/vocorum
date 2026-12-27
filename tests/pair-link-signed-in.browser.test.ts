// A pairing link opened in an app that is already signed in (the Add a device QR code scanned with
// this device's own camera): the app says the device is already added, or which hub it is on,
// instead of opening and showing nothing. The page is told it is the app; /app/info is the app's.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { Hub } from '../src/hub.ts'
import { KEEP_OUTSIDE, LOGIN, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((s) => fs.existsSync(s)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser
let owner: TestDevice

const bridge = `window.__TAURI_INTERNALS__ = { transformCallback: () => 0, unregisterCallback: () => {}, invoke: async (cmd) => (cmd === 'window_maximized' || cmd === 'take_update_check' || cmd === 'auto_update' ? false : null) }`
const link = (hub: string) => `vocorum://pair?h=${hub}&a=100.64.0.1&p=47443&hp=47080&fp=${'ab'.repeat(32)}&c=ABCDEFGHJK`

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub, 'iPad')
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => {
  await browser?.close()
  await t?.cleanup()
})

async function app(pendingLink: string | null) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width: 1024, height: 768 } })
  const k = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(bridge)
  const state = { pendingLink }
  await context.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.66', platform: 'ios', paired: true, signedOut: false, origin: 'https://attic.tail1234.ts.net:47443', device: 'iPad', pendingLink: state.pendingLink, features: ['scan', 'pair-code', 'pair-advanced'] } }))
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  await p.goto(`${owner.origin}/`)
  await p.locator('.composer, .channel-list, .sidebar').first().waitFor()
  return { p, state, context }
}

check('a code for the hub this app is on: already added, nothing to do', async () => {
  const { p, state, context } = await app(null)
  expect(await p.getByRole('dialog').count()).toBe(0)
  // The link arrives while the app is open.
  state.pendingLink = link('attic.tail1234.ts.net')
  await p.evaluate(() => window.dispatchEvent(new Event('vocorum-pair-link')))
  const dialog = p.getByRole('dialog', { name: 'Already added' })
  await dialog.waitFor()
  expect(await dialog.innerText()).toContain('This device is on attic already')
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  await dialog.waitFor({ state: 'detached' })
  // The app still holds the link: it is not said twice, nor after a reload.
  await p.evaluate(() => window.dispatchEvent(new Event('vocorum-pair-link')))
  await p.reload()
  await p.locator('.composer, .channel-list, .sidebar').first().waitFor()
  await p.waitForTimeout(500)
  expect(await p.getByRole('dialog').count()).toBe(0)
  // What the tab keeps of it is no link: its code lets a device in.
  expect(await p.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }]))).not.toMatch(/vocorum:\/\/|ABCDEFGHJK/)
  await context.close()
})

check('a code for another hub, opened from cold: which hub this app is on, what logging out would do, and the browser', async () => {
  const { p, context } = await app(link('studio.tail1234.ts.net'))
  const dialog = p.getByRole('dialog', { name: 'This app is on attic' })
  await dialog.waitFor()
  const text = await dialog.innerText()
  expect(text).toContain('That code is for studio')
  expect(text).toContain('would sign you out of attic')
  await p.evaluate(KEEP_OUTSIDE)
  await dialog.getByRole('button', { name: 'Open in browser' }).click()
  await dialog.waitFor({ state: 'detached' })
  expect(await p.evaluate(() => (window as any).opened[0])).toBe(`http://100.64.0.1:47080/?code=ABCDEFGHJK&h=studio.tail1234.ts.net&p=47443&fp=${'ab'.repeat(32)}`)
  await context.close()
})

check('a code whose address is a name and not a number: no button leads there', async () => {
  const { p, context } = await app(link('studio.tail1234.ts.net').replace('100.64.0.1', 'facade.de'))
  const dialog = p.getByRole('dialog', { name: 'This app is on attic' })
  await dialog.waitFor()
  expect(await dialog.getByRole('button', { name: 'Open in browser' }).count()).toBe(0)
  await context.close()
})
