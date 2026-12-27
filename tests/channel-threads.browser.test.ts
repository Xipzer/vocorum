// The built PWA in headless Chromium: resting the pointer on a text channel with active threads
// previews them beside the list ("More Active Threads"), as Discord does, and See All (from that
// popout or from "N older") opens the channel's threads as a centred dialog over the darkened
// app. The header's Threads button keeps its side panel. Needs `pnpm build:web` and a Playwright
// Chromium. CT_SHOTS=before|after takes the same scenes for a before and after pair ("before"
// against main's build given as CT_WEB); CT_PAIRS=1 pairs them.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ChannelType, Client, GatewayIntentBits, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import sharp from 'sharp'
import { ownClock } from './clock-kit.ts'
import { LOGIN, startTestHub, visit } from './helpers.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['CT_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const stage = (['before', 'after'] as const).find((s) => s === process.env['CT_SHOTS']) ?? null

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
const DAY = 24 * 60 * MIN
const FOOTER = '-# *vocorum ⋅ main ⋅ 1m 12s ⋅ 9% ⋅ studio-large*'
// Seeded times hang from the current minute, as the hub derives states from its own clock.
const base = Math.floor(Date.now() / MIN) * MIN

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let bot: Client
let browser: Browser
let desktop: BrowserContext
let page: Page
let origin: string
const ids: Record<string, string> = {}
// #kimaki's threads, newest activity first.
const KIMAKI = ['Sign the Mac build', 'Bump the bot SDK', 'Tidy the README']
// #vocorum: four threads from the last hour, twenty older ones and three archived. Everything is
// read, so as Discord only the one waiting for him is listed under the channel; the rest are
// behind its "N older" row.
const RECENT = ['Speed up cold start', 'Export CSV from the reports table', 'Migrate settings store', 'Fix the reconnect after the laptop sleeps for more than an hour on battery']
const OLDER = Array.from({ length: 20 }, (_, i) => `Older thread ${String(i + 1).padStart(2, '0')}: ${['clean up the docs build', 'speed up search indexing', 'review the backup schedule', 'retry flaky uploads'][i % 4]}`)
const ARCHIVED = ['Archived: release 0.8 checklist', 'Archived: old login flow', 'Archived: first PWA build']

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
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api`, version: '10', globalRequestsPerSecond: 1_000_000 } })
  const up = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await up
  // The seed sets the clock back by weeks, and discord.js times its global request limit by the
  // clock: a limit reached then would wait those weeks. The local hub has no such limit.
  const guild = await bot.guilds.fetch(guildId)
  const deskPc = await guild.channels.create({ name: 'desk-pc', type: ChannelType.GuildCategory })
  const channel = async (name: string) => (await guild.channels.create({ name, type: ChannelType.GuildText, parent: deskPc.id })) as TextChannel
  const vocorum = await channel('vocorum')
  const kimaki = await channel('kimaki')
  const website = await channel('website')
  const voice = await guild.channels.create({ name: 'Standup', type: ChannelType.GuildVoice, parent: deskPc.id })
  Object.assign(ids, { vocorum: vocorum.id, kimaki: kimaki.id, website: website.id, voice: voice.id })

  // Threads are seeded oldest first with the clock set back, so ages and order are real.
  ownClock()
  const thread = async (parent: TextChannel, title: string, at: number, reply: string): Promise<ThreadChannel> => {
    vi.setSystemTime(at)
    const starter = await hub.twin.simulateUserMessage({ channelId: parent.id, userId: owner, content: `${title}, please` })
    const made = await parent.threads.create({ name: title, startMessage: starter.id })
    vi.setSystemTime(at + MIN)
    await made.send(reply)
    ids[title] = made.id
    return made
  }
  for (const [i, title] of ARCHIVED.entries()) await (await thread(vocorum, title, base - (40 - i) * DAY, `Done.\n${FOOTER}`)).setArchived(true)
  for (const [i, title] of OLDER.entries()) await thread(vocorum, title, base - (21 - i) * DAY, `Done.\n${FOOTER}`)
  await thread(vocorum, RECENT[3]!, base - 50 * MIN, `Fixed in the socket layer.\n${FOOTER}`)
  await thread(vocorum, RECENT[2]!, base - 40 * MIN, '**Error:** `pnpm test` exited with code 1. 3 tests failed in settings.test.ts after the schema change.')
  await thread(vocorum, RECENT[1]!, base - 30 * MIN, '**Question:** Should the export include archived rows, or only the rows the current filter shows?')
  await (await thread(vocorum, RECENT[0]!, base - 20 * MIN, 'Looking at where the four seconds go.')).send('-# ┣ bash pnpm vitest run')
  for (const [i, title] of [...KIMAKI].reverse().entries()) await thread(kimaki, title, base - (15 - i * 4) * MIN, `Done.\n${FOOTER}`)
  vi.useRealTimers()
  for (const id of Object.values(ids)) await hub.sessions.recompute(id).catch(() => {})
  const read = await hub.twin.prisma.channel.findMany({ where: { guildId }, select: { id: true, lastMessageId: true } })
  await hub.store.markRead(owner, read.flatMap((c): Array<[string, string]> => (c.lastMessageId ? [[c.id, c.lastMessageId]] : [])))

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
}, 180_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await bot?.destroy()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const row = (p: Page, id: string) => p.locator(`.sidebar .channel[data-nav="${id}"]`)
// #vocorum's "N older" (#kimaki's read, idle threads have one too).
const older = (p: Page) => p.locator('.sidebar .channel.older[aria-label*="#vocorum"]')
const popout = (p: Page, name = 'More Active Threads') => p.getByRole('dialog', { name })
const modal = (p: Page) => p.locator('.overlay').getByRole('dialog', { name: 'Threads' })
const away = (p: Page) => p.mouse.move(1000, 600)
// Where every row of the channel list is drawn, however far the list is scrolled.
const places = (p: Page) =>
  p.evaluate(() => {
    const list = document.querySelector('.channel-list')!
    const from = list.getBoundingClientRect()
    return [...list.querySelectorAll('.channel, .category-name, .trunk')].map((el) => {
      const r = el.getBoundingClientRect()
      return `${el.textContent} @ ${[r.left - from.left, r.top - from.top + list.scrollTop, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(' ')}`
    })
  })
async function sized(width: number, height: number, phone = false) {
  const context = await browser.newContext({ storageState: await desktop.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width, height }, serviceWorkers: 'block', ...(phone && { hasTouch: true, isMobile: true }) })
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  return p
}
async function onThread(p: Page) {
  await visit(p, `${origin}/#/c/${ids['Tidy the README']}`)
  await p.locator('.chat-title', { hasText: 'Tidy the README' }).first().waitFor()
  await away(p)
}

const behaviour = Boolean(ready && !stage && !process.env['CT_PAIRS'])

test.skipIf(!behaviour)('resting on a text channel with active threads previews them beside the list; nothing moves, and only text channels with threads have it', async () => {
  const p = await sized(1440, 900)
  try {
    await onThread(p)
    const before = await places(p)
    await row(p, ids['kimaki']!).hover()
    // Not at once: running the pointer down the list shows nothing.
    await p.waitForTimeout(120)
    expect(await popout(p).count()).toBe(0)
    await popout(p).waitFor()
    expect(await popout(p).locator('.threads-popout-title').textContent()).toBe('More Active Threads')
    expect(await popout(p).locator('.threads-popout-name').allTextContents()).toEqual(KIMAKI)
    expect(await popout(p).locator('.threads-popout-all').textContent()).toBe('See All')
    // As Discord's (measured on its desktop app): each row is who started the thread, its name, a
    // dot and the age; See All is a row like them, with the threads glyph and the row's hover.
    const shape = await popout(p).evaluate((el) => {
      const rows = [...el.querySelectorAll<HTMLElement>('.threads-popout-row')]
      const all = el.querySelector<HTMLElement>('.threads-popout-all')!
      const first = rows[0]!
      return {
        rows: rows.map((x) => x.getBoundingClientRect().height),
        pitch: rows[1]!.getBoundingClientRect().top - first.getBoundingClientRect().top,
        firstTop: first.getBoundingClientRect().top - el.getBoundingClientRect().top,
        lead: rows.map((x) => { const b = x.firstElementChild!.getBoundingClientRect(); return [x.firstElementChild!.matches('.avatar, svg'), b.width, b.left - x.getBoundingClientRect().left] }),
        parts: [...first.children].slice(1).map((x) => x.className.split(' ')[0]),
        dot: first.querySelector('.threads-popout-dot')!.textContent,
        age: first.querySelector('.threads-popout-age')!.textContent,
        allIsLast: rows.at(-1) === all,
        allGlyph: all.querySelector('svg path')?.getAttribute('d')?.slice(0, 6),
        allFont: getComputedStyle(all).font === getComputedStyle(first).font,
        allInk: getComputedStyle(all).color === getComputedStyle(first).color,
        title: [getComputedStyle(el.querySelector('.threads-popout-title')!).fontSize, getComputedStyle(el.querySelector('.threads-popout-title')!).lineHeight],
        width: el.getBoundingClientRect().width,
        inside: (([e, l]) => [l!.left - e!.left, e!.right - l!.right, e!.bottom - l!.bottom])([el, all].map((x) => x.getBoundingClientRect())),
      }
    })
    expect(shape.rows).toEqual([34, 34, 34, 34])
    expect(shape.pitch).toBe(36)
    expect(shape.firstTop).toBe(36)
    // Rows end 8 from the card's edge, its rule counted.
    expect(shape.inside).toEqual([8, 8, 8])
    expect(shape.lead).toEqual([[true, 16, 8], [true, 16, 8], [true, 16, 8], [true, 16, 8]])
    expect(shape.parts).toEqual(['threads-popout-name', 'threads-popout-dot', 'threads-popout-age'])
    expect(shape.dot).toBe('•')
    expect(shape.age).toMatch(/^(\d+[mhd] ago|just now)$/)
    expect([shape.allIsLast, shape.allGlyph, shape.allFont, shape.allInk]).toEqual([true, 'M12.07', true, true])
    expect(shape.title).toEqual(['14px', '18px'])
    // As wide as its rows, 400 at most.
    expect(shape.width).toBeLessThanOrEqual(400)
    await popout(p).locator('.threads-popout-row').first().hover()
    const rowHover = await popout(p).locator('.threads-popout-row').first().evaluate((el) => getComputedStyle(el).backgroundColor)
    await popout(p).locator('.threads-popout-all').hover()
    const allHover = await popout(p).locator('.threads-popout-all').evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).textDecorationLine])
    expect(allHover).toEqual([rowHover, 'none'])
    expect(rowHover).not.toBe('rgba(0, 0, 0, 0)')
    // Back on its row it stays as well, for as long as the pointer rests there.
    await row(p, ids['kimaki']!).hover()
    await p.waitForTimeout(400)
    expect(await popout(p).count(), 'back on the row').toBe(1)
    expect(await places(p)).toEqual(before)
    // Beside the list, level with the row.
    const side = (await p.locator('.sidebar .side-main').boundingBox())!
    const box = (await popout(p).boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(side.x + side.width)
    // It stays while the pointer is on it, and goes when the pointer leaves both.
    await popout(p).locator('.threads-popout-row').first().hover()
    await p.waitForTimeout(400)
    expect(await popout(p).count()).toBe(1)
    await away(p)
    await popout(p).waitFor({ state: 'detached' })

    // #vocorum: its active threads by latest activity, three at most as Discord lists; archived ones are not listed.
    await row(p, ids['vocorum']!).hover()
    await popout(p).waitFor()
    expect(await popout(p).locator('.threads-popout-name').allTextContents()).toEqual([...RECENT, ...[...OLDER].reverse()].slice(0, 3))
    // Escape closes it; so does a scroll of the list.
    await p.keyboard.press('Escape')
    await popout(p).waitFor({ state: 'detached' })
    await away(p)
    await row(p, ids['vocorum']!).hover()
    await popout(p).waitFor()
    await p.locator('.channel-list').evaluate((el) => el.dispatchEvent(new Event('scroll')))
    await popout(p).waitFor({ state: 'detached' })
    await away(p)

    // Nothing for a channel without threads, a voice channel or a thread row (the open one: the
    // others of #kimaki are read and idle, behind its "N older").
    for (const id of [ids['website']!, ids['voice']!, ids['Tidy the README']!]) {
      await row(p, id).hover()
      await p.waitForTimeout(700)
      expect(await p.locator('.threads-popout').count(), id).toBe(0)
      await away(p)
    }

    // A thread in it opens that thread; the row itself still opens the channel.
    await row(p, ids['kimaki']!).hover()
    await popout(p).locator('.threads-popout-row', { hasText: 'Bump the bot SDK' }).click()
    await p.locator('.chat-title', { hasText: 'Bump the bot SDK' }).first().waitFor()
    await expect.poll(() => popout(p).count()).toBe(0)
    await row(p, ids['kimaki']!).hover()
    await popout(p).waitFor()
    await row(p, ids['kimaki']!).click()
    await p.locator('.chat-title', { hasText: 'kimaki' }).first().waitFor()
    await expect.poll(() => popout(p).count()).toBe(0)
  } finally {
    await p.context().close()
  }
  // A phone has no preview: a tap opens the channel.
  const phone = await sized(390, 844, true)
  try {
    await visit(phone, `${origin}/#/c/${ids['Tidy the README']}`)
    await phone.locator('.chat-header button[aria-label="Channels"]:visible').first().tap()
    await phone.locator('.sidebar.open').waitFor()
    await row(phone, ids['kimaki']!).tap()
    await phone.locator('.chat-title', { hasText: 'kimaki' }).first().waitFor()
    expect(await phone.locator('.threads-popout').count()).toBe(0)
  } finally {
    await phone.context().close()
  }
}, 120_000)

test.skipIf(!behaviour)('See all, from the channel preview or from "N older", opens the threads as a centred dialog; Escape or the backdrop closes it and focus goes back to the row', async () => {
  const p = await sized(1440, 900)
  try {
    await onThread(p)
    // From the channel's preview.
    await row(p, ids['vocorum']!).hover()
    await popout(p).locator('.threads-popout-all').click()
    await modal(p).waitFor()
    expect(await p.locator('.side-panel.threads-panel').count()).toBe(0)
    // Centred over the darkened app, which takes no input meanwhile.
    await p.waitForTimeout(300)
    const box = (await modal(p).boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - 720)).toBeLessThanOrEqual(1)
    expect(box.width).toBe(680)
    expect(await p.locator('.overlay').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0.72)')
    expect(await p.evaluate(() => document.getElementById('root')!.hasAttribute('aria-hidden'))).toBe(true)
    // Focus starts in the search field; the header has the title and a close button.
    await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Search thread names')
    await modal(p).getByRole('heading', { name: 'Threads' }).waitFor()
    // Active threads (the panel's order: who needs you first), then archived ones.
    expect(await modal(p).locator('.panel-section').allTextContents()).toEqual(['Active 24', 'Archived 3'])
    expect(await modal(p).locator('.panel-thread').count()).toBe(27)
    expect(await modal(p).locator('.panel-thread[data-edge="waiting"] .thread-open').textContent()).toBe(RECENT[1])
    // A long list scrolls inside the dialog, which stays within the window.
    const body = modal(p).locator('.panel-body')
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.y + box.height).toBeLessThanOrEqual(900)
    // Typing narrows the list.
    await p.keyboard.type('backup')
    await expect.poll(() => modal(p).locator('.panel-thread').count()).toBe(5)
    // Escape closes it (the field's text is the dialog's own), and focus is back on the row.
    await p.keyboard.press('Escape')
    await modal(p).waitFor({ state: 'detached' })
    await expect.poll(() => row(p, ids['vocorum']!).evaluate((el) => el === document.activeElement)).toBe(true)
    expect(await p.evaluate(() => document.getElementById('root')!.hasAttribute('aria-hidden'))).toBe(false)

    // From "20 older": the same dialog; a press on the backdrop closes it.
    await away(p)
    await older(p).hover()
    // The popout is as wide as its rows and stops at 400, where the name is cut and the dot and age stay whole.
    await popout(p, 'More Threads').waitFor()
    const wide = await popout(p, 'More Threads').evaluate((el) => {
      const name = el.querySelector<HTMLElement>('.threads-popout-name')!
      const age = el.querySelector<HTMLElement>('.threads-popout-age')!
      const fits = el.getBoundingClientRect().width
      el.style.maxWidth = '240px'
      const cut = { cut: name.scrollWidth > name.clientWidth, age: age.scrollWidth <= age.clientWidth, inside: age.getBoundingClientRect().right <= el.getBoundingClientRect().right - 16 }
      el.style.maxWidth = ''
      return { max: getComputedStyle(el).maxWidth, fits: fits <= 400, whole: name.scrollWidth <= name.clientWidth, ...cut }
    })
    expect(wide).toEqual({ max: '400px', fits: true, whole: true, cut: true, age: true, inside: true })
    if (process.env['SEEALL_SHOTS']) {
      for (const theme of ['vocorum', 'dark']) {
        await p.evaluate((t) => { if (t === 'vocorum') delete document.documentElement.dataset['theme']; else document.documentElement.dataset['theme'] = t }, theme)
        await away(p)
        await row(p, ids['vocorum']!).hover()
        await popout(p).waitFor()
        await popout(p).locator('.threads-popout-all').hover()
        await p.waitForTimeout(300)
        const b = (await popout(p).boundingBox())!
        await p.screenshot({ path: `${process.env['SEEALL_SHOTS']}/see-all-${theme}.png`, clip: { x: b.x - 12, y: b.y - 12, width: b.width + 24, height: b.height + 24 } })
        await away(p)
        await popout(p).waitFor({ state: 'detached' })
      }
      await p.evaluate(() => { delete document.documentElement.dataset['theme'] })
      await older(p).hover()
    }
    await popout(p, 'More Threads').locator('.threads-popout-all').click()
    await modal(p).waitFor()
    await p.mouse.click(20, 450)
    await modal(p).waitFor({ state: 'detached' })
    // Escape gives focus back to "20 older". (A press on the backdrop leaves it on the page, as
    // every dialog on the hub does today: the press itself moves focus after the dialog has gone.)
    await older(p).hover()
    await popout(p, 'More Threads').locator('.threads-popout-all').click()
    await modal(p).waitFor()
    await p.keyboard.press('Escape')
    await modal(p).waitFor({ state: 'detached' })
    await expect.poll(() => older(p).evaluate((el) => el === document.activeElement)).toBe(true)

    // A card opens its thread and the dialog goes.
    await away(p)
    await older(p).hover()
    await popout(p, 'More Threads').locator('.threads-popout-all').click()
    await modal(p).locator('.panel-thread', { hasText: OLDER[4]! }).locator('.thread-open').click()
    await modal(p).waitFor({ state: 'detached' })
    await p.locator('.chat-title', { hasText: OLDER[4]! }).first().waitFor()

    // The header's Threads button keeps its panel beside the chat.
    await visit(p, `${origin}/#/c/${ids['vocorum']}`)
    await p.locator('.chat-header button[aria-label="Threads"]').click()
    await p.locator('.side-panel.threads-panel').waitFor()
    expect(await modal(p).count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 120_000)

// --- stills

async function still(width: number, height: number) {
  const context = await browser.newContext({ storageState: await desktop.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width, height }, deviceScaleFactor: 2, serviceWorkers: 'block', reducedMotion: 'reduce' })
  await context.clock.setFixedTime(base)
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  return p
}
const taken: Array<{ name: string; zoom: number }> = []
type Clip = { x: number; y: number; width: number; height: number }
async function snap(p: Page, name: string, clip?: Clip, zoom = 1) {
  await p.waitForTimeout(350)
  await p.screenshot({ path: path.join(shots, `${stage}-${name}.png`), ...(clip && { clip }) })
  taken.push({ name, zoom })
}
// The channel list and what floats beside a row: `right` CSS pixels past the list.
async function beside(p: Page, target: Locator, above: number, below: number, right = 360): Promise<Clip> {
  const side = (await p.locator('.sidebar .side-main').boundingBox())!
  const at = (await target.boundingBox())!
  const view = p.viewportSize()!
  const y = Math.max(0, at.y - above)
  return { x: side.x, y, width: side.width + right, height: Math.min(view.height, at.y + at.height + below) - y }
}
// What See all opens: main's side panel or the dialog, filled with the same threads.
const opened = (p: Page) => p.locator('.overlay [role="dialog"][aria-label="Threads"], .side-panel.threads-panel').first()

test.skipIf(!ready || !stage || Boolean(process.env['CT_PAIRS']))('stills: the channel preview and See all at 1440 and 1920, on main and here', async () => {
  for (const [width, height] of [[1440, 900], [1920, 1080]] as const) {
    const p = await still(width, height)
    const w = `-${width}`
    try {
      await onThread(p)
      // Resting on #kimaki (main shows nothing).
      await row(p, ids['kimaki']!).hover()
      if (stage === 'after') await popout(p).waitFor()
      else await p.waitForTimeout(700)
      await snap(p, `c1-hover-channel${w}`, await beside(p, row(p, ids['kimaki']!), 60, 260))
      await away(p)
      await p.waitForTimeout(300)
      // Resting on "20 older": its popout, retitled nowhere (it stays "More Threads").
      await older(p).hover()
      await popout(p, 'More Threads').waitFor()
      await snap(p, `c2-older-popout${w}`, await beside(p, older(p), 60, 360))
      // Its See all: main's side panel, the dialog here.
      await popout(p, 'More Threads').locator('.threads-popout-all').click()
      await opened(p).waitFor()
      await away(p)
      await snap(p, `c3-older-see-all${w}`, undefined, 0.5)
      // On main the "More Threads" popout comes back after its See all and stays until the
      // pointer passes over "20 older" again: pass over it, so the scenes below show only what
      // See all opened.
      if (stage === 'before') {
        await older(p).hover({ force: true }).catch(() => {})
        await away(p)
        await p.waitForTimeout(300)
      }
      // Typed into the search.
      await opened(p).getByLabel('Search thread names').fill('backup')
      await snap(p, `c4-search${w}`, undefined, 0.5)
      await opened(p).getByLabel('Search thread names').fill('')
      // The list scrolled to its end, inside what holds it.
      await opened(p).locator('.panel-body').evaluate((el) => (el.scrollTop = el.scrollHeight))
      await snap(p, `c5-long-list${w}`, undefined, 0.5)
      await p.keyboard.press('Escape')
      await opened(p).waitFor({ state: 'detached' })
      // From the channel's own preview (main has none: the same hover shows nothing).
      await away(p)
      await row(p, ids['vocorum']!).hover()
      if (stage === 'after') {
        await popout(p).waitFor()
        await popout(p).locator('.threads-popout-all').click()
        await opened(p).waitFor()
      } else await p.waitForTimeout(700)
      await away(p)
      await snap(p, `c6-channel-see-all${w}`, undefined, 0.5)
      if (stage === 'after') {
        await p.keyboard.press('Escape')
        await opened(p).waitFor({ state: 'detached' })
      }
      // The header's Threads button: the side panel on both.
      await visit(p, `${origin}/#/c/${ids['vocorum']}`)
      await p.reload()
      await p.locator('.chat-title', { hasText: 'vocorum' }).first().waitFor()
      await p.locator('.chat-header button[aria-label="Threads"]').click()
      await p.locator('.side-panel.threads-panel .panel-thread').first().waitFor()
      await away(p)
      await snap(p, `c7-header-threads${w}`, undefined, 0.5)
    } finally {
      await p.context().close()
    }
  }
  fs.writeFileSync(path.join(shots, `${stage}-stills.json`), JSON.stringify(taken, null, 1))
}, 300_000)

test.skipIf(!process.env['CT_PAIRS'])('pairs', async () => {
  const out = path.join(shots, 'pairs')
  fs.mkdirSync(out, { recursive: true })
  const list = JSON.parse(fs.readFileSync(path.join(shots, 'after-stills.json'), 'utf8')) as typeof taken
  const same: Record<string, number> = {}
  for (const { name, zoom } of list) {
    await pair(path.join(out, name), [['Before (main)', path.join(shots, `before-${name}.png`)], ['After', path.join(shots, `after-${name}.png`)]], zoom)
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
