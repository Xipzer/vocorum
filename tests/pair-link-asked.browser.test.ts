// A pairing link opened in an app that has a hub: the app keeps it until he has answered what the page asks about it
// (command link_answered). One he has not answered is asked again after an update, one he has is not (updates.rs, taken).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const LINK = 'vocorum://pair?h=attic.example.ts.net&p=8443&hp=8080&a=203.0.113.7&c=ABC123&fp=00'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub); browser = await chromium.launch({ executablePath: chrome })
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

for (const [what, features, title, no] of [
  ['an app of one hub', [], /^This app is on /, 'Close'],
  ['an app that can have two', ['two-hubs'], /^Add attic beside /, 'Cancel'],
] as const) test.skipIf(!ready)(`${what} keeps a link while the page asks about it, and lets go of it with his answer`, async () => {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const answered: string[] = []
  await context.exposeFunction('answered', (link: string) => void answered.push(link))
  await context.addInitScript(`window.__TAURI_INTERNALS__ = { transformCallback: () => 0, unregisterCallback: () => {}, invoke: async (cmd, args) => { if (cmd === 'link_answered') await window.answered(args.link); return cmd === 'hubs' ? [] : null } }`)
  await context.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.114', platform: 'linux', paired: true, signedOut: false, origin: owner.origin, device: 'laptop', pendingLink: LINK, features } }))
  const p = await context.newPage(); p.setDefaultTimeout(10_000)
  await visit(p, `${owner.origin}/`)
  const asks = p.getByRole('dialog', { name: title })
  await asks.waitFor()
  expect(answered).toEqual([])
  await asks.getByRole('button', { name: no, exact: true }).last().click()
  await asks.waitFor({ state: 'detached' })
  await expect.poll(() => answered).toEqual([LINK])
  await context.close()
}, 60_000)
