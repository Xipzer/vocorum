// A call's microphone starts on a test hub that checks the Tailscale login, in a plain browser context
// (no request interception): the audio worklet's script is served as Tailscale Serve would serve it,
// with the device's login, and the call is not listen-only. Chromium sends no extra headers with a
// worklet's script, so before serveLikeTailscale (helpers.ts) it was refused and capture fell to
// listen-only without a word. Every browser test now fails on such a refusal (offline-setup.ts).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { LOGIN, startTestHub, takeRefusedWorklets, visit } from './helpers.ts'
import { Hub } from '../src/hub.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
}, 90_000)
afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(!ready)('a call on a login-checked hub has its microphone: the worklet is served and it is not listen-only', async () => {
  const origin = `http://localhost:${hub.port}`
  const room = await hub.twin.simulateChannelCreate({ guildId: t.config.guildId, type: 2, name: 'Test call' })
  const context = await browser.newContext({ permissions: ['microphone'], extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing(`chromium-${Math.random()}`))
  await page.getByText('Pair this device').click()
  await page.locator('.channel').first().waitFor()
  await visit(page, `${origin}/#/c/${room.id}`)
  await page.getByRole('button', { name: 'Join voice' }).first().click()
  const status = page.locator('.voice-strip-status')
  await status.filter({ hasText: 'Voice connected' }).waitFor()
  // Capture starts after the call connects; a refused worklet turns it listen-only moments later.
  await page.waitForTimeout(2000)
  expect(await status.textContent()).toBe('Voice connected')
  expect(await page.getByText('Microphone capture is unavailable', { exact: false }).count()).toBe(0)
  expect(await page.locator('.voice-strip button:is([aria-label="Mute"], [aria-label="Unmute"])').isDisabled()).toBe(false)
  expect(takeRefusedWorklets()).toEqual([])
  await page.locator('.voice-strip button[aria-label="Leave voice"]').click()
  await context.close()
}, 90_000)
