// A shell lives through a restart of the hub and through a cut line (src/terminal.ts): its bot holds it, the hub knows it
// again by a secret, and only while all that ends a shell is still fine. What was ended never comes back.
import crypto from 'node:crypto'
import https from 'node:https'
import { once } from 'node:events'
import fs from 'node:fs'
import { Client, GatewayIntentBits } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { APP_APPROVE_PREFIX, APP_LOGIN_PREFIX } from '../src/auth.ts'
import { initHub, type HubConfig } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { KEEP_MS } from '../src/terminal.ts'
import { LOGIN, startTestHub, waitFor, wallClockForward } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub, config: HubConfig, port = 0
let mine: Awaited<ReturnType<typeof app>>
let desk: Bot, attic: Bot

/** A machine's bot with one shell: it echoes, says each line it ran, and holds the shell while its line is gone. */
class Bot {
  ws: WebSocket | null = null
  shell: { num: number; keep: string | null; shown: string; openedAt: number; typedAt: number; ended?: string } | null = null
  owed: string[] = []
  got: Array<{ t: string; d: Record<string, unknown> }> = []
  awayMs = 0
  features = ['terminal', 'terminal-switch', 'terminal-keep']
  private client: Client | null = null
  constructor(readonly name: string, readonly token: string) {}
  async online() {
    const client = this.client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api` } })
    client.on('error', () => {})
    client.on('raw', (p: { t: string }) => { if (p.t === 'TERMINAL_RELAY' && this.client === client) this.dial() })
    const up = once(client, 'clientReady')
    await client.login(this.token)
    await up
    await this.hello()
  }
  hello = (features = this.features) => fetch(`${hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${this.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ features }) })
  async offline() {
    this.ws?.terminate()
    this.ws = null
    await this.leave()
  }
  /** Off the gateway, its line to the relay left as it is. */
  async leave() {
    const client = this.client
    this.client = null
    await client?.destroy()
  }
  dial() {
    const ws = this.ws = new WebSocket(`ws://127.0.0.1:${hub.port}/hub/terminal/relay`, { headers: { authorization: `Bot ${this.token}` } })
    ws.on('error', () => {})
    const say = (t: string, d: object) => ws.readyState === 1 && ws.send(JSON.stringify({ t, d }))
    ws.on('open', () => {
      if (!this.features.includes('terminal-keep')) return
      const s = this.shell, now = performance.now()
      say('TERMINAL_HELD', s ? { keep: s.keep, open_ms: now - s.openedAt, idle_ms: now - s.typedAt, away_ms: this.awayMs, ...(s.ended && { ended: s.ended }) } : {})
    })
    ws.on('message', (raw, binary) => {
      if (binary) return this.typed((raw as Buffer).readUInt32BE(0), (raw as Buffer).subarray(4).toString())
      const m = JSON.parse(String(raw)) as { t: string; d: Record<string, unknown> }
      this.got.push(m)
      if (m.t === 'TERMINAL_OPEN') {
        const now = performance.now()
        this.shell = { num: Number(m.d['session']), keep: (m.d['keep'] as string) ?? null, shown: '', openedAt: now, typedAt: now }
        say('TERMINAL_READY', { session: this.shell.num })
        this.show('$ ')
      }
      if (m.t === 'TERMINAL_KEPT') {
        Object.assign(this.shell!, { num: Number(m.d['session']), keep: m.d['keep'] })
        const { num, shown, ended } = this.shell!
        this.send(num, shown)
        for (const line of this.owed.splice(0)) say('TERMINAL_COMMAND', { session: num, line })
        if (ended) { say('TERMINAL_END', { session: num, error: ended }); this.shell = null }
        else say('TERMINAL_READY', { session: num })
      }
      if (m.t === 'TERMINAL_END' && (m.d['held'] || m.d['session'] === this.shell?.num)) this.shell = null
    })
  }
  private send(num: number, text: string) {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(num, 0)
    if (this.ws?.readyState === 1) this.ws.send(Buffer.concat([head, Buffer.from(text)]))
  }
  private show(text: string) { this.shell!.shown += text; this.send(this.shell!.num, text) }
  private typed(num: number, text: string) {
    if (this.shell?.num !== num) return
    this.shell.typedAt = performance.now()
    this.show(`echo:${text}`)
    if (text.endsWith('\r')) this.ws!.send(JSON.stringify({ t: 'TERMINAL_COMMAND', d: { session: num, line: text.trim() } }))
  }
}

type Reply = { status: number; json: () => any }
const priv = (path: string, { method = 'GET', json, bearer = mine.token }: { method?: string; json?: unknown; bearer?: string } = {}): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const at = hub.privateListener!.port, body = json === undefined ? undefined : JSON.stringify(json)
    const req = https.request({ host: '127.0.0.1', port: at, path, method, servername: 'hub.home.arpa', rejectUnauthorized: false, headers: { host: `hub.home.arpa:${at}`, authorization: `Bearer ${bearer}`, ...(body && { 'content-type': 'application/json' }) } }, (res) => {
      let text = ''
      res.on('data', (c) => (text += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: () => JSON.parse(text) }))
    })
    req.on('error', reject)
    req.end(body)
  })

async function app(name: string) {
  const device = crypto.generateKeyPairSync('ed25519'), pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), jwk = pair.publicKey.export({ format: 'jwk' })
  const approvalKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url')
  const post = (path: string, json: unknown) => fetch(`${hub.localUrl}${path}`, { method: 'POST', headers: { 'tailscale-user-login': LOGIN, 'content-type': 'application/json' }, body: JSON.stringify(json) }).then((r) => r.json() as Promise<any>)
  const keyId = (await post('/client/auth/app/register', { code: await hub.store.createPairing(name), publicKey: device.publicKey.export({ format: 'jwk' }).x, approvalKey })).keyId as string
  const { challengeId, challenge } = await post('/client/auth/app/challenge', {})
  const token = (await post('/client/auth/app/login', { challengeId, keyId, signature: crypto.sign(null, Buffer.from(`${APP_LOGIN_PREFIX}\n${challenge}\n${keyId}`), device.privateKey).toString('base64url') })).token as string
  return { keyId, token, approval: pair.privateKey }
}
const url = (machine = 'desk') => `/client/machines/${machine}/terminal`
async function confirm(action: 'switch' | 'open', machine = 'desk', by = mine) {
  const opts = (await priv(`${url(machine)}/confirm`, { method: 'POST', json: { action }, bearer: by.token })).json()
  return { challengeId: opts.challengeId, keyId: by.keyId, signature: crypto.sign('sha256', Buffer.from(`${APP_APPROVE_PREFIX}\n${opts.challenge}\n${opts.purpose}\n${by.keyId}`), { key: by.approval, dsaEncoding: 'der' }).toString('base64url') }
}
function stream({ session, token }: { session: string; token: string }, bearer = mine.token) {
  const at = hub.privateListener!.port
  const ws = new WebSocket(`wss://127.0.0.1:${at}/client/terminal?session=${session}&token=${token}`, { servername: 'hub.home.arpa', rejectUnauthorized: false, headers: { host: `hub.home.arpa:${at}`, authorization: `Bearer ${bearer}` } } as WebSocket.ClientOptions)
  const got: Array<Buffer | string> = []
  ws.on('error', () => {})
  ws.on('message', (raw, binary) => got.push(binary ? Buffer.from(raw as Buffer) : String(raw)))
  return { ws, got, text: () => got.filter((g) => Buffer.isBuffer(g)).map(String).join('') }
}
async function open(by = mine) {
  const reply = await priv(`${url()}/open`, { method: 'POST', json: { ...(await confirm('open', 'desk', by)), cols: 80, rows: 24 }, bearer: by.token })
  expect([reply.status, reply.json().error]).toEqual([200, undefined])
  const opened = reply.json() as { session: string; token: string }, s = stream(opened, by.token)
  await once(s.ws, 'open')
  await waitFor(() => s.text().includes('$ '))
  return { ...opened, s }
}
const back = (by = mine) => priv(`${url()}/back`, { method: 'POST', json: {}, bearer: by.token })
const history = async () => (await priv(`${url()}/history`)).json().entries as Array<{ kind: string; text: string | null; session: string }>
const said = async (session: string) => (await history()).filter((e) => e.session === session).map((e) => [e.kind, e.text])
const rows = async () => (await hub.store.db.execute('SELECT * FROM terminal_open')).rows
// discord.js dials a hub that goes again by itself, and throws where nobody can catch it when that attempt is cut off, or
// put away before it is through. So the machine is off the gateway first; its line still ends with the hub.
const stop = async () => { await desk.leave(); await hub.stop(); desk.ws = null }
async function start() {
  hub = new Hub({ paths: t.paths, config, port, webDir: `${t.paths.root}/web` })
  await hub.start()
}

beforeAll(async () => {
  t = await startTestHub()
  port = t.hub.port
  await t.hub.stop()
  config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } })
  await start()
  mine = await app('laptop')
  const token = async (name: string) => { const b = await hub.store.addBot(name); return `${b.clientId}:${b.secret}` }
  desk = new Bot('desk', await token('desk'))
  attic = new Bot('attic', await token('attic'))
  await hub.reload()
}, 60_000)
beforeEach(async () => {
  Object.assign(desk, { shell: null, owed: [], got: [], awayMs: 0, features: ['terminal', 'terminal-switch', 'terminal-keep'] })
  await desk.online()
  if (!(await priv(url())).json().hub_on) expect((await priv(url(), { method: 'PUT', json: { on: true, ...(await confirm('switch')) } })).status).toBe(200)
})
afterEach(async () => {
  await priv(`${url()}/close`, { method: 'POST', json: {} })
  await desk.offline()
})
afterAll(async () => {
  await desk?.offline()
  await attic?.offline()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test('a restart of the hub: the same shell goes on, for the same device alone, and what ran meanwhile stands in the history', async () => {
  const { session, s } = await open()
  s.ws.send(Buffer.from('make\r'))
  await waitFor(() => s.text().includes('echo:make'))
  const was = { ...desk.shell! }
  // The hash alone is written down, and nothing the shell showed.
  const kept = JSON.stringify(await rows())
  expect(kept).toContain(crypto.createHash('sha256').update(was.keep!).digest('hex'))
  expect(kept).not.toContain(was.keep!)
  expect(kept).not.toContain('echo:')
  await stop()
  // Not a word that it ended: the app looks for it.
  expect(s.got.filter((g) => typeof g === 'string' && g.includes('"end"'))).toEqual([])
  desk.shell!.shown += 'built'
  desk.owed.push('ls -la')
  await start()
  // The hub is up and the machine is not: "ask again", and the page says that it waits.
  expect((await back()).status).toBe(503)
  expect((await priv(url())).json().session).toMatchObject({ device: 'laptop', left: true })
  const tablet = await app('tablet')
  expect((await back(tablet)).status).toBe(404)
  await desk.offline()
  await desk.online()
  desk.dial()
  const again = await waitFor(async () => { const r = await back(); return r.status === 200 && r.json() })
  expect(again.session).toBe(session)
  expect((await back(tablet)).status).toBe(404)
  const now = stream(again)
  await waitFor(() => now.text().includes('built'))
  expect(now.text()).toContain('echo:make')
  now.ws.send(Buffer.from('q'))
  await waitFor(() => now.text().includes('echo:q'))
  // A new secret each time: the one before opens nothing.
  expect(desk.shell!.keep).not.toBe(was.keep)
  expect(await said(session)).toEqual([['open', 'back'], ['note', 'The line to the hub was gone for a moment; the shell went on'], ['command', 'ls -la'], ['command', 'make'], ['open', null]])
}, 60_000)

test('the line alone is cut: the hub that lives takes the shell back as the next one would', async () => {
  const { session, s } = await open()
  desk.ws!.terminate()
  await waitFor(() => s.ws.readyState === 3)
  expect((await back()).status).toBe(503)
  desk.dial()
  await waitFor(async () => (await back()).status === 200)
  expect((await said(session)).map(([kind]) => kind)).not.toContain('close')
})

test('End while the hub or the machine is away: it is over, and never comes back', async () => {
  const { session } = await open()
  await stop()
  await start()
  // As the app sends it: again and again until a hub answers, for this shell alone.
  expect((await priv(`${url()}/close`, { method: 'POST', json: { session } })).json().session).toBeNull()
  expect(await rows()).toEqual([])
  expect((await back()).status).toBe(404)
  await desk.offline()
  await desk.online()
  desk.dial()
  await waitFor(() => desk.shell === null)
  expect(desk.got.map((m) => m.t)).not.toContain('TERMINAL_KEPT')
  expect((await said(session))[0]).toEqual(['close', 'Ended from the app'])
  // One that comes late does not end the shell he opened since.
  const next = await open()
  await priv(`${url()}/close`, { method: 'POST', json: { session } })
  next.s.ws.send(Buffer.from('still'))
  await waitFor(() => next.s.text().includes('echo:still'))
}, 60_000)

for (const [what, off, reason] of [
  ['the device is signed out', async (id: string) => { await hub.store.revokeDevice(id); hub.disconnectDevice(id) }, 'The device was removed'],
  ['the switch goes off', async () => { await priv(url(), { method: 'PUT', json: { on: false } }) }, 'The terminal was turned off'],
] as const)
  test(`${what} while the shell waits: it ends`, async () => {
    const other = await app('phone')
    const { session } = await open(other)
    const id = String((await rows())[0]!['device_id'])
    desk.ws!.terminate()
    await waitFor(async () => (await back(other)).status === 503)
    await off(id)
    await waitFor(async () => (await rows()).length === 0)
    desk.dial()
    await waitFor(() => desk.shell === null)
    expect((await said(session))[0]).toEqual(['close', reason])
  })

test('a wrong secret and another machine with the right one get nothing', async () => {
  await open()
  const { keep, ...shell } = desk.shell!
  desk.ws!.terminate()
  await waitFor(async () => (await back()).status === 503)
  await attic.online()
  attic.shell = { ...shell, keep }
  attic.dial()
  await waitFor(() => attic.shell === null)
  expect((await back()).status).toBe(503)
  desk.shell = { ...shell, keep: crypto.randomBytes(32).toString('base64url') }
  desk.dial()
  await waitFor(() => desk.shell === null)
  // The machine holds another shell than the hub knew: the hub's is over.
  await waitFor(async () => (await back()).status === 404)
  expect([...attic.got, ...desk.got].map((m) => m.t)).not.toContain('TERMINAL_KEPT')
})

test('two lines with one secret: at most one has the shell', async () => {
  await open()
  const two = new Bot('desk', desk.token)
  two.shell = { ...desk.shell! }
  desk.ws!.terminate()
  await waitFor(async () => (await back()).status === 503)
  desk.dial(); two.dial()
  await waitFor(() => desk.got.concat(two.got).some((m) => m.t === 'TERMINAL_KEPT' || m.t === 'TERMINAL_END'))
  await new Promise((r) => setTimeout(r, 300))
  expect(desk.got.concat(two.got).filter((m) => m.t === 'TERMINAL_KEPT').length).toBeLessThanOrEqual(1)
  await two.offline()
})

test('its line breaks again while the hub still asks: the next one has the shell, and it once', async () => {
  await open()
  await stop()
  await start()
  // No hello of this start yet: that is no no, and no yes.
  await desk.offline()
  desk.dial()
  await waitFor(() => desk.ws!.readyState === 1)
  await new Promise((r) => setTimeout(r, 400))
  desk.dial()
  await waitFor(() => desk.ws!.readyState === 1)
  await new Promise((r) => setTimeout(r, 400))
  expect(desk.got.filter((m) => m.t !== 'TERMINAL_OPEN')).toEqual([])
  expect((await back()).status).toBe(503)
  await desk.online()
  await waitFor(async () => (await back()).status === 200)
  expect(desk.got.filter((m) => m.t === 'TERMINAL_KEPT')).toHaveLength(1)
}, 60_000)

test('what was turned off or removed while no hub ran is asked before a shell is taken back', async () => {
  for (const [sql, undo, reason] of [
    ["UPDATE devices SET revoked_at = 1 WHERE name = 'laptop'", "UPDATE devices SET revoked_at = NULL WHERE name = 'laptop'", 'The device was removed'],
    ['DELETE FROM terminal_switches', '', 'The terminal was turned off'],
  ] as const) {
    if (!(await priv(url())).json().hub_on) await priv(url(), { method: 'PUT', json: { on: true, ...(await confirm('switch')) } })
    const { session } = await open()
    desk.ws!.terminate()
    await waitFor(async () => (await back()).status === 503)
    await hub.store.db.execute(sql)
    desk.got = []
    desk.dial()
    await waitFor(() => desk.shell === null)
    expect(desk.got.map((m) => m.t)).toEqual(['TERMINAL_END'])
    if (undo) await hub.store.db.execute(undo)
    await waitFor(async () => (await rows()).length === 0)
    expect((await said(session)).find(([kind]) => kind === 'close')).toEqual(['close', reason])
  }
}, 60_000)

test('a shell waits while the hub has no way to it or the machine\'s own switch is off, and goes on once both are right', async () => {
  for (const [off, on] of [
    [() => { hub.terminal.hasWay = () => false }, () => { delete (hub.terminal as { hasWay?: unknown }).hasWay }],
    [() => desk.hello(['terminal-switch', 'terminal-keep']), () => desk.hello()],
  ] as const) {
    await open()
    desk.ws!.terminate()
    await waitFor(async () => (await back()).status === 503)
    await off()
    try {
      desk.got = []
      desk.dial()
      await waitFor(() => desk.ws!.readyState === 1)
      await new Promise((r) => setTimeout(r, 400))
      expect(desk.got).toEqual([])
      expect((await back()).status).toBe(503)
    } finally { await on() }
    await waitFor(() => desk.got.some((m) => m.t === 'TERMINAL_KEPT'))
  }
}, 60_000)

test('at a hub whose own browser is open without a sign-in the shell goes on for the paired device alone', async () => {
  const { session } = await open()
  hub.options.config.localAccess = 'open'
  try {
    desk.ws!.terminate()
    await waitFor(async () => (await back()).status === 503)
    desk.got = []
    desk.dial()
    await waitFor(() => desk.got.some((m) => m.t === 'TERMINAL_KEPT'))
    const at = `http://localhost:${hub.port}`, headers = { origin: at, 'content-type': 'application/json' }
    const cookie = (await fetch(`${at}/client/auth/local`, { method: 'POST', headers, body: '{}' })).headers.get('set-cookie')!.split(';')[0]!
    const here = await fetch(`${at}${url()}/back`, { method: 'POST', headers: { ...headers, cookie }, body: '{}' })
    expect([here.status, await here.text()]).toEqual([409, expect.stringContaining('not_private')])
    const again = await back()
    expect([again.status, again.json().session]).toEqual([200, session])
  } finally { hub.options.config.localAccess = undefined }
})

test('a device that is somebody else\'s by then does not get the shell back', async () => {
  const { session } = await open()
  desk.ws!.terminate()
  await waitFor(async () => (await back()).status === 503)
  const whose = hub.userOf
  hub.userOf = (device) => (device.name === 'laptop' ? '1' : whose.call(hub, device))
  try {
    desk.dial()
    await waitFor(() => desk.shell === null)
    await waitFor(async () => (await rows()).length === 0)
  } finally { hub.userOf = whose }
  expect((await said(session)).find(([kind]) => kind === 'close')).toEqual(['close', "The device is no longer the owner's"])
})

test('a shell taken back in the middle of a look keeps its new secret in the row', async () => {
  await open()
  const look = hub.store.getDevice, held = Promise.withResolvers<void>()
  let looks = 0
  hub.store.getDevice = async function (...args) { if (++looks === 1) await held.promise; return look.apply(this, args) }
  try {
    const swept = hub.terminal.sweep()
    await waitFor(() => looks === 1)
    desk.ws!.terminate()
    await waitFor(async () => (await rows())[0]!['left_at'] !== null)
    desk.dial()
    await waitFor(() => desk.got.some((m) => m.t === 'TERMINAL_KEPT'))
    held.resolve()
    await swept
    expect((await rows())[0]!['keep']).toBe(crypto.createHash('sha256').update(desk.shell!.keep!).digest('hex'))
  } finally { held.resolve(); hub.store.getDevice = look }
})

test('a hub that goes takes no shell back', async () => {
  await open()
  await hub.terminal.stop()
  await waitFor(() => desk.ws!.readyState === 3)
  desk.dial()
  await waitFor(() => desk.ws!.readyState === 3)
  expect(desk.got.map((m) => m.t)).toEqual(['TERMINAL_OPEN'])
  expect(await rows()).toHaveLength(1)
  await stop()
  await start()
  await desk.offline()
  await desk.online()
  desk.dial()
  await waitFor(() => desk.got.some((m) => m.t === 'TERMINAL_KEPT'))
}, 60_000)

test('a new shell while one is held ends that one, and their numbers are never the same', async () => {
  const first = await open()
  await stop()
  await start()
  await desk.offline()
  await desk.online()
  const second = await open()
  expect((await said(first.session))[0]).toEqual(['close', 'Taken over by a new session'])
  // It heard of the end of the old one before the new one began.
  expect(desk.got.map((m) => m.t).slice(-2)).toEqual(['TERMINAL_END', 'TERMINAL_OPEN'])
  second.s.ws.send(Buffer.from('new'))
  await waitFor(() => second.s.text().includes('echo:new'))
  // Taken back over a line, the next one after it has another number again.
  desk.ws!.terminate()
  await waitFor(async () => (await back()).status === 503)
  desk.dial()
  await waitFor(async () => (await back()).status === 200)
  const num = desk.shell!.num
  await open()
  expect(desk.shell!.num).not.toBe(num)
}, 60_000)

test('gone for more than a minute it is over, and what ran until then is still written down', async () => {
  const { session } = await open()
  await stop()
  const clock = wallClockForward(KEEP_MS + 1000)
  try {
    await start()
    expect((await back()).status).toBe(404)
    expect((await priv(url())).json().session).toBeNull()
    desk.shell!.ended = 'away'
    desk.owed.push('make install')
    await desk.offline()
    await desk.online()
    desk.dial()
    await waitFor(async () => (await rows()).length === 0)
    expect(await said(session)).toEqual([['close', 'The line to the hub was gone for more than a minute'], ['command', 'make install'], ['open', null]])
  } finally { clock() }
}, 60_000)

test('the longer count of the two wins, and a clock that was set back takes nothing back', async () => {
  for (const [bend, reason] of [
    [() => { desk.awayMs = KEEP_MS + 1 }, 'The line to the hub was gone for more than a minute'],
    [() => { desk.shell!.typedAt -= 16 * 60_000 }, 'Ended after 15 minutes without input'],
    [() => { desk.shell!.openedAt -= 121 * 60_000 }, 'Ended after 2 hours'],
    [() => wallClockForward(-30_000), 'The clock of the hub was set back'],
  ] as const) {
    const { session } = await open()
    desk.ws!.terminate()
    await waitFor(async () => (await back()).status === 503)
    const clock = bend()
    try {
      desk.dial()
      await waitFor(() => desk.shell === null)
      await waitFor(async () => (await rows()).length === 0)
      expect((await said(session)).find(([kind]) => kind === 'close')).toEqual(['close', reason])
    } finally { clock?.(); desk.awayMs = 0 }
  }
}, 60_000)

test('a restart gives an app that is gone no new two minutes', async () => {
  const { session, s } = await open()
  s.ws.terminate()
  await waitFor(async () => (await priv(url())).json().session?.left === true)
  const clocks: Array<() => void> = []
  try {
    for (const taken of [true, true, false]) {
      await stop()
      clocks.push(wallClockForward(50_000))
      await start()
      await desk.offline()
      await desk.online()
      desk.got = []
      desk.dial()
      await waitFor(() => desk.got.some((m) => m.t === (taken ? 'TERMINAL_KEPT' : 'TERMINAL_END')))
    }
    expect(desk.shell).toBeNull()
    await waitFor(async () => (await said(session))[0]![0] === 'close')
    expect((await said(session))[0]).toEqual(['close', 'The app was away for two minutes'])
  } finally { for (const clock of clocks.reverse()) clock() }
}, 90_000)

test('a bot that cannot hold a shell: a restart ends it, and says so in the history, after a crash too', async () => {
  desk.features = ['terminal', 'terminal-switch']
  await desk.hello()
  const first = await open()
  await stop()
  expect(first.s.got.some((g) => typeof g === 'string' && g.includes('The hub is restarting'))).toBe(true)
  await start()
  expect((await said(first.session))[0]).toEqual(['close', 'The hub is restarting'])
  await desk.offline()
  await desk.online()
  await desk.hello()
  const second = await open()
  const left = (await rows())[0]! as unknown as Record<string, string>
  await stop()
  // As a crash leaves it.
  await start()
  await hub.store.db.execute({ sql: 'INSERT INTO terminal_open (session, machine, device_id, device, user_id, keep, opened_at, input_at, heard_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)', args: ['crashed', 'desk', left['device_id']!, 'laptop', left['user_id']!, left['opened_at']!, left['input_at']!, left['heard_at']!] })
  await stop()
  await start()
  expect(await said('crashed')).toEqual([['close', 'The hub stopped']])
  expect(await rows()).toEqual([])
  expect(second.session).not.toBe(first.session)
}, 60_000)
