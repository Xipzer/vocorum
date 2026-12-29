// The terminal per machine (src/terminal.ts) and the Dashboard's machine numbers and Kimaki log
// (src/machine-live.ts): owner only, over the private listener, two switches, a confirm per
// session, bytes relayed and never kept, commands recorded masked, and the limits that end a session.
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { APP_APPROVE_PREFIX, APP_LOGIN_PREFIX, HttpError } from '../src/auth.ts'
import type { Viewer } from '../src/client-api.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { StepUp } from '../src/step-up.ts'
import { AWAY_MS, IDLE_MS, TOTAL_MS } from '../src/terminal.ts'
import { typed as isTyped } from '../src/terminal-typed.ts'
import { LOGIN, memberDevice, startTestHub, waitFor, wallClockForward } from './helpers.ts'

const MACHINE = 'desk'
let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let token = '', botToken = ''
let keyId = ''
let approval: crypto.KeyObject
let bot: Client<true>
let relay: WebSocket | null = null
const dispatches: Array<{ t: string; d: Record<string, unknown> }> = []
// What the fake machine's shell saw, per session number.
const typed = new Map<number, string>()

// The machine turns its own switch when it is told to; what it says of its services.
let answers = true
let serving: unknown = {}

type Reply = { status: number; json: () => any }
const priv = (path: string, { method = 'GET', json, bearer = token, cookie }: { method?: string; json?: unknown; bearer?: string; cookie?: string } = {}): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const port = hub.privateListener!.port
    const body = json === undefined ? undefined : JSON.stringify(json)
    const req = https.request({ host: '127.0.0.1', port, path, method, servername: 'hub.home.arpa', rejectUnauthorized: false, headers: { host: `hub.home.arpa:${port}`, ...(cookie ? { cookie, origin: `https://hub.home.arpa:${port}` } : { authorization: `Bearer ${bearer}` }), ...(body && { 'content-type': 'application/json' }) } }, (res) => {
      let text = ''
      res.on('data', (c) => (text += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: () => JSON.parse(text) }))
    })
    req.on('error', reject)
    req.end(body)
  })
const local = (path: string, init: { method?: string; json?: unknown } = {}) =>
  fetch(`${hub.localUrl}${path}`, { method: init.method ?? 'GET', headers: { 'tailscale-user-login': LOGIN, authorization: `Bearer ${token}`, ...(init.json !== undefined && { 'content-type': 'application/json' }) }, body: init.json === undefined ? undefined : JSON.stringify(init.json) })
const botCall = (path: string, method: string, body: unknown) => fetch(`${hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

// A confirm with the app's key behind Touch ID / Windows Hello, for this purpose.
async function confirm(action: 'switch' | 'open') {
  const opts = (await priv(`/client/machines/${MACHINE}/terminal/confirm`, { method: 'POST', json: { action } })).json()
  const signature = crypto.sign('sha256', Buffer.from(`${APP_APPROVE_PREFIX}\n${opts.challenge}\n${opts.purpose}\n${keyId}`), { key: approval, dsaEncoding: 'der' }).toString('base64url')
  return { challengeId: opts.challengeId, keyId, signature }
}

function stream(session: string, streamToken: string, bearer = token) {
  const port = hub.privateListener!.port
  const ws = new WebSocket(`wss://127.0.0.1:${port}/client/terminal?session=${session}&token=${streamToken}`, { servername: 'hub.home.arpa', rejectUnauthorized: false, headers: { host: `hub.home.arpa:${port}`, authorization: `Bearer ${bearer}` } } as WebSocket.ClientOptions)
  const got: Array<Buffer | string> = []
  ws.on('message', (raw, binary) => got.push(binary ? Buffer.from(raw as Buffer) : String(raw)))
  return { ws, got, text: () => got.filter((g) => Buffer.isBuffer(g)).map(String).join('') }
}

// An app of his: a device key and an approval key behind Windows Hello.
async function app(name: string) {
  const device = crypto.generateKeyPairSync('ed25519')
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = pair.publicKey.export({ format: 'jwk' })
  const approvalKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url')
  const post = (path: string, json: unknown) => fetch(`${hub.localUrl}${path}`, { method: 'POST', headers: { 'tailscale-user-login': LOGIN, 'content-type': 'application/json' }, body: JSON.stringify(json) }).then((r) => r.json() as Promise<any>)
  const keyId = (await post('/client/auth/app/register', { code: await hub.store.createPairing(name), publicKey: device.publicKey.export({ format: 'jwk' }).x, approvalKey })).keyId
  const { challengeId, challenge } = await post('/client/auth/app/challenge', {})
  const token = (await post('/client/auth/app/login', { challengeId, keyId, signature: crypto.sign(null, Buffer.from(`${APP_LOGIN_PREFIX}\n${challenge}\n${keyId}`), device.privateKey).toString('base64url') })).token
  return { keyId, token, approval: pair.privateKey }
}

beforeAll(async () => {
  t = await startTestHub()
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web` })
  await hub.start()
  ;({ keyId, token, approval } = await app('desktop app'))
  // The machine's bot: on the gateway, and a fake shell behind the relay that echoes and runs.
  const minted = await hub.store.addBot(MACHINE)
  botToken = `${minted.clientId}:${minted.secret}`
  await hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api` } }) as Client<true>
  bot.on('raw', (p: { t: string; d: Record<string, unknown> }) => {
    if (!['TERMINAL_RELAY', 'MACHINE_STATS', 'MACHINE_LOG', 'MACHINE_SERVICES', 'TERMINAL_SWITCH'].includes(p.t)) return
    dispatches.push(p)
    if (p.t === 'TERMINAL_RELAY') openRelay()
    if (p.t === 'TERMINAL_SWITCH' && answers) void botCall('/hub/hello', 'POST', { features: ['terminal-switch', 'machine-stats', 'machine-log', ...(p.d['on'] ? ['terminal'] : [])] })
    if (p.t === 'MACHINE_SERVICES') void botCall(`/hub/machines/services/${p.d['request']}`, 'PUT', serving)
    if (p.t === 'MACHINE_LOG') void botCall(`/hub/machines/log/${p.d['request']}`, 'PUT', { lines: [{ at: 1, level: 'info', text: 'started' }, { at: 2, level: 'warn', text: 'export OPENAI_API_KEY=sk-proj-abcdef0123456789abcdef0123456789' }] })
  })
  const ready = once(bot, 'clientReady')
  await bot.login(botToken)
  await ready
}, 60_000)

function openRelay() {
  relay = new WebSocket(`ws://127.0.0.1:${hub.port}/hub/terminal/relay`, { headers: { authorization: `Bot ${botToken}` } })
  relay.on('message', (raw, binary) => {
    if (binary) {
      const b = raw as Buffer
      const num = b.readUInt32BE(0)
      const input = b.subarray(4).toString()
      typed.set(num, (typed.get(num) ?? '') + input)
      // Echo, and on Enter report the command the shell ran.
      const out = Buffer.concat([b.subarray(0, 4), Buffer.from(`echo:${input}`)])
      relay!.send(out)
      if (input.endsWith('\r')) relay!.send(JSON.stringify({ t: 'TERMINAL_COMMAND', d: { session: num, line: typed.get(num)!.trim().split('\r').at(-1) } }))
      return
    }
    const m = JSON.parse(String(raw)) as { t: string; d: { session: number } }
    if (m.t === 'TERMINAL_OPEN') {
      relay!.send(JSON.stringify({ t: 'TERMINAL_READY', d: { session: m.d.session } }))
      const prompt = Buffer.alloc(4 + 2)
      prompt.writeUInt32BE(m.d.session, 0)
      prompt.write('$ ', 4)
      relay!.send(prompt)
    }
    if (m.t === 'TERMINAL_END') typed.set(m.d.session, (typed.get(m.d.session) ?? '') + '<killed>')
  })
}

afterAll(async () => {
  relay?.close()
  await bot?.destroy()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test('a hub has no terminal until he turns it on with a confirm, also for a machine whose own switch is on', async () => {
  const state = async () => (await priv(url)).json()
  await botCall('/hub/hello', 'POST', { features: ['terminal'] })
  expect(await state()).toMatchObject({ hub_on: false, machine_on: true })
  expect((await openWith(await confirm('open'))).json()).toMatchObject({ reason: 'hub_off' })
  expect((await priv(url, { method: 'PUT', json: { on: true } })).status).toBe(400)
  const forged = { ...(await confirm('switch')), signature: (await confirm('switch')).signature }
  expect((await priv(url, { method: 'PUT', json: { on: true, ...forged } })).status).toBeGreaterThanOrEqual(400)
  expect(await state()).toMatchObject({ hub_on: false, session: null })
  await botCall('/hub/hello', 'POST', { features: [] })
})

test('both switches and the private network decide; a confirm turns the hub switch on', async () => {
  expect((await priv(`/client/machines/${MACHINE}/terminal`)).json()).toMatchObject({ hub_on: false, machine_on: false, level_ok: true, session: null })
  // Not over the private listener: refused.
  const off = await local(`/client/machines/${MACHINE}/terminal/confirm`, { method: 'POST', json: { action: 'switch' } })
  expect([off.status, ((await off.json()) as { reason?: string }).reason]).toEqual([409, 'not_private'])
  // On needs a confirm for that purpose; one for opening does not do.
  expect((await priv(`/client/machines/${MACHINE}/terminal`, { method: 'PUT', json: { on: true, ...(await confirm('open')) } })).status).toBe(400)
  expect((await priv(`/client/machines/${MACHINE}/terminal`, { method: 'PUT', json: { on: true, ...(await confirm('switch')) } })).json()).toMatchObject({ hub_on: true, machine_on: false })
  // The machine's own switch is off: nothing opens.
  expect((await priv(`/client/machines/${MACHINE}/terminal/open`, { method: 'POST', json: { ...(await confirm('open')), cols: 80, rows: 24 } })).json()).toMatchObject({ reason: 'machine_off' })
  expect(await (await botCall('/hub/hello', 'POST', { features: ['terminal', 'machine-stats', 'machine-log'] })).json()).toMatchObject({ features: ['terminal', 'machine-stats', 'machine-log'] })
  expect((await priv(`/client/machines/${MACHINE}/terminal`)).json()).toMatchObject({ hub_on: true, machine_on: true })
  expect((await priv('/client/machines/nowhere/terminal')).status).toBe(404)
})

test('a session: one confirm, bytes both ways and kept nowhere, commands recorded masked, ended from the app', async () => {
  const opened = await priv(`/client/machines/${MACHINE}/terminal/open`, { method: 'POST', json: { ...(await confirm('open')), cols: 100, rows: 30 } })
  expect(opened.status).toBe(200)
  const { session, token: streamToken } = opened.json()
  // The confirm is good once.
  const s = stream(session, streamToken)
  await once(s.ws, 'open')
  await waitFor(() => s.text().includes('$ '))
  s.ws.send(Buffer.from('ls\r'))
  s.ws.send(Buffer.from('export OPENAI_API_KEY=sk-proj-abcdef0123456789abcdef0123456789\r'))
  await waitFor(() => s.text().includes('echo:ls\r'))
  // The stream token is spent: a second socket is refused.
  const again = stream(session, streamToken)
  await expect(once(again.ws, 'open')).rejects.toBeTruthy()
  expect((await priv(`/client/machines/${MACHINE}/terminal`)).json().session).toMatchObject({ device: 'desktop app' })
  await waitFor(async () => (await priv(`/client/machines/${MACHINE}/terminal/history`)).json().entries.filter((e: { kind: string }) => e.kind === 'command').length === 2)
  expect((await priv(`/client/machines/${MACHINE}/terminal/close`, { method: 'POST', json: {} })).json().session).toBeNull()
  await waitFor(() => s.got.some((g) => typeof g === 'string' && g.includes('"end"')))
  await waitFor(() => [...typed.values()].some((v) => v.includes('<killed>')))
  const entries = (await priv(`/client/machines/${MACHINE}/terminal/history`)).json().entries as Array<{ kind: string; text: string | null; device: string }>
  expect(entries.map((e) => e.kind)).toEqual(['close', 'command', 'command', 'open'])
  expect(entries[2]!.text).toBe('ls')
  expect(entries[1]!.text).not.toContain('sk-proj-abcdef')
  expect(entries[3]!.device).toBe('desktop app')
  // Nothing of the stream is stored: the audit holds only its rows.
  const stored = JSON.stringify((await hub.store.db.execute('SELECT * FROM terminal_audit')).rows)
  expect(stored).not.toContain('echo:')
})

test('the app that went finds its shell again for two minutes, with what it showed; no other device does, and later it is over', async () => {
  const url = `/client/machines/${MACHINE}/terminal`
  const opened = (await priv(`${url}/open`, { method: 'POST', json: { ...(await confirm('open')), cols: 80, rows: 24 } })).json()
  let s = stream(opened.session, opened.token)
  await once(s.ws, 'open')
  s.ws.send(Buffer.from('make\r'))
  await waitFor(() => s.text().includes('echo:make'))
  // It goes without a word, as a phone put away or a reload does.
  s.ws.terminate()
  await waitFor(async () => (await priv(url)).json().session?.left === true)
  // Not over this computer's own address, and not for another device of his.
  expect((await (await local(`${url}/back`, { method: 'POST', json: {} })).json() as { reason?: string }).reason).toBe('not_private')
  const tablet = (await app('tablet')).token
  expect((await priv(`${url}/back`, { method: 'POST', json: {}, bearer: tablet })).status).toBe(404)
  expect((await priv(url, { bearer: tablet })).json().session).toMatchObject({ device: 'desktop app' })
  expect((await priv(url, { bearer: tablet })).json().session).not.toHaveProperty('left')
  const back = (await priv(`${url}/back`, { method: 'POST', json: {} })).json()
  expect(back.session).toBe(opened.session)
  expect(back.open_ms).toBeGreaterThan(0)
  // The first token is spent and stays so.
  await expect(once(stream(opened.session, opened.token).ws, 'open')).rejects.toBeTruthy()
  s = stream(back.session, back.token)
  await waitFor(() => s.text().includes('$ ') && s.text().includes('echo:make'))
  s.ws.send(Buffer.from('q'))
  await waitFor(() => s.text().includes('echo:q'))
  expect((await priv(url)).json().session).not.toHaveProperty('left')
  // Asked for while its old stream still looks open (a phone that changed networks): the old one is cut, the shell goes on.
  const again = (await priv(`${url}/back`, { method: 'POST', json: {} })).json()
  await waitFor(() => s.ws.readyState === 3)
  s = stream(again.session, again.token)
  await once(s.ws, 'open')
  // Two minutes and it is over; so it is said to the one who asks.
  s.ws.terminate()
  await waitFor(async () => (await priv(url)).json().session?.left === true)
  await hub.terminal.sweep(performance.now() + AWAY_MS - 5000)
  expect((await priv(url)).json().session).not.toBeNull()
  await hub.terminal.sweep(performance.now() + AWAY_MS + 1000)
  expect((await priv(url)).json().session).toBeNull()
  expect((await priv(`${url}/back`, { method: 'POST', json: {} })).status).toBe(404)
  const entries = (await priv(`${url}/history`)).json().entries as Array<{ kind: string; text: string | null }>
  expect(entries.slice(0, 5).map((e) => [e.kind, e.text])).toEqual([['close', 'The app was away for two minutes'], ['open', 'back'], ['open', 'back'], ['command', 'make'], ['open', null]])
})

// A time sync that sets the wall clock forward is not time gone by (clock-step.test.ts).
test('a wall clock set forward keeps a confirm its five minutes and ends no session as idle', async () => {
  const confirmed = await confirm('open')
  const back = wallClockForward(16 * 60_000)
  try {
    const opened = await priv(`/client/machines/${MACHINE}/terminal/open`, { method: 'POST', json: { ...confirmed, cols: 80, rows: 24 } })
    expect(opened.status).toBe(200)
    const { session, token: st } = opened.json()
    const s = stream(session, st)
    await once(s.ws, 'open')
    await hub.terminal.sweep()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(s.got.filter((g) => typeof g === 'string' && g.includes('"end"'))).toEqual([])
  } finally {
    back()
  }
})

test('limits: idle, total, a takeover, and the switch going off end a session', async () => {
  const open = async () => {
    const { session, token: st } = (await priv(`/client/machines/${MACHINE}/terminal/open`, { method: 'POST', json: { ...(await confirm('open')), cols: 80, rows: 24 } })).json()
    const s = stream(session, st)
    await once(s.ws, 'open')
    return s
  }
  const ended = (s: ReturnType<typeof stream>) => waitFor(() => s.got.find((g) => typeof g === 'string' && g.includes('"end"')) as string)
  let s = await open()
  await hub.terminal.sweep(performance.now() + IDLE_MS + 1000)
  expect(await ended(s)).toContain('15 minutes')
  s = await open()
  s.ws.send(Buffer.from('x'))
  const total = performance.now() + TOTAL_MS + 1000
  await hub.terminal.sweep(total)
  expect(await ended(s)).toMatch(/15 minutes|2 hours/)
  // A second confirm takes the machine over.
  s = await open()
  const second = await open()
  expect(await ended(s)).toContain('Taken over')
  // The hub switch off ends it at once; open is then refused.
  expect((await priv(`/client/machines/${MACHINE}/terminal`, { method: 'PUT', json: { on: false } })).json()).toMatchObject({ hub_on: false, session: null })
  expect(await ended(second)).toContain('turned off')
  expect((await priv(`/client/machines/${MACHINE}/terminal/open`, { method: 'POST', json: { ...(await confirm('open')), cols: 80, rows: 24 } })).status).toBe(409)
})

test('machine numbers are sampled only while someone looks; the log comes masked', async () => {
  expect((await priv('/client/state')).json().features).toEqual(expect.arrayContaining(['machine-stats', 'machine-log', 'terminal']))
  dispatches.length = 0
  // The first look asks for numbers at once and has them; from then on they come every ten seconds.
  const look = priv('/client/machines/live')
  await waitFor(() => dispatches.some((d) => d.t === 'MACHINE_STATS' && d.d['every_s'] === 1))
  expect((await botCall('/hub/machines/stats', 'PUT', { cpu: [12.5, 40], mem: { used: 4e9, total: 16e9 }, disk: { used: 1e11, total: 5e11 } })).status).toBe(200)
  expect((await look).json().machines).toMatchObject([{ name: MACHINE, cpu: [12.5, 40] }])
  await waitFor(() => dispatches.some((d) => d.t === 'MACHINE_STATS' && d.d['every_s'] === 10))
  expect((await botCall('/hub/machines/stats', 'PUT', { cpu: [120], mem: { used: 1, total: 2 }, disk: { used: 1, total: 2 } })).status).toBe(400)
  const live = (await priv('/client/machines/live')).json()
  expect(live.machines).toEqual([{ name: MACHINE, cpu: [12.5, 40], mem: { used: 4e9, total: 16e9 }, disk: { used: 1e11, total: 5e11 }, at: expect.any(Number) }])
  // Numbers from an earlier visit are not the machine's any more.
  const back = wallClockForward(31_000)
  try { expect((await priv('/client/machines/live')).json()).toEqual({ every_s: 10, machines: [] }) } finally { back() }
  const log = (await priv(`/client/machines/${MACHINE}/log`)).json()
  expect(log.lines[0]).toEqual({ at: 1, level: 'info', text: 'started' })
  expect(log.lines[1].text).not.toContain('sk-proj-abcdef')
  expect((await botCall('/hub/machines/log/unknown', 'PUT', { lines: [] })).status).toBe(404)
})

test("a machine's services are there to look at: only known fields, masked, and nothing to turn", async () => {
  const url = `/client/machines/${MACHINE}/services`
  await botCall('/hub/hello', 'POST', { features: ['terminal'] })
  expect((await priv(url)).status).toBe(409)
  await botCall('/hub/hello', 'POST', { features: ['terminal', 'machine-services'] })
  const since = '2026-12-20T10:00:00.000Z'
  serving = { services: [
    { unit: 'shop-api.service', description: 'Orders\nand stock', status: 'running', since, memory: 41e7, restarts: 0, error: null, environment: 'A=1', command: 'node' },
    { unit: 'feed.service', description: 'Prices', status: 'failed', since: 'x', memory: -1, restarts: 3, error: 'login with API_KEY=Zq7Zq7Zq7Zq7Zq7Zq7Zq7Zq7 failed' },
  ] }
  const { services } = (await priv(url)).json()
  expect(services[0]).toEqual({ unit: 'shop-api.service', description: 'Orders and stock', status: 'running', since, memory: 41e7, restarts: 0, error: null })
  expect(services[1]).toMatchObject({ unit: 'feed.service', since: null, memory: null, restarts: 3 })
  expect(services[1].error).not.toContain('Zq7')
  serving = { error: 'unavailable' }
  // It cannot tell: not a list with nothing in it.
  expect((await priv(url)).json()).toMatchObject({ reason: 'cannot_tell' })
  expect((await priv(url)).status).toBe(409)
  for (const method of ['POST', 'PUT', 'DELETE']) expect((await priv(url, { method, json: {} })).status, method).toBeGreaterThanOrEqual(400)
  expect((await botCall('/hub/machines/services/unknown', 'PUT', { services: [] })).status).toBe(404)
  const away = await priv('/client/machines/nowhere/services')
  expect([away.status, away.json().reason]).toEqual([409, undefined])
})

test("the machine's own switch turns with the hub's, after the same confirm; one that does not turn is said", async () => {
  const url = `/client/machines/${MACHINE}/terminal`
  const put = async (json: object) => priv(url, { method: 'PUT', json })
  const turned = () => dispatches.filter((d) => d.t === 'TERMINAL_SWITCH').map((d) => d.d['on'])
  await put({ on: false })
  await botCall('/hub/hello', 'POST', { features: ['terminal-switch'] })
  dispatches.length = 0
  expect((await priv(url)).json()).toMatchObject({ hub_on: false, machine_on: false, switches: true })
  // Without the confirm for it, nothing is said to the machine.
  expect((await put({ on: true })).status).toBeGreaterThanOrEqual(400)
  expect((await put({ on: true, ...(await confirm('open')) })).status).toBe(400)
  expect(turned()).toEqual([])
  expect((await put({ on: true, ...(await confirm('switch')) })).json()).toMatchObject({ hub_on: true, machine_on: true })
  expect((await put({ on: false })).json()).toMatchObject({ hub_on: false, machine_on: false })
  expect(turned()).toEqual([true, false])
  // Each press by a name and a time of its own, so that the machine takes none twice or late.
  const presses = dispatches.filter((d) => d.t === 'TERMINAL_SWITCH').map((d) => d.d)
  expect(new Set(presses.map((d) => d['request'])).size).toBe(2)
  for (const d of presses) expect(Math.abs(Date.now() - (d['at'] as number))).toBeLessThan(60_000)
  answers = false
  const told = vi.spyOn(hub.events, 'send')
  try {
    const late = await put({ on: true, ...(await confirm('switch')) })
    expect([late.status, late.json().error]).toEqual([504, 'The machine did not turn its terminal on'])
    // The hub's own switch is on now: his other devices are told.
    expect(told.mock.calls.filter(([type]) => type === 'TERMINAL_UPDATE')).toHaveLength(1)
  } finally { answers = true; told.mockRestore() }
  expect((await priv(url)).json()).toMatchObject({ machine_on: false })
  // The hub was just started again, and the machine is back some seconds after it.
  const hellos = (hub.queues as unknown as { hellos: Map<string, unknown> }).hellos
  const gone = () => { hellos.delete(MACHINE); dispatches.length = 0 }
  await put({ on: false })
  gone()
  const back = setTimeout(() => void botCall('/hub/hello', 'POST', { features: ['terminal-switch'] }), 700)
  expect((await put({ on: true, ...(await confirm('switch')) })).json()).toMatchObject({ hub_on: true, machine_on: true })
  clearTimeout(back)
  expect(turned()).toEqual([true])
  // Off at once, whether it is there or not.
  gone()
  expect((await put({ on: false })).status).toBe(200)
  const never = await put({ on: true, ...(await confirm('switch')) })
  expect([never.status, never.json().error, turned()]).toEqual([504, 'This computer is not connected right now. Try again once it is.', []])
  // One whose switch cannot be turned from here is not waited for.
  await botCall('/hub/hello', 'POST', { features: ['machine-stats'] })
  expect((await put({ on: true, ...(await confirm('switch')) })).json()).toMatchObject({ hub_on: true, machine_on: false, switches: false })
}, 60_000)

// One rule at a time with all else in order: take its check out of the hub and its test here fails.
const url = `/client/machines/${MACHINE}/terminal`
const openWith = (json: object) => priv(`${url}/open`, { method: 'POST', json: { cols: 80, rows: 24, ...json } })
async function ready() {
  await botCall('/hub/hello', 'POST', { features: ['terminal'] })
  if (!(await priv(url)).json().hub_on) expect((await priv(url, { method: 'PUT', json: { on: true, ...(await confirm('switch')) } })).status).toBe(200)
  await priv(`${url}/close`, { method: 'POST', json: {} })
}
async function shell() {
  const { session, token: st } = (await openWith(await confirm('open'))).json()
  const s = stream(session, st)
  await once(s.ws, 'open')
  return { ...s, session: session as string, ended: () => waitFor(() => s.got.find((g) => typeof g === 'string' && g.includes('"end"')) as string) }
}
const refused = (ws: WebSocket) => new Promise<string>((resolve) => { ws.on('error', (e) => resolve(e.message)); ws.on('open', () => resolve('it opened')) })

test('no shell without a confirm of its own: none, one that was used, an old one, another device\'s, another computer\'s', async () => {
  await ready()
  // What the hub asked `bearer` about `machine`, signed with the key of the desktop app.
  const asked = async (machine: string, bearer = token) => {
    const o = (await priv(`/client/machines/${machine}/terminal/confirm`, { method: 'POST', json: { action: 'open' }, bearer })).json()
    return { challengeId: o.challengeId as string, keyId, signature: crypto.sign('sha256', Buffer.from(`${APP_APPROVE_PREFIX}\n${o.challenge}\n${o.purpose}\n${keyId}`), { key: approval, dsaEncoding: 'der' }).toString('base64url') }
  }
  expect((await openWith({})).status).toBe(400)
  const used = await asked(MACHINE)
  expect((await openWith(used)).status).toBe(200)
  await priv(`${url}/close`, { method: 'POST', json: {} })
  expect((await openWith(used)).status).toBe(400)
  const old = await asked(MACHINE)
  hub.stepUp['challenges'].get(old.challengeId)!.at -= 5 * 60_000 + 1000
  expect((await openWith(old)).status).toBe(400)
  expect((await openWith(await asked(MACHINE, (await app('tablet two')).token))).status).toBe(400)
  await hub.store.addBot('shelf')
  await hub.reload()
  expect((await openWith(await asked('shelf'))).status).toBe(400)
  expect((await priv(url)).json().session).toBeNull()
})

// An app signs the purpose itself. A passkey in a browser does not, so there this one check is all there is.
test('a passkey in a browser confirms the one thing it was asked for', async () => {
  const login = vi.fn(async () => ({ device: { id: 'laptop' } })), origin = 'https://hub.home.arpa'
  const step = new StepUp({ auth: { loginOptions: async () => ({ challengeId: 'one' }), login } } as unknown as Hub)
  const v = { device: { id: 'laptop', kind: 'browser' } } as unknown as Viewer
  await step.options(v, 'terminal:desk', origin)
  await expect(step.confirmed(v, 'terminal-switch:desk', { challengeId: 'one' }, origin)).rejects.toMatchObject({ status: 400 })
  expect(login).not.toHaveBeenCalled()
  await step.options(v, 'terminal:desk', origin)
  await step.confirmed(v, 'terminal:desk', { challengeId: 'one' }, origin)
})

test("over this computer's own address nothing opens, turns or streams, also with a good confirm and a good token", async () => {
  await ready()
  const reason = async (r: Response) => [r.status, ((await r.json()) as { reason?: string }).reason]
  expect(await reason(await local(`${url}/open`, { method: 'POST', json: { ...(await confirm('open')), cols: 80, rows: 24 } }))).toEqual([409, 'not_private'])
  expect(await reason(await local(url, { method: 'PUT', json: { on: false } }))).toEqual([409, 'not_private'])
  const o = (await openWith(await confirm('open'))).json()
  expect(await refused(new WebSocket(`ws://127.0.0.1:${hub.port}/client/terminal?session=${o.session}&token=${o.token}`, { headers: { authorization: `Bearer ${token}`, 'tailscale-user-login': LOGIN } }))).toContain('403')
  // Nor for another device of his, which has the token; that one is still good for the first.
  expect(await refused(stream(o.session, o.token, (await app('tablet three')).token).ws)).toContain('403')
  await once(stream(o.session, o.token).ws, 'open')
})

test('the stream asks what every request is asked: the account behind the network, and the page it comes from', async () => {
  await ready()
  const o = (await openWith(await confirm('open'))).json()
  const account = vi.spyOn(hub, 'checkHuman').mockRejectedValue(new HttpError(403, 'Another account'))
  try { expect(await refused(stream(o.session, o.token).ws)).toContain('403') } finally { account.mockRestore() }
  // A browser names the page. With no cookie of a device the hub's own page is told to sign in, any other is refused before that.
  const { port } = hub.privateListener!
  const from = (origin: string) => refused(new WebSocket(`wss://127.0.0.1:${port}/client/terminal?session=${o.session}&token=${o.token}`, { servername: 'hub.home.arpa', rejectUnauthorized: false, headers: { host: `hub.home.arpa:${port}`, origin } } as WebSocket.ClientOptions))
  expect(await from('https://example.com')).toContain('403')
  expect(await from(`https://hub.home.arpa:${port}`)).toContain('401')
  // Neither try has used the token up.
  await once(stream(o.session, o.token).ws, 'open')
})

test('a Windows computer is known as one: the hub\'s own, and one that was added; what says it has a terminal is believed', async () => {
  const missing = async (machine: string) => (await priv(`/client/machines/${machine}/terminal`)).json().missing
  const { clientId } = await hub.store.addBot('den')
  await hub.reload()
  expect(await missing('den')).toBeUndefined()
  const line = (system: string) => hub.store.db.execute({ sql: "INSERT OR REPLACE INTO computer_lines (id, code_hash, made_at, made_on, expires_at, used_at, machine, client_id, system) VALUES ('den', 'x', 1, 'x', 1, 1, 'den', ?, ?)", args: [clientId, system] })
  await line('Linux')
  expect(await missing('den')).toBeUndefined()
  await line('Windows')
  expect(await missing('den')).toBe('windows')
  // Its own word counts first: it is said at each hello.
  await botCall('/hub/hello', 'POST', { features: [], system: 'win32' })
  expect(await missing(MACHINE)).toBe('windows')
  await botCall('/hub/hello', 'POST', { features: [], system: 'darwin' })
  expect(await missing(MACHINE)).toBeUndefined()
  const here = vi.spyOn(hub.computerStates, 'isHere').mockImplementation((m) => m === MACHINE), platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    await botCall('/hub/hello', 'POST', { features: [] })
    expect(await missing(MACHINE)).toBeUndefined()
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    expect(await missing(MACHINE)).toBe('windows')
    await botCall('/hub/hello', 'POST', { features: ['terminal-switch'] })
    expect(await missing(MACHINE)).toBeUndefined()
    // Its own reason goes before what its system is.
    await botCall('/hub/hello', 'POST', { features: ['terminal-lacks-locked'], system: 'win32' })
    expect(await missing(MACHINE)).toBe('locked')
  } finally {
    Object.defineProperty(process, 'platform', platform)
    here.mockRestore()
  }
})

test('only a key or a paste begins the 15 minutes anew, not what the screen answers a program, the focus or the mouse', async () => {
  const answers = ['\x1b[12;40R', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[0n', '\x1b[?2026;2$y', '\x1b[8;24;80t', '\x1b]11;rgb:1a1a/1b1b/1c1c\x1b\\', '\x1b]10;rgb:ffff/ffff/ffff\x07', '\x1bP1$r0m\x1b\\', '\x1b[?0u', '\x1b[I', '\x1b[O', '\x1b[<35;10;5M', '\x1b[<0;10;5m', '\x1b[M #%', '\x1b[32;10;5M']
  expect([...answers, answers.join(''), ''].filter(isTyped)).toEqual([])
  const keys = ['a', '\r', '\x1b', '\x03', '\x1b[A', '\x1bOP', '\x1b[1;5C', '\x1b[3~', '\x1b[Z', '\x1bb', 'é', '\x1b[200~ls\x1b[201~', '\x1b[200~\x1b[I\x1b[201~', '\x1b[Ia', 'R']
  expect(keys.filter((k) => !isTyped(k))).toEqual([])
  // Nor does a long paste that begins like an answer hold the hub: this took a minute.
  const began = performance.now()
  for (const like of ['\x1b]', '\x1b[', '\x1b[<', '\x1bP', '\x1b[?']) expect(isTyped(like + '1'.repeat(300_000))).toBe(true)
  expect(performance.now() - began).toBeLessThan(5000)
  await ready()
  const s = await shell(), held = hub.terminal['sessions'].get(s.session)!
  held.lastInput -= IDLE_MS - 5000
  const was = held.lastInput
  s.ws.send(Buffer.from(answers.join('')))
  // It is passed on all the same.
  await waitFor(() => s.text().includes('echo:\x1b[12;40R'))
  expect(held.lastInput).toBe(was)
  s.ws.send(Buffer.from('x'))
  await waitFor(() => s.text().includes('echo:x'))
  expect(held.lastInput).toBeGreaterThan(was)
})

test('a frame over 4 MB closes the stream it came on, not the shell; a paste of 3 MB goes through whole', async () => {
  await ready()
  const s = await shell(), num = hub.terminal['sessions'].get(s.session)!.num
  s.ws.on('error', () => {})
  s.ws.send(Buffer.alloc(3 * 1024 * 1024, 'p'))
  await waitFor(() => (typed.get(num) ?? '').length === 3 * 1024 * 1024)
  const closed = once(s.ws, 'close')
  s.ws.send(Buffer.alloc(4 * 1024 * 1024 + 1, 'q'))
  // The hub cuts the line right after it says why (1009): what is still on its way to it can take that word along (1006).
  expect([1009, 1006]).toContain((await closed)[0])
  expect(typed.get(num)).not.toContain('q')
  expect((await priv(url)).json().session).toMatchObject({ left: true })
})

test('what ran in one session is removed for good, in the file too, and the other sessions stay', async () => {
  await ready()
  const slip = 'made-up-slip-of-the-hand', files = () => ['hub.db', 'hub.db-wal'].map((f) => path.join(t.paths.root, f)).filter((f) => fs.existsSync(f)).some((f) => fs.readFileSync(f).includes(slip))
  const ran = async () => (await priv(`${url}/history`)).json().entries as Array<{ session: string; text: string | null }>
  const kept = await shell()
  kept.ws.send(Buffer.from('uptime\r'))
  await waitFor(async () => (await ran()).some((e) => e.session === kept.session && e.text === 'uptime'))
  const s = await shell()
  s.ws.send(Buffer.from(`${slip}\r`))
  await waitFor(async () => (await ran()).some((e) => e.text === slip))
  await priv(`${url}/close`, { method: 'POST', json: {} })
  expect(files()).toBe(true)
  // Of another machine it is not.
  expect((await priv(`/client/machines/shelf/terminal/history/${s.session}`, { method: 'DELETE' })).status).toBe(200)
  expect((await ran()).some((e) => e.session === s.session)).toBe(true)
  expect((await priv(`${url}/history/${s.session}`, { method: 'DELETE' })).status).toBe(200)
  expect((await ran()).filter((e) => e.session === s.session)).toEqual([])
  expect((await ran()).some((e) => e.session === kept.session && e.text === 'uptime')).toBe(true)
  await waitFor(() => !files())
})

test('another member of the hub, and a computer with its own credential, get no part of it', async () => {
  const { device } = await memberDevice(hub, 'sam')
  for (const [method, path] of [['GET', ''], ['PUT', ''], ['POST', '/confirm'], ['POST', '/open'], ['POST', '/back'], ['POST', '/close'], ['GET', '/history'], ['DELETE', '/history/any']] as const) {
    expect([method, path, (await device.fetch(url + path, { method, ...(method !== 'GET' && { json: { on: false, action: 'open' } }) })).status]).toEqual([method, path, 403])
    expect([method, path, (await fetch(hub.localUrl + url + path, { method, headers: { authorization: `Bot ${botToken}`, 'tailscale-user-login': LOGIN, 'content-type': 'application/json' }, ...(method !== 'GET' && { body: '{}' }) })).status]).toEqual([method, path, 401])
  }
})

test("the relay of another computer does nothing to this one's shell", async () => {
  const other = await hub.store.addBot('porch')
  await hub.reload()
  await ready()
  const s = await shell(), num = hub.terminal['sessions'].get(s.session)!.num
  const ws = new WebSocket(`ws://127.0.0.1:${hub.port}/hub/terminal/relay`, { headers: { authorization: `Bot ${other.clientId}:${other.secret}` } })
  await once(ws, 'open')
  const frame = Buffer.from('....from the porch')
  frame.writeUInt32BE(num, 0)
  ws.send(frame)
  ws.send(JSON.stringify({ t: 'TERMINAL_COMMAND', d: { session: num, line: 'ran on the porch' } }))
  ws.send(JSON.stringify({ t: 'TERMINAL_END', d: { session: num } }))
  // Answered once all of it was read.
  ws.ping()
  await once(ws, 'pong')
  s.ws.send(Buffer.from('still'))
  await waitFor(() => s.text().includes('echo:still'))
  expect(s.text()).not.toContain('porch')
  expect(JSON.stringify((await priv(`${url}/history`)).json())).not.toContain('porch')
  ws.close()
})

test('where the hub is open at its own computer, a paired device has its terminal and the browser that is open there has none', async () => {
  await ready()
  hub.options.config.localAccess = 'open'
  try {
    const s = await shell()
    s.ws.send(Buffer.from('x'))
    await waitFor(() => s.text().includes('echo:x'))
    await hub.terminal.sweep()
    expect((await priv(url)).json()).toMatchObject({ level_ok: true, session: { device: 'desktop app' } })

    // Its browser, in without a passkey: it sees how things stand and opens nothing, and it is not named as one that can confirm.
    const at = `http://localhost:${hub.port}`
    const cookie = (await fetch(`${at}/client/auth/local`, { method: 'POST', headers: { origin: at, 'content-type': 'application/json' }, body: '{}' })).headers.get('set-cookie')!.split(';')[0]!
    const there = (path: string, method = 'GET', json?: unknown) => fetch(`${at}${path}`, { method, headers: { cookie, origin: at, ...(json !== undefined && { 'content-type': 'application/json' }) }, ...(json !== undefined && { body: JSON.stringify(json) }) })
    expect(await (await there(url)).json()).toMatchObject({ hub_on: true, machine_on: true, level_ok: true })
    const state = (await (await there('/client/state')).json()) as { device: { id: string }; confirm_on: Array<{ id: string; name: string }> }
    expect(state.confirm_on.map((d) => d.name)).toContain('desktop app')
    expect(state.confirm_on.map((d) => d.id)).not.toContain(state.device.id)
    const tries = [['/confirm', 'POST', { action: 'open' }], ['/open', 'POST', { cols: 80, rows: 24 }], ['/back', 'POST', {}], ['', 'PUT', { on: true }]] as const
    for (const [path, method, json] of tries) {
      const no = await there(`${url}${path}`, method, json)
      expect([path, no.status, await no.json()]).toEqual([path, 409, expect.objectContaining({ reason: 'not_private' })])
    }
    // Nor does what that browser holds, brought to the private address by another program.
    const session = cookie.slice(cookie.indexOf('=') + 1)
    for (const [path, method, json] of tries) {
      const no = await priv(`${url}${path}`, { method, json, bearer: '', cookie: `__Host-hub_session=${session}` })
      expect([path, no.status, no.json()]).toEqual([path, 409, expect.objectContaining({ reason: 'not_private' })])
    }
    s.ws.close()
  } finally {
    hub.options.config.localAccess = undefined
    await priv(`${url}/close`, { method: 'POST', json: {} })
  }
})

test('two hours in all, no private network any more, a switch that went off, or an app that never came: each ends a shell by itself', async () => {
  await ready()
  let s = await shell()
  hub.terminal['sessions'].get(s.session)!.openedTick -= TOTAL_MS + 1000
  s.ws.send(Buffer.from('x'))
  await waitFor(() => s.text().includes('echo:x'))
  await hub.terminal.sweep()
  expect(await s.ended()).toContain('2 hours')
  s = await shell()
  const good = await confirm('open')
  const own = hub as { privateListener: Hub['privateListener'] }, listener = own.privateListener
  own.privateListener = null
  try {
    await hub.terminal.sweep()
    expect(await s.ended()).toContain('no longer private')
  } finally { own.privateListener = listener }
  expect((await openWith(good)).status).toBe(200)
  s = await shell()
  await botCall('/hub/hello', 'POST', { features: [] })
  await hub.terminal.sweep()
  expect(await s.ended()).toContain('turned off')
  await ready()
  s = await shell()
  await hub.store.db.execute('DELETE FROM terminal_switches')
  await hub.terminal.sweep()
  expect(await s.ended()).toContain('turned off')
  await ready()
  expect((await openWith(await confirm('open'))).status).toBe(200)
  await hub.terminal.sweep(performance.now() + 61_000)
  expect((await priv(url)).json().session).toBeNull()
})

test('who comes back is asked first: a shell that is over by then is not given back, though nobody has looked since', async () => {
  await ready()
  for (const over of [{ leftAt: AWAY_MS }, { lastInput: IDLE_MS }, { openedTick: TOTAL_MS }]) {
    const s = await shell(), held = hub.terminal['sessions'].get(s.session)!
    s.ws.terminate()
    await waitFor(() => held.leftAt !== null)
    const [[what, ms]] = Object.entries(over) as [['leftAt' | 'lastInput' | 'openedTick', number]]
    held[what]! -= ms + 1000
    expect([what, (await priv(`${url}/back`, { method: 'POST', json: {} })).status]).toEqual([what, 404])
  }
})

test('every open is told to his other devices, and not to the one it was opened on', async () => {
  await ready()
  await app('tablet four')
  const told = vi.spyOn(hub.notifications, 'pushAll')
  try {
    const { deviceId } = hub.terminal['sessions'].get((await shell()).session)!
    const others = (await hub.store.listDevices()).filter((d) => !d.revokedAt && d.id !== deviceId && hub.userOf(d) === hub.options.config.ownerUserId).map((d) => d.id)
    expect(others.length).toBeGreaterThan(0)
    await waitFor(() => told.mock.calls.length >= others.length)
    expect(told.mock.calls.map(([, to]) => to?.deviceId).sort()).toEqual(others.sort())
    expect(told.mock.calls[0]![0]).toMatchObject({ kind: 'security', title: `Terminal opened on ${MACHINE}`, body: 'From desktop app' })
  } finally { told.mockRestore() }
})

test('a device that was removed without a word to the terminal loses its shell at the next look', async () => {
  await ready()
  const before = { keyId, token, approval }
  ;({ keyId, token, approval } = await app('phone'))
  try {
    const { session } = await shell(), open = hub.terminal['sessions']
    await hub.store.revokeDevice(open.get(session)!.deviceId)
    expect(open.has(session)).toBe(true)
    await hub.terminal.sweep()
    expect(open.has(session)).toBe(false)
  } finally { ({ keyId, token, approval } = before) }
})

test('logging out on the device itself ends its shell at once', async () => {
  await ready()
  const look = vi.spyOn(hub.terminal, 'sweep').mockResolvedValue()
  const before = { keyId, token, approval }
  ;({ keyId, token, approval } = await app('phone'))
  try {
    const s = await shell()
    expect((await priv('/client/auth/logout', { method: 'POST', json: {} })).status).toBe(200)
    // Without a sweep, and without the app closing its stream.
    expect(await s.ended()).toContain('Signed out on that device')
  } finally { look.mockRestore(); ({ keyId, token, approval } = before) }
})

test('a device signed out from another one leaves nothing open: its shell ends at once, and its code for a new device is no code any more', async () => {
  const url = `/client/machines/${MACHINE}/terminal`, laptop = (await app('laptop')).token
  await botCall('/hub/hello', 'POST', { features: ['terminal-switch', 'terminal'] })
  if (!(await priv(url)).json().hub_on) await priv(url, { method: 'PUT', json: { on: true, ...(await confirm('switch')) } })
  await waitFor(async () => (await priv(url)).json().machine_on)
  const opened = (await priv(`${url}/open`, { method: 'POST', json: { ...(await confirm('open')), cols: 80, rows: 24 } })).json(), s = stream(opened.session, opened.token)
  await once(s.ws, 'open')
  const code = async () => (await priv('/client/devices/pair', { method: 'POST', json: { name: 'made on it' } })).json().code as string
  const enrol = (c: string) => fetch(`${hub.localUrl}/client/auth/app/register`, { method: 'POST', headers: { 'tailscale-user-login': LOGIN, 'content-type': 'application/json' }, body: JSON.stringify({ code: c, publicKey: crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x }) })
  expect((await enrol(await code())).status).toBeLessThan(300)
  const open = await code(), list = async () => (await priv('/client/devices', { bearer: laptop })).json().devices as Array<{ id: string; name: string; added_on?: string }>
  const lost = (await list()).find((d) => d.name === 'desktop app')!
  // The one it let in says so.
  expect((await list()).find((d) => d.name === 'made on it')!.added_on).toBe(lost.id)
  // Without the look every 15 seconds, which would end it too.
  const look = vi.spyOn(hub.terminal, 'sweep').mockResolvedValue()
  expect((await priv(`/client/devices/${lost.id}`, { method: 'DELETE', bearer: laptop })).status).toBe(200)
  await waitFor(() => s.got.some((g) => typeof g === 'string' && g.includes('The device was removed')), { timeout: 2_000 }).finally(() => look.mockRestore())
  expect((await enrol(open)).status).toBeGreaterThanOrEqual(400)
  expect((await priv(url)).status).toBe(401)
})
