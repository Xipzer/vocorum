// "Add a computer": the hub's owner makes a line and a code, and another computer of his gets an agent with a key of its own.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { HttpError, TAGGED } from '../src/auth.ts'
import { backup, restore } from '../src/backup.ts'
import { hubPaths, initHub, readSecret } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { join, joined, leave, whereOf } from '../src/join-computer.ts'
import { startKimaki } from '../src/kimaki-setup.ts'
import { readEnv } from '../src/platform.ts'
import { openSqlite } from '../src/sqlite.ts'
import { sha256 } from '../src/store.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const online: Client[] = []
vi.mock('../src/kimaki-setup.ts', async (real) => ({
  ...(await real<typeof import('../src/kimaki-setup.ts')>()),
  hasPrograms: async () => true,
  findKimaki: async () => '/nowhere/kimaki/cli.js',
  startKimaki: vi.fn(async (paths: { root: string }, { machine }: { machine: string }) => {
    await comes(readEnv(path.join(paths.root, `${machine}.env`))['KIMAKI_BOT_TOKEN']!)
    return 'a test'
  }),
}))
vi.mock('../src/own-command.ts', () => ({ ownCommand: async () => ({ status: 'skipped', detail: '' }) }))
vi.mock('../src/platform.ts', async (real) => ({ ...(await real<typeof import('../src/platform.ts')>()), serviceManager: async () => 'systemd', stopAgent: async () => {} }))

let t: Awaited<ReturnType<typeof startTestHub>>, hub: Hub, owner: TestDevice
const homes: string[] = [], alerts: string[] = []
const comes = async (token: string) => {
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api` } })
  const ready = once(client, 'clientReady')
  await client.login(token)
  await ready
  online.push(client)
}
const home = () => {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-joins-'))
  homes.push(at)
  return hubPaths(path.join(at, '.vocorum'))
}
type Line = { id: string; code: string; unix: string; windows: string; expires_at: number }
const line = async (more: object = {}, device = owner): Promise<Line> => {
  const { challengeId, options } = await device.json('/client/computers/confirm', { method: 'POST', json: { action: 'add' } })
  return device.json('/client/computers/line', { method: 'POST', json: { ...more, challengeId, response: device.authenticator.authenticate(options, device.origin) } })
}
const to = (l: Line) => l.unix.split('--join ')[1]!
const list = async () => (await owner.json('/client/computers')) as { line: { asking: string | null } | null; added: Array<{ name: string; system: string; connected: boolean; news: boolean }>; again: string[]; reach: boolean }
const names = async () => (await list()).added.map((c) => c.name)
/** The call another program could make, past join-computer.ts. */
const post = async (body: object, method = 'POST') => {
  const { request } = await import('node:https')
  const { port, files } = hub.privateListener!, ca = fs.readFileSync(files.caCert)
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, ca, path: '/hub/join', method, agent: false, headers: { 'content-type': 'application/json' } }, (res) => {
      let text = ''
      res.on('data', (d) => { text += d }).on('end', () => resolve({ status: res.statusCode!, body: text ? JSON.parse(text) : null }))
    })
    req.on('error', reject)
    req.end(method === 'GET' ? undefined : JSON.stringify(body))
  })
}
const claim = (n: number) => String(n).repeat(64).slice(0, 64)
const said: string[] = []
const typing = (...codes: string[]) => async () => codes.shift() ?? (() => { throw new Error('no more codes') })()
const joins = (paths: ReturnType<typeof hubPaths>, l: Line | string | null, name: string, ...codes: string[]) => join(paths, l === null ? null : typeof l === 'string' ? l : to(l), '/nowhere', { name, platform: 'win32', code: typing(...codes), log: (s) => void said.push(s) })

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } })
  hub = t.hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web`, extensions: [] })
  await hub.start()
  owner = await pairedDevice(hub, 'my-laptop')
  const push = hub.notifications.pushAll.bind(hub.notifications)
  vi.spyOn(hub.notifications, 'pushAll').mockImplementation((payload, only) => { alerts.push(payload.title); return push(payload, only) })
}, 60_000)
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const client of online.splice(0)) await client.destroy()
  said.length = alerts.length = 0
  vi.mocked(startKimaki).mockClear()
})
afterAll(async () => {
  await t.cleanup()
  for (const at of homes) fs.rmSync(at, { recursive: true, force: true })
})

test('a line and its code add a computer, whose agent is online with a key of its own; every device hears of both', async () => {
  const events: any[] = []
  const ws = new WebSocket(`ws://127.0.0.1:${hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  ws.on('message', (raw) => events.push(JSON.parse(String(raw))))
  await once(ws, 'open')
  const other = await pairedDevice(hub, 'my-phone')
  const l = await line()
  expect(l.unix).not.toContain(l.code)
  expect(l.windows).not.toContain(l.code)
  await waitFor(() => alerts.includes('A computer can be added to Vocorum'))
  const paths = home()
  expect(await joins(paths, l, 'Desk PC.local', 'XXXXXX', l.code.toLowerCase())).toEqual({ machine: 'desk-pc', online: true })
  expect(said).toContain('That is not the code.')
  expect((await other.json('/client/state')).computers.added).toEqual([{ name: 'desk-pc', system: 'Windows', at: expect.any(Number), connected: true, news: true }])
  await waitFor(() => events.some((e) => e.t === 'COMPUTERS' && e.d.computers.line?.asking === 'Desk PC.local'))
  await waitFor(() => alerts.includes('Desk-pc was added to Vocorum'))
  // Readable by him alone, and no code in anything that is kept or said.
  const env = path.join(paths.root, 'desk-pc.env')
  for (const file of [env, path.join(paths.root, 'joined.json')]) if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o077).toBe(0)
  for (const file of fs.readdirSync(paths.root).filter((f) => fs.statSync(path.join(paths.root, f)).isFile())) expect(fs.readFileSync(path.join(paths.root, file), 'utf8')).not.toContain(l.code)
  expect(said.join('\n')).not.toMatch(new RegExp(`${l.code}|${readEnv(env)['KIMAKI_BOT_TOKEN']!.split(':')[1]}`))
  expect(readEnv(env)['KIMAKI_GATEWAY_PROXY_URL']).toBe(`wss://127.0.0.1:${hub.privateListener!.port}`)
  expect(readEnv(env)['NODE_EXTRA_CA_CERTS']).toBe(path.join(paths.ca, 'ca.crt'))
  await owner.json('/client/computers/seen', { method: 'POST', json: { name: 'desk-pc' } })
  expect((await list()).added[0]!.news).toBe(false)
  ws.close()
})

test('run again, an agent without Node.js is started anew with the one that runs this; one that has it goes on', async () => {
  const paths = home(), l = await line()
  // Not the home of whoever runs this: a `vocorum` command in it is one more reason to start the agent anew.
  vi.stubEnv('HOME', paths.root)
  const { machine } = await joins(paths, l, 'bare', l.code)
  const starts = (PATH: string) => fs.writeFileSync(path.join(paths.root, 'kimaki.start.json'), JSON.stringify({ envFile: path.join(paths.root, `${machine}.env`), env: { PATH } }))
  for (const [PATH, times] of [[`/usr/games${path.delimiter}${path.dirname(process.execPath)}`, 1], ['/usr/games', 2]] as const) {
    starts(PATH)
    expect((await joins(paths, null, 'bare')).online).toBe(true)
    expect(startKimaki).toHaveBeenCalledTimes(times)
  }
})

test('on Windows its agent has an npm that PowerShell runs, also when the line is run again', async () => {
  const paths = home(), local = path.join(paths.root, '..', 'local'), node = path.join(local, 'vocorum-node')
  vi.stubEnv('LOCALAPPDATA', local)
  const brought = () => { fs.mkdirSync(node, { recursive: true }); for (const name of ['npm.cmd', 'npm.ps1']) fs.writeFileSync(path.join(node, name), '') }
  try {
    brought()
    const l = await line()
    await joins(paths, l, 'npm-pc', l.code)
    expect(fs.readdirSync(node)).toEqual(['npm.cmd'])
    brought()
    await joins(paths, null, 'npm-pc')
    expect(fs.readdirSync(node)).toEqual(['npm.cmd'])
  } finally { vi.unstubAllEnvs() }
})

test('run again it needs no code; removed on the hub it does, and it is told', async () => {
  const paths = home(), l = await line()
  await joins(paths, l, 'again', l.code)
  const key = () => readEnv(path.join(paths.root, `${joined(paths)!.machine}.env`))['KIMAKI_BOT_TOKEN']!
  const first = key()
  expect((await joins(paths, null, 'again')).online).toBe(true)
  expect(key()).toBe(first)
  // A hub that fails for a moment takes nothing from it.
  vi.spyOn(hub.addComputer, 'handleBot').mockRejectedValueOnce(new HttpError(503, 'Starting'))
  await expect(joins(paths, null, 'again')).rejects.toThrow('The hub answered 503')
  expect(key()).toBe(first)
  await owner.json('/client/computers/remove', { method: 'POST', json: { name: 'again' } })
  expect(await names()).not.toContain('again')
  expect(hub.botMachine(`Bot ${first}`)).toBeNull()
  const next = await line()
  expect((await joins(paths, next, 'again', next.code)).machine).toBe('again-2')
  expect(said).toContain('This computer was removed on the hub, so it needs a new code.')
})

test('a removed name is never given by the name alone, in any case, and its old place only where he asks for it', async () => {
  const { guildId } = t.config
  await hub.store.addBot('Tower', [guildId])
  await hub.store.revokeBot('Tower')
  const l = await line()
  expect((await joins(home(), l, 'TOWER', l.code)).machine).toBe('tower-2')
  const taken = home(), back = await line({ again: 'again' })
  expect((await joins(taken, back, 'something-else', back.code)).machine).toBe('again')
  await expect(line({ again: 'desk-pc' })).rejects.toThrow(/400/)
  await expect(line({ again: 'admin' })).rejects.toThrow(/400/)
})

test('used once; taken back, replaced and expired codes open nothing', async () => {
  const used = await line()
  expect((await post({ code: used.code, claim: claim(1), name: 'one', system: 'Linux' })).status).toBe(200)
  expect((await post({ code: used.code, claim: claim(2), name: 'two', system: 'Linux' })).body.why).toBe('used')
  const back = await line()
  await owner.fetch('/client/computers/line', { method: 'DELETE' })
  expect((await post({ code: back.code, claim: claim(2), name: 'two', system: '' })).body.why).toBe('none')
  const before = await line(), after = await line()
  expect((await post({ code: before.code, check: true })).body.why).toBe('wrong')
  await hub.store.db.execute({ sql: 'UPDATE computer_lines SET expires_at = ? WHERE id = ?', args: [Date.now(), after.id] })
  expect((await post({ code: after.code, claim: claim(3) })).body.why).toBe('expired')
  expect((await list()).line).toBeNull()
})

test('five wrong codes end the line, also twenty at one moment and over a restart of the hub', async () => {
  const l = await line()
  const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => post({ code: `WRNG${10 + i}`, check: true })))
  expect(answers.filter((a) => a.body.why === 'wrong')).toHaveLength(4)
  expect((await post({ code: l.code, claim: claim(4) })).body.why).toBe('tries')
  const next = await line()
  for (let i = 0; i < 3; i++) await post({ code: 'WRNGAA', check: true })
  const [row] = (await hub.store.db.execute({ sql: 'SELECT tries, code_hash FROM computer_lines WHERE id = ?', args: [next.id] })).rows
  expect(Number(row!['tries'])).toBe(3)
  expect(row!['code_hash']).toBe(sha256(next.code))
})

test('an answer that got lost is asked for again by the same computer alone, until it is online', async () => {
  const l = await line()
  const first = (await post({ code: l.code, claim: claim(5), name: 'lost', system: '' })).body
  const again = (await post({ code: l.code, claim: claim(5), name: 'lost', system: '' })).body
  expect(again.machine).toBe('lost')
  expect(hub.botMachine(`Bot ${first.client_id}:${first.secret}`)).toBeNull()
  expect((await post({ code: l.code, claim: claim(6), name: 'lost' })).body.why).toBe('used')
  await comes(`${again.client_id}:${again.secret}`)
  await hub.addComputer['look']()
  expect((await post({ code: l.code, claim: claim(5), name: 'lost', system: '' })).body.why).toBe('used')
})

test('a key that never came online is taken back after 30 minutes', async () => {
  const l = await line()
  const { machine } = (await post({ code: l.code, claim: claim(7), name: 'asleep', system: '' })).body
  await hub.addComputer['look']()
  expect(await names()).toContain(machine)
  await hub.store.db.execute({ sql: 'UPDATE computer_lines SET used_at = ? WHERE machine = ?', args: [Date.now() - 31 * 60_000, machine] })
  hub.addComputer['since'] = Date.now() - 31 * 60_000
  await hub.addComputer['look']()
  expect(await names()).not.toContain(machine)
})

test('a line that names another certificate, or is cut, sends nothing', async () => {
  const l = await line(), paths = home()
  await expect(joins(paths, to(l).replace(/.$/, (c) => (c === '0' ? '1' : '0')), 'x', l.code)).rejects.toThrow('is not the hub of this line, so nothing was sent to it')
  expect((await list()).line).toMatchObject({ asking: null })
  expect(fs.existsSync(paths.root)).toBe(false)
  expect(() => whereOf(to(l).slice(0, -1))).toThrow('not whole')
  await expect(joins(paths, to(l).replace(/:\d+\//, ':1/'), 'x', l.code)).rejects.toThrow('does not reach the hub at 127.0.0.1')
})

test('only on the private listener, and only from his own Tailscale account', async () => {
  expect((await fetch(`${hub.localUrl}/hub/join`)).status).toBe(404)
  const peer = vi.spyOn(hub.privateListener!, 'checkPeer')
  await hub.store.setProfile('200000000000000001', { tailscaleLogin: 'sam@example.org' })
  await hub.refreshLogins()
  peer.mockResolvedValue('sam@example.org')
  expect((await post({}, 'GET')).body.why).toBe('account')
  peer.mockResolvedValue(false)
  vi.spyOn(hub.privateListener!, 'unknownLogin').mockReturnValue(TAGGED)
  await expect(joins(home(), await line(), 'server', 'AAAAAA')).rejects.toThrow('under a tag, so it belongs to no account')
  peer.mockResolvedValue(LOGIN)
  expect((await post({}, 'GET')).status).toBe(200)
  vi.restoreAllMocks()
})

test('who makes a line proves himself, and nobody but the owner', async () => {
  expect((await owner.fetch('/client/computers/line', { method: 'POST', json: {} })).status).toBe(400)
  const invited = await (await fetch(`http://127.0.0.1:${hub.port}/admin/people`, { method: 'POST', headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}`, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'alex', tailscale_login: 'alex@example.org' }) })).json() as { code: string }
  const alex = new TestDevice(hub, { 'tailscale-user-login': 'alex@example.org' })
  await alex.pair(invited.code)
  for (const [method, at] of [['GET', ''], ['POST', '/confirm'], ['POST', '/line'], ['DELETE', '/line'], ['POST', '/remove']]) expect((await alex.fetch(`/client/computers${at}`, { method: method!, ...(method === 'POST' && { json: { name: 'desk-pc' } }) })).status).toBe(403)
  expect((await alex.json('/client/state')).computers).toBeUndefined()
})

test('a line that was open in a backup opens nothing after a restore', async () => {
  await line()
  const from = path.join(home().root, 'b'), into = home()
  await backup(t.paths, from)
  await restore(into, from)
  const db = openSqlite(`file:${into.hubDb}`)
  const open = async () => (await db.execute('SELECT id FROM computer_lines WHERE used_at IS NULL AND ended_at IS NULL')).rows.length
  expect(await open()).toBe(0)
  db.close()
  expect((await list()).line).not.toBeNull()
})

test('a computer that leaves takes back its own key and no other', async () => {
  const paths = home(), l = await line()
  await joins(paths, l, 'leaves', l.code)
  const others = (await names()).filter((n) => n !== 'leaves')
  expect(await leave(paths)).toBe(true)
  expect(await names()).toEqual(others)
  expect(await leave(paths)).toBe(true)
})

test('what the other computer says of itself is a short line of text', async () => {
  const l = await line()
  await post({ code: l.code, check: true, name: `a\u001b[2J\n${'b'.repeat(300)}`, system: 'x' })
  expect((await list()).line!.asking).toMatch(/^a \[2J b{50,60}$/)
})

test('a hub or another hub’s computer is not added', async () => {
  const l = await line(), its = home()
  initHub(its, { port: 1 })
  await expect(joins(its, l, 'x', l.code)).rejects.toThrow('has a Vocorum of its own')
  const paths = home()
  await joins(paths, l, 'elsewhere', l.code)
  await expect(joins(paths, to(l).replace(/[0-9a-f]{64}$/, claim(8)), 'x')).rejects.toThrow('was added to another hub')
})

test('the other computer needs Node alone: no package is asked for', { timeout: 60_000 }, () => {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-bare-'))
  homes.push(bare)
  const root = path.resolve(import.meta.dirname, '..')
  for (const dir of ['src', 'bin']) fs.cpSync(path.join(root, dir), path.join(bare, dir), { recursive: true })
  fs.copyFileSync(path.join(root, 'package.json'), path.join(bare, 'package.json'))
  const env = { ...process.env, HOME: bare, USERPROFILE: bare, VOCORUM_DIR: path.join(bare, '.vocorum') }
  fs.mkdirSync(env.VOCORUM_DIR)
  fs.writeFileSync(path.join(env.VOCORUM_DIR, 'joined.json'), JSON.stringify({ hub: 'my hub', address: '192.0.2.1' }))
  const run = (...args: string[]) => execFileSync(process.execPath, [path.join(bare, 'bin/vocorum.js'), ...args], { env, encoding: 'utf8' })
  expect(run()).toContain('This computer was added to the hub my hub (192.0.2.1)')
  expect(run('uninstall')).toContain('Nothing changed.')
  expect(run('discord', 'disconnect')).toContain('Discord is not connected.')
  expect(() => run('discord', 'connect')).toThrow('There is no Kimaki on this computer that talks to Discord.')
})

test('its short address has the line for each system, over Tailscale alone, and never the code', async () => {
  const listener = hub.privateListener!, was = listener.config.address, open = await line()
  const page = async (agent: string) => { const r = await fetch(`http://127.0.0.1:${listener.httpPort}/add`, { headers: { 'user-agent': agent } }); return { status: r.status, body: (await r.text()).replaceAll('&amp;', '&') } }
  // At home a page comes without a certificate: there the line is carried over by hand.
  expect((await page('Mozilla/5.0 (Windows NT 10.0)')).status).toBe(404)
  expect(await list()).toMatchObject({ page: null })
  listener.config.address = '100.64.0.9'
  try {
    expect(await list()).toMatchObject({ page: `http://100.64.0.9:${listener.httpPort}/add` })
    const lines = await line()
    const windows = await page('Mozilla/5.0 (Windows NT 10.0)'), linux = await page('Mozilla/5.0 (X11; Linux x86_64)')
    expect([windows.body.includes(lines.windows), linux.body.includes(lines.unix)]).toEqual([true, true])
    for (const { code } of [open, lines]) expect(windows.body + linux.body).not.toContain(code)
    expect((await page('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)')).body).not.toContain('--join')
  } finally { listener.config.address = was; await owner.fetch('/client/computers/line', { method: 'DELETE' }) }
})
