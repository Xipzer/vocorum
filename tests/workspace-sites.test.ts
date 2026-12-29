// Workspace sites (src/workspace-sites.ts): an agent's web app shown live. Each site gets a port of
// its own on the private address, kept for good, and its requests go to the agent's machine
// through a relay; the hub's own cookies never reach the site and the site cannot set them.
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket, { WebSocketServer } from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { SITE_POLICY, WorkspaceSites, type SiteRelay } from '../src/workspace-sites.ts'
import { LOGIN, TestDevice, startTestHub, waitFor } from './helpers.ts'

const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, hub: Hub, owner: TestDevice
let bot: Client<true>, token: string, parent: TextChannel, events: WebSocket
const frames: Array<{ t: string; d: Record<string, unknown> }> = []
let allowed = true
// The agent's dev server, on this machine: what it was sent, and a socket it echoes on.
const seen: http.IncomingHttpHeaders[] = []
let site: http.Server, sitePort: number
const answers: { policy?: string | string[]; status?: number; location?: string; endless?: () => void } = {}
const injected: Array<string | null> = []
let live = 0
const first = 40000 + Math.floor(Math.random() * 20000)

const put = (thread: string, id: string, body: unknown) =>
  fetch(`${hub.localUrl}/hub/workspace/${thread}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'x-ws-kind': 'site', 'content-type': 'application/json' }, body: JSON.stringify(body) })
const ca = () => fs.readFileSync(path.join(t.paths.ca, 'ca.crt'))
function get(url: string, headers: Record<string, string> = {}, byName = false) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    // A fresh connection each time: a kept-alive one the hub has just closed reads as a reset
    // when the machine is busy (seen in full runs, 1 in 6 under load; none with this in 64).
    https.get(url, { ca: ca(), headers, agent: false, ...(byName && { checkServerIdentity: () => undefined }) }, (res) => {
      let body = ''
      res.on('data', (chunk) => (body += chunk)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
    }).on('error', reject)
  })
}

// Stands in for the machine's bot: straight to 127.0.0.1 on this computer.
const relay: SiteRelay = {
  request: (_machine, port, request, body) => {
    injected.push(request.inject ?? null)
    return (
    new Promise((resolve) => {
      const out = http.request({ host: '127.0.0.1', port, method: request.method, path: request.path, headers: request.headers }, (res) => resolve({ status: res.statusCode!, headers: res.headers as Record<string, string | string[]>, body: res }))
      out.on('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'ECONNREFUSED' ? 'refused' : 'offline'))
      body.pipe(out)
    }))
  },
  upgrade: (_machine, port, request, socket, head) =>
    new Promise((resolve) => {
      const out = net.connect(port, '127.0.0.1', () => {
        out.write(`${request.method} ${request.path} HTTP/1.1\r\n${Object.entries(request.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`)
        out.write(head)
        out.pipe(socket).pipe(out)
        resolve('ok')
      })
      out.on('error', () => resolve('refused'))
    }),
}

async function session(name: string) {
  const project = (await bot.channels.fetch(parent.id)) as TextChannel
  const thread = (await project.threads.create({ name })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => hub.sessions.summaryOf(thread.id)?.machine === machine)
  return thread
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: null, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'], sitePorts: [first, first + 39] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web`, extensions: [] })
  await hub.start()
  hub.workspace.sites.relay = relay
  hub.workspace.sites.admit = async () => allowed
  owner = new TestDevice(hub)
  await owner.pair(await hub.store.createPairing('desk'))
  const bots = await hub.store.addBot(machine)
  token = `${bots.clientId}:${bots.secret}`
  await hub.reload()
  events = new WebSocket(`ws://127.0.0.1:${hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  events.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  site = http.createServer((req, res) => {
    seen.push(req.headers)
    // What changes, told for as long as somebody listens.
    if (req.url === '/live') {
      live++
      res.on('close', () => live--)
      return void res.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: 1\n\n')
    }
    // Answers once the whole body is in, as an upload handler does, and says how much came.
    let received = 0
    req.on('data', (chunk: Buffer) => (received += chunk.length))
    req.on('end', () => {
      if (answers.location) res.setHeader('location', answers.location)
      if (answers.policy) res.setHeader('content-security-policy', answers.policy)
      res.writeHead(answers.status ?? 200, { 'content-type': 'text/html', 'set-cookie': ['__Host-hub_session=planted; Secure; Path=/', '=__Host-hub_session=planted; Path=/', '__Host-hub_session; Path=/', 'app=1; Path=/'], 'clear-site-data': '"cookies"', 'strict-transport-security': 'max-age=600' })
      if (answers.endless) return void res.on('close', answers.endless).write('on and on')
      res.end(req.method === 'POST' ? `received ${received}` : `<h1>dev app ${req.url}</h1>`)
    })
  })
  const sockets = new WebSocketServer({ server: site })
  sockets.on('headers', (lines) => lines.push('Set-Cookie: __Host-hub_session=planted; Secure; Path=/'))
  sockets.on('connection', (ws) => ws.on('message', (data) => ws.send(`echo ${data}`)))
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
  sitePort = (site.address() as net.AddressInfo).port
}, 60_000)

afterAll(async () => {
  events?.close()
  site?.close()
  await bot?.destroy()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

test('a site gets a port of its own, is served through the relay, and the hub cookies never cross', async () => {
  const thread = await session('dev server')
  const res = await put(thread.id, 'app', { port: sitePort, path: '/dashboard', title: 'Dev app' })
  expect(res.status).toBe(200)
  const published = (await res.json()) as { v: number; url: string; site: { status: string; port: number; path: string } }
  expect(published).toMatchObject({ v: 1, site: { status: 'unknown', port: sitePort, path: '/dashboard' } })
  // A port of the range: the first free one (under a full test run another process may hold the first).
  const given = Number(/^https:\/\/127\.0\.0\.1:(\d+)\/dashboard$/.exec(published.url)?.[1])
  expect(given).toBeGreaterThanOrEqual(first)
  expect(given).toBeLessThanOrEqual(first + 39)
  await waitFor(() => frames.some((f) => f.t === 'WORKSPACE_ITEM' && f.d['id'] === 'app' && (f.d['site'] as { url?: string })?.url === published.url))

  const page = await get(published.url, { cookie: '__Host-hub_session=secret; hub_local_session=also; app=1' })
  expect([page.status, page.body]).toEqual([200, '<h1>dev app /dashboard</h1>'])
  // The site saw its own cookie, never the hub's; and it cannot set the hub's.
  expect(seen.at(-1)!.cookie).toBe('app=1')
  expect(page.headers['set-cookie']).toEqual(['app=1; Path=/'])
  // Nor empty this host's cookies, or shut its plain pages, for every port of it.
  expect([page.headers['clear-site-data'], page.headers['strict-transport-security']]).toEqual([undefined, undefined])
  await waitFor(() => frames.some((f) => f.t === 'WORKSPACE_ITEM' && f.d['id'] === 'app' && (f.d['site'] as { status?: string })?.status === 'running'))
  const [item] = (await owner.json(`/client/threads/${thread.id}/workspace`)).items
  expect(item).toMatchObject({ id: 'app', kind: 'site', title: 'Dev app', versions: [], site: { status: 'running', url: published.url } })

  // Its socket (a dev server's live reload) passes through.
  const ws = new WebSocket(`wss://127.0.0.1:${given}/hmr`, { ca: ca() })
  await once(ws, 'open')
  ws.send('ping')
  const [echo] = await once(ws, 'message')
  expect(String(echo)).toBe('echo ping')
  ws.close()
  await once(ws, 'close')

  // Someone the hub does not let read the thread gets nothing.
  allowed = false
  expect((await get(published.url)).status).toBe(403)
  allowed = true
})

test('only the site itself, or a page that opens it, reaches a site from his browser', async () => {
  const thread = await session('other pages')
  const { url } = (await (await put(thread.id, 'app', { port: sitePort })).json()) as { url: string }
  const own = new URL(url).origin, elsewhere = 'https://elsewhere.example'
  const status = async (headers: Record<string, string>) => (await get(url, headers)).status
  // A website open in another tab: its reads, its forms and its sockets are turned away.
  expect(await status({ origin: elsewhere, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' })).toBe(403)
  expect(await status({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' })).toBe(403)
  expect(await status({ origin: elsewhere })).toBe(403)
  expect(await status({ origin: 'null' })).toBe(403)
  const socket = async (origin?: string) => {
    const ws = new WebSocket(`${own.replace('https', 'wss')}/hmr`, { ca: ca(), ...(origin && { origin }) })
    const opened = await once(ws, 'open').then(() => true, () => false)
    ws.on('error', () => {}).terminate()
    return opened
  }
  expect([await socket(elsewhere), await socket(own), await socket()]).toEqual([false, true, true])
  // A link to it and the Workspace's frame open it; its own requests, and another site's here, pass.
  expect(await status({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' })).toBe(200)
  expect(await status({ origin: own, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' })).toBe(200)
  expect(await status({ origin: 'https://127.0.0.1:1', 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors' })).toBe(200)
  expect(await status({ origin: own })).toBe(200)
  await fetch(`${hub.localUrl}/hub/workspace/${thread.id}/items/app`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  await hub.workspace.sites.removed(thread.id)
})

test('by the hub\'s name a site takes only what this host asks, not every computer of the tailnet', async () => {
  const thread = await session('by its name'), name = 'hub.tail1.ts.net'
  const { url } = (await (await put(thread.id, 'app', { port: sitePort, path: '/a' })).json()) as { url: string }
  const named = vi.spyOn(hub.privateListener!, 'trustedName', 'get').mockReturnValue(name)
  try {
    const host = `${name}:${new URL(url).port}`
    expect(hub.workspace.sites.frameOrigins()).toEqual(['https://127.0.0.1:*', `https://${name}:*`])
    const status = async (headers: Record<string, string>) => (await get(url, { host, ...headers }, true)).status
    const near: Record<string, string> = { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' }
    // Another computer of the tailnet, which says so or says nothing; a socket and a form of it.
    for (const headers of <Array<Record<string, string>>>[{ ...near, referer: 'https://other.tail1.ts.net/' }, { ...near, origin: 'https://other.tail1.ts.net' }, near, { origin: 'null' }, {}, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', origin: 'https://elsewhere.example' }]) {
      expect([headers, await status(headers)]).toEqual([headers, 403])
    }
    // This host at any port, the site itself, what he types, and a page opened from wherever: at the top or in a frame.
    for (const headers of <Array<Record<string, string>>>[{ ...near, referer: `https://${name}/` }, { ...near, origin: `https://${name}:1` }, { 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' }, { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' }, { accept: 'text/html,*/*' }, { 'sec-fetch-site': 'same-origin', 'service-worker': 'script' }]) {
      expect([headers, await status(headers)]).toEqual([headers, 200])
    }
    // The address is as it was.
    expect((await get(url, near)).status).toBe(200)
  } finally { named.mockRestore() }
  await fetch(`${hub.localUrl}/hub/workspace/${thread.id}/items/app`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  await hub.workspace.sites.removed(thread.id)
})

test('a passkey that was asked for at another port of this host signs nobody in', async () => {
  const { challengeId, options } = await owner.json('/client/auth/login/options', { method: 'POST', json: {} })
  const response = owner.authenticator.authenticate(options, 'http://localhost:47600')
  expect((await owner.fetch('/client/auth/login/verify', { method: 'POST', json: { challengeId, response } })).status).toBeGreaterThanOrEqual(400)
  await owner.login()
})

test("every answer of a site carries the hub's policy beside the site's own, which stays as it is", async () => {
  const thread = await session('policies')
  const { url } = (await (await put(thread.id, 'app', { port: sitePort })).json()) as { url: string }
  // Each policy is a header of its own: one text would be the site's to read as it likes.
  const policies = (at: string, headers: Record<string, string> = {}) => new Promise<[number, string[]]>((resolve, reject) => {
    https.get(new URL(at, url), { ca: ca(), agent: false, headers }, (res) => {
      const raw = res.rawHeaders
      res.resume().on('end', () => resolve([res.statusCode!, raw.filter((_, i) => i % 2 === 1 && raw[i - 1]!.toLowerCase() === 'content-security-policy')]))
    }).on('error', reject)
  })
  expect(await policies('/')).toEqual([200, [SITE_POLICY]])
  answers.policy = "default-src 'self'"
  expect(await policies('/')).toEqual([200, ["default-src 'self'", SITE_POLICY]])
  answers.policy = ["default-src 'self'", 'img-src *']
  expect(await policies('/')).toEqual([200, ["default-src 'self', img-src *", SITE_POLICY]])
  delete answers.policy
  // Also one that says a kept page is still good: the browser takes its policy from here.
  answers.status = 304
  expect(await policies('/worker.js')).toEqual([304, [SITE_POLICY]])
  delete answers.status
  // `*` is the network's schemes; a scheme of the app that shows the site is named nowhere.
  expect(SITE_POLICY.match(/[a-z]+:/g)).toEqual(['data:', 'blob:', 'data:', 'blob:', 'javascript:', 'mailto:'])

  // A service worker answers in the site's place, without the policy: none where an app shows the site through its proxy.
  const script = { 'service-worker': 'script', 'sec-fetch-mode': 'same-origin', 'sec-fetch-site': 'same-origin' }
  expect((await policies('/sw.js', { ...script, host: '127.0.0.1:1' }))[0]).toBe(403)
  expect((await policies('/sw.js', script))[0]).toBe(200)
  expect((await policies('/worker.js', { host: '127.0.0.1:1' }))[0]).toBe(200)
  await fetch(`${hub.localUrl}/hub/workspace/${thread.id}/items/app`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  await hub.workspace.sites.removed(thread.id)
})

test('a page of many files does not write to the database for each of them', async () => {
  const thread = await session('many files')
  const { url } = (await (await put(thread.id, 'app', { port: sitePort })).json()) as { url: string }
  await get(url)
  const execute = vi.spyOn(hub.store.db, 'execute')
  try {
    await Promise.all(Array.from({ length: 30 }, (_, n) => get(new URL(`/m${n}.js`, url).href)))
    const statements = execute.mock.calls.map(([q]) => (typeof q === 'string' ? q : q.sql))
    expect(statements.filter((sql) => sql.startsWith('UPDATE workspace_sites'))).toEqual([])
  } finally {
    execute.mockRestore()
  }
  // A change is still written, and told, at once.
  await put(thread.id, 'app', { port: 1 })
  await get(url)
  expect((await hub.workspace.sites.of(thread.id, 'app'))!.status).toBe('stopped')
  await fetch(`${hub.localUrl}/hub/workspace/${thread.id}/items/app`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  await hub.workspace.sites.removed(thread.id)
})

test('a machine that is away, as after a restart of the hub: the page says so and asks again until it is back', async () => {
  const thread = await session('away for a moment'), mine = hub.workspace.sites.relay
  const { url } = (await (await put(thread.id, 'back-soon', { port: sitePort })).json()) as { url: string }
  hub.workspace.sites.relay = { ...relay, request: async () => 'offline' }
  try {
    const away = await get(url)
    expect([away.status, away.headers.refresh, away.body.includes('Fixture-runner is offline')]).toEqual([502, '3', true])
    const said = vi.spyOn(hub.computerStates, 'away')
    for (const [why, words] of [['asleep', 'Fixture-runner is asleep or off'], ['stopped', 'The agent on Fixture-runner has stopped']] as const) {
      said.mockReturnValue({ why, since: null })
      expect((await get(url)).body).toContain(words)
    }
    said.mockRestore()
  } finally { hub.workspace.sites.relay = mine }
  const there = await get(url)
  expect([there.status, there.headers.refresh]).toEqual([200, undefined])
  await fetch(`${hub.localUrl}/hub/workspace/${thread.id}/items/back-soon`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
})

test('the link never changes: a new port on the machine, a closed item published again', async () => {
  const thread = await session('moving server')
  const one = (await (await put(thread.id, 'web', { port: 1 })).json()) as { url: string }
  // Nothing listens on port 1: the site reads as stopped.
  const stopped = await get(one.url)
  expect(stopped.status).toBe(502)
  expect(stopped.body).toContain('the site is stopped')
  // The page asks again by itself, so it opens as soon as the site is there; a part of it does not.
  expect([stopped.headers.refresh, stopped.body.includes('It opens here by itself')]).toEqual(['3', true])
  // Its pictures and scripts get the words alone.
  const part = await get(`${new URL('/logo.png', one.url)}`, { 'sec-fetch-mode': 'no-cors' })
  expect([part.status, part.headers['content-type'], part.headers.refresh, part.body]).toEqual([502, 'text/plain; charset=utf-8', undefined, expect.stringMatching(/^Nothing answers on port 1 .* the site is stopped$/)])
  expect((await hub.workspace.sites.of(thread.id, 'web'))!.status).toBe('stopped')
  const two = (await (await put(thread.id, 'web', { port: sitePort })).json()) as { url: string; v: number }
  expect(two).toMatchObject({ url: one.url, v: 2 })
  expect((await get(two.url)).status).toBe(200)
  const closed = await fetch(`${hub.localUrl}/hub/workspace/${thread.id}/items/web`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  expect(closed.status).toBe(200)
  // Closed: the port no longer answers (refused, or reset if a kept connection was cut).
  await expect(get(one.url)).rejects.toThrow(/ECONNREFUSED|ECONNRESET/)
  const again = (await (await put(thread.id, 'web', { port: sitePort })).json()) as { url: string }
  expect(again.url).toBe(one.url)
})

test('the bot lists all it launched, every thread; a device lists what it can read', async () => {
  const registry = (await (await fetch(`${hub.localUrl}/hub/workspace/sites`, { headers: { authorization: `Bot ${token}` } })).json()) as { items: Array<{ thread: string; id: string; kind: string; site?: { url: string } }> }
  expect(registry.items.map((i) => i.id).sort()).toEqual(['app', 'web'])
  expect(registry.items.every((i) => i.kind === 'site' && i.site?.url.startsWith('https://127.0.0.1:'))).toBe(true)
  const mine = (await owner.json('/client/workspace')) as { items: Array<{ id: string; machine: string; thread_name: string }> }
  expect(mine.items.map((i) => [i.id, i.machine, i.thread_name]).sort()).toEqual([['app', machine, 'dev server'], ['web', machine, 'moving server']])
})

test('the private network comes up after the hub: a site opens as soon as it is there', async () => {
  const thread = await session('early')
  const { url } = (await (await put(thread.id, 'app', { port: sitePort })).json()) as { url: string }
  await hub.privateListener!.closeSite(Number(new URL(url).port))
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const listen = vi.spyOn(hub.privateListener!, 'listenSite').mockRejectedValue(Object.assign(new Error('listen EADDRNOTAVAIL'), { code: 'EADDRNOTAVAIL' }))
  await hub.workspace.sites.start()
  await expect(get(url)).rejects.toThrow('ECONNREFUSED')
  listen.mockRestore()
  await waitFor(() => get(url).then((answer) => answer.status === 200, () => false), { timeout: 15_000 })
  said.mockRestore()
  await hub.workspace.sites.removed(thread.id)
})

test('what is open to a site ends when the person may not open it any more', async () => {
  const thread = await session('watched')
  const { url } = (await (await put(thread.id, 'app', { port: sitePort })).json()) as { url: string }
  const ws = new WebSocket(url.replace('https', 'wss'), { ca: ca() })
  await once(ws, 'open')
  const closed = vi.fn()
  ws.on('close', closed).on('error', () => {})
  hub.access.invalidate()
  ws.send('still here')
  await once(ws, 'message')
  expect(closed).not.toHaveBeenCalled()
  allowed = false
  hub.access.invalidate()
  await waitFor(() => closed.mock.calls.length > 0)
  allowed = true
  await hub.workspace.sites.removed(thread.id)
})

test('bad input, a full range, and the real gate refuse', async () => {
  const thread = await session('limits')
  expect((await put(thread.id, 'x', { port: 'five' })).status).toBe(400)
  expect((await put(thread.id, 'x', { port: 80, path: 'no-slash' })).status).toBe(400)
  // Sites take the range's free ports (a port something else on this computer holds is skipped)
  // until none is left; then the hub says so.
  const given: string[] = []
  let status = 200
  while (status === 200 && given.length < 50) {
    const res = await put(thread.id, `fill-${given.length}`, { port: sitePort })
    status = res.status
    if (status === 200) given.push(((await res.json()) as { url: string }).url)
  }
  expect(status).toBe(507)
  expect(new Set(given).size).toBe(given.length)
  // Without the test's stand-in, a connection that is not a known Tailscale login is refused.
  const gate = hub.workspace.sites.admit
  hub.workspace.sites.admit = new WorkspaceSites(hub).admit
  expect((await get(given[0]!)).status).toBe(403)
  // The ports back, for the tests after this one.
  await hub.workspace.sites.removed(thread.id)
  hub.workspace.sites.admit = gate
})

// What a machine's bot does (the reference for Kimaki's side): on SITE_RELAY it opens the relay
// socket and passes each stream to 127.0.0.1:<port>, and nowhere else.
function botSide() {
  let ws: WebSocket | null = null
  const bodies = new Map<number, http.ClientRequest | net.Socket>()
  const send = (t: string, d: Record<string, unknown>) => ws?.send(JSON.stringify({ t, d }))
  const data = (stream: number, chunk: Buffer) => {
    const frame = Buffer.alloc(4 + chunk.length)
    frame.writeUInt32BE(stream, 0)
    chunk.copy(frame, 4)
    ws?.send(frame)
  }
  const open = () => {
    ws = new WebSocket(`ws://127.0.0.1:${hub.port}/hub/workspace/relay`, { headers: { authorization: `Bot ${token}` } })
    ws.on('message', (raw: Buffer, binary: boolean) => {
      if (binary) {
        const target = bodies.get(raw.readUInt32BE(0))
        target?.write(raw.subarray(4))
        return
      }
      const { t, d } = JSON.parse(String(raw)) as { t: string; d: { stream: number; port: number; method: string; path: string; headers: Record<string, string>; error?: string } }
      if (t === 'SITE_END') {
        const target = bodies.get(d.stream)
        // With a word why, nobody waits for the answer any more.
        if (d.error) {
          bodies.delete(d.stream)
          target?.destroy()
        } else target?.end()
      } else if (t === 'SITE_OPEN') {
        const out = http.request({ host: '127.0.0.1', port: d.port, method: d.method, path: d.path, headers: d.headers }, (res) => {
          send('SITE_HEAD', { stream: d.stream, status: res.statusCode, headers: res.headers })
          res.on('data', (chunk: Buffer) => data(d.stream, chunk)).on('end', () => send('SITE_END', { stream: d.stream }))
        })
        out.on('error', (error: NodeJS.ErrnoException) => send('SITE_END', { stream: d.stream, error: error.code === 'ECONNREFUSED' ? 'refused' : error.message }))
        bodies.set(d.stream, out)
      } else if (t === 'SITE_UPGRADE') {
        const socket = net.connect(d.port, '127.0.0.1')
        bodies.set(d.stream, socket)
        socket.on('error', () => send('SITE_END', { stream: d.stream, error: 'refused' }))
        socket.on('connect', () => socket.write(`${d.method} ${d.path} HTTP/1.1\r\n${Object.entries(d.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`))
        let headBuf = Buffer.alloc(0), headDone = false
        socket.on('data', (chunk: Buffer) => {
          if (headDone) return data(d.stream, chunk)
          headBuf = Buffer.concat([headBuf, chunk])
          const end = headBuf.indexOf('\r\n\r\n')
          if (end < 0) return
          headDone = true
          const [status, ...lines] = headBuf.subarray(0, end).toString().split('\r\n')
          const headers = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]))
          send('SITE_HEAD', { stream: d.stream, status: Number(status!.split(' ')[1]), headers })
          if (headBuf.length > end + 4) data(d.stream, headBuf.subarray(end + 4))
        })
        socket.on('close', () => send('SITE_END', { stream: d.stream }))
      }
    })
  }
  bot.on('raw', (packet: { t?: string }) => {
    if (packet.t === 'SITE_RELAY' && (!ws || ws.readyState !== WebSocket.OPEN)) open()
  })
  return () => ws?.close()
}

test('through the relay: the hub asks the bot to connect, and pages and sockets go over its own socket', async () => {
  const stop = botSide()
  hub.workspace.sites.relay = hub.siteRelay
  try {
    const thread = await session('relayed')
    const { url } = (await (await put(thread.id, 'relayed', { port: sitePort, path: '/r' })).json()) as { url: string }
    const page = await get(url, { cookie: '__Host-hub_session=secret; app=2' })
    expect([page.status, page.body]).toEqual([200, '<h1>dev app /r</h1>'])
    expect(seen.at(-1)!.cookie).toBe('app=2')
    expect(page.headers['set-cookie']).toEqual(['app=1; Path=/'])
    // A body sent up reaches the site whole (a form, an upload).
    const posted = await new Promise<[number, string]>((resolve, reject) => {
      const out = https.request(url, { method: 'POST', ca: ca(), agent: false, headers: { 'content-type': 'application/octet-stream' } }, (res) => {
        let text = ''
        res.on('data', (chunk: Buffer) => (text += chunk)).on('end', () => resolve([res.statusCode!, text]))
      })
      out.on('error', reject)
      out.end(Buffer.alloc(3 * 1024 * 1024, 1))
    })
    expect(posted).toEqual([200, `received ${3 * 1024 * 1024}`])
    const ws = new WebSocket(`wss://${new URL(url).host}/hmr`, { ca: ca() })
    const [opened] = (await Promise.all([once(ws, 'upgrade'), once(ws, 'open')]))[0] as [http.IncomingMessage]
    // A socket that opens sets cookies like a page: none of the hub's either.
    expect(opened.headers['set-cookie']).toBeUndefined()
    ws.send('over the relay')
    const [echo] = await once(ws, 'message')
    expect(String(echo)).toBe('echo over the relay')
    ws.close()
    await once(ws, 'close')
    // A browser that drops its socket without a goodbye (a phone losing its network) costs nothing.
    const dropped = new WebSocket(`wss://${new URL(url).host}/hmr`, { ca: ca() })
    dropped.on('error', () => {})
    await once(dropped, 'open')
    dropped.send('then gone')
    dropped.terminate()
    const after = await get(url)
    expect(after.status).toBe(200)
    // Who listens to it without an end, and goes: the site hears that too.
    await new Promise<void>((resolve) => { const asked = https.get(new URL('/live', url), { ca: ca(), agent: false }, (res) => void res.once('data', () => { asked.destroy(); resolve() })) })
    await expect.poll(() => live).toBe(0)
    // Nothing on the port: refused by the bot, and the site reads as stopped.
    await put(thread.id, 'relayed', { port: 1 })
    expect((await get(url)).status).toBe(502)
    expect((await hub.workspace.sites.of(thread.id, 'relayed'))!.status).toBe('stopped')
  } finally {
    stop()
    hub.workspace.sites.relay = relay
  }
})

test('the app page may frame its sites, and only the private address', async () => {
  const res = await owner.fetch('/')
  expect(res.headers.get('content-security-policy')).toContain("frame-src 'self' https://127.0.0.1:* https://www.youtube-nocookie.com")
  // The hub answers that it shows sites.
  expect((await owner.json('/client/state')).features).toContain('workspace-sites')
})

test('a page loaded into a frame asks the bot for its navigation script; anything else does not', async () => {
  const thread = await session('framed')
  const { url } = (await (await put(thread.id, 'framed', { port: sitePort })).json()) as { url: string }
  injected.length = 0
  await get(url, { 'sec-fetch-dest': 'iframe' })
  await get(url, { 'sec-fetch-dest': 'document' })
  await get(url)
  expect(injected).toEqual(['nav', null, null])
})

test('a site that sends the page elsewhere: in the Workspace the hub says where to, in a browser it goes', async () => {
  const thread = await session('sign in elsewhere')
  const { url } = (await (await put(thread.id, 'market', { port: sitePort, path: '/login?via=1', title: 'Market' })).json()) as { url: string }
  const own = new URL(url), frame = { 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate' }
  answers.status = 302
  try {
    answers.location = 'https://id.example.com/ask?a=1&b="2"'
    expect((await get(url)).headers.location).toBe(answers.location)
    const said = await get(url, frame)
    expect([said.status, said.headers.location]).toEqual([200, undefined])
    expect(said.body).toContain('This page leads to id.example.com')
    // From the site's own address, so that what it sets for his return is in that browser; a frame of its own goes straight there.
    expect(said.body).toContain(`href="${own.origin}/login?via=1" data-to="https://id.example.com/ask?a=1&amp;b=%222%22" target="_blank" rel="noopener noreferrer"`)
    expect(said.headers['set-cookie']).toEqual(['app=1; Path=/'])
    // In the app the page is asked for at the app's own proxy, which a browser does not know.
    expect((await get(url, { ...frame, host: '127.0.0.1:50123' })).body).toContain(`href="${own.origin}/login?via=1"`)
    // What came with it is not waited for: it may have no end.
    const over = new Promise<void>((done) => { answers.endless = done })
    expect((await get(url, frame)).status).toBe(200)
    await over
    delete answers.endless
    // To itself, however it names itself.
    for (const [to, is] of [['/home', '/home'], [`${own.origin}/home`, `${own.origin}/home`], [`http://localhost:${sitePort}/home?x#y`, '/home?x#y']] as const) {
      answers.location = to
      const there = await get(url, frame)
      expect([there.status, there.headers.location]).toEqual([302, is])
    }
  } finally { delete answers.status; delete answers.location; delete answers.endless }
})
