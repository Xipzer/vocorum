// The one screen test every release has to pass, whatever it changed: a new device signs in with a
// pairing code, the app opens, a thread opens, and a message typed there is kept by the hub and shown once.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, startTestHub, visit, waitFor } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>, browser: Browser, thread: string

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  const { twin } = t.hub, { guildId, ownerUserId } = t.config
  const channel = (await twin.simulateChannelCreate({ name: 'garden', guildId })).id
  thread = (await twin.simulateChannelCreate({ name: 'Plan the beds', guildId, type: 11, parentId: channel })).id
  await twin.simulateUserMessage({ channelId: thread, userId: ownerUserId, content: 'Which beds come first?' })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => { await browser?.close(); await t?.cleanup(); vi.unstubAllEnvs() })

for (const [width, height] of [[1440, 900], [390, 844]] as const) check(`a device signs in, a thread opens and a message goes, at ${width}px`, async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width, height }, reducedMotion: 'reduce' })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  const origin = `http://localhost:${t.hub.port}`
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`smoke ${width}`))
  await page.getByText('Pair this device', { exact: true }).click()
  await page.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(page, `${origin}/#/c/${thread}`)
  await page.getByText('Which beds come first?').first().waitFor()
  const words = `The two by the wall, seen at ${width}`
  const field = page.locator('.composer textarea').first()
  await field.fill(words)
  await field.press('Enter')
  const kept = () => t.hub.twin.prisma.message.findMany({ where: { channelId: thread, content: words }, select: { id: true } })
  await waitFor(async () => (await kept()).length)
  await page.locator(`[id="m-${(await kept())[0]!.id}"]`, { hasText: words }).waitFor()
  await waitFor(async () => await field.inputValue() === '')
  expect(await kept()).toHaveLength(1)
  expect(await page.locator('[id^="m-"]', { hasText: words }).count()).toBe(1)
  expect(errors).toEqual([])
  await context.close()
}, 90_000)
