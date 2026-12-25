// A server two machines share: both post through the hub as its one bot user, in a channel under
// no machine's category. Each thread's agent is shown by its machine's name and picture, the
// machine the hub knows from whose credential posted there, as Discord shows each machine's bot.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, startTestHub, visit, waitFor } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, page: Page
const clients: Client[] = []
let mine: ThreadChannel, theirs: ThreadChannel, project: ThreadChannel, peer: Client<true>

const connect = async (credential: string) => {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  clients.push(client)
  const up = new Promise<void>((resolve) => client.once('clientReady', () => resolve()))
  await client.login(credential)
  await up
  return client as Client<true>
}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const one = await t.hub.store.addBot('runner'), two = await t.hub.store.addBot('peer')
  await t.hub.reload()
  const token = `${one.clientId}:${one.secret}`
  await t.hub.mirror.machineBot('runner', { discord_user_id: '960000000000000011', name: 'Laptop' })
  await t.hub.mirror.machineBot('peer', { discord_user_id: '960000000000000012', name: 'Desk PC' })
  const icon = await fetch(`${t.hub.localUrl}/hub/machine-icons/avatar`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/octet-stream' }, body: PNG })
  expect(icon.status).toBe(200)
  const runner = await connect(token)
  peer = await connect(`${two.clientId}:${two.secret}`)
  const guild = runner.guilds.cache.get(t.config.guildId)!
  const plain = (await guild.channels.create({ name: 'Text Channels', type: ChannelType.GuildCategory })) as CategoryChannel
  const general = (await guild.channels.create({ name: 'general', type: ChannelType.GuildText, parent: plain.id })) as TextChannel
  mine = (await general.threads.create({ name: 'harbour network' })) as ThreadChannel
  await mine.send('The DHCP fixes worked.')
  theirs = (await ((await peer.channels.fetch(general.id)) as TextChannel).threads.create({ name: 'backup queue' })) as ThreadChannel
  await theirs.send('The backup queue is clear.')
  // The hub knows each thread's machine only from the credential that posted in it.
  await waitFor(() => t.hub.sessions.summaryOf(mine.id)?.machine === 'runner')
  await waitFor(() => t.hub.sessions.summaryOf(theirs.id)?.machine === 'peer')
  const own = (await guild.channels.create({ name: 'Kimaki runner', type: ChannelType.GuildCategory })) as CategoryChannel
  const shop = (await guild.channels.create({ name: 'shop', type: ChannelType.GuildText, parent: own.id })) as TextChannel
  project = (await shop.threads.create({ name: 'till roll' })) as ThreadChannel
  await project.send('The till is set up.')
  // Both say what they run, as our Kimaki does: a visitor's word then never takes a thread over.
  const feed = t.hub.sessions.activity
  for (const machine of ['runner', 'peer']) feed.report(machine, { epoch: feed.hello(machine), seq: 1, threads: [] })
  browser = await chromium.launch({ executablePath })
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
  page = await context.newPage()
  page.setDefaultTimeout(8000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(`http://localhost:${t.hub.port}`)
  await page.getByLabel('Pairing code').fill(await t.hub.store.createPairing('shared server'))
  await page.getByText('Pair this device', { exact: true }).click()
  await page.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
}, 90_000)

afterAll(async () => {
  await browser?.close()
  for (const client of clients) await client.destroy()
  await t?.cleanup()
})

test.skipIf(!ready)("each thread's agent carries its machine's name and picture in a server two machines share", async () => {
  const origin = `http://localhost:${t.hub.port}`
  await visit(page, `${origin}/#/c/${mine.id}`)
  const message = page.locator('.messages .message', { hasText: 'The DHCP fixes worked.' })
  await message.waitFor()
  await expect.poll(() => message.locator('.author').textContent()).toBe('Laptop')
  expect(await message.locator('.avatar').getAttribute('src')).toMatch(/(^|#)\/client\/machine-icons\/runner\/avatar\?v=/)
  await visit(page, `${origin}/#/c/${theirs.id}`)
  const other = page.locator('.messages .message', { hasText: 'The backup queue is clear.' })
  await other.waitFor()
  await expect.poll(() => other.locator('.author').textContent()).toBe('Desk PC')
})

for (const where of ['its project', 'a channel of nobody']) test.skipIf(!ready)(`a message from another computer's agent is one line under that computer's name, and the thread's own agent goes on after it: ${where}`, async () => {
  const home = where === 'its project' ? project : mine
  const visitor = (await peer.channels.fetch(home.id)) as ThreadChannel
  await visit(page, `http://localhost:${t.hub.port}/#/c/${home.id}`)
  const row = (text: string) => page.locator('.messages .message', { hasText: text })
  await row(home === mine ? 'The DHCP fixes worked.' : 'The till is set up.').waitFor()
  await visitor.send('How many rolls are left?')
  await visitor.send('I need two for tomorrow.')
  await home.send('Six are left.')
  for (const _ of ['as it comes', 'from the list']) {
    await row('Six are left.').waitFor()
    // Each is one quiet line with who wrote it; opened, all of it (web/src/relayed.ts).
    for (const words of ['How many rolls are left?', 'I need two for tomorrow.']) {
      await expect.poll(() => row(words).locator('.steps b').allTextContents()).toEqual(['Desk PC'])
      expect(await row(words).locator('.steps .what').textContent()).toBe(words)
      expect(await row(words).locator('.author, .avatar').count()).toBe(0)
    }
    // As steps are, the lines are no break: the thread's own agent goes on under the head it had.
    expect(await row('Six are left.').locator('.author').count()).toBe(0)
    expect((await page.locator('.messages .message .author').allTextContents()).at(-1)).toBe('Laptop')
    if (process.env['HUB_SCREENSHOTS']) await page.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/posted-by.png` })
    await page.reload()
  }
})
