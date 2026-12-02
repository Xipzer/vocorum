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
let seq = 0
const delivered: Array<{ id: string; content: string; delivery?: string }> = []
const clicks: string[] = []

// The bot's side, with its machine credential.
const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
type Item = { id: string; messageId?: string; from?: { kind: string; name: string }; text?: string; queuedAt: number }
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
  bot.on('raw', (p: { t: string; d: { id: string; content: string; delivery?: string; author?: { bot?: boolean } } }) => {
    if (p.t === 'MESSAGE_CREATE' && !p.d.author?.bot) delivered.push({ id: p.d.id, content: p.d.content, ...(p.d.delivery && { delivery: p.d.delivery }) })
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
  await report([{ id: 'r-1', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the slow tests', queuedAt: Date.now() }])
  owner = await pairedDevice(hub, 'chromium')
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
}, 120_000)

afterAll(async () => {
  if (!ready) return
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
  // The choice on the working line, Interrupt chosen, and what waits.
  await line.getByRole('radiogroup', { name: 'How your next message reaches the agent' }).waitFor()
  expect(await line.getByRole('radio', { name: 'Interrupt' }).getAttribute('aria-checked')).toBe('true')
  await line.getByRole('button', { name: '1 waiting' }).waitFor()

  // Queue one: the hub keeps the way on the message and hands it to the bot beside the text.
  await line.getByRole('radio', { name: 'Queue' }).click()
  const input = page.locator('.composer textarea')
  expect(await input.getAttribute('placeholder')).toBe('Queue for after the current work')
  await input.fill('Then write the numbers into the docs')
  await input.press('Enter')
  const sent = await waitFor(() => delivered.find((m) => m.content === 'Then write the numbers into the docs'))
  expect(sent.delivery).toBe('queue')
  const tag = page.locator(`#m-${sent.id} .queue-tag`)
  await tag.filter({ hasText: 'Queued' }).waitFor()
  expect(await line.getByRole('radio', { name: 'Interrupt' }).getAttribute('aria-checked')).toBe('true')

  // The bot's next report lists it, ahead of the routine's.
  await report([{ id: 'm-1', messageId: sent.id, queuedAt: Date.now() }, { id: 'r-1', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the slow tests', queuedAt: Date.now() }])
  await line.getByRole('button', { name: '2 waiting' }).waitFor()
  await line.getByRole('button', { name: '2 waiting' }).click()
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
    const answered = page.waitForResponse((r) => r.url().endsWith(`/threads/${thread.id}/queue/actions`))
    await row.getByRole('button', { name: 'Remove' }).click()
    expect(await (await answered).json()).toEqual({ custom_id: 'queue:remove:r-1', result: 'done' })
    await row.waitFor({ state: 'detached' })
    expect(clicks).toEqual(['queue:remove:r-1'])
    await line.getByRole('button', { name: '1 waiting' }).waitFor()
  } finally {
    bot.off('interactionCreate', onClick)
  }
  await page.keyboard.press('Escape')

  // The bot says how the message left: removed. The message says so, and nothing waits now.
  await report([], [{ id: 'm-1', outcome: 'removed' }])
  await tag.filter({ hasText: 'Removed from the queue' }).waitFor()
  await line.getByRole('button', { name: /waiting/ }).waitFor({ state: 'detached' })
}, 90_000)

test.skipIf(!ready)('a voice note sent with Queue chosen reaches the bot queued, and is tagged so', async () => {
  const page = await open()
  const line = page.locator('.send-strip')
  await line.getByRole('radio', { name: 'Queue' }).click()
  const before = delivered.length
  await page.getByRole('button', { name: 'Record a voice message' }).click()
  await page.locator('.recording-label').waitFor()
  await page.waitForTimeout(2500)
  await page.keyboard.press('Enter')
  const note = await waitFor(() => delivered.slice(before).find((m) => m.content === ''))
  expect(note.delivery).toBe('queue')
  await page.locator(`#m-${note.id} .queue-tag`, { hasText: 'Queued' }).waitFor()
  expect(await line.getByRole('radio', { name: 'Interrupt' }).getAttribute('aria-checked')).toBe('true')
}, 60_000)
