// The built PWA in headless Chromium: the Linked sessions drawer says, for each linked session,
// who waits on whom and since when, and the last message between the two, with a way to open
// it; ordered waiting on you, waiting on each other, working, quiet. Needs `pnpm build:web` and
// a Playwright Chromium. LD_SHOTS=before|after takes the same scenes for a before and after pair
// ("before" against main's build given as LD_WEB); LD_PAIRS=1 pairs them.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ChannelType, Client, GatewayIntentBits, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import sharp from 'sharp'
import { ownClock } from './clock-kit.ts'
import { LOGIN, startTestHub, visit } from './helpers.ts'
import { waitsGrey } from './rules-kit.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['LD_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const stage = (['before', 'after'] as const).find((s) => s === process.env['LD_SHOTS']) ?? null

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
const HUB = 'Release 0.9 checklist'
const ASKS = 'Sign the Mac build'
const FAILS = 'Changelog for 0.9'
const WORKS = 'Refresh the docs screenshots'
const QUIET = 'Release notes page'
const NO_REPLY = 'Bump the bot SDK'
const UNANSWERED = 'Session export format'

let typing: ReturnType<typeof setInterval> | undefined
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
  // The seed sets the clock back, and discord.js times its global request limit by the clock.
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api`, version: '10', globalRequestsPerSecond: 1_000_000 } })
  const up = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await up
  const guild = await bot.guilds.fetch(guildId)
  const deskPc = await guild.channels.create({ name: 'desk-pc', type: ChannelType.GuildCategory })
  const channel = async (name: string) => (await guild.channels.create({ name, type: ChannelType.GuildText, parent: deskPc.id })) as TextChannel
  const vocorum = await channel('vocorum')
  const kimaki = await channel('kimaki')
  const website = await channel('website')

  ownClock()
  const at = (minutes: number) => vi.setSystemTime(base - minutes * MIN)
  const made: Record<string, ThreadChannel> = {}
  const thread = async (parent: TextChannel, title: string, minutes: number, reply: string) => {
    at(minutes)
    const starter = await hub.twin.simulateUserMessage({ channelId: parent.id, userId: owner, content: `${title}, please` })
    made[title] = await parent.threads.create({ name: title, startMessage: starter.id })
    at(minutes - 1)
    await made[title]!.send(reply)
    ids[title] = made[title]!.id
  }
  const link = (title: string) => `<#${ids[title]}>`
  await thread(kimaki, ASKS, 95, 'Starting on the Mac build.')
  await thread(kimaki, FAILS, 93, 'Collecting the merged pull requests.')
  await thread(website, WORKS, 91, 'Listing the screenshots to retake.')
  await thread(website, QUIET, 89, 'Drafting the release notes page.')
  await thread(kimaki, NO_REPLY, 87, `SDK is on 2.3.\n${FOOTER}`)
  await thread(vocorum, UNANSWERED, 85, 'Comparing the export formats.')
  await thread(vocorum, HUB, 70, 'On it. I will ask each session where it stands and keep the list here.')
  const say = async (title: string, minutes: number, text: string) => {
    at(minutes)
    await made[title]!.send(text)
  }
  await say(HUB, 60, `**Where 0.9 stands**\n- ${link(ASKS)}\n- ${link(FAILS)}\n- ${link(WORKS)}\n- ${link(QUIET)}\n${FOOTER}`)
  await say(ASKS, 50, `Reporting to ${link(HUB)}: the build is ready to sign.\n**Question:** Sign with the current certificate, or wait for the new one?`)
  await say(FAILS, 45, `**Error:** the changelog script exited with code 1. Reported to ${link(HUB)}.`)
  await say(QUIET, 40, `The release notes page is ready for ${link(HUB)}: three sections, one per area.`)
  await say(HUB, 35, `Thanks ${link(QUIET)}, I will link it from the checklist.`)
  await say(QUIET, 30, `Linked from the site footer too.\n${FOOTER}`)
  await say(HUB, 25, `${link(NO_REPLY)} please bump the SDK to 2.4 before the release.\n${FOOTER}`)
  await say(WORKS, 20, `Taking the screenshots ${link(HUB)} asked for.`)
  await say(WORKS, 19, '-# ┣ bash pnpm screenshots --width 1440')
  await say(UNANSWERED, 10, `Export format settled. Can ${link(HUB)} drop the CSV option from the checklist?\n${FOOTER}`)
  vi.useRealTimers()
  // A step from 19 minutes ago is history. Signal that the agent is still active.
  // Said again while the tests run: it lasts ten seconds, and a busy machine takes longer to get to the drawer.
  await made[WORKS]!.sendTyping()
  typing = setInterval(() => void made[WORKS]!.sendTyping().catch(() => {}), 4000)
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
  clearInterval(typing)
  await browser?.close()
  await bot?.destroy()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const drawer = (p: Page) => p.locator('.side-panel', { has: p.locator('.panel-title', { hasText: 'Linked sessions' }) })
const card = (p: Page, title: string) => drawer(p).locator('.link-item', { hasText: title })
async function openDrawer(p: Page, phone = false) {
  await visit(p, `${origin}/#/c/${ids[HUB]}`)
  await p.locator('.chat-title', { hasText: HUB }).first().waitFor()
  if (phone) {
    await p.locator('.chat-header .chat-title').tap()
    await p.getByRole('button', { name: 'More options' }).tap()
    await p.locator('.sheet-item', { hasText: 'Linked sessions' }).tap()
  } else {
    await p.locator('.composer textarea').first().waitFor({ timeout: 15_000 })
    // A jump from the drawer can leave it open: the row would close it.
    if (!(await drawer(p).count())) {
      await p.locator('.chat-header').getByRole('button', { name: 'More', exact: true }).click()
      await p.getByRole('menuitem', { name: /^Linked Sessions \([1-9]/ }).click()
    }
  }
  await drawer(p).locator('.link-item').nth(5).waitFor({ timeout: 15_000 })
  await p.waitForTimeout(300)
}
async function sized(width: number, height: number, phone = false) {
  const context = await browser.newContext({ storageState: await desktop.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width, height }, serviceWorkers: 'block', ...(phone && { hasTouch: true, isMobile: true }) })
  // The ages read from the seeded minute, however long the run took to get here.
  await context.clock.setFixedTime(base)
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  return p
}

const behaviour = Boolean(ready && !stage && !process.env['LD_PAIRS'])

test.skipIf(!behaviour)('the drawer groups linked sessions by who waits on whom and says, for each, what is between the two', async () => {
  const p = await sized(1440, 900)
  try {
    await openDrawer(p)
    expect(await drawer(p).locator('.panel-section').allTextContents()).toEqual(['Needs you 2', 'Waiting on each other 2', 'Working 1', 'Quiet 1'])
    expect(await waitsGrey(p)).toEqual({ said: 1, wrong: [] })
    const order = await drawer(p).locator('.link-title b').allTextContents()
    // Waiting on you the longest first; then the pairs, newest first; then working; then quiet.
    expect(order).toEqual([ASKS, FAILS, UNANSWERED, NO_REPLY, WORKS, QUIET])
    expect(await card(p, ASKS).locator('.link-status').textContent()).toBe('Waiting on you for 50 minutes: Reporting to this session: the build is ready to sign. Question: Sign with the current certificate, or wait for the new one?')
    expect(await card(p, FAILS).locator('.link-status').textContent()).toBe('Failed 45 min ago: the changelog script exited with code 1. Reported to this session.')
    expect(await card(p, NO_REPLY).locator('.link-status').textContent()).toBe('No reply yet: this session wrote to it 25 min ago, and it has not posted since')
    expect(await card(p, UNANSWERED).locator('.link-status').textContent()).toBe('Not answered here: it wrote to this session 10 min ago, and nothing has been posted here since')
    expect(await card(p, WORKS).locator('.link-status').textContent()).toBe('Working: bash pnpm screenshots --width 1440')
    expect(await card(p, QUIET).locator('.link-status').count()).toBe(0)
    // A question or an error is the last message itself: said once, with a way to it.
    expect(await card(p, ASKS).locator('.link-last').count()).toBe(0)
    expect(await card(p, FAILS).locator('.link-last').count()).toBe(0)
    expect(await card(p, FAILS).locator('.link-jump').textContent()).toBe('Open at the error')
    // The last message between the two, with thread links named.
    expect(await card(p, QUIET).locator('.link-last').textContent()).toBe(`This session wrote, 35 min ago: Thanks #${QUIET}, I will link it from the checklist.`)
    expect(await card(p, UNANSWERED).locator('.link-last').textContent()).toBe('It wrote, 10 min ago: Export format settled. Can this session drop the CSV option from the checklist?')
    // No raw reference count any more; the relation is a short word.
    expect(await drawer(p).getByText(/references?$/).count()).toBe(0)
    expect(await card(p, NO_REPLY).locator('.link-where').textContent()).toContain('named here')

    // Act: Open to answer goes to the question; Open at this message to the exchange.
    await card(p, ASKS).getByRole('button', { name: 'Open to answer' }).click()
    await p.locator('.message.highlight', { hasText: 'Sign with the current certificate' }).waitFor()
    await p.locator('.chat-title', { hasText: ASKS }).first().waitFor()
    await openDrawer(p)
    await card(p, UNANSWERED).getByRole('button', { name: 'Open at this message' }).click()
    await p.locator('.message.highlight', { hasText: 'Export format settled' }).waitFor()

    // Answering it here turns the wait round: now this session waits for its reply.
    await openDrawer(p)
    await (await bot.channels.fetch(ids[HUB]!) as ThreadChannel).send(`Yes, ${`<#${ids[UNANSWERED]}>`}: dropping the CSV option.`)
    await expect.poll(() => card(p, UNANSWERED).locator('.link-status').textContent(), { timeout: 10_000 }).toMatch(/^No reply yet: this session wrote to it (just now|1 min ago), and it has not posted since$/)
    expect(await drawer(p).locator('.panel-section').allTextContents()).toEqual(['Needs you 2', 'Waiting on each other 2', 'Working 1', 'Quiet 1'])
    // Its reply, not naming this session, ends the wait: the pair is quiet.
    await (await bot.channels.fetch(ids[UNANSWERED]!) as ThreadChannel).send('Dropped it from the export options too.')
    await expect.poll(() => card(p, UNANSWERED).locator('.link-status').count(), { timeout: 10_000 }).toBe(0)
    expect(await drawer(p).locator('.panel-section').allTextContents()).toEqual(['Needs you 2', 'Waiting on each other 1', 'Working 1', 'Quiet 2'])
    expect(await card(p, UNANSWERED).locator('.link-last').textContent()).toMatch(/^This session wrote, (just now|1 min ago): Yes, #Session export format: dropping the CSV option\.$/)
  } finally {
    await p.context().close()
  }
}, 120_000)

test.skipIf(!behaviour)('a session picked in the drawer is the chat he sees: a list over the chat goes for it, and Back brings it again', async () => {
  for (const [width, height] of [[390, 844], [1376, 1032]] as const) {
    const p = await sized(width, height, true)
    try {
      await openDrawer(p, true)
      await card(p, QUIET).locator('.link-open').tap()
      await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${ids[QUIET]}`)
      await expect.poll(() => p.locator('.side-panel, .sheet-layer').count()).toBe(0)
      await p.locator('.chat-title', { hasText: QUIET }).first().waitFor()
      await p.waitForTimeout(500)
      await p.goBack()
      await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${ids[HUB]}`)
      await card(p, QUIET).waitFor()
    } finally { await p.context().close() }
  }
  // A computer's column stays beside the chat it opens.
  const p = await sized(1440, 900)
  try {
    await openDrawer(p)
    await card(p, QUIET).locator('.link-open').click()
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${ids[QUIET]}`)
    expect(await drawer(p).count()).toBe(1)
  } finally { await p.context().close() }
}, 120_000)

// --- stills

// A waiting ask in the quiet session's request ledger: not published by agents yet, given here.
const LEDGER = { side: 'there', text: 'needs the final version number before it can publish the page', since: new Date(base - 28 * MIN).toISOString() }

async function still(width: number, height: number, phone = false) {
  const context = await browser.newContext({ storageState: await desktop.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width, height }, deviceScaleFactor: 2, serviceWorkers: 'block', reducedMotion: 'reduce', ...(phone && { hasTouch: true, isMobile: true }) })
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
const box = async (l: Locator, pad = 8): Promise<Clip> => {
  const b = (await l.boundingBox())!
  return { x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 }
}

test.skipIf(!ready || !stage || Boolean(process.env['LD_PAIRS']))('stills: the drawer at 1440 and on a phone, each card, and its actions', async () => {
  const p = await still(1440, 900)
  try {
    await openDrawer(p)
    await p.mouse.move(700, 600)
    await snap(p, 'd01-drawer-1440', await box(drawer(p), 0), 1)
    for (const [name, title] of [['d02-waiting-on-you', ASKS], ['d03-failed', FAILS], ['d04-not-answered-here', UNANSWERED], ['d05-no-reply-yet', NO_REPLY], ['d06-working', WORKS], ['d07-quiet', QUIET]] as const) {
      await card(p, title).scrollIntoViewIfNeeded()
      await snap(p, name, await box(card(p, title)), 2)
    }
    // Its action: main's Show the latest reference, here Open at this message.
    await card(p, UNANSWERED).locator('.link-jump').click()
    await p.locator('.message.highlight').first().waitFor()
    await p.mouse.move(700, 850)
    await snap(p, 'd08-after-the-jump', undefined, 0.5)
    // The ledger fixture: a waiting ask, as an agent's ledger would give it (after only).
    if (stage === 'after')
      await p.route(`**/client/channels/${ids[HUB]}/links`, async (route) => {
        const json = await (await route.fetch()).json()
        for (const l of json.links) if (l.id === ids[QUIET]) l.waits = [LEDGER]
        await route.fulfill({ json })
      })
    await openDrawer(p)
    await card(p, QUIET).scrollIntoViewIfNeeded()
    await snap(p, 'd09-ledger-fixture', await box(card(p, QUIET)), 2)
  } finally {
    await p.context().close()
  }
  const q = await still(390, 844, true)
  try {
    await openDrawer(q, true)
    await snap(q, 'd10-phone', undefined, 1)
    await drawer(q).locator('.panel-body').evaluate((el) => (el.scrollTop = el.scrollHeight))
    await snap(q, 'd11-phone-end', undefined, 1)
  } finally {
    await q.context().close()
  }
  fs.writeFileSync(path.join(shots, `${stage}-stills.json`), JSON.stringify(taken, null, 1))
}, 300_000)

test.skipIf(!process.env['LD_PAIRS'])('pairs', async () => {
  const out = path.join(shots, 'pairs')
  fs.mkdirSync(out, { recursive: true })
  const list = JSON.parse(fs.readFileSync(path.join(shots, 'after-stills.json'), 'utf8')) as typeof taken
  for (const { name, zoom } of list) await pair(path.join(out, name), [['Before (main)', path.join(shots, `before-${name}.png`)], [name === 'd09-ledger-fixture' ? 'After (ledger fixture)' : 'After', path.join(shots, `after-${name}.png`)]], zoom)
}, 300_000)

async function pair(out: string, sides: Array<[string, string]>, zoom: number) {
  const loaded = await Promise.all(
    sides.map(async ([label, file]) => {
      const { width = 0, height = 0 } = await sharp(file).metadata()
      const w = Math.round((width * zoom) / 2), h = Math.round((height * zoom) / 2)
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
