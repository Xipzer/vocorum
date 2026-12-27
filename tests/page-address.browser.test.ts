// Agents' pages at an address of their own (src/page-address.ts, web/src/page-address.ts): one more port on the private
// address, which gives pages and the kit and nothing else, and which a browser uses once it has reached it.
import crypto from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { startTestHub, waitFor } from './helpers.ts'

const NAME = 'hub.home.arpa', machine = 'fixture-runner'
const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((file) => fs.existsSync(file)) : undefined)
const seen = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
// Below the ports Linux hands out by itself.
const last = 20000 + Math.floor(Math.random() * 12000)

let t: Awaited<ReturnType<typeof startTestHub>>, hub: Hub, bot: Client<true>, token: string, thread: ThreadChannel
let browser: Browser | undefined, context: BrowserContext, page: Page
const pages = `https://127.0.0.1:${last}`

const put = (id: string, headers: Record<string, string>, body: string) =>
  fetch(`${hub.localUrl}/hub/workspace/${thread.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${token}`, ...headers }, body })
// A page's signed link, without the address it is given at.
const linkOf = async (id: string, body: string) => {
  const { page_url } = (await (await put(id, { 'content-type': 'text/html', 'x-ws-kind': 'html' }, body)).json()) as { page_url: string }
  const { pathname, search } = new URL(page_url, hub.localUrl)
  return pathname + search
}
const get = (url: string, headers: Record<string, string> = {}) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
  https.get(url, { ca: fs.readFileSync(path.join(t.paths.ca, 'ca.crt')), headers, agent: false }, (res) => {
    let body = ''
    res.on('data', (chunk) => (body += chunk)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
  }).on('error', reject)
})

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: null, names: [NAME], allowedCidrs: ['127.0.0.0/8'], sitePorts: [last - 1, last] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir, extensions: [] })
  await hub.start()
  const one = await hub.store.addBot(machine)
  token = `${one.clientId}:${one.secret}`
  await hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  const parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  thread = (await parent.threads.create({ name: 'pages' })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => hub.sessions.summaryOf(thread.id)?.machine === machine)
  expect((await put('dash', { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'Dash' }, '<!doctype html><title>Dash</title><h1>Numbers</h1>')).status).toBe(200)
  if (!executablePath) return
  const cert = new crypto.X509Certificate(fs.readFileSync(hub.privateListener!.files.cert))
  const spki = crypto.createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
  browser = await chromium.launch({ executablePath, args: [`--host-resolver-rules=MAP ${NAME} 127.0.0.1`, `--ignore-certificate-errors-spki-list=${spki}`] })
}, 90_000)

afterAll(async () => {
  await browser?.close()
  await bot?.destroy()
  await hub?.stop()
  if (t) fs.rmSync(t.paths.root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

test('the port gives a signed page and the kit, and nothing of the hub', async () => {
  const page_url = await linkOf('plain', '<h1>Plain</h1>')
  const page = await get(pages + page_url)
  expect([page.status, page.body]).toEqual([200, '<h1>Plain</h1>'])
  expect(page.headers['content-security-policy']).toMatch(/^sandbox allow-scripts allow-forms allow-modals; default-src 'none'/)
  expect((await get(pages + page_url.replace(/hm=.{4}/, 'hm=0000'))).status).toBe(404)
  for (const other of ['/', '/client/state', '/client/auth/login/options', '/attachments/1/x', '/hub/workspace/sites', '/api/v10/gateway', '/w', '/kit']) expect([other, (await get(pages + other)).status]).toEqual([other, 404])
  // Only the hub's own page may frame what says that the address answers.
  const reach = await get(`${pages}/reach`)
  expect(reach.headers['content-security-policy']).toMatch(new RegExp(`^sandbox allow-scripts; .*frame-ancestors .*https://${NAME}`))
})

test('a device the network does not know as allowed gets nothing there', async () => {
  const page_url = await linkOf('kept', '<h1>Kept</h1>')
  const peer = vi.spyOn(hub.privateListener!, 'checkPeer').mockResolvedValue(false)
  try {
    for (const at of [page_url, '/reach', '/kit/latest/kit.js']) expect((await get(pages + at)).status).toBe(403)
  } finally { peer.mockRestore() }
})

test('a site is never given the port of the pages', async () => {
  const site = (id: string) => put(id, { 'content-type': 'application/json', 'x-ws-kind': 'site' }, JSON.stringify({ port: 5173 }))
  expect(((await (await site('one')).json()) as { url: string }).url).toBe(`https://127.0.0.1:${last - 1}/`)
  expect((await site('two')).status).toBe(507)
  expect((await get(`${pages}/reach`)).status).toBe(200)
})

const framed = (p: Page) => p.frames().find((frame) => frame.url().includes('/w/'))
const from = async (p: Page) => {
  await expect.poll(async () => await framed(p)?.title().catch(() => '')).toBe('Dash')
  return new URL(framed(p)!.url()).origin
}
const kept = (p: Page) => p.evaluate(() => localStorage.getItem('pages:reached'))
const open = async (p: Page) => {
  await p.goto('about:blank')
  await p.goto(`https://${NAME}:${hub.privateListener!.port}/#/c/${thread.id}?w=dash`).catch((error: Error) => {
    if (!error.message.includes('ERR_CERT_VERIFIER_CHANGED')) throw error
    return p.goto(`https://${NAME}:${hub.privateListener!.port}/#/c/${thread.id}?w=dash`)
  })
}

const reopen = async (p: Page) => {
  await p.evaluate(() => { location.hash = location.hash.replace(/\?.*/, '') })
  await expect.poll(() => framed(p)).toBeUndefined()
  await p.evaluate(() => { location.hash += '?w=dash' })
}

seen('a browser shows the first page at once and has the next ones from their own address; where that is closed, from the hub as before', async () => {
  const own = `https://${NAME}:${hub.privateListener!.port}`
  context = await browser!.newContext()
  // Where the tests run without a network but their own, the browser says it is offline, and the app asks nothing then.
  await context.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => true }))
  page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await open(page)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing('chromium'))
  await page.getByText('Pair this device').click()
  await page.locator('.composer textarea, textarea').first().waitFor()
  // The address takes its time: the page does not wait for it.
  let answer = () => {}
  const held = new Promise<void>((resolve) => { answer = resolve })
  await page.route(`${pages}/reach`, async (route) => { await held; await route.continue() })
  await open(page)
  expect(await from(page)).toBe(own)
  answer()
  await expect.poll(() => kept(page)).toBe(pages)
  // What stands stays as it is; the next one comes from there.
  expect(await from(page)).toBe(own)
  await reopen(page)
  expect(await from(page)).toBe(pages)
  // Closed on the way: the page that is open stands, and after a new start pages come from the hub again.
  const standing = framed(page)!
  await standing.evaluate(() => { document.title = 'Dash'; (window as unknown as { mine: string }).mine = 'typed' })
  await hub.privateListener!.closeSite(last)
  await page.waitForTimeout(500)
  expect(await framed(page)!.evaluate(() => (window as unknown as { mine: string }).mine)).toBe('typed')
  await open(page)
  expect(await from(page)).toBe(own)
  // Past the time it is given to answer: nothing is loaded again.
  await framed(page)!.evaluate(() => { (window as unknown as { mine: string }).mine = 'typed' })
  await page.waitForTimeout(11_000)
  expect(await framed(page)!.evaluate(() => (window as unknown as { mine: string }).mine)).toBe('typed')
  expect(await from(page)).toBe(own)
}, 90_000)
