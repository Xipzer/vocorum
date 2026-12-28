// "Connect this computer": the hub's own computer gets an agent with one press. A stand-in Kimaki
// does what a fresh one does (its channel and its database); nothing is installed and no service
// manager is touched, so it runs in the background as on a computer without one.

import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { cancelConnect, connectAtInstall, connectMachine, connectStands, localMachine, promised, runsByHand, setsUpHere, startConnect, surelyAway } from '../src/connect-machine.ts'
import { machineName } from '../src/machine-names.ts'
import { portInTheWay } from '../src/opencode-free-port.ts'
import { runningPid } from '../src/platform.ts'
import { memberDevice, pairedDevice, startTestHub } from './helpers.ts'
import { Client, GatewayIntentBits } from 'discord.js'

let t: Awaited<ReturnType<typeof startTestHub>>
const saved = { PATH: process.env['PATH'], HOME: process.env['HOME'], fetch: globalThis.fetch }
let bin: string

const STAND_IN = `
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
const data = process.argv[process.argv.indexOf('--data-dir') + 1]
fs.appendFileSync(path.join(data, '..', 'starts'), process.env.KIMAKI_LOCK_PORT + (process.env.KIMAKI_DATA_DIR ? ' leaked' : '') + '\\n')
if (fs.existsSync(path.join(data, '..', 'break'))) process.exit(1)
if (fs.existsSync(path.join(data, '..', 'old'))) { console.log('OpenCode 2.0.10 is older than the minimum 2.0.29. Run: opencode upgrade'); process.exit(1) }
const settings = path.join(process.env.HOME, '.config/opencode/service.json')
const { port } = fs.existsSync(settings) ? JSON.parse(fs.readFileSync(settings, 'utf8')) : { port: 0 }
await new Promise((resolve) => net.createServer().once('error', () => {
  console.log('│                        Error: Managed service port ' + port + ' on 127.0.0.1 is already in use by another process. Configure another port with \`opencode service set port <port>\` and start the service again.')
  process.exit(1)
}).listen(port, '127.0.0.1', resolve))
console.log('OPENCODE    connected to OpenCode')
const api = (method, url, body) => fetch(process.env.HUB_TEST_URL + '/api/v10' + url, { method, headers: { authorization: 'Bot ' + process.env.KIMAKI_BOT_TOKEN, 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) }).then((r) => r.json())
const guild = { id: process.env.HUB_TEST_GUILD }
const own = await api('POST', '/guilds/' + guild.id + '/channels', { name: 'kimaki', type: 0 })
fs.mkdirSync(data, { recursive: true })
const db = new DatabaseSync(path.join(data, 'kimaki.db'))
db.exec('PRAGMA journal_mode = WAL')
db.exec('CREATE TABLE IF NOT EXISTS channel_directories (channel_id TEXT PRIMARY KEY NOT NULL, directory TEXT NOT NULL, channel_type TEXT NOT NULL, guild_id TEXT, created_at TEXT)')
db.prepare("INSERT INTO channel_directories (channel_id, directory, channel_type, guild_id) VALUES (?, ?, 'text', ?)").run(own.id, path.join(data, 'projects', 'kimaki'), guild.id)
db.close()
setInterval(() => {}, 1000)
`

beforeAll(async () => {
  t = await startTestHub()
  bin = path.join(t.paths.root, 'bin')
  fs.mkdirSync(bin)
  const kimaki = path.join(t.paths.root, 'kimaki/node_modules/kimaki')
  fs.mkdirSync(path.join(kimaki, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(kimaki, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(kimaki, 'dist/cli.js'), STAND_IN)
  // No service manager here, whatever this computer has.
  fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'opencode'), '#!/bin/sh\n[ "$1 $2 $3" = "service set port" ] && echo "{\\"port\\":$4}" > "$HOME/.config/opencode/service.json"\necho "opencode v2.5.1"\n', { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  Object.assign(process.env, { PATH: `${bin}${path.delimiter}${saved.PATH}`, HOME: t.paths.root, HUB_TEST_URL: t.hub.localUrl, HUB_TEST_GUILD: t.config.guildId, KIMAKI_DATA_DIR: '/another/kimaki' })
  fs.mkdirSync(path.join(t.paths.root, 'kimaki-data'))
})
afterAll(async () => {
  const pid = runningPid(path.join(t.paths.root, 'kimaki.pid'))
  if (pid) process.kill(pid)
  Object.assign(process.env, { PATH: saved.PATH, HOME: saved.HOME })
  delete process.env['HUB_TEST_URL']
  delete process.env['HUB_TEST_GUILD']
  delete process.env['KIMAKI_DATA_DIR']
  await t?.cleanup()
})

const local = async (here = true) => localMachine(t.paths, here, await t.hub.sessions.computers())
const starts = () => fs.readFileSync(path.join(t.paths.root, 'starts'), 'utf8').trim().split('\n')
const config = () => ({ ...loadConfig(t.paths)!, port: Number(new URL(t.hub.localUrl).port) })

test('a computer\'s name becomes a machine name', () => {
  expect(machineName("Sam's Laptop Pro.local")).toBe('sam-s-laptop-pro')
  expect(machineName('DESKTOP_7F')).toBe('desktop-7f')
  for (const taken of ['admin', 'talk', '...']) expect(machineName(taken)).toBe('my-computer')
})

test('a try that failed is over once that agent is connected after all', async () => {
  const file = path.join(t.paths.root, 'connect.json')
  fs.writeFileSync(file, JSON.stringify({ machine: machineName(), at: new Date().toISOString(), stage: 'failed', failed: 'start' }))
  try {
    const now = (state: 'away' | 'connected') => localMachine(t.paths, true, { states: { [machineName()]: state } })
    expect(await now('away')).toMatchObject({ stage: 'failed', failed: 'start' })
    expect(await now('connected')).toMatchObject({ stage: null, failed: null })
  } finally { fs.rmSync(file) }
})

test('one that was set up here and stopped starts from any of the owner\'s devices, and one that hangs is ended first', async () => {
  const name = machineName(), file = (of: string) => path.join(t.paths.root, of)
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-job-'))
  const phone = await pairedDevice(t.hub, 'phone'), { device: friend } = await memberDevice(t.hub, 'sam')
  const press = (device: typeof phone) => device.fetch('/client/setup/machine', { method: 'POST', json: {} }).then((r) => r.status)
  const minted = await t.hub.store.addBot(name)
  const env = `KIMAKI_BOT_TOKEN=${minted.clientId}:${minted.secret}\nKIMAKI_GATEWAY_PROXY_URL=ws://127.0.0.1:${config().port}\n`
  try {
    await t.hub.reload()
    fs.mkdirSync(path.join(repo, 'bin'))
    fs.writeFileSync(path.join(repo, 'bin/vocorum.js'), '')
    // Set up by hand: nothing here knows how to start it.
    fs.writeFileSync(file(`${name}.env`), env, { mode: 0o600 })
    expect(await phone.json('/client/setup/machine')).toMatchObject({ here: false, starts: false })
    expect(await press(phone)).toBe(403)
    // Set up by the hub, and ran.
    fs.writeFileSync(file(`${name}.env`), `# kimaki: ${process.execPath}\n${env}`, { mode: 0o600 })
    const said = await phone.json('/client/setup/machine')
    expect(said).toMatchObject({ here: false, machine: name, state: 'away' })
    expect(said.starts).toBe(said.needs === null)
    expect(await press(friend)).toBe(403)
    // Its first try never ended well: that is carried on at the computer.
    fs.writeFileSync(file('connect.json'), JSON.stringify({ machine: name, at: new Date().toISOString(), stage: 'failed', failed: 'start' }))
    expect((await phone.json('/client/setup/machine')).starts).toBe(false)
    fs.writeFileSync(file('connect.json'), JSON.stringify({ machine: name, at: new Date().toISOString(), stage: 'ready' }))
    await startConnect(t.paths, repo)
    expect(JSON.parse(fs.readFileSync(file('connect.json'), 'utf8'))).toMatchObject({ stage: 'install', ran: true })
    // That try failed: the next one is his from there too, and knows that it ran.
    fs.writeFileSync(file('connect.json'), JSON.stringify({ machine: name, at: new Date().toISOString(), stage: 'failed', failed: 'start', ran: true }))
    expect((await phone.json('/client/setup/machine')).starts).toBe(said.starts)
  } finally {
    await t.hub.store.revokeBot(name)
    await t.hub.reload()
    for (const of of [`${name}.env`, 'connect.json', 'connect.log', 'jobs.json']) fs.rmSync(file(of), { force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  }
})

test('an agent is ended only when the hub says twice that it is not connected, never when the hub says nothing', async () => {
  const answers: Array<string[] | null> = []
  let asked = 0
  const hub = http.createServer((_req, res) => {
    const online = answers[asked++]
    if (online === undefined) return void res.destroy()
    res.writeHead(online ? 200 : 503, { 'content-type': 'application/json' })
    res.end(JSON.stringify(online ? { online } : { error: 'busy' }))
  })
  await new Promise<void>((done) => hub.listen(0, '127.0.0.1', done))
  const at = { ...config(), port: (hub.address() as net.AddressInfo).port }
  const sure = async (...said: Array<string[] | null>) => { answers.splice(0, answers.length, ...said); asked = 0; return surelyAway(at, t.paths, 'desk', 20) }
  try {
    expect(await sure([], [])).toBe(true)
    expect(await sure([], ['desk'])).toBe(false)
    expect(await sure(['desk'])).toBe(false)
    expect(await sure(null, [])).toBe(false)
    expect(await sure([], null)).toBe(false)
    expect(await sure()).toBe(false)
    expect(await sure([])).toBe(false)
  } finally { await new Promise((done) => hub.close(done)) }
  expect(await surelyAway(at, t.paths, 'desk', 20)).toBe(false)
})

// As on a hub whose first agent was added with `vocorum bots add` and is started his own way.
test('a Kimaki set up by hand is connected already: no second one is started with its login', async () => {
  for (const name of [machineName(), 'studio']) {
    const minted = await t.hub.store.addBot(name)
    const env = path.join(t.paths.root, `${name}.env`)
    fs.writeFileSync(env, `KIMAKI_BOT_TOKEN=${minted.clientId}:${minted.secret}\nKIMAKI_GATEWAY_PROXY_URL=ws://127.0.0.1:${config().port}\n`, { mode: 0o600 })
    try {
      expect(await local()).toMatchObject({ machine: name, state: 'away', byHand: true, stage: null, failed: null })
      await expect(connectMachine(config(), t.paths)).rejects.toThrow(/already connected as .* set up by hand/)
      await expect(startConnect(t.paths, '/nowhere')).rejects.toThrow(/set up by hand/)
      expect(await connectAtInstall(t.paths, '/nowhere', 'linux')).toBe(false)
      expect(fs.existsSync(path.join(t.paths.root, 'connect.json'))).toBe(false)
      expect(fs.existsSync(path.join(t.paths.root, 'starts'))).toBe(false)
      // A restore over this hub stops what it knows how to stop; this one it names, while it runs.
      expect(await runsByHand(config(), t.paths)).toBeNull()
      await t.hub.reload()
      const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
      const ready = new Promise((resolve) => bot.once('clientReady', resolve))
      try {
        await bot.login(`${minted.clientId}:${minted.secret}`)
        await ready
        expect(await runsByHand(config(), t.paths)).toBe(name)
      } finally { await bot.destroy() }
    } finally {
      fs.rmSync(env)
      await t.hub.store.revokeBot(name)
    }
  }
})

test('the install script starts one on a hub that has none, once, and never beside another computer', async () => {
  // Its job: writes down that it was started, and stands still.
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-job-'))
  fs.mkdirSync(path.join(repo, 'bin'))
  fs.writeFileSync(path.join(repo, 'bin/vocorum.js'), `require('fs').appendFileSync(process.env.VOCORUM_DIR + '/jobs-started', process.argv.slice(2).join(' ') + '\\n')`)
  const file = (name: string) => path.join(t.paths.root, name)
  const progress = (more: object) => fs.writeFileSync(file('connect.json'), JSON.stringify({ machine: machineName(), at: new Date().toISOString(), ...more }))
  try {
    expect(await connectAtInstall(t.paths, repo, 'freebsd')).toBe(false)
    expect(fs.existsSync(file('connect.json'))).toBe(false)
    expect(await connectAtInstall(t.paths, repo, 'linux')).toBe(true)
    await expect.poll(() => fs.existsSync(file('jobs-started')) && fs.readFileSync(file('jobs-started'), 'utf8')).toBe('kimaki connect\n')
    // It goes on: a second run starts no second one. It failed: a second run goes on with it.
    expect(await connectAtInstall(t.paths, repo, 'linux')).toBe(true)
    expect(fs.readFileSync(file('jobs-started'), 'utf8')).toBe('kimaki connect\n')
    progress({ stage: 'failed', failed: 'install' })
    expect(await connectAtInstall(t.paths, repo, 'linux')).toBe(true)
    await expect.poll(() => fs.readFileSync(file('jobs-started'), 'utf8')).toBe('kimaki connect\nkimaki connect\n')
    // The hub's agent is on another computer.
    fs.rmSync(file('connect.json'))
    await t.hub.store.addBot('studio')
    expect(await connectAtInstall(t.paths, repo, 'linux')).toBe(false)
  } finally {
    await t.hub.store.revokeBot('studio')
    for (const name of ['connect.json', 'jobs-started', 'connect.log', 'jobs.json']) fs.rmSync(file(name), { force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== 'linux')('a name another computer has: the next free one, and the other keeps its login', async () => {
  const name = machineName()
  const minted = await t.hub.store.addBot(name)
  await t.hub.reload()
  const itsLogin = () => fetch(`${t.hub.localUrl}/api/v10/users/@me`, { headers: { authorization: `Bot ${minted.clientId}:${minted.secret}` } }).then((r) => r.status)
  try {
    expect(await local()).toMatchObject({ machine: null, state: 'none', byHand: false })
    fs.writeFileSync(path.join(t.paths.root, `${name}-2.env`), '')
    // Until its agent has logged in the page says that it starts, not that it does not run.
    const connecting = connectMachine(config(), t.paths)
    await expect.poll(async () => (await local()).stage, { timeout: 20_000 }).toBe('start')
    expect(await comes(connecting, 1, `${name}-3`)).toMatchObject({ machine: `${name}-3` })
    expect(await local()).toMatchObject({ machine: `${name}-3`, stage: 'ready' })
    expect(await itsLogin()).toBe(200)
    // The agent says that it runs a moment after it was started.
    await expect.poll(() => fs.existsSync(path.join(t.paths.root, 'starts')), { timeout: 15_000 }).toBe(true)
    // Home is not taken from a hub that has a computer already.
    expect(loadConfig(t.paths)!.generalAgent ?? null).toBeNull()
  } finally {
    process.kill(runningPid(path.join(t.paths.root, 'kimaki.pid'))!)
    for (const machine of [name, `${name}-3`]) await t.hub.store.revokeBot(machine)
    for (const file of [`${name}-2.env`, `${name}-3.env`, 'connect.json', 'starts']) fs.rmSync(path.join(t.paths.root, file))
    await t.hub.twin.prisma.channel.deleteMany({ where: { name: 'kimaki' } })
    fs.rmSync(path.join(t.paths.root, 'kimaki-data'), { recursive: true })
    fs.mkdirSync(path.join(t.paths.root, 'kimaki-data'))
    await t.hub.reload()
  }
}, 60_000)

// The stand-in Kimaki never logs in; its bot does so here once it was started, and is gone again after.
async function comes<T>(connecting: Promise<T>, started: number, machine = 'desk'): Promise<T> {
  await expect.poll(() => fs.existsSync(path.join(t.paths.root, 'starts')) ? starts().length : 0, { timeout: 20_000 }).toBe(started)
  const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
  await bot.login(/^KIMAKI_BOT_TOKEN=(.+)$/m.exec(fs.readFileSync(path.join(t.paths.root, `${machine}.env`), 'utf8'))![1]!)
  try { return await connecting } finally { await bot.destroy() }
}

test.skipIf(process.platform !== 'linux')('one press: its bot, a running Kimaki and Home #general; a failed try is carried on, not made twice', async () => {
  expect(await local()).toMatchObject({ needs: null, here: true, machine: null, state: 'none', stage: null })
  // It cannot be set up yet: the page says at which step.
  fs.mkdirSync(path.join(t.paths.root, 'desk.env'))
  await expect(connectMachine(config(), t.paths, { machine: 'desk' })).rejects.toThrow()
  expect(await local()).toMatchObject({ machine: 'desk', state: 'setup', stage: 'failed', failed: 'setup' })
  fs.rmdirSync(path.join(t.paths.root, 'desk.env'))

  // One that ends at its start is not waited for: he hears of it now, not in five minutes.
  fs.writeFileSync(path.join(t.paths.root, 'break'), '')
  const began = performance.now()
  await expect(connectMachine(config(), t.paths, { machine: 'desk' })).rejects.toThrow(/stopped/)
  expect(performance.now() - began).toBeLessThan(15_000)
  expect(await local()).toMatchObject({ machine: 'desk', stage: 'failed', failed: 'start' })
  fs.rmSync(path.join(t.paths.root, 'break'))

  // His own OpenCode runs here and is too old for it: that is said, with what to do, and not again once it has gone.
  fs.writeFileSync(path.join(t.paths.root, 'old'), '')
  await expect(connectMachine(config(), t.paths, { machine: 'desk' })).rejects.toThrow(/OpenCode 2\.0\.10 on this computer is too old\. Run "opencode upgrade"/)
  expect(await local()).toMatchObject({ failed: 'start', old: { version: '2.0.10', needs: '2.0.29' } })
  fs.rmSync(path.join(t.paths.root, 'old'))
  fs.writeFileSync(path.join(t.paths.root, 'break'), '')
  await expect(connectMachine(config(), t.paths, { machine: 'desk' })).rejects.toThrow(/stopped/)
  expect(await local()).toMatchObject({ failed: 'start', old: null })
  fs.rmSync(path.join(t.paths.root, 'break'))

  // Another program holds the port of its OpenCode, which gets another one within this same try.
  const holder = net.createServer().listen(0, '127.0.0.1')
  await new Promise((resolve) => holder.once('listening', resolve))
  const held = (holder.address() as net.AddressInfo).port
  const settings = path.join(t.paths.root, '.config/opencode/service.json')
  fs.mkdirSync(path.dirname(settings), { recursive: true })
  fs.writeFileSync(settings, JSON.stringify({ port: held }))

  // What he asked in #general before it came is given to it, once it answers there.
  const general = (await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })).id
  const owner = await pairedDevice(t.hub, 'laptop')
  const asked = await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'Hello, can you help me?' } })
  const promise = (device: typeof owner, id: string) => device.json('/client/setup/machine/promised', { method: 'PUT', json: { message_id: id } })
  expect(await owner.json('/client/setup/machine')).toMatchObject({ general })
  expect(await promise(owner, asked.id)).toEqual({ promised: true })
  // Only his own, in Home #general.
  const { device: friend } = await memberDevice(t.hub, 'sam')
  await expect(promise(friend, asked.id)).rejects.toThrow(/403/)
  const other = await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'other' } })
  const elsewhere = await owner.json(`/client/channels/${other.id}/messages`, { method: 'POST', json: { content: 'And here?' } })
  await expect(promise(owner, elsewhere.id)).rejects.toThrow(/404/)
  const given: string[] = []
  const give = vi.spyOn(t.hub.twin, 'giveMessage').mockImplementation(async (id) => (given.push(id), 1))
  await comes(connectMachine(config(), t.paths, { machine: 'desk' }), 5)
  await expect.poll(() => given).toEqual([asked.id])
  give.mockRestore()
  // It has one now: nothing more is promised.
  expect(await promise(owner, asked.id)).toEqual({ promised: false })
  await expect.poll(() => local(false)).toMatchObject({ machine: 'desk', state: 'away', stage: 'ready', failed: null, here: false })
  const pid = runningPid(path.join(t.paths.root, 'kimaki.pid'))
  expect(pid).toBeGreaterThan(0)
  // Two that broke, one beside an old OpenCode, one whose port was held, and this one.
  expect(starts()).toHaveLength(5)
  const { port } = JSON.parse(fs.readFileSync(settings, 'utf8')) as { port: number }
  expect(port).not.toBe(held)
  expect(port).toBeGreaterThanOrEqual(20_000)
  holder.close()
  expect(starts().join()).not.toContain('leaked')
  // The second try used the bot of the first.
  expect((await t.hub.store.listBots()).filter((b) => b.machine === 'desk')).toHaveLength(1)
  expect(loadConfig(t.paths)!.generalAgent).toMatchObject({ machine: 'desk' })

  // The channel it made for itself while it was waited for is gone: #general is the one.
  expect(await t.hub.twin.prisma.channel.count({ where: { name: 'kimaki' } })).toBe(0)

  // Again: the same machine, the same bot, the same process.
  await comes(connectMachine(config(), t.paths), 5)
  expect(runningPid(path.join(t.paths.root, 'kimaki.pid'))).toBe(pid)
  expect((await t.hub.store.listBots()).filter((b) => !b.revokedAt && b.machine !== 'talk')).toHaveLength(1)
  await expect(connectMachine(config(), t.paths, { machine: 'other' })).rejects.toThrow(/already connected as desk/)
  // One that ends at its start is no agent, also where its channel is there already.
  process.kill(pid!)
  await expect.poll(() => runningPid(path.join(t.paths.root, 'kimaki.pid'))).toBeNull()
  fs.writeFileSync(path.join(t.paths.root, 'break'), '')
  await expect(connectMachine(config(), t.paths)).rejects.toThrow(/stopped during its first start/)
  expect(await local()).toMatchObject({ machine: 'desk', failed: 'start' })
  fs.rmSync(path.join(t.paths.root, 'break'))
  // Stopped: started again, by the Kimaki it was set up with, here one of his own choice. Nothing is downloaded for it.
  const env = path.join(t.paths.root, 'desk.env'), ours = path.join(t.paths.root, 'kimaki'), aside = path.join(t.paths.root, 'aside'), his = path.join(aside, 'node_modules/kimaki/dist/cli.js')
  fs.renameSync(ours, aside)
  fs.writeFileSync(env, fs.readFileSync(env, 'utf8').replace(/^# kimaki: .*$/m, `# kimaki: ${process.execPath} ${his}`))
  expect(await local()).toMatchObject({ needs: null })
  await comes(connectMachine(config(), t.paths), 7)
  expect(fs.existsSync(ours)).toBe(false)
  expect(fs.readFileSync(env, 'utf8')).toContain(`# kimaki: ${process.execPath} ${his}\n`)
  fs.renameSync(aside, ours)
  // Stopped, and its login is at the hub all the same: he started it another way.
  process.kill(runningPid(path.join(t.paths.root, 'kimaki.pid'))!)
  await expect.poll(() => runningPid(path.join(t.paths.root, 'kimaki.pid'))).toBeNull()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
  const ready = new Promise((resolve) => bot.once('clientReady', resolve))
  await bot.login(/^KIMAKI_BOT_TOKEN=(.+)$/m.exec(fs.readFileSync(path.join(t.paths.root, 'desk.env'), 'utf8'))![1]!)
  await ready
  try {
    expect(await local()).toMatchObject({ machine: 'desk', state: 'connected' })
    await connectMachine(config(), t.paths)
    expect(runningPid(path.join(t.paths.root, 'kimaki.pid'))).toBeNull()
    expect(starts()).toHaveLength(7)
  } finally { await bot.destroy() }
}, 60_000)

test('a try that is going on is not started twice; one whose process is gone has stopped', async () => {
  const file = path.join(t.paths.root, 'connect.json')
  const kept = fs.readFileSync(file, 'utf8')
  const put = (p: object) => fs.writeFileSync(file, JSON.stringify({ machine: 'desk', stage: 'start', at: new Date().toISOString(), ...p }))
  try {
    // A download can take long: what he asked just before he pressed is still given to it.
    const pressed = Date.now() - 50 * 60_000
    put({ pid: process.ppid, began: new Date(pressed).toISOString() })
    expect(promised(t.paths).since.getTime()).toBe(pressed - 3_600_000)
    put({ pid: process.ppid })
    const during = fs.readFileSync(file, 'utf8')
    expect(await local()).toMatchObject({ stage: 'start', failed: null })
    await startConnect(t.paths, '/nowhere')
    await expect(connectMachine(config(), t.paths)).rejects.toThrow(/being connected already/)
    expect(fs.readFileSync(file, 'utf8')).toBe(during)
    // Past the download there is nothing to take back: it goes on.
    expect(await cancelConnect(t.paths)).toBe(false)
    expect(fs.existsSync(path.join(t.paths.root, 'connect.cancel'))).toBe(false)
    // The computer was turned off half-way: it says so, and offers to go on.
    put({ pid: 2 ** 22 + 1 })
    expect(await local()).toMatchObject({ stage: 'failed', failed: 'start' })
    // Asked for in the app, the hub goes on with it by itself, and the page says how far it was. Cut a second time, it has its button meanwhile.
    for (const stage of ['setup', 'start']) {
      put({ pid: 2 ** 22 + 1, app: true, stage })
      expect(connectStands(t.paths)).toBe('cut')
      expect(await local()).toMatchObject({ stage, failed: null })
    }
    put({ pid: 2 ** 22 + 1, app: true, cuts: 1 })
    expect(connectStands(t.paths)).toBe('cut')
    expect(await local()).toMatchObject({ stage: 'failed', failed: 'start' })
    // Unless it was the computer that was turned off again: the hub, just started, goes on within seconds.
    put({ pid: 2 ** 22 + 1, app: true, cuts: 1, at: new Date(Date.now() - process.uptime() * 1000 - 60_000).toISOString() })
    expect(await local()).toMatchObject({ stage: 'start', failed: null })
    put({ pid: 2 ** 22 + 1, app: true, cuts: 5 })
    expect(connectStands(t.paths)).toBe(false)
    // One that ran before comes by itself with its computer: it is not ended under its own start.
    put({ pid: 2 ** 22 + 1, app: true, ran: true })
    expect(connectStands(t.paths)).toBe(false)
    // Gone on with, the page does not go back to the download.
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-job-'))
    try {
      fs.mkdirSync(path.join(repo, 'bin'))
      fs.writeFileSync(path.join(repo, 'bin/vocorum.js'), '')
      put({ pid: 2 ** 22 + 1, app: true })
      await startConnect(t.paths, repo, { again: true })
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ stage: 'start', cuts: 1, app: true })
      // A download counts on from the files that came in whole; the one it was at is begun anew.
      const cache = path.join(t.paths.root, 'kimaki.part/download/_cacache')
      for (const [name, mb] of [['content-v2', 7], ['tmp', 90]] as const) {
        fs.mkdirSync(path.join(cache, name), { recursive: true })
        fs.writeFileSync(path.join(cache, name, 'file'), Buffer.alloc(mb * 1e6))
      }
      put({ pid: 2 ** 22 + 1, app: true, stage: 'install', gotMb: 97 })
      expect(await local()).toMatchObject({ stage: 'install', gotMb: 7 })
      await startConnect(t.paths, repo, { again: true })
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ stage: 'install', gotMb: 7, had: 97 })
    } finally {
      for (const name of ['connect.log', 'jobs.json', 'kimaki.part']) fs.rmSync(path.join(t.paths.root, name), { recursive: true, force: true })
      fs.rmSync(repo, { recursive: true, force: true })
    }
    // A process id that something else got since.
    put({ pid: process.ppid, at: new Date(Date.now() - 60 * 60_000).toISOString() })
    expect(await local()).toMatchObject({ stage: 'failed', failed: 'start' })
  } finally { fs.writeFileSync(file, kept) }
})

test('the port in the way is the one of the last start, and never one that somebody only wrote about', () => {
  const failed = (port: number) => `│                        Error: Managed service port ${port} on 127.0.0.1 is already in use by another process. Configure\n`
  expect(portInTheWay(`${failed(49374)}|${failed(28311).slice(1)}`)).toBe(28311)
  expect(portInTheWay(`${failed(49374)}•  13:08:37  OPENCODE    connected to OpenCode 2.5.1 at http://127.0.0.1:49374\n`)).toBeNull()
  expect(portInTheWay('|  13:08:38  PROMPT      from owner: "Error: Managed service port 49374 on 127.0.0.1 is already in use"\n')).toBeNull()
})

test('the app offers it only on a system where a real first start has worked', async () => {
  expect((['linux', 'darwin', 'win32', 'freebsd'] as const).filter((system) => setsUpHere(system))).toEqual(['linux', 'darwin', 'win32'])
  const owner = await pairedDevice(t.hub, 'laptop')
  const features = async () => ((await owner.json('/client/state')) as { features: string[] }).features
  const system = vi.spyOn(process, 'platform', 'get')
  try {
    for (const [name, yes] of [['linux', true], ['darwin', true], ['win32', true], ['freebsd', false]] as const) {
      system.mockReturnValue(name)
      expect((await features()).includes('machine-setup')).toBe(yes)
    }
  } finally { system.mockRestore() }
})

test('only the hub\'s owner, at the hub\'s computer, can set it up', async () => {
  fs.writeFileSync(path.join(t.paths.root, 'connect.json'), JSON.stringify({ machine: 'desk', at: new Date().toISOString(), stage: 'failed', failed: 'start' }))
  const owner = await pairedDevice(t.hub, 'phone')
  // A paired device that is not at that computer sees how far it is, and may not start it.
  expect(await owner.json('/client/setup/machine')).toMatchObject({ here: false })
  await expect(owner.json('/client/setup/machine', { method: 'POST', json: {} })).rejects.toThrow(/403/)
  const { device: friend } = await memberDevice(t.hub, 'robin')
  await expect(friend.json('/client/setup/machine')).rejects.toThrow(/403/)
  await expect(friend.json('/client/setup/machine', { method: 'POST', json: {} })).rejects.toThrow(/403/)
  for (const device of [owner, friend]) await expect(device.json('/client/setup/machine', { method: 'DELETE' })).rejects.toThrow(/403/)
})
