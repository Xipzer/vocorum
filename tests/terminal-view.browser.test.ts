// The terminal on the Dashboard in a real browser, over the private listener with a passkey: the
// hub switch turned on with a confirm, a session opened with another, bytes both ways through a
// fake machine shell, the red bar, End, and the record of what ran. Its colours are the theme's
// tokens and follow a theme change. Needs `pnpm build:web` and a Playwright Chromium.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { startTestHub, waitFor } from './helpers.ts'

const NAME = 'hub.home.arpa'
const MACHINE = 'desk'
const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chromiumPath =
  process.env['PLAYWRIGHT_CHROMIUM'] ??
  (fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])).map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = fs.existsSync(path.join(webDir, 'index.html')) && Boolean(chromiumPath)

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let origin = ''
let botToken = ''
let bot: Client<true>
let relay: WebSocket | null = null
let browser: Browser
let page: Page
const typed = new Map<number, string>()

function openRelay() {
  relay = new WebSocket(`ws://127.0.0.1:${hub.port}/hub/terminal/relay`, { headers: { authorization: `Bot ${botToken}` } })
  relay.on('message', (raw, binary) => {
    if (binary) {
      const b = raw as Buffer
      const num = b.readUInt32BE(0)
      const input = b.subarray(4).toString()
      typed.set(num, (typed.get(num) ?? '') + input)
      relay!.send(Buffer.concat([b.subarray(0, 4), Buffer.from(input === '\r' ? '\r\n$ ' : input)]))
      if (input === '\r') relay!.send(JSON.stringify({ t: 'TERMINAL_COMMAND', d: { session: num, line: typed.get(num)!.split('\r').at(-2)!.trim() } }))
      return
    }
    const m = JSON.parse(String(raw)) as { t: string; d: { session: number } }
    if (m.t === 'TERMINAL_OPEN') {
      relay!.send(JSON.stringify({ t: 'TERMINAL_READY', d: { session: m.d.session } }))
      const prompt = Buffer.alloc(4 + 2)
      prompt.writeUInt32BE(m.d.session, 0)
      prompt.write('$ ', 4)
      relay!.send(prompt)
    }
  })
}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: null, names: [NAME], allowedCidrs: ['127.0.0.0/8'] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir })
  await hub.start()
  origin = `https://${NAME}:${hub.privateListener!.port}`
  const minted = await hub.store.addBot(MACHINE)
  botToken = `${minted.clientId}:${minted.secret}`
  await hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api` } }) as Client<true>
  bot.on('raw', (p: { t: string }) => p.t === 'TERMINAL_RELAY' && openRelay())
  const up = once(bot, 'clientReady')
  await bot.login(botToken)
  await up
  // The machine's category, as Kimaki makes one: the Dashboard lists the machines that have one.
  await (await bot.guilds.fetch(hub.options.config.guildId)).channels.create({ name: MACHINE, type: ChannelType.GuildCategory })
  // The machine's own switch is on (`kimaki terminal on` there).
  await fetch(`${hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ features: ['terminal'] }) })

  const cert = new crypto.X509Certificate(fs.readFileSync(hub.privateListener!.files.cert))
  const spki = crypto.createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
  browser = await chromium.launch({ executablePath: chromiumPath, args: [`--host-resolver-rules=MAP ${NAME} 127.0.0.1`, `--ignore-certificate-errors-spki-list=${spki}`] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
  page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing('chromium'))
  await page.getByText('Pair this device').click()
  await page.locator('.sidebar').waitFor({ timeout: 15_000 })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  relay?.close()
  await browser?.close()
  await bot?.destroy()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(!ready)('the hub switch with a passkey, a session with another, bytes both ways, End, and what ran', async () => {
  await page.evaluate(() => (location.hash = '#/overview'))
  const terminalButton = page.locator('.db-machine').getByRole('button', { name: 'Terminal' })
  await terminalButton.click()
  const panel = page.getByRole('region', { name: /^Terminal on / })
  await panel.waitFor()
  const open = panel.getByRole('button', { name: 'Open terminal' })
  expect(await open.isDisabled()).toBe(true)
  await panel.getByRole('switch').click()
  await expect.poll(() => panel.getByRole('switch').getAttribute('aria-checked')).toBe('true')
  await expect.poll(() => open.isDisabled()).toBe(false)
  await open.click()
  await panel.getByRole('status').filter({ hasText: /^Live shell on / }).waitFor()
  await panel.locator('.xterm-rows', { hasText: '$' }).waitFor()
  await page.keyboard.type('ls')
  await page.keyboard.press('Enter')
  await waitFor(() => [...typed.values()].some((v) => v.includes('ls\r')))
  await panel.locator('.xterm-rows', { hasText: /\$\s+ls/ }).waitFor()
  const shots = process.env['HUB_SCREENSHOTS']
  if (shots) {
    await page.mouse.move(0, 0)
    await page.screenshot({ path: path.join(shots, 'terminal-live-vocorum.png') })
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(shots, 'terminal-live-dark.png') })
    await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
  }
  // End: the shell goes, the switches come back, and the record shows what ran.
  await panel.getByRole('button', { name: 'End' }).click()
  await panel.getByRole('button', { name: 'Open terminal' }).waitFor()
  expect(await panel.locator('.xterm').count()).toBe(0)
  await panel.locator('.tm-history summary').click()
  await panel.locator('.tm-history code', { hasText: /^ls$/ }).waitFor()
}, 60_000)

test.skipIf(!ready)("the screen's colours are the theme's tokens and follow a theme change", async () => {
  await page.locator('.db-machine').getByRole('button', { name: 'Terminal' }).click({ trial: true }).catch(() => {})
  const panel = page.getByRole('region', { name: /^Terminal on / })
  if (!(await panel.isVisible())) await page.locator('.db-machine').getByRole('button', { name: 'Terminal' }).click()
  await panel.getByRole('button', { name: 'Open terminal' }).click()
  // xterm paints its theme's background on its scrolling element.
  const viewport = panel.locator('.xterm-scrollable-element')
  await viewport.waitFor()
  const bg = () => viewport.evaluate((el) => getComputedStyle(el).backgroundColor)
  const token = (name: string) =>
    page.evaluate((n) => {
      const probe = document.body.appendChild(document.createElement('i'))
      probe.style.backgroundColor = `var(${n})`
      const value = getComputedStyle(probe).backgroundColor
      probe.remove()
      return value
    }, name)
  // Ours has no --code-bg: the screen is on --bg-3, as a code block is.
  await expect.poll(bg).toBe(await token('--bg-3'))
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await expect.poll(bg).toBe(await token('--code-bg'))
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
  await panel.getByRole('button', { name: 'End' }).click()
}, 60_000)
