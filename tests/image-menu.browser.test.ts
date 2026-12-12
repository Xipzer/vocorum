// A picture's own menu, in headless Chromium. Right click on an image, in a message or in the
// viewer, opens Discord's image menu (Copy Image, Save Image, Copy Media Link, Open Media Link),
// never its message's menu. Copy Media Link copies the file's address; Open Media Link opens it.
//
// IMAGE_DIST       another build's web/dist, drawn with the same data for pairs (checks skipped)
// HUB_SCREENSHOTS  the folder for stills: <stage>-<scene>-<width>.png (default: hub-screenshots in the temp dir)
// IMAGE_STAGE      the stage name in the stills (default: branch)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, type Message, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const other = process.env['IMAGE_DIST']
const webDir = other || path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const stage = process.env['IMAGE_STAGE'] ?? 'branch'
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))

// A 320×200 PNG: a blue to teal gradient.
function picture(width = 320, height = 200): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([head, body, crc])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = y * (width * 3 + 1) + 1 + x * 3
    rows[at] = 20; rows[at + 1] = Math.round(80 + (x / width) * 140); rows[at + 2] = Math.round(200 - (y / height) * 80)
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

const ITEMS = ['Copy Image', 'Save Image', 'Copy Media Link', 'Open Media Link']

let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, bot: Client
let url = '', posted: Message

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub, 'desktop')
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  const id = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'screens' } })).id
  const channel = (await bot.channels.fetch(id)) as TextChannel
  posted = await channel.send({ content: 'The new sign-in screen, as it renders now.', files: [{ name: 'sign-in.png', attachment: picture() }] })
  url = `${owner.origin}/#/c/${id}`
  browser = await chromium.launch({ executablePath })
}, 120_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

async function open(width: number, height: number): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width, height }, reducedMotion: 'reduce', locale: 'en-GB' })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  await p.addInitScript(() => {
    const w = window as unknown as { opened: string[] }
    w.opened = []
    window.open = (u?: string | URL) => (w.opened.push(String(u)), null)
  })
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(new URL(url).origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`image ${width}`))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, url)
  await p.locator(`#m-${posted.id} .media-cell img`).waitFor()
  await p.evaluate(() => document.fonts.ready)
  return p
}

const shoot = async (p: Page, scene: string, width: number) => {
  fs.mkdirSync(shots, { recursive: true })
  await p.waitForTimeout(300)
  await p.screenshot({ path: path.join(shots, `${stage}-${scene}-${width}.png`), animations: 'disabled', caret: 'hide' })
}

const menu = (p: Page) => p.locator('.sheet-layer .sheet-item')

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  check(`a right click on an image opens its own menu, in a message and in the viewer, at ${width}px`, async () => {
    const p = await open(width, height)
    const cell = p.locator(`#m-${posted.id} .media-cell img`)
    await cell.click({ button: 'right' })
    await p.waitForTimeout(400)
    await shoot(p, 'message', width)
    if (other) { await p.context().close(); return }
    await expect.poll(() => menu(p).allInnerTexts()).toEqual(ITEMS)
    // Not the message's menu.
    expect(await p.locator('.sheet-item', { hasText: 'Reply' }).count()).toBe(0)
    // A narrow cell displays a sized preview. Copy Media Link still writes the original.
    const src = new URL((await cell.getAttribute('src'))!, url)
    src.searchParams.delete('width')
    await menu(p).filter({ hasText: 'Copy Media Link' }).click()
    await expect.poll(() => p.evaluate(() => navigator.clipboard.readText())).toBe(`${src.origin}${src.pathname}${src.search}`)
    // Copy Image puts a PNG on the clipboard.
    await cell.click({ button: 'right' })
    await menu(p).filter({ hasText: 'Copy Image' }).click()
    await expect.poll(() => p.evaluate(async () => (await navigator.clipboard.read()).flatMap((i) => i.types).join())).toContain('image/png')

    // In the viewer: the same menu, over the picture, and Open Media Link opens the file.
    await cell.click()
    const big = p.locator('.lightbox-stage img')
    await big.waitFor()
    await big.click({ button: 'right' })
    await expect.poll(() => menu(p).allInnerTexts()).toEqual(ITEMS)
    expect(await p.locator('.sheet-item', { hasText: 'Reply' }).count()).toBe(0)
    await shoot(p, 'viewer', width)
    const full = new URL((await big.getAttribute('src'))!, url)
    expect(full.href).toBe(src.href)
    await menu(p).filter({ hasText: 'Open Media Link' }).click()
    await expect.poll(() => p.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual([full.href])
    // The viewer stays open after the menu.
    expect(await p.locator('.lightbox').count()).toBe(1)
    await p.context().close()
  }, 90_000)
}
