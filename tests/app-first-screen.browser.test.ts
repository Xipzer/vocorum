// The app's first screen with no hub yet: each way pairing can fail says why with its one fix.
// A code problem (wrong, expired, used) asks for the right code or a new one, never Advanced setup;
// a hub that does not answer offers Advanced setup. The page is told it is the app, and the app's
// commands fail with its own "WORD: words" errors (apps/desktop/src-tauri/src/pairing.rs).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { Hub } from '../src/hub.ts'
import { LOGIN, startTestHub } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((s) => fs.existsSync(s)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => {
  await browser?.close()
  await t?.cleanup()
})

// The words the app rejects pair_by_code with, as a Tauri command does: a plain string.
async function typeCode(said: string, by: 'code' | 'advanced' = 'code') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  await ctx.addInitScript(`window.__TAURI_INTERNALS__ = { transformCallback: () => 0, unregisterCallback: () => {}, invoke: async (cmd) => { if (cmd === 'pair_by_code' || cmd === 'pair_advanced') throw ${JSON.stringify(said)}; return null } }`)
  await ctx.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.66', platform: 'ios', paired: false, signedOut: false, origin: null, device: null, pendingLink: null, features: ['scan', 'pair-code', 'pair-advanced'] } }))
  await ctx.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
  const p = await ctx.newPage()
  p.setDefaultTimeout(10_000)
  await p.goto(`http://localhost:${t.hub.port}/`)
  await p.getByRole('button', { name: by === 'code' ? 'Enter code' : 'Advanced setup' }).click()
  await p.getByLabel('Code').fill('ABC123')
  if (by === 'advanced') await p.getByLabel('Hub address').fill('192.0.2.7')
  await p.getByRole('button', { name: 'Add this device' }).click()
  const alert = p.getByRole('alert')
  await alert.waitFor()
  const out = { text: await alert.innerText(), advanced: await alert.getByRole('button', { name: 'Open Advanced setup' }).count() }
  await ctx.close()
  return out
}

check('a code problem says which, with its own fix and no Advanced setup', async () => {
  for (const [said, sentence] of [
    ['BAD_CODE: Pairing code expired', 'This code has expired. Ask who invited you'],
    ['BAD_CODE: Pairing code already used', 'This code was already used. Ask who invited you'],
    ['BAD_CODE: Unknown pairing code', 'That code is not right. Check it against the other screen.'],
  ]) {
    const { text, advanced } = await typeCode(said!)
    expect(text).toContain(sentence)
    expect(text).not.toContain('BAD_CODE')
    expect(advanced).toBe(0)
  }
})

check('a hub that does not answer offers Advanced setup', async () => {
  const { text, advanced } = await typeCode('HUB_UNREACHABLE: the hub did not answer. Check the hub computer is on.')
  expect(text).toContain('Your hub did not answer.')
  expect(advanced).toBe(1)
})

check('an address where something else answers is said to be no hub, and nothing in Advanced setup points to itself', async () => {
  const other = await typeCode('NOT_A_HUB: something answers at that address, but it is not a Vocorum hub. Check the address.')
  expect(other.text).toContain('it is not a Vocorum hub. Check the hub name')
  for (const said of ['HUB_UNREACHABLE: nothing answered at 192.0.2.7:47080.', 'NOT_A_HUB: something answers at that address.']) {
    const { text, advanced } = await typeCode(said, 'advanced')
    expect(text).toMatch(/Check .*the address and the setup port/)
    expect(text).not.toContain('Advanced setup')
    expect(advanced).toBe(0)
  }
})

check('a hub that breaks off while it adds the device says to try again, not a number', async () => {
  const { text } = await typeCode('The hub answered 421.')
  expect(text).toContain('The hub could not do that now. Try again in a moment.')
  expect(text).not.toContain('421')
})
