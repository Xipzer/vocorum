// The hub, its demo bot and the paired page that panels.browser.test.ts and messages.browser.test.ts look at: one of each for
// each file, as they run side by side. `panels()` first thing in a file. Screenshots go to $HUB_SCREENSHOTS.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, startTestHub, vocorumLook } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { snowflakeAt } from './journeys-kit.ts'
import { Hub } from '../src/hub.ts'
import { createClient } from '@libsql/client'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
// A solid-colour PNG of the given size, so tests need no image files.
export function png(width: number, height: number, [r, g, b]: [number, number, number]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf: Buffer) => {
    let c = 0xffffffff
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(body.length, 0)
    head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())])
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

export const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')

function findChromium(): string | undefined {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  for (const dir of dirs) {
    const bin = path.join(cache, dir, 'chrome-linux64/chrome')
    if (fs.existsSync(bin)) return bin
  }
  return undefined
}

const executablePath = findChromium()
export const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

export let t: Awaited<ReturnType<typeof startTestHub>>
export let hub: Hub
export let demo: Awaited<ReturnType<typeof startDemoBot>>
export let browser: Browser
export let page: Page
export let origin: string

// The chip and linked-session cases also run individually. Populate the
// shared thread once, then load each case's additions before opening its UI.
export const sessionsDb = () => createClient({ url: `file:${path.join(process.env['VOCORUM_KIMAKI_DIRS']!, 'kimaki.db')}` })
export const refreshLinks = () => (hub.sessions.links as unknown as { loadSessions: () => Promise<void> }).loadSessions()

export function panels() {
  beforeAll(async () => {
    if (!ready) return
    fs.mkdirSync(shots, { recursive: true })
    t = await startTestHub()
    await t.hub.stop()
    // A Kimaki data dir with its thread ↔ session table, filled once the threads exist.
    process.env['VOCORUM_KIMAKI_DIRS'] = path.join(t.paths.root, 'kimaki-test')
    fs.mkdirSync(process.env['VOCORUM_KIMAKI_DIRS'], { recursive: true })
    // Services come from a stand-in systemctl with three units.
    const userDir = path.join(os.homedir(), '.config/systemd/user')
    const unit = (id: string, extra: Record<string, unknown>) => ({ Id: id, Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 0, NRestarts: 0, FragmentPath: `${userDir}/${id}`, WorkingDirectory: '', UnitFileState: 'enabled', ActiveEnterTimestamp: new Date(Date.now() - 3_600_000).toISOString(), InactiveEnterTimestamp: '', ExecMainStartTimestamp: '', Triggers: '', ...extra })
    process.env['FAKE_SYSTEMCTL_STATE'] = path.join(t.paths.root, 'systemctl.json')
    process.env['VOCORUM_SYSTEMCTL'] = path.resolve(import.meta.dirname, 'fake-systemctl.mjs')
    fs.writeFileSync(
      process.env['FAKE_SYSTEMCTL_STATE'],
      JSON.stringify({
        units: [
          unit('web-api.service', { Description: 'Web API on :8787', MainPID: 4100 }),
          unit('crashy.service', { Description: 'Price watcher', ActiveState: 'failed', SubState: 'failed', Result: 'exit-code' }),
          unit('nightly.timer', { Description: 'Nightly re-index', SubState: 'waiting', Triggers: 'nightly.service', next: (Date.now() + 2 * 3_600_000) * 1000 }),
          unit('nightly.service', { Description: 'Nightly re-index', ActiveState: 'inactive', SubState: 'dead' }),
          { ...unit('dbus.service', {}), FragmentPath: '/usr/lib/systemd/user/dbus.service' },
        ],
      }),
    )
    hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
    await hub.start()
    demo = await startDemoBot(hub)
    const db = sessionsDb()
    try {
      await db.execute('PRAGMA journal_mode = WAL')
      await db.execute('CREATE TABLE thread_sessions (thread_id TEXT PRIMARY KEY, session_id TEXT NOT NULL)')
      await db.execute({ sql: 'INSERT INTO thread_sessions VALUES (?, ?)', args: [demo.thread.id, `ses_${'a'.repeat(26)}`] })
    } finally { db.close() }
    await refreshLinks()
    // An older message deep in the thread, so search has to page back to reach it.
    await demo.thread.send('The flamingo migration note lives in docs/flamingo.md')
    for (let i = 0; i < 60; i++) await demo.thread.send(`filler ${i}`)
    // A thread left open and read a month ago waits behind its channel's "N older".
    const month = Date.now() - 30 * 86_400_000, quiet = snowflakeAt(month)
    await hub.twin.prisma.channel.create({ data: { id: quiet, guildId: demo.kimaki.guild.id, type: 11, name: 'Quiet for a month', parentId: demo.kimaki.id, ownerId: demo.bot.user!.id, createdAt: new Date(month), lastMessageId: quiet } })
    await hub.store.setRead(t.config.ownerUserId, [[quiet, quiet]])
    hub.access.invalidate()
    browser = await chromium.launch({ executablePath })
    const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
    await vocorumLook(context)
    page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
    origin = `http://localhost:${hub.port}`
    await page.goto(origin)
    await page.getByLabel('Pairing code').fill(await hub.store.createPairing('chromium'))
    await page.getByText('Pair this device').click()
    await page.locator('.sidebar .channel.older[aria-label*="#kimaki"]').waitFor()
  }, 90_000)

  afterAll(async () => {
    if (!ready) return
    await browser?.close()
    await demo?.stop()
    await hub?.stop()
    fs.rmSync(t.paths.root, { recursive: true, force: true })
  })
}

// The button colour rule: a button's fill against the token it should wear, in the Vocorum theme and in Dark.
// Neutral (grey) is the plain button's fill. Buttons ease their fill, so each theme is polled.
export const NEUTRAL = 'var(--button-fill, var(--fill-control-hover))'
export async function expectFill(button: import('playwright-core').Locator, value: string) {
  await button.page().mouse.move(1, 1)
  for (const theme of ['vocorum', 'dark']) {
    await button.page().evaluate((th) => { if (th === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
    await expect.poll(() => button.evaluate((el, value) => {
      const probe = document.createElement('div')
      probe.style.background = value
      el.parentElement!.append(probe)
      const pair = [getComputedStyle(el).backgroundColor, getComputedStyle(probe).backgroundColor]
      probe.remove()
      return pair[0] === pair[1] ? 'same' : pair.join(' vs ')
    }, value), { message: `${theme}: ${value}` }).toBe('same')
  }
  await button.page().evaluate(() => delete document.documentElement.dataset['theme'])
}

// Check painted pixels, not a particular CSS implementation. A strip stopping
// short, a solid rectangle with square ends, and a border curling into the
// horizontal edges all looked plausible in computed styles.
// A link or bot card on a computer is Discord's (MSG-026): its bar is the card's left edge, not inside an
// outline, so it is solid 4px from each end at its middle and only the outermost corner pixel is rounded off.
export async function checkCardEdge(card: import('playwright-core').Locator, file?: string, barIsEdge = false) {
  const image = await card.screenshot({ animations: 'disabled', ...(file && { path: path.join(shots, file) }) })
  const result = await card.evaluate(async (el, { png, barIsEdge }) => {
    const img = new Image()
    img.src = `data:image/png;base64,${png}`
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width; canvas.height = img.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const { data } = ctx.getImageData(0, 0, img.width, img.height)
    const { top, bottom, width } = el.getBoundingClientRect(), scale = img.width / width
    const rgb = (x: number, y: number) => {
      const i = 4 * (Math.floor(y) * img.width + Math.floor(x))
      return (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!
    }
    const colour = rgb(3 * scale, img.height / 2)
    const middle = (x: number) => rgb(x * scale, img.height / 2)
    // Screenshots round fractional bounds outwards. Check the entire right
    // edge for a copy of the stripe rather than assuming the last pixel is it.
    const right = Array.from({ length: Math.ceil(4 * scale) }, (_, i) => rgb(img.width - i - 1, img.height / 2))
    // A card may stand on part of a pixel, by the heights of the lines around it: counted from its own edges.
    const over = top - Math.floor(top), under = Math.ceil(bottom) - bottom
    const has = (x: number, y: number) => rgb(x * scale, y < 0 ? Math.floor(img.height + (y - under) * scale) : Math.ceil((y + over) * scale)) === colour
    // Where the inner curve of these corners has let the bar be 4px wide: 3px from each end of a corner of 8, 5px of one of 12.
    const r = parseFloat(getComputedStyle(el).borderTopLeftRadius), solid = Math.ceil(r - Math.sqrt((r - 1) ** 2 - (r - 4) ** 2))
    return {
      solidMiddle: colour !== rgb(7 * scale, img.height / 2),
      // The accent touches the outline. A repeated sliver of it on the far
      // side can look like a second outline, even on a neutral preview.
      flush: middle(1.5) === colour && middle(5.5) !== colour,
      cleanRight: !right.includes(colour),
      // The bar is inside the card's 1px outline and follows its inner curve (card-edges.css, Discord's): under the curve it is
      // solid; the outline shows round it.
      top: barIsEdge ? has(2, 4) : has(4, solid), bottom: barIsEdge ? has(2, -4) : has(4, -1 - solid),
      roundTop: barIsEdge ? !has(0, 0) : !has(1, 1), roundBottom: barIsEdge ? !has(0, -0.5) : !has(1, -2),
      straightInside: !has(6, 3) && !has(6, -3),
    }
  }, { png: image.toString('base64'), barIsEdge })
  expect(result).toEqual({ solidMiddle: true, flush: true, cleanRight: true, top: true, bottom: true, roundTop: true, roundBottom: true, straightInside: true })
}
