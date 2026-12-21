// The same person's two apps at once, a computer and a phone, in headless Chromium. What is done in
// one is shown in the other within a moment, and right after it comes back when it was away: the
// choice of a message's button, what is read, and what is working.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit, waitFor } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, bot: Client, channel: TextChannel, news: TextChannel, url = ''
let desk: Page, phone: Page
const taken: string[] = []
let n = 0

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub, 'laptop')
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  bot.on('interactionCreate', (i) => {
    if (!i.isButton()) return
    taken.push(i.customId)
    void i.update({ content: `-# clicked "${'label' in i.component ? i.component.label : ''}"`, components: [] }).catch(() => {})
  })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  const id = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'publish' } })).id
  channel = (await bot.channels.fetch(id)) as TextChannel
  await channel.send('Every link is checked.')
  news = (await bot.channels.fetch((await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'news' } })).id)) as TextChannel
  url = `${owner.origin}/#/c/${id}`
  browser = await chromium.launch({ executablePath })
  desk = await open(1440, 900)
  phone = await open(390, 844)
}, 120_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

async function open(width: number, height: number): Promise<Page> {
  const context: BrowserContext = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width, height }, reducedMotion: 'reduce', locale: 'en-GB' })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(new URL(url).origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`app ${width}`))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, url)
  return p
}

async function phoneAway() {
  await phone.context().setOffline(true)
  // The browser keeps a socket that is open already: cut it on this side, as lost signal does.
  const { sockets } = t.hub.events as unknown as { sockets: Map<{ terminate(): void }, { name: string }> }
  for (const [socket, c] of sockets) if (c.name === 'app 390') socket.terminate()
}
const phoneBack = () => phone.context().setOffline(false)

async function ask() {
  const k = ++n
  const sent = await channel.send({ content: `Publish version ${k}?`, components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Publish', custom_id: `publish:${k}` }, { type: 2, style: 2, label: 'Hold', custom_id: `hold:${k}` }] }] } as never)
  return { id: sent.id, on: (p: Page) => p.locator(`#m-${sent.id}`), of: () => taken.filter((c) => c.endsWith(`:${k}`)) }
}
type Asked = Awaited<ReturnType<typeof ask>>
const choice = async (p: Page, asked: Asked) => (await asked.on(p).locator('.clicked-marker').innerText()).replace(/\s+/g, ' ').replace(/ \d{1,2}:\d{2}.*$/, '').trim()
const press = (p: Page, asked: Asked, name: string) => asked.on(p).getByRole('button', { name, exact: true }).click()

for (const from of ['desk', 'phone'] as const) {
  check(`pressed on the ${from}, the other app shows the choice at once and has no buttons left`, async () => {
    const [here, there] = from === 'desk' ? [desk, phone] : [phone, desk]
    const asked = await ask()
    await asked.on(there).getByRole('button', { name: 'Hold', exact: true }).waitFor()
    await press(here, asked, 'Hold')
    const pressed = performance.now()
    await asked.on(there).locator('.clicked-marker').waitFor({ timeout: 2000 })
    expect(performance.now() - pressed).toBeLessThan(2000)
    expect([await choice(here, asked), await choice(there, asked)]).toEqual(['Chose Hold', 'Chose Hold'])
    for (const p of [here, there]) expect(await asked.on(p).locator('.action-row').count()).toBe(0)
    expect(asked.of()).toHaveLength(1)
  }, 30_000)
}

check('an app that was away when the button was pressed shows the choice when it is back', async () => {
  const asked = await ask()
  await asked.on(phone).getByRole('button', { name: 'Publish', exact: true }).waitFor()
  await phoneAway()
  await press(desk, asked, 'Publish')
  await asked.on(desk).locator('.clicked-marker').waitFor()
  expect(await asked.on(phone).locator('.action-row').count()).toBe(1)
  await phoneBack()
  await asked.on(phone).locator('.clicked-marker').waitFor({ timeout: 20_000 })
  expect(await choice(phone, asked)).toBe('Chose Publish')
  expect(await asked.on(phone).locator('.action-row').count()).toBe(0)
}, 60_000)

check('pressed in both apps at the same time, both end with the same choice', async () => {
  const asked = await ask()
  for (const p of [desk, phone]) await asked.on(p).getByRole('button', { name: 'Hold', exact: true }).waitFor()
  await Promise.allSettled([press(desk, asked, 'Publish'), press(phone, asked, 'Hold')])
  for (const p of [desk, phone]) await asked.on(p).locator('.clicked-marker').waitFor()
  await desk.waitForTimeout(500)
  const [a, b] = [await choice(desk, asked), await choice(phone, asked)]
  expect(a).toMatch(/^Chose (Publish|Hold)$/)
  expect(b).toBe(a)
  for (const p of [desk, phone]) expect(await asked.on(p).locator('.action-row').count()).toBe(0)
}, 30_000)

// Whether the channel list marks a channel or thread, as drawn.
const marked = (p: Page, id: string) => p.evaluate((id) => document.querySelector(`.sidebar [data-nav="${id}"]`)?.classList.contains('unread') ?? null, id)
const go = (p: Page, id: string) => p.evaluate((id) => { location.hash = `#/c/${id}` }, id)

check('what is read in one app is read in the other, at once and after it was away; what came meanwhile is not', async () => {
  await news.send('First edition')
  for (const p of [desk, phone]) await expect.poll(() => marked(p, news.id)).toBe(true)
  await go(desk, news.id)
  await expect.poll(() => marked(phone, news.id), { timeout: 3000 }).toBe(false)
  await go(desk, channel.id)

  await phoneAway()
  await news.send('Second edition')
  await expect.poll(() => marked(desk, news.id)).toBe(true)
  await go(desk, news.id)
  await expect.poll(() => marked(desk, news.id)).toBe(false)
  await phoneBack()
  await expect.poll(async () => t.hub.events.connections().some((c) => c.name === 'app 390'), { timeout: 20_000 }).toBe(true)
  await phone.waitForTimeout(1500)
  expect(await marked(phone, news.id)).toBe(false)
  await go(desk, channel.id)

  await phoneAway()
  await news.send('Third edition')
  await phoneBack()
  await expect.poll(() => marked(phone, news.id), { timeout: 20_000 }).toBe(true)
}, 90_000)

check('an agent at work is marked in both apps, and no longer in one that was away when it stopped', async () => {
  const thread = await (await channel.send('A task that runs')).startThread({ name: 'running task' })
  await thread.send('Ready')
  await waitFor(() => Boolean(t.hub.sessions.summaryOf(thread.id)))
  const activity = (p: Page) => p.evaluate((id) => document.querySelector<HTMLElement>(`.sidebar [data-nav="${id}"][data-thread-row]`)?.dataset['threadActivity'] ?? null, thread.id)
  const feed = t.hub.sessions.activity
  const epoch = feed.hello('laptop')
  feed.report('laptop', { epoch, seq: 1, threads: [{ id: thread.id, running: true, workers: false, waiting: false }] })
  for (const p of [desk, phone]) await expect.poll(() => activity(p), { timeout: 3000 }).toBe('busy')
  await phoneAway()
  feed.report('laptop', { epoch, seq: 2, threads: [] })
  await expect.poll(() => activity(desk)).not.toBe('busy')
  await phoneBack()
  await expect.poll(() => activity(phone), { timeout: 20_000 }).not.toBe('busy')
}, 60_000)
