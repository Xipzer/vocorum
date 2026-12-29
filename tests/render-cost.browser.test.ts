// The built PWA in headless Chromium: activity elsewhere in the workspace must not make the
// open chat read its message text again, and a renamed thread must still update its mentions.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, startTestHub, visit, NO_CHAT } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { Hub } from '../src/hub.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')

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

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let page: Page
let origin: string

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  browser = await chromium.launch({ executablePath })
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  page = await context.newPage()
  // Count every emoji scan of message text: each one is a block reading its text again.
  await page.addInitScript(() => {
    const scans = { count: 0 }
    Object.assign(window, { emojiScans: scans })
    const matchAll = RegExp.prototype[Symbol.matchAll]
    Object.defineProperty(RegExp.prototype, Symbol.matchAll, {
      configurable: true,
      value(this: RegExp, text: string) {
        if (/RGI_Emoji|Emoji_Presentation/.test(this.source)) scans.count++
        return matchAll.call(this, text)
      },
    })
  })
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  origin = `http://localhost:${hub.port}`
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing('chromium'))
  await page.getByText('Pair this device').click()
  await page.locator('.sidebar .channel', { hasText: 'Fix footer on short turns' }).waitFor()
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const scans = () => page.evaluate(() => (window as unknown as { emojiScans: { count: number } }).emojiScans.count)
// How often the app drew a part, from its own stall log.
const draws = (part: 'app' | 'message' | 'sidebar' | 'workspace' | 'overview-row') => page.evaluate((part) => (window as unknown as { perfLog: () => { draws: Record<string, number> } }).perfLog().draws[part] ?? 0, part)
const rowDraws = () => draws('message')
// Counting starts and ends on a quiet page: a full second in which nothing was drawn, no hub event
// was applied and no text was scanned. On a loaded host the page's own work (a late answer, the
// first paint) lands seconds after the step that caused it, and a fixed wait counted it as the
// next step's. Gives up after 20 s and counts anyway: a page that never goes quiet fails on its own.
async function quiet() {
  let last = ''
  let since = Date.now()
  const end = Date.now() + 20_000
  while (Date.now() < end) {
    const now = await page.evaluate(() => {
      const log = (window as unknown as { perfLog: () => { draws: Record<string, number>; totals: Record<string, { n: number }> } }).perfLog()
      return JSON.stringify([log.draws, Object.entries(log.totals).map(([k, v]) => [k, v.n]), (window as unknown as { emojiScans: { count: number } }).emojiScans.count])
    })
    if (now !== last) [last, since] = [now, Date.now()]
    else if (Date.now() - since >= 1000) return
    await page.waitForTimeout(150)
  }
}
// How many hub events of a kind the page has applied, from its stall log.
const heard = (type: string) => page.evaluate((type) => (window as unknown as { perfLog: () => { totals: Record<string, { n: number }> } }).perfLog().totals[type]?.n ?? 0, type)

test.skipIf(!ready)('a message or presence change elsewhere does not make the open chat read its text again; a rename still updates mentions', async () => {
  const named = await demo.kimaki.threads.create({ name: 'Before the rename' })
  // Prose as agents write it: dashes, arrows, quotes and emoji, so no plain-text shortcut applies.
  for (let i = 0; i < 20; i++) await demo.kimaki.send(`Line ${i} — the gate passed → “done” ✅ and **bold** text in \`src/app.ts\`.`)
  await demo.kimaki.send(`Read <#${named.id}> next — it’s the follow-up.`)
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.messages .message', { hasText: 'Line 19' }).waitFor()
  const chip = page.locator('.messages .channel-chip', { hasText: 'Before the rename' })
  await chip.waitFor()
  await quiet()
  const opened = await scans()
  expect(opened).toBeGreaterThan(20)

  // Three messages in another channel and one presence change: the sidebar marks the channel
  // unread, the open chat's text is untouched.
  for (let i = 0; i < 3; i++) await demo.website.send(`Elsewhere ${i} — unrelated ✅`)
  await page.locator('.sidebar .channel.unread', { hasText: 'website' }).waitFor()
  demo.bot.user!.setPresence({ activities: [{ name: 'Working in 2 threads', type: 4, state: 'Working in 2 threads' }], status: 'online' })
  await quiet()
  expect((await scans()) - opened).toBe(0)

  // A name the text resolves did change: the mention follows it.
  await named.setName('After the rename')
  await page.locator('.messages .channel-chip', { hasText: 'After the rename' }).waitFor()
  await expect.poll(() => chip.count()).toBe(0)
}, 60_000)

test.skipIf(!ready)('an agent typing in the open chat shows who is working without redrawing the messages', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.messages .message', { hasText: 'Line 19' }).waitFor()
  // Park the pointer outside the list: when the typing line takes space, rows move under a still
  // pointer and the hovered row (with its toolbar) changes, which is a correct redraw of two rows.
  await page.mouse.move(2, 2)
  await quiet()
  const before = await rowDraws()
  expect(before).toBeGreaterThan(20)
  // Typing arrives every few seconds while an agent works; the indicator outlives each by 10 s.
  for (let i = 0; i < 3; i++) {
    await demo.kimaki.sendTyping()
    await page.waitForTimeout(700)
  }
  const working = page.locator('.status-line .footer-line', { hasText: 'is working' })
  const timer = working.locator('.working-for')
  await timer.waitFor()
  expect(await page.locator('.chat-header').textContent()).not.toContain('is working')
  expect(await page.locator('.chat-header .sub-topic').isVisible()).toBe(true)
  const elapsed = await timer.innerText()
  await expect.poll(() => timer.innerText()).not.toBe(elapsed)
  expect((await rowDraws()) - before).toBe(0)
  // It goes away by itself once the last typing notice has expired and its grace (working.ts) is over.
  await working.waitFor({ state: 'detached', timeout: 25_000 })
  expect(await page.locator('.status-line .working-for').count()).toBe(0)
  expect((await rowDraws()) - before).toBe(0)
}, 60_000)

test.skipIf(!ready)('a new message redraws only its own row; one elsewhere redraws none', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.messages .message', { hasText: 'Line 19' }).waitFor()
  await quiet()
  let before = await rowDraws()
  for (let i = 0; i < 3; i++) await demo.website.send(`Somewhere else ${i} — ✅`)
  await page.locator('.sidebar .channel.unread', { hasText: 'website' }).waitFor()
  await quiet()
  expect((await rowDraws()) - before).toBe(0)
  before = await rowDraws()
  await demo.kimaki.send('A new line here — ✅')
  await page.locator('.messages .message', { hasText: 'A new line here' }).waitFor()
  await quiet()
  // A few rows at the end (the new one, its neighbour as they group), never the whole chat:
  // before rows were memoised this was every row in the chat for every message anywhere.
  expect((await rowDraws()) - before).toBeLessThanOrEqual(3)
}, 60_000)

test.skipIf(!ready)('a chat that opens measures its draft once, and an empty box not again', async () => {
  const other = page.locator('.sidebar .channel', { hasText: 'website' }), box = page.getByPlaceholder('Message #website')
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.messages .message', { hasText: 'Line 19' }).waitFor()
  const measured = async () => {
    await quiet()
    await page.evaluate(() => {
      const w = window as unknown as { measured: number }
      w.measured = 0
      new MutationObserver((all) => { w.measured += all.flatMap((m) => [...m.addedNodes]).filter((n) => n instanceof HTMLTextAreaElement).length }).observe(document.body, { childList: true })
    })
    await other.click()
    await box.waitFor()
    await quiet()
    return page.evaluate(() => (window as unknown as { measured: number }).measured)
  }
  // The box of the chat before was as empty and as wide.
  expect(await measured()).toBe(0)
  await box.fill('A draft that\nstands in two lines')
  await quiet()
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.reload()
  await page.locator('.messages .message', { hasText: 'Line 19' }).waitFor()
  expect(await measured()).toBe(1)
  expect(await box.inputValue()).toContain('in two lines')
  await box.fill('')
  // Under a resting pointer the list holds its place for the tests after this one.
  await page.mouse.move(2, 2)
}, 60_000)

test.skipIf(!ready)('a message elsewhere does not draw the app: the newest message ids are kept apart from the state', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.messages .message', { hasText: 'Line 19' }).waitFor()
  await demo.website.send('Unread from here on')
  await page.locator('.sidebar .channel.unread', { hasText: 'website' }).waitFor()
  await quiet()
  const before = { app: await draws('app'), list: await draws('sidebar'), heard: await heard('MESSAGE_CREATE') }
  for (let i = 0; i < 3; i++) await demo.website.send(`More elsewhere ${i}`)
  await expect.poll(async () => (await heard('MESSAGE_CREATE')) - before.heard).toBe(3)
  await quiet()
  // Each one moved the channel's last message id inside the state, and the app with the open chat was drawn for it.
  expect((await draws('app')) - before.app).toBe(0)
  expect((await draws('sidebar')) - before.list).toBe(0)
}, 60_000)

test.skipIf(!ready)('a message in another thread does not draw the app or the channel list: its count moves alone', async () => {
  const other = await demo.kimaki.threads.create({ name: 'Counted elsewhere' })
  await other.send('Unread from here on')
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.sidebar .channel.unread', { hasText: 'Counted elsewhere' }).waitFor()
  await quiet()
  // Off the wire: the stall log names what is told together by its first alone.
  const wire = await page.context().newCDPSession(page)
  let told = 0
  wire.on('Network.webSocketFrameReceived', (e) => { if (e.response.payloadData.includes('"THREAD_COUNT"')) told++ })
  await wire.send('Network.enable')
  const before = { app: await draws('app'), list: await draws('sidebar') }
  for (let i = 0; i < 3; i++) {
    await other.send(`Counted ${i}`)
    // One frame can tell several messages: each is waited for, so that three are told.
    await expect.poll(() => told).toBeGreaterThan(i)
  }
  await quiet()
  await wire.detach()
  expect({ app: (await draws('app')) - before.app, list: (await draws('sidebar')) - before.list }).toEqual({ app: 0, list: 0 })
}, 60_000)

test.skipIf(!ready)('someone else\'s presence does not draw the app or the channel list: presence is kept apart from the state', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.messages .message', { hasText: 'Line 19' }).waitFor()
  await quiet()
  const before = { app: await draws('app'), list: await draws('sidebar'), heard: await heard('PRESENCE_UPDATE') }
  for (let i = 0; i < 3; i++) {
    demo.bot.user!.setPresence({ activities: [{ name: `Working on step ${i}`, type: 4, state: `Working on step ${i}` }], status: 'online' })
    await expect.poll(async () => (await heard('PRESENCE_UPDATE')) - before.heard).toBeGreaterThan(i)
  }
  await quiet()
  expect((await draws('app')) - before.app).toBe(0)
  expect((await draws('sidebar')) - before.list).toBe(0)
}, 60_000)

test.skipIf(!ready)('a connection lost and back with nothing new draws no message again', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.messages .message', { hasText: 'Line 19' }).waitFor()
  await quiet()
  // Once before it counts: the first return may still bring what the opening left.
  for (const counted of [false, true]) {
    const before = await rowDraws()
    const state = page.waitForResponse((r) => r.url().endsWith('/client/state'))
    for (const socket of (hub.events as unknown as { sockets: Map<{ terminate: () => void }, unknown> }).sockets.keys()) socket.terminate()
    await (await state).finished()
    await quiet()
    if (counted) expect((await rowDraws()) - before).toBe(0)
  }
}, 60_000)

test.skipIf(!ready)('a message in the open thread, read as it lands, never shows its row as unread', async () => {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').last().waitFor()
  await quiet()
  // The thread is read to begin with: a row that is unread throughout would change no class either.
  const row = page.locator('.sidebar .channel', { hasText: 'Fix footer on short turns' })
  await expect.poll(() => row.getAttribute('class')).not.toMatch(/\bunread\b/)
  // Record every class the open thread's row takes, from the first DOM change on.
  await page.evaluate(() => {
    const row = [...document.querySelectorAll<HTMLElement>('.sidebar .channel')].find((r) => r.textContent?.includes('Fix footer on short turns'))!
    const seen: string[] = []
    Object.assign(window, { rowClasses: seen })
    new MutationObserver(() => seen.push(row.className)).observe(row, { attributes: true, attributeFilter: ['class'] })
  })
  for (let i = 0; i < 3; i++) {
    await demo.thread.send(`Read as it lands ${i}`)
    await page.locator('.messages .message', { hasText: `Read as it lands ${i}` }).waitFor()
  }
  await quiet()
  const classes = await page.evaluate(() => (window as unknown as { rowClasses: string[] }).rowClasses)
  expect(classes.filter((c) => /\bunread\b/.test(c))).toEqual([])
  expect(await row.getAttribute('class')).not.toMatch(/\bunread\b/)
}, 60_000)

test.skipIf(!ready)('a session\'s messages draw its own row, not the whole channel list', async () => {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').last().waitFor()
  await quiet()
  const before = await draws('sidebar')
  // Each one changes the thread's session on the hub (its last message), which the app hears of.
  for (let i = 0; i < 3; i++) {
    await demo.thread.send(`Session line ${i}`)
    await page.locator('.messages .message', { hasText: `Session line ${i}` }).waitFor()
  }
  await quiet()
  expect((await draws('sidebar')) - before).toBe(0)
}, 60_000)

test.skipIf(!ready)('an agent working in another thread does not draw the open Workspace again; this thread\'s own messages do', async () => {
  const other = await demo.kimaki.threads.create({ name: 'Another session' })
  await other.send('Starting on the other task')
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.messages .message').last().waitFor()
  await page.locator('[aria-label="Workspace"]:visible').click()
  await page.locator('.workspace-pop').waitFor()
  // The popover may ask the hub for the thread's links as it opens; its draws settle before counting.
  await quiet()
  const before = await draws('workspace')
  expect(before).toBeGreaterThan(0)
  // Each message changes that thread's session, and so the session map every part of the app can read.
  const messages = await heard('MESSAGE_CREATE')
  for (let i = 0; i < 3; i++) await other.send(`Elsewhere, step ${i}`)
  await expect.poll(async () => (await heard('MESSAGE_CREATE')) - messages).toBe(3)
  // A unit on the hub machine that no thread owns changes: the panel shows this thread's services only.
  // (The test hub watches the real machine's units, so such a change also came at random, and on a
  // loaded host it fell inside this count.)
  const services = await heard('SERVICES_CHANGED')
  hub.events.send('SERVICES_CHANGED', { changed: [{ unit: 'render-cost-probe.service', kind: 'service', description: 'Not this thread', status: 'running', sub: 'running', pid: 1, since: null, restarts: 0, enabled: true, threads: [], timer: false }], removed: [] }, { hubOwner: true, takes: 'services-delta' })
  await expect.poll(async () => (await heard('SERVICES_CHANGED')) - services).toBe(1)
  await quiet()
  expect((await draws('workspace')) - before).toBe(0)
  await demo.thread.send('Here, a result')
  await page.locator('.messages .message', { hasText: 'Here, a result' }).waitFor()
  await expect.poll(async () => (await draws('workspace')) - before).toBeGreaterThan(0)
}, 60_000)

test.skipIf(!ready)('with the Agents menu open, messages elsewhere and other people\'s presence draw no row of it or of the channel list', async () => {
  await visit(page, `${origin}/${NO_CHAT}`)
  await openDashboardTab(page, 'Waiting')
  await page.locator('.agents-panel :is(.ov-item, .run-row)').first().waitFor()
  // The first message there makes the channel unread, which its row and the list do show.
  await demo.website.send('Elsewhere')
  // A minute that passes just then draws the age of a row once: what a message or a presence draws, it draws each time.
  let drew = { rows: 1, list: 1 }
  for (let turn = 0; turn < 3 && (drew.rows || drew.list); turn++) {
    await quiet()
    const before = { rows: await draws('overview-row'), list: await draws('sidebar') }
    expect(before.rows).toBeGreaterThan(0)
    // The channel gets more messages, and a bot (not the viewer, not in a call) changes what it is doing.
    for (let i = 0; i < 3; i++) await demo.website.send(`Still elsewhere ${i}`)
    demo.bot.user!.setPresence({ activities: [{ name: `Working in ${turn + 3} threads`, type: 4, state: `Working in ${turn + 3} threads` }], status: 'online' })
    await quiet()
    drew = { rows: (await draws('overview-row')) - before.rows, list: (await draws('sidebar')) - before.list }
  }
  expect(drew).toEqual({ rows: 0, list: 0 })
}, 90_000)
