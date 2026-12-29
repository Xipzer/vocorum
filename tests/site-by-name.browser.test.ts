// A web app of the Workspace for a browser that has the hub by its name, with the one certificate every browser knows: it stands at
// the same name, another port. So it is the same site as the hub, and here is what it can do with that. In each engine: FOLD_ENGINE.
import { once } from 'node:events'
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import { createSecureContext } from 'node:tls'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { chromium, firefox, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { SESSION_COOKIE } from '../src/auth.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { engine, executablePath, firefoxRun, ready, webDir, webkitEnv, webkitRun } from './fold-kit.ts'
import { startTestHub, waitFor } from './helpers.ts'

const tls = engine !== 'webkit' || Boolean(process.env['GIO_EXTRA_MODULES']) || fs.existsSync('/usr/lib/x86_64-linux-gnu/gio/modules/libgiognutls.so')
const able = ready && tls
const NAME = 'hub.tail1.ts.net', first = 41000 + (process.pid % 15000)

let t: Awaited<ReturnType<typeof startTestHub>>, hub: Hub, browser: Browser, context: BrowserContext, page: Page, app: http.Server, way: http.Server, bot: Client<true>
let thread = '', siteAt = '', cookie: Parameters<BrowserContext['addCookies']>[0][number]

beforeAll(async () => {
  if (!able) return
  t = await startTestHub({ tailscaleLogin: null, extensions: [] })
  await t.hub.stop()
  const config = initHub(t.paths, { publicUrl: `https://${NAME}`, privateListener: { address: '127.0.0.1', port: 0, httpPort: null, names: [NAME], allowedCidrs: ['127.0.0.0/8'], sitePorts: [first, first + 39] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir, extensions: [] })
  await hub.start()
  const listener = hub.privateListener!, { key, cert } = listener.files
  listener['trusted'] = { server: null as never, origin: `https://${NAME}`, name: NAME, context: createSecureContext({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }) }
  app = http.createServer({ maxHeaderSize: 64 * 1024 }, (_req, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>dev</title><h1>dev app</h1>'))
  await new Promise<void>((done) => app.listen(0, '127.0.0.1', done))
  const port = (app.address() as net.AddressInfo).port
  hub.workspace.sites.admit = async () => true
  hub.workspace.sites.relay = {
    request: (_machine, to, request, body) => new Promise((done) => {
      const out = http.request({ host: '127.0.0.1', port: to, method: request.method, path: request.path, headers: request.headers }, (res) => done({ status: res.statusCode!, headers: res.headers as Record<string, string>, body: res }))
      out.on('error', () => done('refused'))
      body.pipe(out)
    }),
    upgrade: async () => 'refused',
  }
  const added = await hub.store.addBot('runner'), token = `${added.clientId}:${added.secret}`
  await hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api` } }) as Client<true>
  const up = once(bot, 'clientReady')
  await bot.login(token)
  await up
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = await guild.channels.create({ name: 'Kimaki runner', type: ChannelType.GuildCategory })
  const parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  const made = await parent.threads.create({ name: 'dev server' })
  await made.send('Working on it')
  thread = made.id
  await waitFor(() => hub.sessions.summaryOf(thread)?.machine === 'runner')
  const put = await fetch(`${hub.localUrl}/hub/workspace/${thread}/items/app`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'x-ws-kind': 'site', 'content-type': 'application/json' }, body: JSON.stringify({ port, title: 'Dev app' }) })
  const { url } = (await put.json()) as { url: string }
  siteAt = url.replace('127.0.0.1', NAME)
  await made.send(`It runs: ${url}runs?day=1#top`)

  // The way of the browser to the name: its usual port is the hub's, any other is its own.
  // WebKit for Linux tells it the cookies too.
  way = http.createServer({ maxHeaderSize: 1024 * 1024 }).on('connect', (req, socket, head) => {
    const to = Number(req.url!.split(':')[1]), out = net.connect(to === 443 ? listener.port : to, '127.0.0.1', () => { socket.write('HTTP/1.1 200 OK\r\n\r\n'); out.write(head); out.pipe(socket).pipe(out) })
    out.on('error', () => socket.destroy())
    socket.on('error', () => out.destroy())
  })
  await new Promise<void>((done) => way.listen(0, '127.0.0.1', done))
  const proxy = { server: `http://127.0.0.1:${(way.address() as net.AddressInfo).port}` }
  // Chromium finds its way by these; for the others they say that the name is this computer (offline-setup.ts).
  const args = [`--host-resolver-rules=MAP ${NAME}:443 127.0.0.1:${listener.port}, MAP ${NAME} 127.0.0.1`]
  browser = engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun, env: webkitEnv, proxy }) as unknown as Browser : engine === 'firefox' ? await firefox.launch({ executablePath: firefoxRun, proxy, args }) : await chromium.launch({ executablePath, args })
  context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } })
  const device = await hub.store.createDevice('desk', config.ownerUserId)
  const { token: session } = await hub.store.createSession(device.id, 600_000)
  cookie = { name: SESSION_COOKIE, value: session, url: `https://${NAME}/`, secure: true, httpOnly: true, sameSite: 'Strict' }
  await context.addCookies([cookie])
  page = await context.newPage()
}, 90_000)
afterAll(async () => {
  await browser?.close()
  way?.close()
  app?.close()
  await bot?.destroy()
  await hub?.stop()
  if (t) fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const kept = async () => (await context.cookies(`https://${NAME}/`)).find((c) => c.name === SESSION_COOKIE)

test.skipIf(!able)('it is shown by the name, and cannot show the hub', async () => {
  expect(new URL(siteAt).hostname).toBe(NAME)
  await page.goto(`https://${NAME}/#/c/${thread}?w=app`)
  const frame = page.frameLocator('.wss-frame')
  await frame.getByRole('heading', { name: 'dev app' }).waitFor()
  expect(await page.locator('.wss-frame').getAttribute('src')).toBe(siteAt)
  expect(await page.getByRole('link', { name: 'Open in the browser' }).getAttribute('href')).toBe(siteAt)
  // And the link the agent wrote, which has the address.
  expect(await page.locator('.message a', { hasText: 'runs?day=1' }).getAttribute('href')).toBe(`${siteAt}runs?day=1#top`)
  const inside = page.frames().find((f) => f.url().startsWith(new URL(siteAt).origin))!
  // The browser takes the hub's answer and shows a page of its own there: not every engine tells of either.
  const asked = page.waitForRequest(`https://${NAME}/?framed`)
  await inside.evaluate((at) => { const el = document.createElement('iframe'); el.src = at; document.body.append(el) }, `https://${NAME}/?framed`)
  await asked
  await page.waitForTimeout(1500)
  // Firefox answers nothing for a page of its own.
  for (const f of page.frames().filter((f) => f.parentFrame() === inside)) expect(await Promise.race([f.locator('#root').count().catch(() => 0), page.waitForTimeout(2000).then(() => 0)])).toBe(0)
}, 60_000)

test.skipIf(!able)('what web apps keep there, more than one whole sign-in of them, does not shut the hub', async () => {
  const site = await context.newPage()
  await site.goto(siteAt)
  await site.evaluate(() => {
    for (let i = 0; i < 5; i++) document.cookie = `part${i}=${'x'.repeat(4000)}; Secure; Path=/`
    for (let i = 0; i < 140; i++) document.cookie = `small${i}=1; Secure; Path=/`
  })
  expect(await site.evaluate(() => document.cookie.length)).toBeGreaterThan(17_000)
  expect((await site.reload())!.status()).toBe(200)
  const heard = hub.auth.session.bind(hub.auth), sockets: number[] = []
  hub.auth.session = (req) => { if (req.headers.upgrade) sockets.push(req.headers.cookie!.length); return heard(req) }
  try {
    const p = await context.newPage()
    await p.goto(`https://${NAME}/?full`)
    await p.locator('.channel-name').first().waitFor({ state: 'attached' })
    await expect.poll(() => sockets.length).toBeGreaterThan(0)
    expect(sockets[0]).toBeGreaterThan(17_000)
    await p.close()
  } finally {
    hub.auth.session = heard
    await site.evaluate(() => document.cookie.split('; ').forEach((c) => { document.cookie = `${c.split('=')[0]}=; Secure; Path=/; Max-Age=0` }))
    await site.close()
  }
}, 60_000)

test.skipIf(!able)('a sign-in that a web app put over his is thrown out before the hub is asked anything', async () => {
  const site = await context.newPage()
  await site.goto(siteAt)
  // While his stands no script reaches it.
  await site.evaluate((name) => { document.cookie = `${name}=planted; Secure; Path=/` }, SESSION_COOKIE)
  expect((await kept())?.value).toBe(cookie.value)
  // A browser with no room for more lets the oldest go.
  await context.clearCookies({ name: SESSION_COOKIE })
  await site.evaluate((name) => { document.cookie = `${name}=planted; Secure; Path=/` }, SESSION_COOKIE)
  expect((await kept())?.value).toBe('planted')
  // One without a name, which reads the same: for this host, and for all of the tailnet. Not every engine takes it.
  await site.evaluate(([name, host]) => { for (const of of ['', `; Domain=${host}`, `; Domain=${host!.split('.').slice(1).join('.')}`]) document.cookie = `=${name}=planted${of}; Secure; Path=/` }, [SESSION_COOKIE, NAME] as const)
  const sent: string[] = [], session = hub.auth.session.bind(hub.auth)
  hub.auth.session = (req) => { sent.push(req.headers.cookie ?? ''); return session(req) }
  try {
    const p = await context.newPage()
    await p.goto(`https://${NAME}/`)
    await p.getByRole('button', { name: /sign in|passkey/i }).or(p.getByText(/sign in/i)).first().waitFor()
    expect(await kept()).toBeUndefined()
    expect(await p.evaluate(() => document.cookie)).not.toContain('planted')
    expect(sent.filter((c) => c.includes('planted'))).toEqual([])
    // His own is never touched.
    await context.addCookies([cookie])
    await p.goto(`https://${NAME}/?again`)
    await p.locator('.channel-name').first().waitFor({ state: 'attached' })
    expect((await kept())?.value).toBe(cookie.value)
  } finally { hub.auth.session = session }
}, 60_000)
