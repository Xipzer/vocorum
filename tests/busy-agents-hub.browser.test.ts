// Queued and forked messages end to end, against the hub as it is (no answer or event edited on
// the way): a bot says it takes them and reports its list as docs/agent-queues.md has it, and the
// built app offers the choice, sends a queued message, shows the list, removes an item through
// the bot, and says how the message left the queue. Needs `pnpm build:web` and a Chromium.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type ButtonInteraction, type Interaction, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, pairedDevice, startTestHub, visit, waitFor, type TestDevice } from './helpers.ts'
import { Hub } from '../src/hub.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
function findChromium(): string | undefined {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  return dirs.map((dir) => path.join(cache, dir, 'chrome-linux64/chrome')).find((bin) => fs.existsSync(bin))
}
const executablePath = findChromium()
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let bot: Client<true>
let token: string
let owner: TestDevice
let browser: Browser
let thread: ThreadChannel
let typing: NodeJS.Timeout | undefined
let seq = 0
const delivered: Array<{ id: string; content: string; delivery?: string }> = []
const clicks: string[] = []

// The bot's side, with its machine credential.
const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
type Item = { id: string; messageId?: string; from?: { kind: string; name: string }; text?: string; queuedAt: number; add?: boolean }
const report = async (items: Item[], left: Array<{ id: string; messageId?: string; outcome: string }> = []) => {
  const res = await fromBot(`/hub/queues/${thread.id}`, 'PUT', { seq: ++seq, items, left, sleep: null })
  expect(res.status).toBe(200)
}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  const empty = path.join(t.paths.root, 'no-kimaki')
  fs.mkdirSync(empty)
  process.env['VOCORUM_KIMAKI_DIRS'] = empty
  process.env['VOCORUM_SYSTEMCTL'] = '/bin/false'
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  const minted = await hub.store.addBot(machine)
  token = `${minted.clientId}:${minted.secret}`
  await hub.reload()
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api` } })
  const up = once(client, 'clientReady')
  await client.login(token)
  await up
  bot = client as Client<true>
  // What the bot is handed beside each message: the content, and how it was sent.
  bot.on('raw', (p: { t: string; d: { id: string; channel_id: string; content: string; delivery?: string; author?: { bot?: boolean }; obligation?: { id: string; revision: number } } }) => {
    if (p.t !== 'MESSAGE_CREATE' || p.d.author?.bot) return
    delivered.push({ id: p.d.id, content: p.d.content, ...(p.d.delivery && { delivery: p.d.delivery }) })
    const owed = p.d.obligation
    if (owed) void fromBot(`/hub/delivery/${owed.id}/ack`, 'POST', { messageId: p.d.id, threadId: p.d.channel_id, revision: owed.revision, outcome: 'accepted' })
  })
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })
  const project = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  thread = (await project.threads.create({ name: 'Speed up cold start' })) as ThreadChannel
  await thread.send('Looking at the start timeline.')
  await waitFor(() => hub.sessions.summaryOf(thread.id)?.machine === machine)
  // After READY the bot says it takes queued and forked sends; then it is working.
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] })).status).toBe(200)
  await thread.send('-# ┣ read src/startup.ts')
  await waitFor(() => hub.sessions.summaryOf(thread.id)?.sendChoice === true && hub.sessions.summaryOf(thread.id)?.state === 'busy')
  // It types for as long as it works, as a bot does: a step alone counts for 18 s, and on a busy machine these tests take longer.
  typing = setInterval(() => { void thread.sendTyping().catch(() => {}) }, 6000)
  await report([{ id: 'r-1', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the slow tests', queuedAt: Date.now() }])
  owner = await pairedDevice(hub, 'chromium')
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  clearInterval(typing)
  await browser?.close()
  await bot?.destroy()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function open(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const origin = `http://localhost:${hub.port}`
  const split = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, split), value: owner.cookie!.slice(split + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${origin}/#/c/${thread.id}`)
  await page.locator('.composer textarea').waitFor()
  return page
}

test.skipIf(!ready)('the hub and a bot that takes it: the choice, a queued send, the list, a removal through the bot, and how the message left', async () => {
  const page = await open()
  const line = page.locator('.send-strip')
  const ways = page.locator('.composer .inline-ways')
  // The ways in the box, and what waits on the line.
  await ways.getByRole('button', { name: 'Interrupt' }).waitFor()
  expect(await ways.getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['Interrupt', 'Queue', 'Fork'])
  await line.getByRole('button', { name: '1 queued' }).waitFor()

  // Queue one: the hub keeps the way on the message and hands it to the bot beside the text.
  const input = page.locator('.composer textarea')
  await input.fill('Then write the numbers into the docs')
  await ways.getByRole('button', { name: 'Queue' }).click()
  const sent = await waitFor(() => delivered.find((m) => m.content === 'Then write the numbers into the docs'))
  expect(sent.delivery).toBe('queue')
  const tag = page.locator(`#m-${sent.id} .queue-tag`)
  await tag.filter({ hasText: 'Queued' }).waitFor()
  expect(await input.inputValue()).toBe('')

  // The bot's next report lists it, ahead of the routine's.
  await report([{ id: 'm-1', messageId: sent.id, queuedAt: Date.now() }, { id: 'r-1', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the slow tests', queuedAt: Date.now() }])
  await line.getByRole('button', { name: '2 queued' }).waitFor()
  await line.getByRole('button', { name: '2 queued' }).click()
  const list = page.locator('.queue-list')
  await list.waitFor()
  expect(await list.locator('.queue-who').allInnerTexts()).toEqual(['You', 'Routine: Nightly tests'])
  expect(await list.locator('.queue-text').allInnerTexts()).toEqual(['Then write the numbers into the docs', 'Run the slow tests'])

  // Remove the routine's item: a click to the bot, which answers and reports its list without it.
  const onClick = (i: Interaction) => {
    if (!i.isButton() || i.channelId !== thread.id) return
    clicks.push(i.customId)
    void fetch(`${hub.localUrl}/api/v10/interactions/${i.id}/${(i as ButtonInteraction).token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 6 }) })
      .then(() => report([{ id: 'm-1', messageId: sent.id, queuedAt: Date.now() }], [{ id: 'r-1', outcome: 'removed' }]))
  }
  bot.on('interactionCreate', onClick)
  try {
    const row = list.locator('.queue-row', { hasText: 'Run the slow tests' })
    await row.hover()
    const snapshot = await owner.json<{ revision: string }>(`/client/threads/${thread.id}/queue`)
    expect(snapshot.revision).toBeTruthy()
    const answered = page.waitForResponse((r) => r.url().endsWith(`/threads/${thread.id}/queue/actions`))
    await row.getByRole('button', { name: 'Remove' }).click()
    await page.locator('.sheet-layer').locator('.sheet-answer', { hasText: 'Delete' }).click()
    const response = await answered
    expect(await response.request().headerValue('x-queue-revision')).toBe(snapshot.revision)
    expect(await response.json()).toEqual({ custom_id: 'queue:remove:r-1', result: 'done' })
    await row.waitFor({ state: 'detached' })
    expect(clicks).toEqual(['queue:remove:r-1'])
    await line.getByRole('button', { name: '1 queued' }).waitFor()
  } finally {
    bot.off('interactionCreate', onClick)
  }
  await page.keyboard.press('Escape')

  // The bot says how the message left: removed. The message says so, and nothing waits now.
  await report([], [{ id: 'm-1', outcome: 'removed' }])
  await tag.filter({ hasText: 'Removed from the queue' }).waitFor()
  await line.getByRole('button', { name: /waiting/ }).waitFor({ state: 'detached' })
}, 90_000)

// The first request can still be waiting for the hub when the next Enter arrives.
// Count only actual POSTs and bot deliveries, and compare with a fresh history read.
test.skipIf(!ready)('Queue Enter keeps the second message while the first POST waits and ignores an empty Enter', async () => {
  const page = await open()
  const input = page.locator('.composer textarea')
  const queue = page.locator('.composer .inline-ways').getByRole('button', { name: 'Queue', exact: true })
  const path = `/client/channels/${thread.id}/messages`
  const words = ['When that passes, write the numbers into docs/performance.md', 'And the phone numbers too']
  const draft = 'Next edit stays here'
  const pending = () => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('outbox:send:'))
    .sort().map(key => {
      const { content, nonce, delivery } = JSON.parse(localStorage.getItem(key)!)
      return { content, nonce, delivery }
    }))
  const errors: Error[] = []
  page.on('pageerror', e => errors.push(e))
  const before = delivered.length
  const posts: Array<{ content: string; nonce: string; delivery: string }> = []
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(`**${path}`, async route => {
    const request = route.request()
    if (request.method() === 'POST') {
      const { content, nonce, delivery } = request.postDataJSON()
      posts.push({ content, nonce, delivery })
      if (posts.length === 1) await held
    }
    await route.continue()
  })
  try {
    await queue.click()
    expect(await queue.getAttribute('aria-pressed')).toBe('true')
    for (const text of words) {
      await input.fill(text)
      await input.press('Enter')
    }
    await input.press('Enter')
    expect(await input.inputValue()).toBe('')
    await input.fill(draft)
    await expect.poll(() => posts.length).toBe(1)
    const waiting = await pending()
    expect(waiting.map(({ content, delivery }) => ({ content, delivery }))).toEqual(words.map(content => ({ content, delivery: 'queue' })))
    expect(new Set(waiting.map(row => row.nonce)).size).toBe(2)
    expect(posts).toEqual(waiting.slice(0, 1))
    expect(delivered.slice(before)).toEqual([])
    release()
    await expect.poll(pending).toEqual([])
    await expect.poll(() => delivered.length).toBe(before + 2)
    await page.reload()
    await input.waitFor()
    expect(await input.inputValue()).toBe(draft)
    expect(await queue.getAttribute('aria-pressed')).toBe('true')
    const history = await owner.json<{ messages: Array<{ id: string; content: string; delivery?: string }> }>(`${path}?limit=50`)
    const rows = history.messages.filter(m => words.includes(m.content))
    expect(rows.map(m => m.content)).toEqual(words)
    expect(rows.map(({ id, content, delivery }) => ({ id, content, delivery }))).toEqual(delivered.slice(before))
    expect(rows.map(m => m.delivery)).toEqual(['queue', 'queue'])
    expect(posts).toEqual(waiting)
    expect(await pending()).toEqual([])
    expect(errors).toEqual([])
  } finally {
    release()
    await page.context().close()
  }
})

test.skipIf(!ready)('a voice note sent with the Queue in the box reaches the bot queued, and is tagged so', async () => {
  const page = await open()
  const ways = page.locator('.composer .inline-ways')
  await ways.getByRole('button', { name: 'Queue' }).waitFor()
  const before = delivered.length
  await page.getByRole('button', { name: 'Record a voice message' }).click()
  await page.locator('.recording-label').waitFor()
  await page.waitForTimeout(2500)
  await ways.getByRole('button', { name: 'Queue' }).click()
  const note = await waitFor(() => delivered.slice(before).find((m) => m.content === ''))
  expect(note.delivery).toBe('queue')
  await page.locator(`#m-${note.id} .queue-tag`, { hasText: 'Queued' }).waitFor()
}, 60_000)

// A phone: a voice note being recorded (locked) has the ways on a hold of Send, as text has. A hold
// let go anywhere but a way sends nothing and the recording goes on; a tap still sends it plainly.
async function openPhone(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const origin = `http://localhost:${hub.port}`
  const split = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, split), value: owner.cookie!.slice(split + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${origin}/#/c/${thread.id}`)
  await page.locator('.composer textarea').waitFor()
  return page
}
// Locked recording from the keyboard (Enter on the mic), a couple of seconds of it.
async function recordLocked(page: Page) {
  await page.getByRole('button', { name: 'Record a voice message' }).focus()
  await page.keyboard.press('Enter')
  await page.locator('.recording-label').waitFor()
  await page.waitForTimeout(1500)
}
// A finger on Send voice message, held until the ways show, slid to `to` (or nowhere) and let go.
async function holdSend(page: Page, to: 'Queue' | 'Fork' | null) {
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: string, points: Array<{ x: number; y: number }>) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: points })
  const send = (await page.getByRole('button', { name: 'Send voice message' }).boundingBox())!
  const from = { x: send.x + send.width / 2, y: send.y + send.height / 2 }
  await touch('touchStart', [from])
  const menu = page.locator('.hold-ways')
  await menu.waitFor()
  const labels = await menu.locator('.hold-way-label').allInnerTexts()
  const target = to ? (await menu.locator('.hold-way', { hasText: to }).boundingBox())! : { x: 20, y: 200, width: 0, height: 0 }
  const end = { x: target.x + target.width / 2, y: target.y + target.height / 2 }
  for (let i = 1; i <= 6; i++) { await touch('touchMove', [{ x: from.x + ((end.x - from.x) * i) / 6, y: from.y + ((end.y - from.y) * i) / 6 }]); await page.waitForTimeout(16) }
  await touch('touchEnd', [])
  await menu.waitFor({ state: 'detached' })
  return labels
}

test.skipIf(!ready)('a locked thumb can drift up early; a lift jumping from Queue to Fork keeps the note', async () => {
  const page = await openPhone()
  try {
    await page.setViewportSize({ width: 440, height: 956 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await recordLocked(page)
    const before = delivered.length
    const cdp = await page.context().newCDPSession(page)
    const send = page.getByRole('button', { name: 'Send voice message' })
    const b = (await send.boundingBox())!
    const x = b.x + b.width / 2, y = b.y + b.height / 2
    const pointer = await send.evaluateHandle((el) => {
      const press = { id: -1 }
      el.addEventListener('pointerdown', e => { press.id = (e as PointerEvent).pointerId }, { once: true })
      return press
    })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    const id = await pointer.evaluate(press => press.id)
    await pointer.dispose()
    expect(id).toBeGreaterThanOrEqual(0)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 4, y: y - 15 }] })
    const menu = page.locator('.hold-ways')
    await menu.waitFor({ timeout: 1500 })
    await page.locator('.messages').first().evaluate((el) => el.dispatchEvent(new Event('scroll')))
    const queue = (await menu.locator('[data-way=queue]').boundingBox())!
    const fork = (await menu.locator('[data-way=fork]').boundingBox())!
    expect(fork.y + fork.height).toBeLessThan(queue.y)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: queue.y + queue.height / 2 }] })
    await menu.locator('[data-way=queue][data-over]').waitFor()
    await send.evaluate((el, at) => el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', ...at })), { pointerId: id, clientX: x, clientY: fork.y + fork.height / 2 })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await menu.waitFor({ state: 'detached' })
    expect(await send.isVisible()).toBe(true)
    expect(delivered.length).toBe(before)
    await holdSend(page, 'Queue')
    const note = await waitFor(() => delivered[before])
    expect(note.delivery).toBe('queue')
    expect(delivered).toHaveLength(before + 1)
  } finally { await page.context().close() }
}, 30_000)

test.skipIf(!ready)('phone: holding Send on a voice note offers the ways; let go elsewhere keeps recording, Queue sends it queued', async () => {
  const page = await openPhone()
  try {
    const before = delivered.length
    await recordLocked(page)
    // Let go away from the ways: nothing sent, still recording.
    expect(await holdSend(page, null)).toEqual(['Fork', 'Queue', 'Interrupt'])
    await page.waitForTimeout(800)
    expect(delivered.length).toBe(before)
    await page.locator('.recording-label').waitFor()
    // Again, onto Queue: the note reaches the bot queued.
    await holdSend(page, 'Queue')
    const note = await waitFor(() => delivered.slice(before).find((m) => m.content === ''))
    expect(note.delivery).toBe('queue')
    expect(delivered.length).toBe(before + 1)
    await page.locator(`#m-${note.id} .queue-tag`, { hasText: 'Queued' }).waitFor()
    // A tap on Send for the next one is a plain send, as before.
    await recordLocked(page)
    await page.getByRole('button', { name: 'Send voice message' }).tap()
    const plain = await waitFor(() => delivered.slice(before + 1).find((m) => m.content === ''))
    expect(plain.delivery).toBeUndefined()
  } finally {
    await page.context().close()
  }
}, 60_000)

test.skipIf(!ready)('phone: a voice note sent to Fork is handed to the bot as a fork', async () => {
  const page = await openPhone()
  try {
    const before = delivered.length
    await recordLocked(page)
    await holdSend(page, 'Fork')
    const note = await waitFor(() => delivered.slice(before).find((m) => m.content === ''))
    expect(note.delivery).toBe('fork')
  } finally {
    await page.context().close()
  }
}, 60_000)

// A bot that can hand its agent a message between two steps: Add, and a photo sent moments after its words.
test.skipIf(!ready)('Add reaches the bot as one, and what follows his message within seconds joins it', async () => {
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery', 'delivery-add', 'delivery-v1'] })).status).toBe(200)
  await waitFor(() => hub.sessions.summaryOf(thread.id)?.sendAdd === true)
  await report([])
  const page = await open()
  try {
    const input = page.locator('.composer textarea')
    const ways = page.locator('.composer .inline-ways')
    await ways.getByRole('button', { name: 'Add' }).waitFor()
    const arrived = (content: string) => waitFor(() => delivered.find((m) => m.content === content))
    // Settings, Advanced, "Join messages sent within seconds": off until he turns it on (busy-agents.browser.test.ts).
    await page.evaluate(() => localStorage.setItem('send:join', '1'))
    // Long after his last words: nothing to join, so it interrupts as before.
    await hub.twin.prisma.message.updateMany({ where: { channelId: thread.id }, data: { timestamp: new Date(Date.now() - 60_000) } })
    await input.fill('The header is off')
    await input.press('Enter')
    expect((await arrived('The header is off')).delivery).toBeUndefined()
    await thread.send('-# ┣ read web/src/Header.tsx')
    // The photo of it, seconds later.
    await page.locator('.composer input[type=file]').setInputFiles({ name: 'header.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') })
    await input.fill('This one')
    await input.press('Enter')
    const photo = await arrived('This one')
    expect(photo.delivery).toBe('add')
    const added = page.locator(`#m-${photo.id} .send-waiting`)
    await added.filter({ hasText: `Received by ${machine[0]!.toUpperCase()}${machine.slice(1)}, waits for this step to end` }).waitFor()
    // He picks the way himself.
    await input.fill('And check the footer')
    await ways.getByRole('button', { name: 'Add' }).click()
    const footer = await arrived('And check the footer')
    expect(footer.delivery).toBe('add')
    const items = [photo, footer].map((m, i) => ({ id: `a-${i}`, messageId: m.id, queuedAt: Date.now(), add: true }))
    await report([...items, { id: 'r-2', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the slow tests', queuedAt: Date.now() }])
    await page.locator('.send-strip').getByRole('button', { name: '3 queued' }).click()
    const list = page.locator('.queue-list')
    await list.waitFor()
    expect(await list.locator('.queue-text').allInnerTexts()).toEqual(['This one', 'And check the footer', 'Run the slow tests'])
    await page.keyboard.press('Escape')
    // Read by the agent: nothing waits, and the messages are as any other.
    await report([], items.map(({ id }) => ({ id, outcome: 'delivered' })))
    await added.getByText('waits for this step to end').waitFor({ state: 'detached' })
    // The agent goes on. Interrupt, picked by hand, stops it however soon.
    await thread.send('-# ┣ read web/src/Footer.tsx')
    await input.fill('Stop, not the footer')
    await ways.getByRole('button', { name: 'Interrupt' }).click()
    expect((await arrived('Stop, not the footer')).delivery).toBeUndefined()
  } finally {
    await page.context().close()
    await fromBot('/hub/hello', 'POST', { features: ['delivery'] })
  }
}, 60_000)
