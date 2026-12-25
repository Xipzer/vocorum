// `vocorum talk` (src/talk-setup.ts): what is in the way is said in plain words, a download is only taken
// when it is the file named, and setup and remove touch no Talk bot but their own.

import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { fetchFile, makeBot, talkKilled, talkObstacles, talkPaths, talkSlow, talkRemove, talkSetup, talkTerms } from '../src/talk-setup.ts'
import { bestObstacle } from '../src/talk-best.ts'
import { chooseTalk, talkChoice } from '../src/talk-choice.ts'
import { thisProcess, writePid } from '../src/folder-owner.ts'
import { hubPaths, initHub } from '../src/config.ts'
import { memberDevice, pairedDevice, startTestHub } from './helpers.ts'

const GOOD = { platform: 'linux', arch: 'x64', trustsCerts: true, glibc: '2.39', cpu: 'sse2 avx avx2', memory: 16 * 1024 ** 3, free: 50e9 }

test('each thing in the way is said in plain words, and nothing on a computer that will do', () => {
  expect(talkObstacles(GOOD)).toEqual([])
  expect(talkObstacles({ ...GOOD, node: '22.18.0', trustsCerts: false })[0]).toMatch(/newer Node\.js: 22\.19 or later.*This one is 22\.18\.0.*rest of Vocorum runs/)
  for (const [platform, arch] of [['darwin', 'x64'], ['win32', 'x64'], ['linux', 'arm64']]) expect(talkObstacles({ ...GOOD, platform, arch })[0]).toMatch(/preview for Linux.*Apple's own chip.*your phone/)
  const mac = { ...GOOD, platform: 'darwin', arch: 'arm64', glibc: null, cpu: null, release: '23.0.0' }
  expect(talkObstacles(mac)).toEqual([])
  expect(talkObstacles({ ...mac, release: '22.6.0' })).toEqual(['Talk needs macOS 14 or later.'])
  expect(talkObstacles({ ...mac, free: 1e9 })[0]).toMatch(/1\.0 GB are free/)
  expect(bestObstacle(null, false, 'darwin')).toMatch(/no Best for Apple's chip yet/)
  expect(bestObstacle(null, false, 'linux')).toMatch(/NVIDIA graphics card with 4 GB/)
  expect(talkObstacles({ ...GOOD, glibc: null })[0]).toMatch(/Alpine/)
  expect(talkObstacles({ ...GOOD, glibc: '2.17' })[0]).toMatch(/glibc 2\.17/)
  expect(talkObstacles({ ...GOOD, cpu: 'sse2 avx' })[0]).toMatch(/AVX2/)
  expect(talkObstacles({ ...GOOD, memory: 2 * 1024 ** 3 })[0]).toMatch(/2\.0 GB in all/)
  expect(talkObstacles({ ...GOOD, free: 1e9 })[0]).toMatch(/1\.0 GB are free/)
})

test('one that was killed is said, with why that is most often; one that runs, ended or stopped with the computer is not', () => {
  const runs = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'talk-runs-')), 'runs')
  expect(talkKilled({ runs })).toBeNull()
  writePid(runs, process.pid)
  expect(talkKilled({ runs })).toBeNull()
  fs.writeFileSync(runs, '4194304\n')
  expect(talkKilled({ runs })).toMatch(/memory runs out.*2\.5 GB/)
  expect(talkKilled({ runs }, Date.now() + 1000)).toBeNull()
  fs.rmSync(path.dirname(runs), { recursive: true })
})

test('a slow computer is told what that means for him, and is no obstacle', () => {
  expect(talkSlow({ made: 1.2, sounds: 4.5, behind: 0.8 })).toBeNull()
  expect(talkSlow({ made: 3.4, sounds: 4.5, behind: 0.8 })).toMatch(/a little slow.*about 3 seconds\.$/)
  expect(talkSlow({ made: 8.1, sounds: 4.5, behind: 0.8 })).toMatch(/about 8 seconds, and there are breaks.*use it all the same/)
  expect(talkSlow({ made: 1.2, sounds: 4.5, behind: 3.2 })).toMatch(/hears you about 3 seconds late/)
  expect(talkSlow({ made: 1.2, sounds: 4.5, behind: null })).toMatch(/did not understand/)
})

test('what it costs and under which licences is said before the question', () => {
  const terms = talkTerms()
  for (const word of ['AI provider gets your', 'Download', 'Memory', 'NVIDIA Open Model License', 'GPL 3', 'Apache 2.0', 'https://', 'vocorum talk remove']) expect(terms).toContain(word)
})

const DATA = crypto.randomBytes(300_000)
let server: http.Server
let url = ''
let breakAt = 0
let asked: Array<string | undefined> = []
let dir = ''

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-setup-'))
  server = http.createServer((req, res) => {
    asked.push(req.headers.range)
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
    res.writeHead(from ? 206 : 200)
    if (!breakAt) return void res.end(DATA.subarray(from))
    res.write(DATA.subarray(from, breakAt), () => setTimeout(() => res.destroy(), 50))
    breakAt = 0
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/model`
})
afterAll(() => {
  server.close()
  fs.rmSync(dir, { recursive: true })
})

const file = { name: 'model', url: '', bytes: DATA.length, sha256: crypto.createHash('sha256').update(DATA).digest('hex') }

test('a download that breaks off goes on where it stopped', async () => {
  asked = []
  breakAt = 100_000
  const to = path.join(dir, 'model')
  await fetchFile({ ...file, url }, to)
  expect(fs.readFileSync(to).equals(DATA)).toBe(true)
  expect(asked[0]).toBeUndefined()
  expect(asked[1]).toBe('bytes=100000-')
})

test('another file than the one named is never taken', async () => {
  const to = path.join(dir, 'other')
  await expect(fetchFile({ ...file, url, sha256: '0'.repeat(64) }, to, () => {}, 1)).rejects.toThrow(/not the file it should be/)
  expect(fs.readdirSync(dir).filter((f) => f.startsWith('other'))).toEqual([])
  // One that does not end is not read to its end.
  let got = 0
  await expect(fetchFile({ ...file, url, bytes: 1000 }, to, (bytes) => (got = bytes), 1)).rejects.toThrow(/not the file it should be/)
  expect(got).toBeLessThanOrEqual(1000)
})

test('its bot: every server but Admin, one key kept, and never in the place of another Talk bot by itself', async () => {
  const t = await startTestHub()
  const { hub } = t
  const config = { ...t.config, port: hub.port }
  const { paths } = hub.options
  try {
    const active = async () => (await hub.store.listBots()).filter((b) => b.machine === 'talk' && !b.revokedAt)
    const others = await hub.store.addBot('talk')
    await expect(makeBot(config, paths, false)).rejects.toThrow(/already has a Talk bot.*--replace/)
    await expect(talkSetup(config, paths, { agree: async () => { throw new Error('asked') }, say: () => {} })).rejects.toThrow(/--replace|preview for Linux|newer Node/)
    // Nothing of its own is here: remove leaves the other one alone.
    expect(await talkRemove(config, paths)).toEqual([])
    expect((await active())[0]!.clientId).toBe(others.clientId)

    const at = talkPaths(paths)
    fs.mkdirSync(at.root, { mode: 0o700 })
    // A server kept for a machine the hub trusts only in part is not its either.
    await hub.store.db.execute({ sql: "INSERT INTO guilds (id, name, position, created_at) VALUES ('77', 'Kept', 1, 1)", args: [] })
    await hub.store.addBot('helper', ['77'])
    config.semiTrusted = ['helper']
    await makeBot(config, paths, true)
    const [mine] = await active()
    expect(mine!.clientId).not.toBe(others.clientId)
    expect(fs.statSync(at.env).mode & 0o777).toBe(0o600)
    expect(fs.readFileSync(at.env, 'utf8')).toContain(`TALK_BOT_TOKEN=${mine!.clientId}:`)
    expect((await hub.store.botUsers()).get('talk')?.name).toBe('Talk')
    expect((await hub.store.botGuilds()).get('talk')).toEqual([config.guildId])
    // Again: the same key.
    await makeBot(config, paths, false)
    expect((await active())[0]!.clientId).toBe(mine!.clientId)

    // Someone put another in its place: that one stays.
    await hub.store.revokeBot('talk')
    const later = await hub.store.addBot('talk')
    await talkRemove(config, paths)
    expect(fs.existsSync(at.root)).toBe(false)
    expect((await active())[0]!.clientId).toBe(later.clientId)
  } finally {
    await t.cleanup()
  }
}, 60_000)

test('the app: the owner alone sees and chooses; what cannot run is refused with its reason, and a try that broke off says so', async () => {
  const t = await startTestHub()
  const { paths } = t.hub.options
  try {
    const owner = await pairedDevice(t.hub), { device: member } = await memberDevice(t.hub, 'member')
    const put = (device: typeof owner, strength: string) => device.fetch('/client/talk/setup', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ strength }) }).then((r) => r.status)
    expect((await owner.json('/client/state')).features).toContain('talk-setup')
    expect((await member.json('/client/state')).features).not.toContain('talk-setup')
    expect((await owner.json('/client/talk/setup')).state).toBe('none')
    expect((await member.fetch('/client/talk/setup')).status).toBe(403)
    expect([await put(member, 'none'), await put(owner, 'loud'), await put(owner, 'none')]).toEqual([403, 400, 200])
    const first = await talkChoice(paths, t.hub.store)
    expect(first).toMatchObject({ state: 'none', strength: null })
    expect(first.options.map((o) => o.id)).toEqual(['best', 'light'])
    const progress = path.join(paths.root, 'talk-setup.json')
    fs.writeFileSync(progress, JSON.stringify({ id: 'x', strength: 'light', at: new Date().toISOString(), ...thisProcess(), percent: 40 }))
    expect(await talkChoice(paths, t.hub.store)).toMatchObject({ state: 'loading', strength: 'light', percent: 40 })
    fs.writeFileSync(progress, JSON.stringify({ id: 'x', strength: 'light', at: new Date().toISOString(), ...thisProcess(), started: 'another', percent: 40 }))
    expect(await talkChoice(paths, t.hub.store)).toMatchObject({ state: 'failed', why: expect.stringMatching(/goes on where it stopped/) })
    fs.writeFileSync(progress, JSON.stringify({ id: 'x', strength: 'light', at: new Date().toISOString(), ...thisProcess(), failed: 'No room.' }))
    expect(await talkChoice(paths, t.hub.store)).toMatchObject({ state: 'failed', why: 'No room.' })
    // Off clears it.
    expect((await chooseTalk(paths, t.hub.store, 'none')).state).toBe('none')
    // After an update that wants other parts it is no Talk that is off: it says why, and can be turned off.
    const at = talkPaths(paths)
    fs.mkdirSync(at.root, { mode: 0o700 })
    await makeBot({ ...t.config, port: t.hub.port }, paths, false)
    expect(await talkChoice(paths, t.hub.store)).toMatchObject({ state: 'failed', strength: 'light', why: expect.stringMatching(/new parts/) })
    fs.rmSync(at.root, { recursive: true })
    await t.hub.store.revokeBot('talk')
    // A Talk bot from elsewhere is not touched.
    await t.hub.store.addBot('talk')
    const other = await talkChoice(paths, t.hub.store)
    expect(other).toMatchObject({ state: 'on', strength: null })
    expect(other.options.every((o) => o.off)).toBe(true)
    await expect(chooseTalk(paths, t.hub.store, 'light')).rejects.toThrow(/set up by hand/)
    await expect(chooseTalk(paths, t.hub.store, 'none')).rejects.toThrow(/set up by hand/)
    expect(other.by_hand).toBe(true)
    expect((await t.hub.store.listBots()).some((b) => b.machine === 'talk' && !b.revokedAt)).toBe(true)
  } finally {
    await t.cleanup()
  }
}, 60_000)

test('a choice taken back ends its job, also one that was only starting, and what that one runs', async () => {
  const t = await startTestHub()
  const { paths } = t.hub.options
  const file = path.join(paths.root, 'talk-setup.json')
  const write = (more: object) => fs.writeFileSync(file, JSON.stringify({ id: 'first', strength: 'light', at: new Date().toISOString(), ...more }))
  const cli = path.resolve(import.meta.dirname, '../bin/vocorum.js')
  const job = (id: string) => spawnSync(process.execPath, [cli, 'talk', 'setup', '--for-app', id, '--light'], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, VOCORUM_DIR: paths.root } })
  try {
    initHub(paths, { port: t.hub.port })
    // Its choice is gone, or is another one now, before it said a word.
    expect(job('first').stdout).toMatch(/Another choice was made/)
    write({ id: 'second' })
    expect(job('first').stdout).toMatch(/Another choice was made/)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ id: 'second' })
    // One that runs, with a program of its own.
    const running = spawn('sh', ['-c', 'sleep 60 & echo $!; wait'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const child = Number(await new Promise((resolve) => running.stdout.once('data', (text) => resolve(String(text)))))
    const pidFile = path.join(paths.root, 'running.pid')
    writePid(pidFile, running.pid!)
    const [, started] = fs.readFileSync(pidFile, 'utf8').split('\n')
    write({ pid: running.pid, started })
    expect((await talkChoice(paths, t.hub.store)).state).toBe('loading')
    expect((await chooseTalk(paths, t.hub.store, 'none')).state).toBe('none')
    await expect.poll(() => [running.pid!, child].map((pid) => { try { return process.kill(pid, 0) && fs.readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z') === false } catch { return false } })).toEqual([false, false])
  } finally {
    await t.cleanup()
  }
}, 60_000)

test('on a Mac its service is taken away too, or launchd would start what is gone', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-mac-'))
  const { HOME } = process.env
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    process.env['HOME'] = root
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const paths = hubPaths(path.join(root, 'trial'))
    const agents = path.join(root, 'Library/LaunchAgents')
    fs.mkdirSync(agents, { recursive: true })
    fs.mkdirSync(talkPaths(paths).root, { recursive: true })
    for (const name of ['dev.vocorum-trial', 'dev.vocorum-trial-talk-preview']) fs.writeFileSync(path.join(agents, `${name}.plist`), '')
    expect(await talkRemove(null, paths)).toEqual([expect.stringMatching(/dev\.vocorum-trial-talk-preview is stopped and removed/), expect.stringMatching(/is deleted/)])
    // The hub's own stays.
    expect(fs.readdirSync(agents)).toEqual(['dev.vocorum-trial.plist'])
  } finally {
    Object.defineProperty(process, 'platform', platform)
    process.env['HOME'] = HOME
    fs.rmSync(root, { recursive: true })
  }
})

test('remove takes its bot\'s key back and leaves nothing behind', async () => {
  const t = await startTestHub()
  const { paths } = t.hub.options
  const config = { ...t.config, port: t.hub.port }
  const at = talkPaths(paths)
  try {
    fs.mkdirSync(at.models, { recursive: true })
    await makeBot(config, paths, false)
    const token = /TALK_BOT_TOKEN=(.*)/.exec(fs.readFileSync(at.env, 'utf8'))![1]
    const me = () => fetch(`http://127.0.0.1:${t.hub.port}/api/v10/users/@me`, { headers: { authorization: `Bot ${token}` } }).then((r) => r.status)
    expect(await me()).toBe(200)
    expect(await talkRemove(config, paths)).toHaveLength(2)
    expect(await me()).toBe(401)
    expect(fs.existsSync(at.root)).toBe(false)
  } finally {
    await t.cleanup()
  }
}, 60_000)
