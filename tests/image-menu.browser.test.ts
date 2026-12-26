// A picture's own menu, in headless Chromium. Right click on an image, in a message or in the
// viewer, opens Discord's image menu (Copy Image, Save Image, Copy Media Link, Open Media Link)
// and our Draw and Send Back,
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
import { KEEP_OUTSIDE, LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { iosApp } from './fold-kit.ts'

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

const ITEMS = ['Copy Image', 'Save Image', 'Draw and Send Back', 'Copy Media Link', 'Open Media Link']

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

async function open(width: number, height: number, ios: boolean | 'export' = false): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width, height }, reducedMotion: 'reduce', locale: 'en-GB' })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  await p.addInitScript(KEEP_OUTSIDE)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(new URL(url).origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`image ${width}`))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  if (ios) {
    await iosApp(context, new URL(url).origin, 'phone', ios === 'export' ? ['export-file'] : [])
    await p.reload()
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  }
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

check('an app that streams gets the address of the original and shares it itself: with its progress, a Cancel, and why it did not', async () => {
  const p = await open(390, 844, 'export')
  try {
    await p.evaluate(() => {
      type Ask = { path: string; token: string; news: { id: number } }
      const w = window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: Ask) => Promise<unknown>; transformCallback: (heard: (m: unknown) => void) => number }; app: object }
      const bridge = w.__TAURI_INTERNALS__, original = bridge.invoke, make = bridge.transformCallback
      const heard = new Map<number, (m: unknown) => void>(), read = window.fetch
      bridge.transformCallback = (f) => { const id = make(f); heard.set(id, f); return id }
      const app = {
        asked: [] as string[], cancelled: [] as string[], read: [] as string[], token: '',
        ends: (_?: string) => {}, says: (_: object) => {},
      }
      w.app = app
      window.fetch = (...a) => { const to = String(a[0]); if (to.startsWith('/attachments/')) app.read.push(to); return read(...a) }
      bridge.invoke = (cmd, args) => {
        if (cmd === 'export_cancel') { app.cancelled.push(args.token); app.ends('cancelled'); return Promise.resolve(null) }
        if (cmd !== 'export_file') return original(cmd, args)
        app.asked.push(args.path)
        app.token = args.token
        let index = 0
        app.says = (message) => heard.get(args.news.id)!({ index: index++, message })
        return new Promise((done, no) => { app.ends = (why) => (why ? no(why) : done(null)) })
      }
    })
    type App = { asked: string[]; cancelled: string[]; read: string[]; token: string; ends: (why?: string) => void; says: (news: object) => void }
    const app = <T>(f: (app: App) => T) => p.evaluate(`(${f})(window.app)`) as Promise<T>
    const asks = (n: number) => expect.poll(() => app((a) => a.asked.length)).toBe(n)
    await p.locator(`#m-${posted.id} .media-cell img`).click()
    const src = new URL((await p.locator('.lightbox-stage img').getAttribute('src'))!, url)
    const original = src.pathname + src.search
    expect(original).toMatch(/^\/attachments\/\d+\/sign-in\.png(?:\?ex=[a-f0-9]+&hm=[a-f0-9]+)?$/)
    await app((a) => { a.read = [] })
    const download = p.locator('.lightbox-bar [aria-label="Download"]'), saving = p.getByRole('dialog', { name: 'Saving sign-in.png' }), said = p.locator('.copy-notice')
    // There in a moment: not a word.
    await download.click()
    await asks(1)
    await app((a) => a.ends())
    await p.waitForTimeout(1200)
    expect([await saving.count(), await said.count()]).toEqual([0, 0])
    // A large one says how far it is, and Cancel ends it in the app too.
    await download.click()
    await asks(2)
    await app((a) => a.says({ got: 0, total: 2_100_000_000 }))
    await saving.waitFor()
    await app((a) => a.says({ got: 525_000_000, total: 2_100_000_000 }))
    await saving.getByText('525 MB of 2.1 GB').waitFor()
    expect(await saving.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25')
    if (process.env['HUB_SCREENSHOTS']) await shoot(p, 'saving', 390)
    await saving.getByRole('button', { name: 'Cancel' }).click()
    await saving.waitFor({ state: 'detached' })
    expect(await app((a) => a.cancelled.length === 1 && a.cancelled[0] === a.token)).toBe(true)
    expect(await said.count()).toBe(0)
    for (const [at, why, words] of [
      [3, 'full', 'sign-in.png was not saved. This device has too little free space: the file is 2.1 GB.'],
      [4, 'gone', 'sign-in.png was not saved. This file is unavailable.'],
      [5, 'hub', 'sign-in.png was not saved. The hub could not be reached. Try again.'],
      [6, 'The share sheet could not open.', 'sign-in.png was not saved. Try again.'],
    ] as const) {
      await download.click()
      await asks(at)
      await app((a) => a.says({ got: 0, total: 2_100_000_000 }))
      await p.evaluate((why) => (window as unknown as { app: App }).app.ends(why), why)
      await said.getByText(words, { exact: true }).waitFor()
    }
    expect(await app((a) => [...new Set(a.asked)])).toEqual([original])
    expect(await app((a) => a.read), 'the page held none of it').not.toContain(original)
  } finally { await p.context().close() }
}, 40000)

check('iOS image actions use the tap and hand off the original file from both save controls', async () => {
  const p = await open(390, 844, true)
  try {
    await p.evaluate(() => {
      let tapping = false
      const events: string[] = []
      Object.assign(window, { exportsSeen: events })
      document.addEventListener('click', () => { tapping = true; window.setTimeout(() => { tapping = false }, 0) }, true)
      Object.defineProperty(navigator, 'clipboard', { value: {
        write: async ([item]: ClipboardItem[]) => {
          const tap = tapping
          const image = await item!.getType('image/png')
          events.push(`copy:${tap}:${image.size}`)
        },
      } })
      Object.defineProperty(navigator, 'canShare', { value: () => true })
      Object.defineProperty(navigator, 'share', { value: async ({ files }: ShareData) => {
        const file = files![0]!
        events.push(`${file.name}:${file.type}:${file.size}`)
        throw new DOMException('Cancelled', 'AbortError')
      } })
    })
    const seen = () => p.evaluate(() => (window as unknown as { exportsSeen: string[] }).exportsSeen)
    await p.locator(`#m-${posted.id} .media-cell img`).click()
    const big = p.locator('.lightbox-stage img')
    await big.click({ button: 'right' })
    await menu(p).filter({ hasText: 'Copy Image' }).click()
    const original = picture().length
    await expect.poll(seen).toEqual([`copy:true:${original}`])
    await big.click({ button: 'right' })
    await menu(p).filter({ hasText: 'Save Image' }).click()
    await expect.poll(seen).toHaveLength(2)
    await p.locator('.lightbox-bar [aria-label="Download"]').click()
    const expected = `sign-in.png:image/png:${original}`
    await expect.poll(seen).toEqual([`copy:true:${original}`, expected, expected])
    expect(await big.isVisible()).toBe(true)
    await p.evaluate(() => {
      navigator.clipboard.write = async () => { throw new DOMException('Refused', 'NotAllowedError') }
    })
    await big.click({ button: 'right' })
    await menu(p).filter({ hasText: 'Copy Image' }).click()
    const retry = p.getByRole('button', { name: 'Open Share Sheet' })
    await retry.waitFor()
    expect(await p.locator('.copy-notice[role=status]').count()).toBe(0)
    expect(await seen()).toHaveLength(3)
    await retry.click()
    await expect.poll(seen).toEqual([`copy:true:${original}`, expected, expected, expected])
    await expect.poll(() => big.isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 30000)

check('an older image copy finishing late cannot replace the latest clipboard result', async () => {
  const p = await open(390, 844, true)
  try {
    await p.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        write: () => new Promise<void>(resolve => { Object.assign(window, { finishImage: resolve }) }),
        writeText: async () => { throw new DOMException('Denied', 'NotAllowedError') },
      } })
    })
    const picture = p.locator(`#m-${posted.id} .media-cell img`)
    await picture.click({ button: 'right' })
    await menu(p).filter({ hasText: 'Copy Image' }).click()
    await p.waitForFunction(() => 'finishImage' in window)
    await picture.click({ button: 'right' })
    await menu(p).filter({ hasText: 'Copy Media Link' }).click()
    const refusal = p.getByRole('alert').filter({ hasText: 'Could not copy' })
    await refusal.waitFor()
    await p.evaluate(async () => {
      ;(window as unknown as { finishImage: () => void }).finishImage()
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    })
    expect(await refusal.isVisible()).toBe(true)
    expect(await p.locator('.copy-notice[role=status]').count()).toBe(0)
  } finally { await p.context().close() }
})

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  check(`a right click on an image opens its own menu, in a message and in the viewer, at ${width}px`, async () => {
    const p = await open(width, height)
    const cell = p.locator(`#m-${posted.id} .media-cell img`)
    await cell.click({ button: 'right' })
    await p.waitForTimeout(400)
    await shoot(p, 'message', width)
    if (other) { await p.context().close(); return }
    // On a computer Open in Workspace is a button on the picture.
    await expect.poll(() => menu(p).allInnerTexts()).toEqual(width < 768 ? [...ITEMS.slice(0, 3), 'Open in Workspace', 'Open on Another Device', ...ITEMS.slice(3)] : [...ITEMS.slice(0, 3), 'Open on Another Device', ...ITEMS.slice(3)])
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
    // On a phone it is the only place for Forward: the computer's bar has a button for it.
    await expect.poll(() => menu(p).allInnerTexts()).toEqual(width < 768 ? ITEMS.toSpliced(2, 0, 'Forward') : ITEMS)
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
