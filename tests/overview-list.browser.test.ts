// The built PWA in headless Chromium: the Overview keeps its one-column list up to a 2000px page,
// on the Dashboard's own ground. Needs `pnpm build:web` and a Playwright Chromium.
// OH_SHOTS=before|after|nogrid takes the same scenes for a before and after pair; "before" runs
// against main's build given as OH_WEB (and "nogrid" against a build without the grid).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ChannelType, Client, GatewayIntentBits, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import sharp from 'sharp'
import { LOGIN, startTestHub, visit } from './helpers.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['OH_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const stage = (['before', 'after', 'nogrid'] as const).find((s) => s === process.env['OH_SHOTS']) ?? null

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
const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

const MIN = 60_000
const FOOTER = '-# *vocorum ⋅ main ⋅ 1m 12s ⋅ 9% ⋅ studio-large*'

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let bot: Client
let browser: Browser
let desktop: BrowserContext
let page: Page
let origin: string
// Seeded times hang from the current minute, as the hub derives states from its own clock.
const base = Math.floor(Date.now() / MIN) * MIN
const ids: Record<string, string> = {}
let heartbeat: ReturnType<typeof setInterval> | undefined

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  process.env['VOCORUM_SYSTEMCTL'] = '/bin/false'
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  const { guildId, ownerUserId: owner } = hub.options.config
  await hub.twin.mirrorUser({ id: owner, username: 'alice', globalName: 'alice' })
  const minted = await hub.store.addBot('desk-pc')
  await hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api`, version: '10' } })
  const up = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await up
  const guild = await bot.guilds.fetch(guildId)
  const deskPc = await guild.channels.create({ name: 'desk-pc', type: ChannelType.GuildCategory })
  const channel = async (name: string) => (await guild.channels.create({ name, type: ChannelType.GuildText, parent: deskPc.id })) as TextChannel
  const vocorum = await channel('vocorum')
  const kimaki = await channel('kimaki')
  const website = await channel('website')
  ids['vocorum'] = vocorum.id
  ids['kimaki'] = kimaki.id
  ids['website'] = website.id

  // Sessions in every state, seeded oldest first with the clock set back.
  vi.useFakeTimers({ toFake: ['Date'] })
  let age = 50 * MIN
  const thread = async (parent: TextChannel, title: string, reply: string, done = true) => {
    vi.setSystemTime(base - (age -= 3 * MIN))
    const starter = await hub.twin.simulateUserMessage({ channelId: parent.id, userId: owner, content: `${title}, please` })
    const made: ThreadChannel = await parent.threads.create({ name: title, startMessage: starter.id })
    vi.setSystemTime(base - age + MIN)
    await made.send(reply)
    if (!done) await made.send('-# ┣ bash pnpm vitest run')
    ids[title] = made.id
    return made
  }
  await thread(kimaki, 'Tidy the README', `Both badges point at the new pipeline.\n${FOOTER}`)
  await thread(website, 'Refresh the docs screenshots', `Swapped four screenshots.\n${FOOTER}`)
  await thread(vocorum, 'Migrate settings store', '**Error:** `pnpm test` exited with code 1. 3 tests failed in settings.test.ts after the schema change.')
  await thread(vocorum, 'Export CSV from the reports table', '**Question:** Should the export include archived rows, or only the rows the current filter shows?')
  await thread(kimaki, 'Sign the Mac build', '**Question:** Sign with the current certificate, or wait for the new one?')
  await thread(vocorum, 'Speed up cold start', 'Looking at where the four seconds go.', false)
  await thread(kimaki, 'Bump the bot SDK', 'Updating the lockfile.', false)
  await thread(website, 'Release notes page', 'Generating the page from the changelog.', false)
  // Unread: a message in #website after it was read.
  vi.setSystemTime(base - 2 * MIN)
  vi.useRealTimers()
  // Typing expires after 12 seconds. Keep the three demo runs active through pairing and
  // all viewport changes, even when other suites are using the browser concurrently.
  const active = await Promise.all(['Speed up cold start', 'Bump the bot SDK', 'Release notes page'].map(title => bot.channels.fetch(ids[title]!) as Promise<ThreadChannel>))
  const signal = () => Promise.all(active.map(thread => thread.sendTyping()))
  await signal()
  heartbeat = setInterval(() => void signal().catch(() => {}), 6000)
  for (const id of Object.values(ids)) await hub.sessions.recompute(id).catch(() => {})
  const read = await hub.twin.prisma.channel.findMany({ where: { id: { in: [vocorum.id, kimaki.id, website.id, ids['Tidy the README']!, ids['Speed up cold start']!, ids['Bump the bot SDK']!, ids['Release notes page']!] } }, select: { id: true, lastMessageId: true } })
  await hub.store.markRead(owner, read.flatMap((c): Array<[string, string]> => (c.lastMessageId ? [[c.id, c.lastMessageId]] : [])))
  await website.send('Deployed **vocorum.dev**')

  browser = await chromium.launch({ executablePath })
  desktop = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  page = await desktop.newPage()
  const cdp = await desktop.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  origin = `http://localhost:${hub.port}`
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing('chromium'))
  await page.getByText('Pair this device').click()
  await page.locator('.sidebar .channel', { hasText: 'vocorum' }).first().waitFor()
}, 120_000)

afterAll(async () => {
  if (!ready) return
  clearInterval(heartbeat)
  await browser?.close()
  await bot?.destroy()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})


const behaviour = Boolean(ready && !stage && !process.env['OH_PAIRS'])
async function sized(width: number, height: number, phone = false) {
  const context = await browser.newContext({ storageState: await desktop.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width, height }, serviceWorkers: 'block', ...(phone && { hasTouch: true, isMobile: true }) })
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  return p
}
// The rows whose line above is drawn round a corner, so its ends turn down.
const bent = (p: Page) => p.locator('.overview .ov-section > .ov-item + .ov-item').evaluateAll((all) => {
  if (!all.length) return ['no rows']
  return all.flatMap((el) => { const c = getComputedStyle(el); return c.boxShadow !== 'none' && c.borderTopLeftRadius !== '0px' ? [`${el.textContent?.slice(0, 30)} ${c.borderTopLeftRadius}`] : [] })
})
test.skipIf(!behaviour)('the Dashboard lists sessions on the page ground at every width, no box per section, and keeps growing with the window', async () => {
  // No separate wide layout and no box round each section; the page scales instead.
  let previous = 0
  for (const width of [1440, 1920, 2560, 3840]) {
    const p = await sized(width, 1080)
    try {
      await visit(p, `${origin}/#/overview`)
      await p.locator('.overview .db .ov-item').first().waitFor()
      expect(await p.locator('.overview .ovg').count(), `${width}`).toBe(0)
      const sections = p.locator('.overview .db .ov > .ov-section')
      expect(await sections.count()).toBe(4)
      for (const looks of await sections.evaluateAll((all) => all.map((el) => { const c = getComputedStyle(el); return [c.backgroundColor, c.boxShadow].join(' | ') }))) expect(looks).toBe('rgba(0, 0, 0, 0) | none')
      expect(await bent(p), `${width}`).toEqual([])
      const rows = (await p.locator('.overview .db .ov').boundingBox())!.width
      expect(rows, `${width}`).toBeGreaterThan(previous)
      previous = rows
    } finally {
      await p.context().close()
    }
  }
  // The phone's Dashboard keeps the same plain list.
  const phone = await sized(390, 844, true)
  try {
    await visit(phone, `${origin}/#/overview`)
    const item = phone.locator('.overview .ov-section').first()
    await item.waitFor()
    expect(await item.evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none')
    expect(await bent(phone)).toEqual([])
  } finally {
    await phone.context().close()
  }
}, 120_000)

test.skipIf(!behaviour)('rows that arrive or leave by themselves never move what is on screen, in any browser engine', async () => {
  // A window short enough to scroll, the pointer off the list (so the hover hold is not what keeps it).
  const p = await sized(1440, 420)
  try {
    await visit(p, `${origin}/#/overview`)
    const scroller = p.locator('.overview .messages')
    const watched = p.locator('.overview .ov-item', { hasText: 'Release notes page' })
    await watched.waitFor()
    await p.mouse.move(5, 5)
    // Scrolled so the rows he reads are below Needs you: what arrives there is above the view.
    await watched.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    const top = async () => (await watched.boundingBox())!.y
    const before = await top()
    // A new question arrives above, in Needs you.
    const parent = (await bot.channels.fetch(ids['vocorum']!)) as TextChannel
    const starter = await hub.twin.simulateUserMessage({ channelId: parent.id, userId: hub.options.config.ownerUserId, content: 'Pick the icon size, please' })
    const asked = await parent.threads.create({ name: 'Pick the icon size', startMessage: starter.id })
    await asked.send('**Question:** 16 or 20 pixels for the rail icons?')
    const arrived = p.locator('.overview .ov-item', { hasText: 'Pick the icon size' })
    await arrived.waitFor()
    expect(await arrived.getAttribute('class')).toContain('arriving')
    expect(Math.abs((await top()) - before)).toBeLessThan(1)
    // At the very end of the page, a row leaving above does not pull the page up under him.
    // Let the browser deliver this scroll before dismissing: scrollTop changes immediately,
    // but the page records the new anchors on the following frame.
    await scroller.evaluate(async (el) => {
      el.scrollTop = el.scrollHeight
      await new Promise(requestAnimationFrame)
    })
    const end = await top()
    // The row leaves without the view being taken to it: a click made by the pointer would first
    // scroll its button into view (it is above the view), and that scroll is the reader's own.
    await p.locator('.overview .ov-item', { hasText: 'Pick the icon size' }).getByRole('button', { name: 'Dismiss' }).dispatchEvent('click')
    await arrived.waitFor({ state: 'detached' })
    await p.mouse.move(5, 5)
    expect(Math.abs((await top()) - end)).toBeLessThan(1)
  } finally {
    await p.context().close()
  }
}, 60_000)

// --- stills

async function still(viewport: { width: number; height: number }, phone = false, scale = 2) {
  const context = await browser.newContext({
    storageState: await desktop.storageState(),
    extraHTTPHeaders: { 'tailscale-user-login': LOGIN },
    viewport,
    deviceScaleFactor: scale,
    ...(phone && { hasTouch: true, isMobile: true }),
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  })
  await context.clock.setFixedTime(base)
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  return p
}
const taken: Array<{ name: string; zoom: number }> = []
type Clip = { x: number; y: number; width: number; height: number }
async function snap(p: Page, name: string, clip?: Clip, zoom = 1) {
  await p.waitForTimeout(300)
  await p.screenshot({ path: path.join(shots, `${stage}-${name}.png`), ...(clip && { clip }) })
  taken.push({ name, zoom })
}
async function overview(p: Page) {
  await visit(p, `${origin}/#/overview`)
  await p.locator('.overview .ov-item').first().waitFor()
  await p.mouse.move(5, 5)
  await p.waitForTimeout(400)
}
const box = async (l: Locator, pad = 12): Promise<Clip> => {
  const b = (await l.boundingBox())!
  return { x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 }
}
const needsYou = (p: Page) => p.locator('.overview .ov-section, .overview .ovg-band').filter({ hasText: 'Needs you' }).first()

test.skipIf(!ready || !stage || Boolean(process.env['OH_PAIRS']))('stills: the Overview at 1920, 1440, 3840 and on a phone', async () => {
  // Without the grid, only the 3840 Overview is new.
  if (stage === 'nogrid') {
    const huge = await still({ width: 3840, height: 2160 }, false, 1)
    try {
      await overview(huge)
      await snap(huge, 'o5-overview-3840', undefined, 0.5)
      await snap(huge, 'o5b-overview-3840-crop', { x: 330, y: 0, width: 1900, height: 760 }, 1)
    } finally {
      await huge.context().close()
    }
    return
  }
  // The Overview at 1920x1080, whole and its first section.
  const wide = await still({ width: 1920, height: 1080 })
  try {
    await overview(wide)
    await snap(wide, 'o1-overview-1920', undefined, 0.5)
    await snap(wide, 'o2-section-1920', await box(needsYou(wide)), 1)
  } finally {
    await wide.context().close()
  }
  const mid = await still({ width: 1440, height: 900 })
  try {
    await overview(mid)
    await snap(mid, 'o3-overview-1440', undefined, 0.5)
    await snap(mid, 'o4-section-1440', await box(needsYou(mid)), 1)
  } finally {
    await mid.context().close()
  }
  const phone = await still({ width: 390, height: 844 }, true)
  try {
    await overview(phone)
    await snap(phone, 'o6-overview-phone', undefined, 0.75)
  } finally {
    await phone.context().close()
  }
  // At 3840x2160: the Dashboard.
  const huge = await still({ width: 3840, height: 2160 }, false, 1)
  try {
    await overview(huge)
    await snap(huge, 'o5-overview-3840', undefined, 0.5)
    await snap(huge, 'o5b-overview-3840-crop', { x: 330, y: 0, width: 1900, height: 760 }, 1)
  } finally {
    await huge.context().close()
  }
  fs.writeFileSync(path.join(shots, `${stage}-stills.json`), JSON.stringify(taken, null, 1))
}, 300_000)

// Pairs every still of `before` and `after` (and the 3840 Overview with `nogrid` as a third).
test.skipIf(!process.env['OH_PAIRS'])('pairs', async () => {
  const out = path.join(shots, 'pairs')
  fs.mkdirSync(out, { recursive: true })
  const list = JSON.parse(fs.readFileSync(path.join(shots, 'after-stills.json'), 'utf8')) as typeof taken
  const same: Record<string, number> = {}
  for (const { name, zoom } of list) {
    const sides: Array<[string, string]> = [['Before (main)', `before-${name}`], ['After', `after-${name}`]]
    if (fs.existsSync(path.join(shots, `nogrid-${name}.png`))) sides.push(['After, no grid at any width', `nogrid-${name}`])
    await pair(path.join(out, name), sides.map(([label, file]) => [label, path.join(shots, `${file}.png`)]), zoom)
    same[name] = await differing(path.join(shots, `before-${name}.png`), path.join(shots, `after-${name}.png`))
  }
  fs.writeFileSync(path.join(out, 'differing-pixels.json'), JSON.stringify(same, null, 1))
}, 300_000)

async function differing(a: string, b: string) {
  const [x, y] = await Promise.all([a, b].map((f) => sharp(f).removeAlpha().raw().toBuffer({ resolveWithObject: true })))
  if (x!.info.width !== y!.info.width || x!.info.height !== y!.info.height) return -1
  let n = 0
  for (let i = 0; i < x!.data.length; i += 3) if (x!.data[i] !== y!.data[i] || x!.data[i + 1] !== y!.data[i + 1] || x!.data[i + 2] !== y!.data[i + 2]) n++
  return n
}

// Stills side by side under their names, each drawn `zoom` times its size.
async function pair(out: string, sides: Array<[string, string]>, zoom: number) {
  const loaded = await Promise.all(
    sides.map(async ([label, file]) => {
      const { width = 0, height = 0 } = await sharp(file).metadata()
      const w = Math.round(width * zoom), h = Math.round(height * zoom)
      return { label, input: await sharp(file).resize(w, h, { kernel: zoom >= 2 ? 'nearest' : 'lanczos3' }).png().toBuffer(), w, h }
    }),
  )
  const gap = 32, head = 72
  const label = (text: string, w: number) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${head}"><text x="${w / 2}" y="48" text-anchor="middle" font-family="sans-serif" font-size="30" font-weight="600" fill="#e6e6ea">${text}</text></svg>`)
  let left = gap
  const parts = loaded.flatMap((s) => {
    const at = left
    left += s.w + gap
    return [{ input: label(s.label, s.w), left: at, top: 0 }, { input: s.input, left: at, top: head }]
  })
  await sharp({ create: { width: left, height: Math.max(...loaded.map((s) => s.h)) + head + gap, channels: 3, background: '#26262b' } })
    .composite(parts)
    .png()
    .toFile(`${out}.png`)
}
