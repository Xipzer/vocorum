// Another computer's agent writes into a thread: one line with the name of the thread it wrote from (relayed.browser.test.ts).
// Where it calls the person it stands whole, under its own face and name, and the chat's own agent then begins anew under its own. WR_SHOTS=<folder> keeps pictures; WR_WEB takes them of
// another build of the app, WR_THEME in another theme. FOLD_ENGINE=webkit runs it in the engine of the iPhone.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { Hub } from '../src/hub.ts'
import { engine, signedContext, webkitRun } from './fold-kit.ts'
import { LOGIN, pairedDevice, startTestHub, visit, waitFor } from './helpers.ts'

const webDir = process.env['WR_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist'), shots = process.env['WR_SHOTS']
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))
const FOOTER = '-# *main ⋅ 12s ⋅ 9% ⋅ studio-large*'
type Bot = { token: string; machine: string; project: string }

let t: Awaited<ReturnType<typeof startTestHub>>, browser: Browser, shop = '', login = '', garden = ''
let studio: Bot, home: Bot, online: Client
const call = async ({ token }: { token: string }, url: string, json?: unknown, method = 'POST') => {
  const response = await fetch(`${t.hub.localUrl}${url}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': json instanceof Buffer ? 'application/octet-stream' : 'application/json' }, body: json instanceof Buffer ? new Uint8Array(json) : JSON.stringify(json) })
  const text = await response.text()
  if (response.status >= 300) throw new Error(`${url} ${response.status} ${text}`)
  return text ? JSON.parse(text) : null
}
async function computer(machine: string, name: string, color: string, discord: string): Promise<Bot> {
  const minted = await t.hub.store.addBot(machine), bot = { token: `${minted.clientId}:${minted.secret}`, machine, project: '' }
  await t.hub.reload()
  await t.hub.mirror.machineBot(machine, { discord_user_id: discord, name })
  await call(bot, '/hub/machine-icons/avatar', await sharp({ create: { width: 128, height: 128, channels: 3, background: color } }).composite([{ input: Buffer.from(`<svg width="128" height="128"><text x="64" y="88" font-size="72" font-family="sans-serif" font-weight="700" fill="white" text-anchor="middle">${name[0]}</text></svg>`) }]).png().toBuffer(), 'PUT')
  const category = await call(bot, `/api/v10/guilds/${t.config.guildId}/channels`, { name: `Kimaki ${machine}`, type: 4 })
  bot.project = (await call(bot, `/api/v10/guilds/${t.config.guildId}/channels`, { name: `${machine}-game`, type: 0, parent_id: category.id })).id
  return bot
}
const thread = async (bot: Bot, name: string) => (await call(bot, `/api/v10/channels/${bot.project}/threads`, { name, type: 11 })).id as string
const post = (bot: Bot, channel: string, content: string, more: object = {}) => call(bot, `/api/v10/channels/${channel}/messages`, { content, ...more })
const rowOf = async (channel: string, words: string) => ((await call(studio, `/api/v10/channels/${channel}/messages?limit=50`, undefined, 'GET')) as { id: string; content: string }[]).find((row) => row.content === words)!
const LONG = Array.from({ length: 9 }, (_, i) => `Point ${i + 1}: the gear change has a sound of its own.`).join('\n\n')
const over = (options: object) => ({ embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'aa', options })}` } }] })

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  studio = await computer('studio', 'Studio PC', '#7c4dff', '960000000000000011')
  home = await computer('den', 'Home PC', '#00897b', '960000000000000012')
  ;[shop, login, garden] = [await thread(home, 'Old rally car'), await thread(studio, 'Engine sound'), await thread(studio, 'Gearbox')]
  await post(home, shop, 'The car drives. It has no engine sound yet, so I ask the one at the studio.')
  await post(studio, login, 'I recorded the engine at three speeds.')
  await post(studio, login, FOOTER)
  // Its own bot, over the hub.
  const you = `<@${t.config.ownerUserId}> `
  await post(home, login, `${you}Does the recording at 4,000 turns loop without a gap?`, over({ threadId: login, sourceThreadId: shop }))
  await post(studio, login, 'It does. I cut it at a zero crossing.')
  await post(studio, login, FOOTER)
  // By the chat's own bot, for it.
  await post(home, shop, `-# » **CLI:** ${you}It loops without a gap: \`engine-4000.wav\`, 2.1 seconds.\n-# from studio · thread ${login} · session ses_aaaaaaaaaaaaaaaaaaaaaaaaaa`)
  await post(home, shop, 'Good. I put it into the car.')
  // Another thread of the same computer.
  await post(studio, login, `-# » **CLI:** ${you}I need the same for the gear change.\n-# from studio · thread ${garden}`)
  await post(studio, login, 'You get it in a minute.')
  await post(studio, garden, 'The gears are cut.')
  await post(home, garden, you + LONG, over({ threadId: garden, sourceThreadId: shop }))
  await post(studio, garden, `-# » **CLI:** ${you}The first line.\n${LONG.split('\n\n').map((line) => `-# ${line}`).join('\n')}\n-# Queued at position 1. Remove it with /clear-queue position:1\n-# from studio · thread ${login}`)
  await waitFor(async () => t.hub.sessions.summaryOf(login)?.machine === 'studio')
  online = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } })
  const up = once(online, 'clientReady')
  await online.login(studio.token)
  await up
  await call(studio, '/hub/hello', { features: ['delivery'] })
  await call(studio, `/hub/queues/${login}`, { seq: 1, items: [{ id: 'a', text: 'And one for idling, please.', queuedAt: Date.now(), from: { kind: 'agent', name: 'CLI', thread: shop, machine: 'den' } }] }, 'PUT')
  browser = engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun }) as unknown as Browser : await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => { await browser?.close(); await online?.destroy(); await t?.cleanup() })

const at = (id: string) => `http://localhost:${t.hub.port}/#/c/${id}`
const VIEWS = { desktop: { viewport: { width: 1280, height: 800 } }, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } } as const
async function open(view: keyof typeof VIEWS, id: string, says = 'engine'): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', ...VIEWS[view] })
  if (process.env['WR_THEME']) await context.addInitScript((name) => localStorage.setItem('theme', name), process.env['WR_THEME'])
  if (engine === 'webkit') {
    await signedContext(context, (await pairedDevice(t.hub)).cookie!, `http://localhost:${t.hub.port}`)
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    await visit(page, at(id))
    await page.locator('.message', { hasText: says }).first().waitFor()
    return { page, context }
  }
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(`http://localhost:${t.hub.port}`)
  await page.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`${view} writers`))
  await page.getByText('Pair this device', { exact: true }).click()
  await page.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(page, at(id))
  await page.locator('.message', { hasText: says }).first().waitFor()
  return { page, context }
}
// Each block of messages: who is above it, and what it says.
const blocks = (page: Page) => page.evaluate(() => {
  const out: Array<{ who: string; from: string | null; words: string[] }> = []
  for (const row of document.querySelectorAll('.message')) {
    const head = row.querySelector('.message-head')
    if (head) out.push({ who: head.querySelector('.author')!.textContent!, from: head.querySelector('.writer-thread')?.textContent ?? null, words: [] })
    out.at(-1)?.words.push([...row.querySelectorAll('.markdown')].map((m) => m.textContent).join(' ').trim().replace(/^@\S+ /, ''))
  }
  return out
})
const face = (page: Page, words: string) => page.locator('.message', { hasText: words }).locator('.message-head img').first().getAttribute('src')

for (const view of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${view}: each message under the face of the computer that wrote it`, async () => {
  const { page, context } = await open(view, login)
  if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.waitForTimeout(800); await page.screenshot({ path: path.join(shots, `${view}-asked.png`) }) }
  if (!process.env['WR_WEB']) {
    const got = await blocks(page)
    expect(got.map((b) => [b.who, b.from])).toEqual([['Studio PC', null], ['Home PC', 'Old rally car'], ['Studio PC', null], ['Studio PC', 'Gearbox'], ['Studio PC', null]])
    expect(got.map((b) => b.words[0])).toEqual(['I recorded the engine at three speeds.', 'Does the recording at 4,000 turns loop without a gap?', 'It does. I cut it at a zero crossing.', 'I need the same for the gear change.', 'You get it in a minute.'])
    expect(got[3]!.words[0]).toBe('I need the same for the gear change.')
    // Written out by the chat's own bot or come over the hub: the same size, at the same edge.
    const looks = await page.locator('.agent-words .paragraph').evaluateAll((all) => all.map((e) => [Math.round(e.getBoundingClientRect().left), getComputedStyle(e).fontSize, getComputedStyle(e).color].join()))
    expect([looks.length, new Set(looks).size]).toEqual([2, 1])
    expect(await page.locator('.agent-words-fold').count()).toBe(0)
    expect(await face(page, 'loop without a gap')).toContain('/den/')
    expect(await face(page, 'zero crossing')).toContain('/studio/')
    await page.locator('.writer-thread', { hasText: 'Old rally car' }).click()
    await page.locator('.message', { hasText: 'I put it into the car' }).waitFor()
    expect((await blocks(page)).map((b) => [b.who, b.from])).toEqual([['Home PC', null], ['Studio PC', 'Engine sound'], ['Home PC', null]])
  } else await visit(page, at(shop))
  if (shots) { await page.waitForTimeout(800); await page.screenshot({ path: path.join(shots, `${view}-answered.png`) }) }
  await context.close()
}, 60_000)

for (const view of ['desktop', 'phone'] as const) test.skipIf(!ready || Boolean(process.env['WR_WEB']))(`${view}: only a long one folds, and opens with its arrow`, async () => {
  const { page, context } = await open(view, garden, 'The gears are cut')
  const folds = page.locator('.agent-words-fold'), words = page.locator('.agent-words-text')
  await expect.poll(() => folds.count()).toBe(2)
  if (shots) { await page.waitForTimeout(800); await page.screenshot({ path: path.join(shots, `${view}-long.png`) }) }
  expect(await words.nth(1).textContent()).toMatch(/^@\S+ The first line\.\s*Point 1.*its own\.$/s)
  const before = (await words.first().boundingBox())!.height
  // Five lines, and over the first the room for the marks of a letter, which moves nothing.
  expect(before - await words.first().evaluate((e) => parseFloat(getComputedStyle(e).paddingTop))).toBeLessThanOrEqual(111)
  // A finger presses its words, a mouse the arrow.
  if (view === 'phone') await words.first().tap({ position: { x: 150, y: 70 }, force: true }) // Clear of the name in its first line, which has a press of its own.
  else await folds.first().click()
  await expect.poll(async () => (await words.first().boundingBox())!.height).toBeGreaterThan(before * 2)
  expect(await folds.first().textContent()).toBe('Show less')
  if (shots) { await page.waitForTimeout(800); await page.screenshot({ path: path.join(shots, `${view}-long-open.png`) }) }
  await folds.first().click()
  await expect.poll(async () => (await words.first().boundingBox())!.height).toBe(before)
  await context.close()
}, 60_000)

test.skipIf(!ready || Boolean(process.env['WR_WEB']))('one line over a message on every width: only the name of the thread gets shorter', async () => {
  const far = await thread(home, 'The rally car that needs an engine sound'), said = 'Is the exhaust done as well?'
  await call(home, `/api/v10/channels/${login}/messages`, { content: `<@${t.config.ownerUserId}> ${said}`, flags: 4096, ...over({ threadId: login, sourceThreadId: far }) })
  const { page, context } = await open('phone', login)
  const head = page.locator('.message', { hasText: said }).locator('.message-head').first()
  await head.waitFor()
  for (const [width, big] of [[320, false], [375, true], [390, false], [440, false], [768, false], [1280, false]] as const) {
    await page.setViewportSize({ width, height: 800 })
    await page.evaluate((on) => document.documentElement.style.setProperty('--chat-font', on ? '20px' : ''), big)
    if (shots) await page.locator('.message', { hasText: said }).screenshot({ path: path.join(shots, `line-${width}.png`) })
    await expect.poll(() => head.evaluate((e, width) => {
      const middle = (one: Element) => { const r = one.getBoundingClientRect(); return Math.round(r.top + r.height / 2) }, from = e.querySelector('.writer-thread')!
      const name = e.querySelector('.author')!
      const parts = [...e.children].filter((one) => one.getClientRects().length).map(middle)
      return {
        width, inside: e.scrollWidth <= e.clientWidth, cut: name.scrollWidth > name.clientWidth, line: e.getBoundingClientRect().height < 30,
        apart: Math.max(...parts) - Math.min(...parts) <= 2, beside: [from, ...from.children].map((one) => middle(one) - middle(e.querySelector('.bot-tag')!)),
      }
    }, width)).toEqual({ width, inside: true, cut: false, line: true, apart: true, beside: [0, 0, 0] })
  }
  // A name that takes the whole line: the thread keeps its icon, which a finger still hits, clear of the time.
  await t.hub.mirror.machineBot('den', { discord_user_id: '960000000000000012', name: 'Second PC in the garden workshop' })
  try {
    const { id: asked } = await rowOf(login, `<@${t.config.ownerUserId}> ${said}`)
    await post(studio, login, 'It is done.', { message_reference: { message_id: asked } })
    await page.setViewportSize({ width: 320, height: 800 })
    await page.reload()
    const reply = page.locator('.message', { hasText: 'It is done.' }).locator('.reply-line > strong')
    await expect.poll(() => reply.textContent()).toContain('garden workshop')
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 800 })
      await expect.poll(() => head.evaluate((e) => {
        const [name, from, time] = ['.author', '.writer-thread', '.message-time'].map((one) => e.querySelector(one)!.getBoundingClientRect()), icon = e.querySelector('.writer-thread svg')!.getBoundingClientRect()
        const hit = (y: number) => document.elementFromPoint(icon.left + icon.width / 2, y)?.closest('.writer-thread') !== null
        return { line: name!.height < 30, icon: icon.width, clear: icon.right <= time!.left && time!.right <= e.getBoundingClientRect().right + 0.5, finger: hit(from!.top - 8) && hit(from!.bottom + 8) }
      })).toEqual({ line: true, icon: 12, clear: true, finger: true })
      // One line, beside its picture, and as high as the line of words after it.
      expect(await reply.evaluate((e) => {
        const name = e.getBoundingClientRect(), face = e.parentElement!.querySelector('.avatar')!.getBoundingClientRect(), whole = e.parentElement!.getBoundingClientRect()
        return { high: Math.round(name.height), beside: Math.abs(face.top + face.height / 2 - name.top - name.height / 2) <= 2, lines: Math.floor(whole.height / 19), round: face.top >= whole.top }
      })).toEqual({ high: 19, beside: true, lines: 2, round: true })
      if (shots) await page.screenshot({ path: path.join(shots, `long-name-${width}.png`) })
    }
  } finally { await t.hub.mirror.machineBot('den', { discord_user_id: '960000000000000012', name: 'Home PC' }) }
  await context.close()
}, 60_000)

test.skipIf(!ready || Boolean(process.env['WR_WEB']))('the queue and Search name it too', async () => {
  const { page, context } = await open('desktop', login)
  await page.locator('.strip-count').click()
  await page.locator('.queue-who').first().waitFor()
  expect(await page.locator('.queue-who').first().textContent()).toBe('Home PC · Old rally car')
  if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, 'desktop-queue.png') }) }
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Shift+F')
  await page.keyboard.type('turns loop')
  const found = page.locator('.result', { hasText: 'without a gap' }).first()
  await found.waitFor()
  expect(await found.textContent()).toContain('Home PC')
  expect(await found.locator('img').first().getAttribute('src')).toContain('/den/')
  await context.close()
}, 60_000)

test.skipIf(!ready || Boolean(process.env['WR_WEB']))('a toast has the name and the face of the one who wrote', async () => {
  const { page, context } = await open('desktop', garden, 'The gears are cut')
  await post(home, login, `<@${t.config.ownerUserId}> which of the two do you like?`, { ...over({ threadId: login, sourceThreadId: shop }) })
  const toast = page.locator('.notice')
  await toast.waitFor()
  expect(await toast.textContent()).toContain('Home PC')
  expect(await toast.locator('img').first().getAttribute('src')).toContain('/den/')
  await context.close()
}, 60_000)

// One place (shownAuthor, writerMachine) for every list outside the chat; each is looked at here once.
for (const view of ['desktop', 'phone'] as const) test.skipIf(!ready || Boolean(process.env['WR_WEB']))(`${view}: a thread's card, a reply's small head, pins and reminders name it too`, async () => {
  const { id: starter } = await post(home, home.project, `The brakes, ${view}`)
  const card = (await call(home, `/api/v10/channels/${home.project}/messages/${starter}/threads`, { name: `Brakes ${view}` })).id as string
  await post(home, card, 'They squeal.')
  const { id: asked } = await post(studio, card, 'Shall I record them?', over({ threadId: card, sourceThreadId: login }))
  const { page, context } = await open(view, home.project, `The brakes, ${view}`)
  const byline = page.locator('.message', { hasText: `The brakes, ${view}` }).locator('.thread-card-author')
  await expect.poll(() => byline.textContent()).toContain('Studio PC')
  expect(await byline.locator('img').first().getAttribute('src')).toContain('/studio/')
  if (shots) { await page.waitForTimeout(800); await page.screenshot({ path: path.join(shots, `${view}-card.png`) }) }
  // Live, too: the thread's own agent answers, and is above its own words.
  const { id: own } = await post(home, card, 'Yes, please.', { message_reference: { message_id: asked } })
  await expect.poll(() => byline.textContent()).toContain('Home PC')
  await call(home, `/api/v10/channels/${card}/messages/${own}`, undefined, 'DELETE')
  await expect.poll(() => byline.textContent()).toContain('Studio PC')
  // Written out by the bot, with or without the thread it is from: only its words, live and as the hub gives them.
  const last = page.locator('.message', { hasText: `The brakes, ${view}` }).locator('.thread-card-last')
  const { id: echoed } = await post(home, card, '-# » **CLI:** Another one here: go **on**.\n-# And quickly.')
  await expect.poll(() => last.textContent()).toBe('Another one here: go on. And quickly.')
  await page.reload()
  await expect.poll(() => last.textContent()).toBe('Another one here: go on. And quickly.')
  await call(home, `/api/v10/channels/${card}/messages/${echoed}`, undefined, 'DELETE')
  await post(home, card, 'Yes, please.', { message_reference: { message_id: asked } })
  await page.evaluate(async ([channel, message]) => {
    await fetch(`/client/channels/${channel}/pins/${message}`, { method: 'PUT' })
    await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'reminder', channel_id: channel, message_id: message, at: Date.now() + 3_600_000 }) })
  }, [card, asked])
  await visit(page, at(card))
  const reply = page.locator('.message', { hasText: 'Yes, please.' }).locator('.reply-line')
  await expect.poll(() => reply.textContent()).toContain('Studio PC')
  expect(await reply.locator('img').first().getAttribute('src')).toContain('/studio/')
  if (shots) { await page.waitForTimeout(800); await page.screenshot({ path: path.join(shots, `${view}-reply.png`) }) }
  if (view === 'desktop') {
    await page.locator('.icon-button[aria-label^="Pinned"]').first().click()
    const pin = page.locator('[role=dialog], .panel, .popout', { hasText: 'Shall I record them?' }).last()
    await expect.poll(() => pin.textContent()).toContain('Studio PC')
    if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, 'desktop-pins.png') }) }
    await page.keyboard.press('Control+i')
    await page.locator('.inbox-panel').getByRole('tab', { name: 'Reminders' }).click()
    const reminder = page.locator('.reminder-main', { hasText: 'Shall I record them?' })
    await expect.poll(() => reminder.textContent()).toContain('Studio PC: ')
    if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, 'desktop-reminder.png') }) }
  }
  await context.close()
}, 60_000)

const WIDE = 'Second PC in the garden workshop'
for (const view of ['desktop', 'phone'] as const) test.skipIf(!ready || Boolean(process.env['WR_WEB']))(`${view}: a very long name stays on its line in every list, also with compact messages and large text`, async () => {
  await t.hub.mirror.machineBot('den', { discord_user_id: '960000000000000012', name: WIDE })
  try {
    const { id: asked } = await post(home, login, `<@${t.config.ownerUserId}> may the horn be louder?`, over({ threadId: login, sourceThreadId: shop }))
    await post(studio, login, 'I can do that.', { message_reference: { message_id: asked } })
    const { page, context } = await open(view, login)
    await page.evaluate(async ([channel, message]) => {
      await fetch(`/client/channels/${channel}/pins/${message}`, { method: 'PUT' })
      await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'reminder', channel_id: channel, message_id: message, at: Date.now() + 3_600_000 }) })
    }, [login, asked])
    // Each place that shows the name: on more than one line, or a line that runs out of its message or the window.
    const wrong = () => page.evaluate((name) => {
      const out: string[] = [], seen: string[] = [], texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node = texts.nextNode(); node; node = texts.nextNode()) {
        const box = node.parentElement!, start = node.textContent!.indexOf(name)
        if (start < 0 || !box.getBoundingClientRect().width) continue
        const range = document.createRange()
        range.setStart(node, start); range.setEnd(node, start + name.length)
        const place = `${box.parentElement!.className} > ${box.className || box.tagName}`
        seen.push(place)
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) out.push(`breaks: ${place}`)
        if (box.getBoundingClientRect().right > innerWidth) out.push(`leaves: ${place}`)
      }
      for (const head of document.querySelectorAll('.message-head')) if (head.getBoundingClientRect().right > head.parentElement!.getBoundingClientRect().right + 0.5) out.push(`leaves its message: ${head.textContent}`)
      return { seen: new Set(seen).size, out }
    }, WIDE)
    const look = async (what: string, places: number) => {
      await expect.poll(async () => (await wrong()).seen, { message: what }).toBeGreaterThanOrEqual(places)
      expect((await wrong()).out, what).toEqual([])
      if (shots) { await page.waitForTimeout(700); await page.screenshot({ path: path.join(shots, `walk-${view}-${what}.png`) }) }
    }
    const reload = async () => { await page.reload(); await page.locator('.message', { hasText: 'horn be louder' }).first().waitFor() }
    for (const width of view === 'phone' ? [320, 390] : [1280]) {
      await page.setViewportSize({ width, height: 844 })
      for (const [what, set] of [['plain', {}], ['compact', { messageDisplay: 'compact' }], ['large', { chatFont: '24' }], ['both', { messageDisplay: 'compact', chatFont: '24' }]] as const) {
        await page.evaluate((all) => { for (const key of ['messageDisplay', 'chatFont']) localStorage.removeItem(key); for (const [k, v] of Object.entries(all)) localStorage.setItem(k, v) }, set)
        await reload()
        await look(`${what}-${width}`, 2)
      }
    }
    await page.evaluate(() => { for (const key of ['messageDisplay', 'chatFont']) localStorage.removeItem(key) })
    await reload()
    if (view === 'desktop') {
      await page.locator('.icon-button[aria-label^="Pinned"]').first().click()
      await look('pins', 3)
      await page.keyboard.press('Escape')
      await page.locator('.strip-count').click()
      await look('queue', 3)
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+i')
      await look('inbox', 4)
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+Shift+F')
    } else await page.locator('header button[aria-label^="Search"], .chat-header button[aria-label^="Search"]').first().tap()
    await page.keyboard.type('horn')
    await page.locator('.result', { hasText: 'horn' }).first().waitFor()
    await look('search', view === 'desktop' ? 3 : 1)
    await context.close()
  } finally { await t.hub.mirror.machineBot('den', { discord_user_id: '960000000000000012', name: 'Home PC' }) }
}, 90_000)

test.skipIf(!ready)('what Kimaki says under such a prompt is a small grey line, not one of its words', async () => {
  const merged = await thread(studio, 'Brake lights')
  await post(studio, merged, 'The brakes are done.')
  await post(studio, merged, `-# » **CLI:** <@${t.config.ownerUserId}> Yes, put them in now.\n-# Tell the garden\`s thread too.\n-# from studio · thread ${login}\n-# Merged into one queued message`)
  await post(studio, merged, `-# » **CLI:** <@${t.config.ownerUserId}> Edited\n-# Edited\n-# The horn is louder.\n-# from studio · thread ${login}\n-# News, starts no run`)
  await post(studio, merged, `-# » **CLI:** The bell is on.\n-# from studio · thread ${login}\n-# Read <t:1798300000:t>`)
  const { page, context } = await open('phone', merged, 'The brakes are done')
  // On its arrow: in its middle stands the name of the thread, which leads there.
  await page.locator('.message-body > .steps', { hasText: 'bell is on' }).click({ position: { x: 7, y: 8 } })
  if (shots) { await page.waitForTimeout(700); await page.screenshot({ path: path.join(shots, 'phone-notes.png') }) }
  if (!process.env['WR_WEB']) {
    const small = page.locator('.message-body .subtext')
    await expect.poll(() => small.allTextContents()).toEqual(['Merged into one queued message', 'News, starts no run', expect.stringMatching(/^Read \d\d?:\d\d/)])
    const look = (e: Element) => { const s = getComputedStyle(e); return { size: parseFloat(s.fontSize), color: s.color } }
    const [note, words] = [await small.first().evaluate(look), await page.locator('.agent-words .paragraph').first().evaluate(look)]
    expect([note.size < words.size, note.color !== words.color]).toEqual([true, true])
  }
  await context.close()
}, 60_000)
