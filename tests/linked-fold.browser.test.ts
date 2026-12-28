// The built PWA in headless Chromium: the open thread's linked sessions stay folded behind a
// count on its row in the channel list. A click unfolds them in place, a resting pointer
// peeks at them in a popout that moves nothing, and "Always shown" in Settings unfolds them
// with the thread, as before. Needs `pnpm build:web` and a Playwright Chromium.
// FOLD_SHOTS=before|after captures stills to $HUB_SCREENSHOTS for a before and after pair;
// "before" runs against a build without the fold, given as FOLD_WEB.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ChannelType, Client, GatewayIntentBits, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import sharp from 'sharp'
import { ownClock } from './clock-kit.ts'
import { LOGIN, startTestHub, visit } from './helpers.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['FOLD_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const stage = process.env['FOLD_SHOTS'] === 'before' ? 'before' : process.env['FOLD_SHOTS'] === 'after' ? 'after' : null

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
let owner: string
// Seeded times hang from the start of the hour, so a before and an after run show the same clock.
const base = Math.floor(Date.now() / (60 * MIN)) * 60 * MIN
// #vocorum's threads as the list shows them, newest first. The third liaises with seven sessions.
const ROWS = ['Sidebar drag to reorder', 'Voice note waveform', 'Release 0.9 checklist', 'Emoji picker search', 'Fix reconnect after sleep', 'Unread marks on phones', 'Thread filter by status', 'Tidy the settings pages']
const LINKED = ['Changelog for 0.9', 'Bump the bot SDK', 'Session export format', 'Release notes page', 'Refresh the docs screenshots', 'Windows installer smoke test', 'Sign the Mac build']
const ASKING = 'Sign the Mac build'
const WORKING = 'Refresh the docs screenshots'
// A long name with no links: its row must look exactly as on main.
const LONG = 'Keep the docs search query when going back to the results page'
const ids: Record<string, string> = {}
const threads: Record<string, ThreadChannel> = {}

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  // A Kimaki data dir, so the working session has a real run clock.
  const kimakiDir = path.join(t.paths.root, 'kimaki-test')
  fs.mkdirSync(path.join(kimakiDir, 'session-events'), { recursive: true })
  process.env['VOCORUM_KIMAKI_DIRS'] = kimakiDir
  process.env['VOCORUM_SYSTEMCTL'] = '/bin/false'
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  const { guildId, ownerUserId } = hub.options.config
  owner = ownerUserId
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
  const apps = await channel('desktop-app')

  // Threads are seeded oldest first with the clock set back, so order and times are real.
  ownClock()
  let age = 58 * MIN
  const thread = async (parent: TextChannel, title: string, prompt: string, reply = `Done.\n${FOOTER}`) => {
    vi.setSystemTime(base - (age -= 3 * MIN))
    const starter = await hub.twin.simulateUserMessage({ channelId: parent.id, userId: owner, content: prompt })
    const made = await parent.threads.create({ name: title, startMessage: starter.id })
    vi.setSystemTime(base - age + MIN)
    await made.send(reply)
    ids[title] = made.id
    threads[title] = made
    return made
  }
  const link = (title: string) => `https://discord.com/channels/${guildId}/${ids[title]}`
  for (const title of ROWS.slice(3).reverse()) await thread(vocorum, title, `${title}, please`)
  await thread(kimaki, LINKED[0]!, 'Write the changelog for 0.9 from the merged pull requests')
  await thread(kimaki, LINKED[1]!, 'Bump the bot SDK to the version 0.9 needs')
  await thread(kimaki, LINKED[2]!, 'Settle the session export format before the release')
  await thread(website, LINKED[3]!, 'Add a release notes page to the site')
  await thread(website, LONG, 'The docs search forgets its query when you go back to the results')
  const hubThread = await thread(vocorum, ROWS[2]!, 'Run the 0.9 release checklist and keep the other sessions in step', 'On it. I will ask each session where it stands and keep the list here.')
  await thread(website, LINKED[4]!, 'Refresh the docs screenshots for 0.9')
  await thread(apps, LINKED[5]!, 'Smoke test the Windows installer on a clean machine')
  await thread(apps, LINKED[6]!, 'Sign and notarise the Mac build')
  await thread(vocorum, ROWS[1]!, `${ROWS[1]}, please`)
  await thread(vocorum, ROWS[0]!, `${ROWS[0]}, please`)
  // The checklist names every session and each answers it by name: seven liaisons.
  vi.setSystemTime(base - 12 * MIN)
  await hubThread.send(['**Where 0.9 stands**', ...LINKED.map((title) => `- ${link(title)}`), FOOTER].join('\n'))
  for (const [i, title] of LINKED.entries()) {
    vi.setSystemTime(base - 11 * MIN + i * MIN)
    await threads[title]!.send(
      title === ASKING
        ? `Reporting to ${link(ROWS[2]!)}: the build is ready to sign.\n**Question:** Sign with the current certificate, or wait for the new one?`
        : `Reported to ${link(ROWS[2]!)}.\n${FOOTER}`,
    )
  }
  vi.useRealTimers()
  // One of the seven is at work, a quarter of an hour into its run (the start comes from the
  // session journal, as on a real machine).
  const db = new DatabaseSync(path.join(kimakiDir, 'kimaki.db'))
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('CREATE TABLE IF NOT EXISTS thread_sessions (thread_id TEXT PRIMARY KEY, session_id TEXT)')
  db.prepare('INSERT OR REPLACE INTO thread_sessions VALUES (?,?)').run(ids[WORKING]!, 'session_fixture_w')
  db.close()
  const started = Date.now() - 14 * MIN - 10_000
  fs.appendFileSync(path.join(kimakiDir, 'session-events', `${ids[WORKING]}.jsonl`), JSON.stringify({ at: started, event: { id: 'evt_w_1', type: 'session.execution.started', created: started, durable: { aggregateID: 'session_fixture_w', seq: 1, version: 1 }, data: { sessionID: 'session_fixture_w' } } }) + '\n')
  await hub.twin.simulateUserMessage({ channelId: ids[WORKING]!, userId: owner, content: 'Retake them at the new sidebar width' })
  await threads[WORKING]!.send('-# ┣ bash pnpm screenshots --width 1440')
  for (const id of Object.values(ids)) await hub.sessions.recompute(id)
  // Everything is read except two threads further down the list.
  const unread = new Set([ids['Fix reconnect after sleep'], ids['Thread filter by status']])
  const read = await hub.twin.prisma.channel.findMany({ where: { id: { in: [vocorum.id, kimaki.id, website.id, apps.id, ...Object.values(ids).filter((id) => !unread.has(id))] } }, select: { id: true, lastMessageId: true } })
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
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await bot?.destroy()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const row = (p: Page, title: string) => p.locator('.sidebar .channel[data-nav]', { hasText: title })

// Each channel's read, idle threads are behind its "N older" row (LIST-009): unfolded, every
// thread here has its row, as these tests click and measure them.
async function unfold(p: Page) {
  const folded = p.locator('.sidebar .channel.older[aria-label]')
  while (await folded.count()) await folded.first().click()
}

const chip = (p: Page) => p.locator('.sidebar .link-chip')
const linked = (p: Page) => p.locator('.sidebar .linked-row')
const peek = (p: Page) => p.locator('.linked-peek')
// Where every row, category and tree trunk is drawn in the channel list, however far it is scrolled.
const places = (p: Page) =>
  p.evaluate(() => {
    const list = document.querySelector('.channel-list')!
    const from = list.getBoundingClientRect()
    return [...list.querySelectorAll('.channel, .category-name, .trunk')].map((el) => {
      const r = el.getBoundingClientRect()
      return `${el.textContent} @ ${[r.left - from.left, r.top - from.top + list.scrollTop, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(' ')}`
    })
  })
// The places once the list has settled: two readings in a row the same.
async function settled(p: Page) {
  let last = await places(p)
  for (let i = 0; i < 40; i++) {
    await p.waitForTimeout(150)
    const now = await places(p)
    if (now.join('\n') === last.join('\n')) return now
    last = now
  }
  return last
}
// The rows that are not where they were.
const moved = async (p: Page, before: string[]) => (await places(p)).filter((place, i) => place !== before[i])
async function open(p: Page, title: string) {
  await unfold(p)
  await row(p, title).first().click()
  await p.locator('.chat-title', { hasText: title }).first().waitFor()
  await expect.poll(() => row(p, title).first().getAttribute('aria-current')).toBe('page')
}
const colour = (p: Page) => chip(p).evaluate((el) => getComputedStyle(el).color)
// The owner answers a session and its agent ends the turn, or fails it.
async function turn(title: string, reply: string) {
  await hub.twin.simulateUserMessage({ channelId: ids[title]!, userId: owner, content: 'Go on.' })
  await threads[title]!.send(reply)
  await hub.sessions.recompute(ids[title]!)
}

const behaviour = Boolean(ready && !stage)

test.skipIf(!behaviour)('opening ten threads in turn moves no row of the channel list, and only the open one shows its count', async () => {
  await visit(page, `${origin}/#/c/${ids[ROWS[0]!]}`)
  await row(page, ROWS[0]!).first().waitFor()
  await page.locator('.chat-title', { hasText: ROWS[0]! }).first().waitFor()
  // Wait for the activity summary, which can land after the list.
  await expect.poll(() => row(page, WORKING).first().getAttribute('data-thread-activity')).toBe('busy')
  await unfold(page)
  const before = await settled(page)
  expect(before.length).toBeGreaterThan(20)
  // The third liaises with seven sessions and each of those with it; the others have no links.
  const counts: Record<string, string> = { [ROWS[2]!]: '7', ...Object.fromEntries(LINKED.map((title) => [title, '1'])) }
  for (const title of [ROWS[2]!, ROWS[4]!, LINKED[6]!, ROWS[7]!, LINKED[5]!, ROWS[1]!, LINKED[0]!, ROWS[2]!, ROWS[5]!, LINKED[3]!]) {
    await open(page, title)
    await expect.poll(() => chip(page).allTextContents(), { timeout: 15_000 }).toEqual(counts[title] ? [counts[title]] : [])
    // Its links have arrived by now, and they changed nothing either.
    await page.waitForTimeout(250)
    expect(await linked(page).count()).toBe(0)
    const now = await settled(page)
    const changed = Array.from({ length: Math.max(now.length, before.length) }, (_, i) => i).filter((i) => now[i] !== before[i])
    expect(changed.map((i) => `${before[i]} => ${now[i]}`), title).toEqual([])
  }
}, 120_000)

test.skipIf(!behaviour)('the count sits on the row and unfolds the linked sessions under it: click, Enter and Space, folded again on leaving', async () => {
  await open(page, ROWS[2]!)
  await expect.poll(() => chip(page).textContent()).toBe('7')
  expect(await chip(page).getAttribute('aria-expanded')).toBe('false')
  expect(await chip(page).getAttribute('aria-label')).toBe('7 linked sessions, 1 needs you')
  expect(await chip(page).evaluate((el) => el.tagName)).toBe('BUTTON')
  // In the row, after its name, on the row's own middle line.
  const box = async (target: ReturnType<Page['locator']>) => (await target.boundingBox())!
  const [line, name, mark] = [await box(row(page, ROWS[2]!)), await box(row(page, ROWS[2]!).locator('.channel-name')), await box(chip(page))]
  expect(mark.x).toBeGreaterThanOrEqual(name.x + name.width)
  expect(mark.x + mark.width).toBeLessThanOrEqual(line.x + line.width - 7.5)
  expect(Math.abs(mark.y + mark.height / 2 - (line.y + line.height / 2))).toBeLessThanOrEqual(0.5)

  const folded = await settled(page)
  await chip(page).click()
  await expect.poll(() => linked(page).allTextContents()).toEqual(['Sign the Mac build', 'Windows installer smoke testliaison', 'Refresh the docs screenshots', 'Release notes pageliaison', '3 more linked'])
  expect(await chip(page).getAttribute('aria-expanded')).toBe('true')
  // The rows under the thread have made room for them.
  const under = () => row(page, ROWS[3]!).boundingBox().then((b) => b!.y)
  await expect.poll(under).toBeGreaterThan(line.y + line.height + 5 * 30 - 1)
  // One line runs down them, with no break between one row's branch and the next.
  const breaks = await linked(page).evaluateAll((els) => {
    const line = els.map((el) => { const s = getComputedStyle(el, '::before'), y = el.getBoundingClientRect().top + parseFloat(s.top); return { from: y, to: y + parseFloat(s.height) } })
    return line.slice(1).filter((l, i) => l.from > line[i]!.to - 6).length
  })
  expect(breaks).toBe(0)
  // The session that needs him is in view now, so the count is no longer marked.
  expect(await chip(page).getAttribute('data-needs')).toBeNull()
  await chip(page).click()
  expect(await chip(page).getAttribute('aria-expanded')).toBe('false')
  await expect.poll(() => linked(page).count()).toBe(0)
  await expect.poll(() => moved(page, folded)).toEqual([])

  await chip(page).focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => linked(page).count()).toBe(5)
  await page.keyboard.press('Space')
  await expect.poll(() => linked(page).count()).toBe(0)

  // Unfolded for as long as he stays: another thread folds it, and coming back does not unfold it.
  await chip(page).click()
  await expect.poll(() => linked(page).count()).toBe(5)
  await open(page, ROWS[0]!)
  await expect.poll(() => linked(page).count()).toBe(0)
  await open(page, ROWS[2]!)
  await expect.poll(() => chip(page).textContent()).toBe('7')
  expect(await chip(page).getAttribute('aria-expanded')).toBe('false')
  expect(await linked(page).count()).toBe(0)
  await expect.poll(() => moved(page, folded)).toEqual([])

  // The row grows (its thread is given a role line): the count goes to its middle with the rows below.
  const role = (text: string | null) => page.evaluate(async ([id, text]) => {
    const r = await fetch(`/client/channels/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role_line: text }) })
    if (!r.ok) throw Error(`${r.status} ${await r.text()}`)
  }, [ids[ROWS[2]!]!, text] as const)
  const off = async () => {
    const [line, mark] = [await box(row(page, ROWS[2]!)), await box(chip(page))]
    return { tall: line.height > 40, off: Math.round(Math.abs(mark.y + mark.height / 2 - (line.y + line.height / 2))) }
  }
  await role('Keeps the release list')
  await row(page, ROWS[2]!).locator('.channel-role').waitFor()
  await settled(page)
  expect(await off()).toEqual({ tall: true, off: 0 })
  await role(null)
  await row(page, ROWS[2]!).locator('.channel-role').waitFor({ state: 'detached' })
  await settled(page)
  expect(await off()).toEqual({ tall: false, off: 0 })

  // Folded on a page too busy to draw: the rows are there until the fold is over, and folded and
  // unfolded again half way, they stay.
  await chip(page).click()
  await expect.poll(() => linked(page).count()).toBe(5)
  await settled(page)
  const cut = await page.evaluate(() => new Promise<number>((resolve) => {
    const fold = document.querySelector<HTMLElement>('.sidebar .linked-fold')!
    document.querySelector<HTMLElement>('.sidebar .link-chip')!.click()
    requestAnimationFrame(() => {
      for (const until = performance.now() + 400; performance.now() < until;);
      let left = 0
      const look = () => {
        if (fold.querySelector('.linked-row')) left = fold.getBoundingClientRect().height
        else return resolve(left)
        requestAnimationFrame(look)
      }
      setTimeout(look)
    })
  }))
  expect(cut, 'height of the fold when its rows went').toBeLessThan(2)
  await chip(page).click()
  await page.waitForTimeout(400)
  await page.evaluate(async () => {
    const chip = document.querySelector<HTMLElement>('.sidebar .link-chip')!
    chip.click()
    await new Promise((r) => setTimeout(r, 60))
    chip.click()
  })
  await page.waitForTimeout(400)
  expect(await linked(page).count()).toBe(5)
  await chip(page).click()
  await expect.poll(() => linked(page).count()).toBe(0)

  // Opening the working row keeps its linked count inside the row, without an inline age.
  await open(page, WORKING)
  await expect.poll(() => chip(page).textContent()).toBe('1')
  const working = row(page, WORKING).first()
  expect(await working.locator('.meta').count()).toBe(0)
  const [bounds, count] = [await box(working), await box(chip(page))]
  expect(count.x + count.width).toBeLessThanOrEqual(bounds.x + bounds.width)
  expect(Math.abs(count.y + count.height / 2 - (bounds.y + bounds.height / 2))).toBeLessThanOrEqual(0.5)
}, 60_000)

// What folds in the list lets the rows go from where they stood to where they stand (rows-glide.ts). The count hangs out of a box
// without a height, after its row: it stood at its new place from the first frame, and the row came to it.
test.skipIf(!behaviour)('older threads and a category fold: everything goes from where it stood, the count with its row', async () => {
  const wide = await browser.newContext({ storageState: await desktop.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  // Three days on: what is read is behind "N older".
  await wide.addInitScript((by) => {
    const real = Date, now = Date.now.bind(Date)
    window.Date = new Proxy(real, { construct: (of, a) => (a.length ? Reflect.construct(of, a) : new of(now() + by)), get: (of, k) => (k === 'now' ? () => now() + by : Reflect.get(of, k)) })
  }, 3 * 24 * 60 * MIN)
  const p = await wide.newPage()
  try {
    await visit(p, `${origin}/#/c/${ids[ROWS[2]!]}`)
    await expect.poll(() => chip(p).allTextContents(), { timeout: 15_000 }).toEqual(['7'])
    await p.mouse.move(900, 600)
    // Each move is held at its first moment: whatever is drawn off the place it had was left behind.
    const press = (button: string) => p.evaluate(async (button) => {
      const list = document.querySelector('.channel-list')!, group = list.querySelector('.link-chip')!.closest('.category')!
      // One that grows keeps its top and an arrow that turns its middle: what was left behind has neither.
      const at = (el: Element) => { const box = el.getBoundingClientRect(); return [box.top, box.top + box.height / 2] as const }
      const stood = new Map([...list.querySelectorAll('*')].filter((el) => el.getClientRects().length).map((el) => [el, at(el)]))
      const own = Element.prototype.animate, held: Animation[] = []
      let changed = false
      const watch = new MutationObserver(() => { changed = true })
      watch.observe(list, { childList: true, subtree: true })
      Element.prototype.animate = function (...a) { const run = own.apply(this, a); run.pause(); run.currentTime = 0; held.push(run); return run }
      group.querySelector<HTMLElement>(button)!.click()
      while (!changed) await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      const off = [...stood].flatMap(([el, was]) => {
        if (!el.isConnected || !el.getClientRects().length) return []
        const by = at(el).map((place, i) => Math.round(place - was[i]!))
        return by.every((px) => Math.abs(px) > 1) ? [`${el.localName}.${el.getAttribute('class')} ${by[0]}`] : []
      })
      Element.prototype.animate = own
      watch.disconnect()
      const moves = held.filter((run) => /translate/.test(JSON.stringify((run.effect as KeyframeEffect).getKeyframes()))).length
      for (const run of held) run.finish()
      return { off, moves: moves > 0 }
    }, button)
    for (const button of ['.channel.older', '.category-name', '.category-name', '.row-fold']) {
      await settled(p)
      expect(await press(button), button).toEqual({ off: [], moves: true })
    }
  } finally {
    await wide.close()
  }
}, 60_000)

test.skipIf(!behaviour)('a resting pointer peeks at the linked sessions beside the list and moves nothing; a finger has no peek', async () => {
  await open(page, ROWS[2]!)
  await expect.poll(() => chip(page).textContent()).toBe('7')
  await page.mouse.move(900, 600)
  const before = await settled(page)
  await chip(page).hover()
  // Not at once: a pointer passing over shows nothing.
  await page.waitForTimeout(150)
  expect(await peek(page).count()).toBe(0)
  await peek(page).waitFor()
  // The same rows as the unfolded list: the newest four, then how many more.
  await expect.poll(() => peek(page).locator('.threads-popout-name').allTextContents()).toEqual([...LINKED].reverse().slice(0, 4))
  expect(await peek(page).locator('.threads-popout-all').textContent()).toBe('3 more linked')
  expect(await peek(page).locator('.threads-popout-row', { hasText: ASKING }).locator('.st.waiting').count()).toBe(1)
  expect(await peek(page).locator('.threads-popout-row', { hasText: WORKING }).locator('.st.busy').count()).toBe(1)
  expect(await linked(page).count()).toBe(0)
  expect(await moved(page, before)).toEqual([])
  // Beside the list, not over it.
  const side = (await page.locator('.sidebar').boundingBox())!
  // Its place once it has come in: on its way it is a part of a px off.
  await expect.poll(async () => (await peek(page).boundingBox())!.x).toBe(side.x + side.width + 8)
  // It stays while the pointer is on it, and goes when the pointer leaves both.
  await peek(page).locator('.threads-popout-row').nth(3).hover()
  await page.waitForTimeout(500)
  expect(await peek(page).count()).toBe(1)
  await page.mouse.move(900, 600)
  await peek(page).waitFor({ state: 'detached' })
  expect(await moved(page, before)).toEqual([])
  // Escape closes it too, and a row in it opens that session.
  await chip(page).hover()
  await peek(page).waitFor()
  await page.keyboard.press('Escape')
  await peek(page).waitFor({ state: 'detached' })
  await page.mouse.move(900, 600)
  await chip(page).hover()
  await peek(page).locator('.threads-popout-row', { hasText: LINKED[3]! }).click()
  await page.locator('.chat-title', { hasText: LINKED[3]! }).first().waitFor()
  await expect.poll(() => peek(page).count()).toBe(0)

  // On a phone the channel list has the same count, and a tap is the click.
  const context = await browser.newContext({ storageState: await desktop.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })
  const p = await context.newPage()
  try {
    await openThird(p, true)
    await expect.poll(() => chip(p).textContent()).toBe('7')
    const still = await places(p)
    await chip(p).tap()
    await expect.poll(() => linked(p).count()).toBe(5)
    await p.waitForTimeout(500)
    expect(await peek(p).count()).toBe(0)
    await chip(p).tap()
    await expect.poll(() => linked(p).count()).toBe(0)
    await expect.poll(() => moved(p, still)).toEqual([])
    expect(await p.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth)).toBe(true)
  } finally {
    await context.close()
  }
}, 90_000)

test.skipIf(!behaviour)('the count is marked only while it hides a session that waits for him or failed', async () => {
  await open(page, ROWS[2]!)
  await expect.poll(() => chip(page).getAttribute('data-needs')).toBe('waiting')
  const [waiting, muted, danger] = await page.evaluate(() => ['--waiting-text', '--text-muted', '--danger-text'].map((name) => {
    const probe = document.body.appendChild(document.createElement('i'))
    probe.style.color = `var(${name})`
    const value = getComputedStyle(probe).color
    probe.remove()
    return value
  }))
  await expect.poll(() => colour(page)).toBe(waiting)
  expect(await chip(page).locator('.st.waiting').count()).toBe(1)

  await turn(ASKING, `Signed and notarised with the current certificate.\n${FOOTER}`)
  await expect.poll(() => chip(page).getAttribute('data-needs')).toBeNull()
  await expect.poll(() => colour(page)).toBe(muted)
  expect(await chip(page).locator('.st').count()).toBe(0)
  expect(await chip(page).getAttribute('aria-label')).toBe('7 linked sessions')

  // A failure in the oldest of them, which the four rows under the thread do not reach.
  await turn(LINKED[0]!, '**Error:** the changelog script exited with code 1.')
  await expect.poll(() => chip(page).getAttribute('data-needs')).toBe('failed')
  await expect.poll(() => colour(page)).toBe(danger)
  expect(await chip(page).getAttribute('aria-label')).toBe('7 linked sessions, 1 failed')
  await chip(page).click()
  await expect.poll(() => linked(page).count()).toBe(5)
  // Still marked: the failed one is behind "3 more linked".
  expect(await chip(page).getAttribute('data-needs')).toBe('failed')
  await chip(page).click()
  await expect.poll(() => linked(page).count()).toBe(0)
}, 60_000)

for (const theme of ['vocorum', 'dark']) test.skipIf(!behaviour)(`opening handshake overlaps linked row read ${theme}`, async () => {
  const context = await browser.newContext({ storageState: await desktop.storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const p = await context.newPage()
  const title = LINKED[6]!, id = ids[title]!
  let unblock!: () => void, release!: () => void
  const handshake = new Promise<void>(resolve => { unblock = resolve })
  const reply = new Promise<void>(resolve => { release = resolve })
  const greeted = Promise.withResolvers<void>()
  let reads = 0
  try {
    await p.addInitScript(value => { localStorage.setItem('linkedList', 'shown'); localStorage.setItem('theme', value) }, theme)
    await p.routeWebSocket('**/client/events', client => {
      const server = client.connectToServer()
      server.onMessage(async frame => { await handshake; client.send(frame); greeted.resolve() })
    })
    await p.route(`**/channels/${id}/links`, async route => {
      const response = await route.fetch()
      if (++reads === 1) await reply
      await route.fulfill({response})
    })
    await p.goto(`${origin}/#/c/${id}`)
    await expect.poll(() => reads).toBe(1)
    const box = p.locator('.composer textarea').first()
    await box.fill('Keep during reconnect')
    unblock()
    await greeted.promise
    await p.evaluate(() => new Promise(requestAnimationFrame))
    release()
    await p.setViewportSize({width:1140,height:740})
    try {
      await expect.poll(() => linked(p).allTextContents(), { timeout: 4000 }).toEqual([`${ROWS[2]}liaison`])
      expect(await box.inputValue()).toBe('Keep during reconnect')
    } finally {
      console.log('link reads',reads,'current',await p.locator('.chat-title').first().innerText())
      await p.screenshot({path:path.join(shots, `linked-reconnect-${theme}.png`)})
    }
  } finally {
    unblock(); release()
    await context.close()
  }
})

test.skipIf(!behaviour)('"Always shown" in Settings unfolds the linked sessions with the thread as before, on this device, across a reload', async () => {
  const setting = page.getByRole('dialog', { name: 'Settings' }).getByRole('radiogroup', { name: 'Linked sessions in the channel list' })
  const choose = async (label: string, was: string) => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'User settings' }).click()
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Appearance', exact: true }).click()
    await expect.poll(() => setting.getByRole('radio', { name: was }).isChecked()).toBe(true)
    await setting.getByText(label, { exact: true }).click()
    await expect.poll(() => setting.getByRole('radio', { name: label }).isChecked()).toBe(true)
    await page.keyboard.press('Escape')
    await page.getByRole('dialog', { name: 'Settings' }).waitFor({ state: 'detached' })
  }
  await open(page, ROWS[2]!)
  await expect.poll(() => chip(page).textContent()).toBe('7')
  const folded = await places(page)
  await choose('Always shown', 'Folded')
  await expect.poll(() => linked(page).count()).toBe(5)
  expect(await chip(page).count()).toBe(0)
  expect(await page.evaluate(() => localStorage.getItem('linkedList'))).toBe('shown')
  // Every thread with links unfolds them when it opens, and there is no count to click.
  await open(page, LINKED[6]!)
  await expect.poll(() => linked(page).allTextContents()).toEqual([`${ROWS[2]}liaison`])
  expect(await chip(page).count()).toBe(0)
  await page.reload()
  await expect.poll(() => linked(page).allTextContents(), { timeout: 15_000 }).toEqual([`${ROWS[2]}liaison`])
  expect(await chip(page).count()).toBe(0)

  await open(page, ROWS[2]!)
  await expect.poll(() => linked(page).count()).toBe(5)
  await choose('Folded', 'Always shown')
  await expect.poll(() => linked(page).count()).toBe(0)
  await expect.poll(() => chip(page).textContent()).toBe('7')
  expect(await page.evaluate(() => localStorage.getItem('linkedList'))).toBeNull()
  await expect.poll(() => moved(page, folded)).toEqual([])
}, 90_000)

// --- stills

// A signed-in window with the clock stopped and motion reduced, as stills are taken.
async function still(phone: boolean) {
  const context = await browser.newContext({
    storageState: await desktop.storageState(),
    extraHTTPHeaders: { 'tailscale-user-login': LOGIN },
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    ...(phone && { hasTouch: true, isMobile: true }),
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  })
  await context.clock.setFixedTime(base)
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  return p
}
// A thread, open. On a phone the channel list is the screen behind the chat.
async function openThread(p: Page, title: string, phone = false) {
  await visit(p, `${origin}/#/c/${ids[title]}`)
  await p.locator('.chat-title', { hasText: title }).first().waitFor()
  if (phone && !(await p.locator('.sidebar.open').count())) {
    await p.locator('.chat-header button[aria-label="Channels"]:visible').first().tap()
    await p.locator('.sidebar.open').waitFor()
  }
  await row(p, title).first().waitFor()
  // Its links have arrived: on main they unfold, here the count shows.
  if (title === ROWS[2] || LINKED.includes(title)) await expect.poll(() => p.locator('.sidebar .link-chip, .sidebar .linked-row').count(), { timeout: 15_000 }).toBeGreaterThan(0)
  await p.waitForTimeout(300)
}
const openThird = (p: Page, phone: boolean) => openThread(p, ROWS[2]!, phone)

type Clip = { x: number; y: number; width: number; height: number }
// Every still of a stage, in order, with the zoom its pair is drawn at.
const taken: Array<{ name: string; zoom: number }> = []
// One still of the area around `anchor`: `above` and `below` it, across the channel list (or
// `right` CSS pixels past the list's edge). Both stages crop from the same anchor.
async function snap(p: Page, name: string, anchor: ReturnType<Page['locator']>, { above = 8, below = 8, right = 0, zoom = 1, left = 0 }: { above?: number; below?: number; right?: number; zoom?: number; left?: number } = {}) {
  await anchor.scrollIntoViewIfNeeded()
  await p.waitForTimeout(250)
  const side = (await p.locator('.sidebar .side-main').boundingBox())!
  const at = (await anchor.boundingBox())!
  const view = p.viewportSize()!
  const clip: Clip = { x: Math.max(0, side.x - left), y: Math.max(0, at.y - above), width: 0, height: 0 }
  clip.width = Math.min(view.width, side.x + side.width + right) - clip.x
  clip.height = Math.min(view.height, at.y + at.height + below) - clip.y
  await p.screenshot({ path: path.join(shots, `${stage}-${name}.png`), clip })
  taken.push({ name, zoom })
}
async function snapBox(p: Page, name: string, box: Clip, zoom = 1) {
  await p.waitForTimeout(250)
  await p.screenshot({ path: path.join(shots, `${stage}-${name}.png`), clip: box })
  taken.push({ name, zoom })
}
const after = stage === 'after'
const away = (p: Page) => p.mouse.move(1100, 780)
const settingsDialog = (p: Page) => p.getByRole('dialog', { name: 'Settings' })
async function openAppearance(p: Page) {
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).click()
  await settingsDialog(p).getByRole('button', { name: 'Appearance', exact: true }).click()
  await settingsDialog(p).locator('.settings-heading', { hasText: 'Layout' }).waitFor()
}
async function closeSettings(p: Page) {
  for (let i = 0; i < 3 && (await settingsDialog(p).count()); i++) await p.keyboard.press('Escape')
  await settingsDialog(p).waitFor({ state: 'detached' })
  await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
}
const layoutGroup = (p: Page) => settingsDialog(p).locator('.settings-group', { has: p.locator('.settings-heading', { hasText: 'Layout' }) })
// The open thread with "Always shown" (after) or as main draws it (before).
async function alwaysShown(p: Page, on: boolean) {
  if (!after) return
  await p.evaluate((on) => (on ? localStorage.setItem('linkedList', 'shown') : localStorage.removeItem('linkedList')), on)
  await p.reload()
}

// The same scenes on main's build (FOLD_SHOTS=before, FOLD_WEB=its dist) and on this one
// (FOLD_SHOTS=after), each cropped from the same anchor, then paired side by side.
test.skipIf(!ready || !stage)('stills: every scene of the fold on desktop and on a phone, for a before and after pair', async () => {
  const p = await still(false)
  const q = await still(true)
  const third = row(p, ROWS[2]!).first()
  const measures: Record<string, number> = {}
  try {
    // The third thread opens: unfolded on main, folded behind a count here.
    await openThird(p, false)
    await away(p)
    await p.screenshot({ path: path.join(shots, `${stage}-desktop.png`) })
    await snap(p, '01-open-thread', p.locator('.sidebar .channel', { hasText: 'vocorum' }).first(), { above: 8, below: 420 })
    await snap(p, '02-chip-waiting', third, { above: 10, below: 10, zoom: 3, left: 0 })
    // Truncation: how wide the open row's name may be, with and without the count.
    measures['name width, open row with count'] = await third.locator('.channel-name').evaluate((el) => el.getBoundingClientRect().width)
    // Resting on the count: its hover fill (the peek is closed with Escape to see it alone).
    const chipAt = after ? (await chip(p).boundingBox())! : (await third.boundingBox())!
    const point = after ? { x: chipAt.x + chipAt.width / 2, y: chipAt.y + chipAt.height / 2 } : { x: chipAt.x + chipAt.width - 22, y: chipAt.y + chipAt.height / 2 }
    await p.mouse.move(point.x, point.y)
    if (after) {
      await peek(p).waitFor()
      await p.keyboard.press('Escape')
      await peek(p).waitFor({ state: 'detached' })
    }
    await snap(p, '03-chip-hover', third, { above: 10, below: 10, zoom: 3 })
    await away(p)
    if (after) await peek(p).waitFor({ state: 'detached' })
    // The peek, after resting there 350 ms.
    await p.mouse.move(point.x, point.y)
    if (after) await peek(p).waitFor()
    else await p.waitForTimeout(600)
    await snap(p, '04-peek', third, { above: 48, below: 230, right: 330 })
    await away(p)
    if (after) await peek(p).waitFor({ state: 'detached' })
    // Keyboard: Tab from the open row.
    await third.focus()
    await p.keyboard.press('Tab')
    await snap(p, '05-focus', third, { above: 10, below: 50, zoom: 2.5 })
    await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    // Unfolded by a click (main is unfolded already).
    if (after) {
      await chip(p).click()
      await expect.poll(() => linked(p).count()).toBe(5)
    }
    await away(p)
    await snap(p, '06-unfolded', third, { above: 10, below: 250 })
    await snap(p, '07-chip-while-unfolded', third, { above: 10, below: 10, zoom: 3 })
    await snap(p, '08-more-linked', p.locator('.sidebar .more-links'), { above: 50, below: 10, zoom: 2.5 })
    if (after) {
      await chip(p).click()
      await expect.poll(() => linked(p).count()).toBe(0)
    }
    // The fold's motion, halfway: main has none (its rows are there at once).
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    if (after) {
      await chip(p).click()
      await p.evaluate(() => {
        for (const a of document.getAnimations().filter((a) => a instanceof CSSTransition)) {
          a.pause()
          a.currentTime = 70
        }
      })
    }
    await away(p)
    await snap(p, '09-unfold-motion', third, { above: 10, below: 250 })
    await p.evaluate(() => document.getAnimations().forEach((a) => a instanceof CSSTransition && a.finish()))
    if (after) {
      await chip(p).click()
      await p.evaluate(() => document.getAnimations().forEach((a) => a instanceof CSSTransition && a.finish()))
      await expect.poll(() => linked(p).count()).toBe(0)
    }
    await p.emulateMedia({ reducedMotion: 'reduce' })

    // The last thread of #desktop-app, a long name with one link: the count takes its room.
    await openThread(p, LINKED[5]!)
    await away(p)
    const last = row(p, LINKED[5]!).first()
    measures['name width, long name with count'] = await last.locator('.channel-name').evaluate((el) => el.getBoundingClientRect().width)
    await snap(p, '10-long-name', last, { above: 90, below: 60, zoom: 2 })
    // A working thread with a link: its run clock stays at the end, the count before it.
    await openThread(p, WORKING)
    await away(p)
    await snap(p, '11-run-clock', row(p, WORKING).first(), { above: 10, below: 10, zoom: 3 })
    // A long name with no links: nothing to draw, the row as on main.
    await openThread(p, LONG)
    await away(p)
    measures['name width, open row without links'] = await row(p, LONG).first().locator('.channel-name').evaluate((el) => el.getBoundingClientRect().width)
    await snap(p, '12-no-links', row(p, LONG).first(), { above: 10, below: 10, zoom: 3 })
    // "Always shown": the open thread as on main, with no count.
    await alwaysShown(p, true)
    await openThird(p, false)
    await away(p)
    await snap(p, '13-always-shown', p.locator('.sidebar .channel', { hasText: 'vocorum' }).first(), { above: 8, below: 420 })
    await openThread(p, LINKED[5]!)
    await away(p)
    await snap(p, '14-always-shown-last', row(p, LINKED[5]!).first(), { above: 90, below: 60, zoom: 2 })
    await alwaysShown(p, false)
    // Settings: Appearance, its Layout group.
    await openAppearance(p)
    await layoutGroup(p).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await snapBox(p, '15-settings', await layoutGroup(p).boundingBox().then((b) => ({ x: b!.x - 24, y: b!.y - 16, width: b!.width + 48, height: b!.height + 32 })))
    await closeSettings(p)

    // On a phone: the channel list with the third thread open, then unfolded by a tap.
    await openThird(q, true)
    await q.screenshot({ path: path.join(shots, `${stage}-phone.png`) })
    const phoneThird = row(q, ROWS[2]!).first()
    await snap(q, '16-phone-open', q.locator('.sidebar .channel', { hasText: 'vocorum' }).first(), { above: 8, below: 560 })
    if (after) {
      await chip(q).tap()
      await expect.poll(() => linked(q).count()).toBe(5)
    }
    await snap(q, '17-phone-unfolded', phoneThird, { above: 10, below: 330 })
    if (after) {
      await chip(q).tap()
      await expect.poll(() => linked(q).count()).toBe(0)
    }
    await q.getByRole('button', { name: 'Settings', exact: true }).click()
    await q.getByRole('button', { name: 'User settings' }).click()
    await settingsDialog(q).getByRole('button', { name: 'Appearance', exact: true }).click()
    await layoutGroup(q).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await snapBox(q, '18-phone-settings', await layoutGroup(q).boundingBox().then((b) => ({ x: 0, y: Math.max(0, b!.y - 12), width: 390, height: Math.min(844 - Math.max(0, b!.y - 12), b!.height + 24) })))
    await closeSettings(q)

    // The question is answered: nothing behind the count needs him.
    await turn(ASKING, `Signed and notarised with the current certificate.\n${FOOTER}`)
    const answered = (await hub.twin.prisma.channel.findUnique({ where: { id: ids[ASKING]! }, select: { lastMessageId: true } }))?.lastMessageId
    if (answered) await hub.store.markRead(owner, [[ids[ASKING]!, answered]])
    await p.reload()
    await openThird(p, false)
    if (after) await expect.poll(() => chip(p).getAttribute('data-needs'), { timeout: 15_000 }).toBeNull()
    await away(p)
    await snap(p, '19-chip-muted', third, { above: 10, below: 10, zoom: 3 })
    // One of the hidden three fails.
    await turn(LINKED[0]!, '**Error:** the changelog script exited with code 1.')
    if (after) await expect.poll(() => chip(p).getAttribute('data-needs'), { timeout: 15_000 }).toBe('failed')
    else await p.waitForTimeout(1500)
    await snap(p, '20-chip-failed', third, { above: 10, below: 250, zoom: 1.5 })
  } finally {
    await p.context().close()
    await q.context().close()
  }
  fs.writeFileSync(path.join(shots, `${stage}-stills.json`), JSON.stringify({ taken, measures }, null, 1))
  if (after && fs.existsSync(path.join(shots, 'before-stills.json'))) {
    const pairs = path.join(shots, 'pairs')
    fs.mkdirSync(pairs, { recursive: true })
    const same: Record<string, number> = {}
    for (const { name, zoom } of taken) {
      await pair(path.join(pairs, name), path.join(shots, `before-${name}.png`), path.join(shots, `after-${name}.png`), zoom)
      same[name] = await differing(path.join(shots, `before-${name}.png`), path.join(shots, `after-${name}.png`))
    }
    fs.writeFileSync(path.join(pairs, 'differing-pixels.json'), JSON.stringify(same, null, 1))
    // The most telling state, whole: the sidebar and some of the chat, and the phone's list.
    for (const [name, width] of [['desktop', 836], ['phone', 390]] as const) {
      const crop = async (file: string) => sharp(file).extract({ left: 0, top: 0, width: width * 2, height: (await sharp(file).metadata()).height! }).png().toBuffer()
      const [a, b] = [await crop(path.join(shots, `before-${name}.png`)), await crop(path.join(shots, `after-${name}.png`))]
      fs.writeFileSync(path.join(shots, 'a.png'), a)
      fs.writeFileSync(path.join(shots, 'b.png'), b)
      await pair(path.join(shots, `fold-${name}`), path.join(shots, 'a.png'), path.join(shots, 'b.png'), 1)
      fs.rmSync(path.join(shots, 'a.png'))
      fs.rmSync(path.join(shots, 'b.png'))
    }
  }
}, 240_000)

// How many pixels of two stills differ (-1 when their sizes do).
async function differing(a: string, b: string) {
  const [x, y] = await Promise.all([a, b].map((f) => sharp(f).removeAlpha().raw().toBuffer({ resolveWithObject: true })))
  if (x!.info.width !== y!.info.width || x!.info.height !== y!.info.height) return -1
  let n = 0
  for (let i = 0; i < x!.data.length; i += 3) if (x!.data[i] !== y!.data[i] || x!.data[i + 1] !== y!.data[i + 1] || x!.data[i + 2] !== y!.data[i + 2]) n++
  return n
}

// Two stills side by side under their names, each drawn `zoom` times its size.
async function pair(out: string, before: string, after: string, zoom: number) {
  const load = async (file: string) => {
    const { width = 0, height = 0 } = await sharp(file).metadata()
    const w = Math.round(width * zoom), h = Math.round(height * zoom)
    return { input: await sharp(file).resize(w, h, { kernel: zoom >= 2 ? 'nearest' : 'lanczos3' }).png().toBuffer(), w, h }
  }
  const [a, b] = [await load(before), await load(after)]
  const gap = 32, head = 72
  const label = (text: string, w: number) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${head}"><text x="${w / 2}" y="48" text-anchor="middle" font-family="sans-serif" font-size="30" font-weight="600" fill="#e6e6ea">${text}</text></svg>`)
  await sharp({ create: { width: a.w + b.w + gap * 3, height: Math.max(a.h, b.h) + head + gap, channels: 3, background: '#26262b' } })
    .composite([
      { input: label('Before (main)', a.w), left: gap, top: 0 },
      { input: label('After', b.w), left: a.w + gap * 2, top: 0 },
      { input: a.input, left: gap, top: head },
      { input: b.input, left: a.w + gap * 2, top: head },
    ])
    .png()
    .toFile(`${out}.png`)
}
