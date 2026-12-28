// The hub as a device of its own in Tailscale: who comes in over its own door, and who does not. The program is a stand-in here
// (own-way-stand-in.mjs); the real one has its test beside it (crates/way).

import { once } from 'node:events'
import fs from 'node:fs'
import http2 from 'node:http2'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { ChannelType, Client, Events, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { backup } from '../src/backup.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { OwnWay, keptWay, wayDir } from '../src/own-way.ts'
import { LOGIN, startTestHub } from './helpers.ts'

const NAME = 'vocorum.tail1.ts.net', PORT = 28443 + (process.pid % 500), SETUP = PORT + 1000, ADDRESS = '100.64.0.1', PHONE = '100.64.0.5'
const STAND_IN = path.join(import.meta.dirname, 'own-way-stand-in.mjs')
let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub, box: string, ca: Buffer

const signedIn = (login: string) => fs.writeFileSync(path.join(box, 'in.json'), JSON.stringify({ login }))
const start = () => JSON.parse(fs.readFileSync(path.join(box, 'start.json'), 'utf8')) as { door: string; secret: string; dir: string }
const orders = () => fs.readFileSync(path.join(box, 'orders'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { do: string; port: number })
const program = async () => [process.execPath, STAND_IN, box]

beforeAll(async () => {
  box = fs.mkdtempSync(path.join(os.tmpdir(), 'own-way-'))
  t = await startTestHub()
  await t.hub.stop()
  const config = initHub(t.paths, { publicUrl: `https://${NAME}:${PORT}`, privateListener: { own: true, address: ADDRESS, port: PORT, httpPort: SETUP, names: [NAME, 'hub.home.arpa'], allowedCidrs: ['100.64.0.0/10'] } })
  signedIn(LOGIN)
  hub = t.hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web`, ownWayProgram: program })
  await hub.start()
  ca = fs.readFileSync(hub.privateListener!.files.caCert)
  await vi.waitFor(() => { if (!hub.ownWay.up()) throw new Error('not up yet') }, 10_000)
}, 60_000)
afterAll(async () => {
  await t.cleanup()
  fs.rmSync(box, { recursive: true, force: true })
})

// What the program does with a device that comes in.
async function comes({ login = LOGIN as string | null, port = PORT, secret = start().secret, from = PHONE, line }: { login?: string | null; port?: number; secret?: string; from?: string; line?: string } = {}) {
  const socket = net.connect(start().door)
  socket.on('error', () => {})
  socket.write(line ?? `${JSON.stringify({ secret, port, from: `${from}:51000`, to: `${ADDRESS}:${port}`, login: login ?? '' })}\n`)
  const yes = await new Promise<boolean>((done) => { socket.once('data', (b) => done(b.toString() === '+')); socket.once('close', () => done(false)) })
  return yes ? socket : null
}
const secure = (socket: net.Socket, ALPNProtocols: string[]) => tls.connect({ socket, ca, servername: NAME, ALPNProtocols })

const old = async (pathname: string, who: Parameters<typeof comes>[0] = {}, headers: Record<string, string> = {}, port = PORT) => {
  const socket = secure((await comes({ ...who, port }))!, ['http/1.1'])
  return new Promise<{ status: number; body: string }>((done, failed) => {
    const req = https.request({ createConnection: () => socket, host: NAME, path: pathname, headers: { host: `${NAME}:${port}`, ...headers } }, (res) => {
      let body = ''
      res.on('data', (b) => (body += b)).on('end', () => { socket.destroy(); done({ status: res.statusCode!, body }) })
    })
    req.on('error', failed)
    req.end()
  })
}
const h2 = async (pathname: string, who: Parameters<typeof comes>[0] = {}) => {
  const raw = (await comes(who))!, s = http2.connect(`https://${NAME}:${PORT}`, { createConnection: () => secure(raw, ['h2']) })
  try {
    return await new Promise<{ status: number; body: string }>((done, failed) => {
      s.on('error', failed)
      const r = s.request({ ':path': pathname })
      let status = 0, body = ''
      r.on('response', (h) => { status = Number(h[':status']) }).on('data', (b) => (body += b)).on('end', () => done({ status, body }))
      r.end()
    })
  } finally { s.destroy() }
}
const upgrade = async (who: Parameters<typeof comes>[0] = {}) => {
  const socket = secure((await comes(who))!, ['http/1.1'])
  socket.write(`GET /client/events HTTP/1.1\r\nHost: ${NAME}:${PORT}\r\nOrigin: https://${NAME}:${PORT}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\n\r\n`)
  return new Promise<string>((done) => { let all = ''; socket.on('data', (b) => (all += b)).on('close', () => done(all.split('\r\n')[0]!)).on('error', () => {}); setTimeout(() => socket.destroy(), 1500) })
}

describe('who reaches what', () => {
  // `known`: not signed in yet, so the hub's own next question, never the account's.
  for (const [who, login, wanted] of [['a phone of the same account, not paired', LOGIN, 401], ['somebody else in the same network', 'kim@example.com', 403], ['a device under a tag', 'tagged-devices', 403], ['one that Tailscale does not name', null, 503]] as const) {
    for (const [way, ask] of [['HTTP/2', h2], ['HTTP/1.1', old]] as const) test(`${who}, over ${way}`, async () => {
      const r = await ask('/client/state', { login })
      expect([r.status, r.body]).toEqual([wanted, expect.any(String)])
    })
    test(`${who}, a socket`, async () => {
      expect(await upgrade({ login })).toMatch(/^HTTP\/1\.1 (?!101)|^$/)
    })
  }

  test('a header that names an account is not believed', async () => {
    expect((await old('/client/state', { login: 'kim@example.com' }, { 'tailscale-user-login': LOGIN })).status).toBe(403)
    expect((await old('/client/state', { login: null }, { 'tailscale-user-login': LOGIN })).status).toBe(503)
  })

  test('nobody is let through where no account is allowed', async () => {
    const logins = hub.privateListener!['hooks'].tailscaleLogins
    hub.privateListener!['hooks'].tailscaleLogins = () => new Map()
    try { expect((await h2('/client/state')).status).toBe(403) } finally { hub.privateListener!['hooks'].tailscaleLogins = logins }
  })

  test('nobody there is taken for this computer, whatever address stands in the line', async () => {
    const seen: boolean[] = [], before = hub.atThisComputer.bind(hub)
    hub.atThisComputer = (req) => { const r = before(req); seen.push(r); return r }
    try {
      await old('/client/state', { from: ADDRESS })
      expect(await comes({ from: '127.0.0.1' }).then((s) => new Promise((done) => (s ? s.once('close', () => done('closed')) : done('closed'))))).toBe('closed')
      expect(seen).not.toContain(true)
    } finally { hub.atThisComputer = before }
  })

  test('a site of the Workspace asks the same', async () => {
    const got: Array<string | null | false> = [], status = (error: { status?: number }) => got.push(error.status === 503 ? '503' : 'thrown')
    await hub.privateListener!.listenSite(47600, (req, res) => void hub.privateListener!.checkPeer(req).then((r) => { got.push(r) }, status).finally(() => res.end('ok')), () => {})
    await expect.poll(orders).toContainEqual({ do: 'listen', port: 47600 })
    for (const login of [LOGIN, 'kim@example.com', 'tagged-devices', null]) await old('/', { login }, {}, 47600)
    expect(got).toEqual([LOGIN, false, false, '503'])
    await hub.privateListener!.closeSite(47600)
    await expect.poll(() => orders().at(-1)).toEqual({ do: 'close', port: 47600 })
    expect(await comes({ port: 47600 })).toBeNull()
  })
})

test('an agent on the hub\'s own computer, which has no way to that address, gets files over loopback', async () => {
  const outside = `https://${NAME}:${PORT}/attachments/`, inside = `${hub.localUrl}/attachments/`
  const made = await hub.store.addBot('desk'), token = `${made.clientId}:${made.secret}`
  await hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api` } })
  try {
    const came = new Promise<string>((done) => bot.on(Events.MessageCreate, (m) => m.attachments.size && done(m.attachments.first()!.url)))
    const ready = once(bot, 'clientReady')
    await bot.login(token)
    await ready
    const channel = (await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'plans', type: ChannelType.GuildText })).id
    const form = new FormData()
    form.set('payload_json', JSON.stringify({ content: 'the plan' }))
    form.set('files[0]', new Blob(['words']), 'plan.txt')
    const headers = { authorization: `Bot ${token}` }
    const sent = await fetch(`${hub.localUrl}/api/v10/channels/${channel}/messages`, { method: 'POST', headers, body: form }).then((r) => r.json()) as { id: string; attachments: { url: string }[] }
    expect(sent.attachments[0]!.url.startsWith(inside)).toBe(true)
    expect((await came).startsWith(inside)).toBe(true)
    const listed = await fetch(`${hub.localUrl}/api/v10/channels/${channel}/messages`, { headers }).then((r) => r.text())
    expect(listed).toContain(inside)
    expect(listed).not.toContain(outside)
    expect(await fetch(sent.attachments[0]!.url).then((r) => r.text())).toBe('words')
    // As it is kept, and as a bot elsewhere gets it.
    expect((await hub.twin.prisma.message.findUniqueOrThrow({ where: { id: sent.id } })).attachments).toContain(outside)
  } finally { await bot.destroy() }
}, 30_000)

describe('the door', () => {
  test('its folder is this user\'s alone, its name is new at each start, and the secret is in no argument', () => {
    if (process.platform !== 'win32') expect(fs.statSync(path.dirname(start().door)).mode & 0o777).toBe(0o700)
    expect(start().secret).toMatch(/^[0-9a-f]{64}$/)
    if (process.platform === 'linux') expect(fs.readFileSync(`/proc/${hub.ownWay['child']!.pid}/cmdline`, 'utf8')).not.toContain(start().secret)
  })

  test('another program on this computer that finds it is not answered', async () => {
    for (const line of [`${JSON.stringify({ secret: '0'.repeat(64), port: PORT, from: `${PHONE}:1`, to: `${ADDRESS}:1`, login: LOGIN })}\n`, 'GET / HTTP/1.1\r\n\r\n', '{}\n', 'null\n', 'x'.repeat(5000)]) expect(await comes({ line }), line.slice(0, 40)).toBeNull()
    expect(await comes({ port: 22 })).toBeNull()
    expect(await comes({ line: `${JSON.stringify({ secret: start().secret, port: PORT, from: 'nowhere', to: `${ADDRESS}:1`, login: LOGIN })}\n` })).toBeNull()
  })

  test('who says nothing is let go, and holds nobody else up', async () => {
    const quiet = Array.from({ length: 80 }, () => net.connect(start().door).on('error', () => {}))
    await expect.poll(() => quiet.filter((s) => s.destroyed || s.closed).length).toBeGreaterThanOrEqual(16)
    await Promise.all(quiet.map((s) => s.closed || new Promise((done) => s.once('close', done))))
    expect((await h2('/client/state')).status).toBe(401)
  }, 20_000)
})

test('no backup of the hub has the device or its key', async () => {
  fs.mkdirSync(path.join(wayDir(t.paths), 'device'), { recursive: true })
  fs.writeFileSync(path.join(wayDir(t.paths), 'device', 'tailscaled.state'), 'the key')
  const to = path.join(box, 'backup')
  await backup(t.paths, to)
  expect(fs.readdirSync(to)).toContain('config.json')
  expect(fs.readdirSync(to, { recursive: true }).filter((f) => /own-way|tailscaled/.test(String(f)))).toEqual([])
}, 30_000)

test('another account that signs in there gets nothing: the ports are shut, and it is said', async () => {
  signedIn('kim@example.com')
  await expect.poll(() => hub.ownWay.now.is).toBe('other')
  expect(await comes()).toBeNull()
  expect(await hub.privateListener!.reachable()).toBe(false)
  expect(keptWay(t.paths)?.login).toBe(LOGIN)
  signedIn(LOGIN)
  await expect.poll(() => hub.ownWay.now.is).toBe('on')
  expect((await h2('/client/state')).status).toBe(401)
})

test('a program that falls over is started again, behind a new door', async () => {
  const before = start().door
  hub.ownWay['child']!.kill('SIGKILL')
  await expect.poll(() => hub.ownWay.up() && start().door !== before, { timeout: 10_000 }).toBe(true)
  expect(fs.existsSync(before)).toBe(false)
  expect((await old('/client/state')).status).toBe(401)
}, 20_000)

test('the door is not among the temporary files, which a system clears out, and one left behind goes', async () => {
  // A folder as short as a hub's own: under a long one the door has to lie elsewhere (own-door.ts).
  const root = fs.mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'r-')), way = new OwnWay({ root }, { tailscaleLogin: null }, program), left = path.join(wayDir({ root }), 'door-left')
  fs.mkdirSync(left, { recursive: true })
  try {
    await way.start()
    await expect.poll(() => start().dir).toBe(path.join(wayDir({ root }), 'device'))
    expect(path.dirname(path.dirname(start().door))).toBe(wayDir({ root }))
    expect(fs.existsSync(left)).toBe(false)
  } finally {
    await way.stop()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the first time: his page to sign in, then its name; leaving ends it', async () => {
  fs.rmSync(path.join(box, 'in.json'))
  const root = fs.mkdtempSync(path.join(box, 'root-')), way = new OwnWay({ root }, { tailscaleLogin: null }, program)
  try {
    expect(await way.signIn()).toMatchObject({ is: 'signed-out', url: 'https://login.example.com/a/1' })
    expect(keptWay({ root })).toBeNull()
    signedIn('sam@example.com')
    await expect.poll(() => way.now).toMatchObject({ is: 'on', name: NAME, login: 'sam@example.com', url: null })
    expect(keptWay({ root })).toEqual({ address: ADDRESS, name: NAME, login: 'sam@example.com' })
    if (process.platform !== 'win32') expect(fs.statSync(wayDir({ root })).mode & 0o777).toBe(0o700)
    await way.leave()
    expect(way.now.is).toBe('off')
    // It does not come back by itself, and comes back as the same.
    await way.resume()
    expect(way.now.is).toBe('off')
    expect(keptWay({ root })).toMatchObject({ name: NAME, stopped: true })
    await way.signIn()
    signedIn('sam@example.com')
    await expect.poll(() => way.up()).toBe(true)
    expect(keptWay({ root })).toEqual({ address: ADDRESS, name: NAME, login: 'sam@example.com' })
  } finally { await way.stop(); signedIn(LOGIN) }
})
