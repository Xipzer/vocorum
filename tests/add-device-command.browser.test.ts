// /add-device: one of Vocorum's own slash commands (vocorum-commands.tsx), in any message box. Its
// card opens over the box, only on this device (QR code, short code, countdown), and says when the
// device is in. Nothing reaches a bot or the hub's messages.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, visit } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, owner: TestDevice, channel: string

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub, 'owner laptop')
  const state = await owner.json('/client/state')
  channel = state.channels.find((c: { name: string }) => c.name === 'general').id
  browser = await chromium.launch({ executablePath })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await t?.cleanup()
})

test.skipIf(!ready)('/add-device shows a card only you see, and says when the device is in', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width: 1280, height: 800 } })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  // This test hub has no private network, so the hub gives no QR address: stand one in, as a hub
  // on Tailscale gives, so the card shows its code.
  await p.route('**/client/devices/pair', async (r) => {
    const j = await (await r.fetch()).json()
    await r.fulfill({ json: { ...j, qr: `http://100.64.0.1:47080/?code=${j.code}&h=hub.example.ts.net&p=47443&fp=${'ab'.repeat(32)}`, hub: { name: 'hub.example.ts.net', short: 'hub' } } })
  })
  await p.goto(owner.origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing('add-device browser'))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, `${owner.origin}/#/c/${channel}`)
  await p.locator('.chat-history').waitFor()
  const before = (await owner.json(`/client/channels/${channel}/messages`)).messages.length

  // Listed as Vocorum's; what is typed after its name names the device.
  const box = p.locator('.composer textarea')
  await box.fill('/add')
  await p.locator('.slash-item.vocorum', { hasText: '/add-device' }).waitFor()
  await box.fill('/add-device Kitchen iPad')
  await box.press('Enter')
  const card = p.locator('.vcard .add-device-card')
  await card.getByText('Waiting for the device').waitFor()
  const code = /([A-Z0-9]{3}) ([A-Z0-9]{3})/.exec(await card.innerText())!
  // An app uses the code (on this hub's own address here).
  const publicKey = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string
  const registered = await fetch(`${t.hub.localUrl}/client/auth/app/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'tailscale-user-login': LOGIN }, body: JSON.stringify({ code: code[1]! + code[2]!, publicKey, name: 'iPad' }) })
  expect(registered.status).toBe(200)
  await card.getByText('Kitchen iPad was added.').waitFor()

  // Nothing was posted, and Done closes it.
  expect((await owner.json(`/client/channels/${channel}/messages`)).messages.length).toBe(before)
  await card.getByRole('button', { name: 'Done' }).click()
  await expect(p.locator('.vcard').count()).resolves.toBe(0)

  // Cancelled, and the hub did not end it: the card went, and the code still let a device in without a word of it.
  await p.route('**/client/codes/*', (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 500, json: {} }) : r.fallback()))
  await box.fill('/add-device')
  await box.press('Enter')
  // Another name makes another code, and the one before goes on letting a device in.
  await card.getByRole('button', { name: 'Advanced setup' }).click()
  await card.getByLabel('Device name').fill('Attic tablet')
  await card.getByRole('button', { name: 'Use this name' }).click()
  await p.locator('.snackbar.bad', { hasText: 'The code before was not ended, so it still works.' }).waitFor()
  await card.getByRole('button', { name: 'Cancel' }).click()
  await p.locator('.snackbar.bad', { hasText: 'The code was not ended, so it still works.' }).waitFor()
  await context.close()
}, 60_000)
