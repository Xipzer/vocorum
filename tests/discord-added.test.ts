// "Move from Discord" on a computer that was added to a hub (src/discord/added.ts), with programs of its own that run on Node alone.
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { hubPaths, initHub } from '../src/config.ts'
import { readSide } from '../src/discord/side.ts'
import { Hub } from '../src/hub.ts'
import { joined } from '../src/join-computer.ts'
import { PROGRAMS } from '../src/kimaki-setup.ts'
import { readEnv, runningPid } from '../src/platform.ts'
import { pairedDevice, type TestDevice, startTestHub } from './helpers.ts'
import { BOT, G, madeUpDiscord, onlyOneSetsUp, SCHEMA, SHED, STAND_IN, usedKimaki } from './move-kit.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, fake: http.Server, home: string, port: number, letOthers: (() => void) | undefined, env: NodeJS.ProcessEnv
const at = (...names: string[]) => path.join(home, ...names)
const own = () => at('own/dist/cli.js')
const there = () => hubPaths(at('.vocorum'))
const freePort = () => new Promise<number>((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)) }) })
const vocorum = (args: string[], typed = '') => new Promise<{ code: number; said: string }>((resolve) => {
  const child = execFile(process.execPath, [path.resolve(import.meta.dirname, '../bin/vocorum.js'), ...args], { env, timeout: 200_000 }, (error, out, err) => resolve({ code: error ? Number(error.code ?? 1) : 0, said: out + err }))
  child.stdin!.end(typed)
})
const line = async (more: object = {}) => {
  const { challengeId, options } = await owner.json('/client/computers/confirm', { method: 'POST', json: { action: 'add' } })
  return owner.json('/client/computers/line', { method: 'POST', json: { ...more, challengeId, response: owner.authenticator.authenticate(options, owner.origin) } }) as Promise<{ code: string; unix: string }>
}
const who = async () => ((await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { pid: number }).pid
const argsOf = (pid: number) => execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)]).toString()
const agentArgs = () => argsOf(runningPid(at('.vocorum/kimaki.pid'))!)
/** What it said stands in the failure. */
const good = async (args: string[], typed?: string) => { const { code, said } = await vocorum(args, typed); expect(code, code ? said + fs.readFileSync(at('.vocorum/kimaki.log'), 'utf8').slice(-3000) : '').toBe(0); return said }
const guilds = async () => (await t.hub.store.botGuilds()).get(joined(there())!.machine!) ?? []

beforeAll(async () => {
  letOthers = await onlyOneSetsUp()
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } })
  t.hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web`, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub, 'my-laptop')
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-added-'))
  port = await freePort()
  fake = madeUpDiscord()
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve))
  fs.mkdirSync(at('bin'))
  for (const name of ['systemctl', 'launchctl']) fs.writeFileSync(at('bin', name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  fs.writeFileSync(at('bin/opencode'), '#!/bin/sh\necho "opencode v2.5.1"\n', { mode: 0o755 })
  for (const dir of ['own', '.vocorum/kimaki/node_modules/kimaki']) {
    fs.mkdirSync(at(dir, 'dist'), { recursive: true })
    fs.writeFileSync(at(dir, 'package.json'), '{"type":"module"}')
    fs.writeFileSync(at(dir, 'dist/cli.js'), STAND_IN)
  }
  fs.copyFileSync(path.join(PROGRAMS, 'package-lock.json'), at('.vocorum/kimaki/package-lock.json'))
  fs.writeFileSync(at('schema.sql'), SCHEMA)
  fs.mkdirSync(at('.kimaki'))
  usedKimaki(at('.kimaki'))
  env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(VOCORUM_|KIMAKI_|OPENCODE_|OPENAI_|GEMINI_)/.test(name))), PATH: `${at('bin')}${path.delimiter}${process.env['PATH']}`, HOME: home, SHELL: '/bin/bash', XDG_STATE_HOME: at('state'), VOCORUM_DIR: at('.vocorum'), VOCORUM_DISCORD_API: `http://127.0.0.1:${(fake.address() as net.AddressInfo).port}/api/v10`, STAND_IN_ROOT: home, STAND_IN_PORT: String(port), STAND_IN_HUB: t.hub.localUrl, STAND_IN_REPO: path.resolve(import.meta.dirname, '..') }
  spawn(process.execPath, [own(), '--data-dir', at('.kimaki'), '--machine-name', 'garden-mac'], { env, stdio: 'ignore', detached: true }).unref()
}, 400_000)

afterAll(async () => {
  for (const pid of [await who().catch(() => null), runningPid(at('.vocorum/kimaki.pid')), runningPid(at('.vocorum/discord-side.pid'))]) if (pid) try { process.kill(pid) } catch {}
  fake?.close()
  await t?.cleanup()
  fs.rmSync(home, { recursive: true, force: true })
  letOthers?.()
})

test.skipIf(process.platform !== 'linux')('its Kimaki on Discord answers in the servers the hub has, with a code of the owner, and is given back', async () => {
  await expect.poll(() => who().catch(() => 0), { timeout: 20_000 }).toBeGreaterThan(0)
  const first = await line()
  await good(['join', first.unix.split('--join ')[1]!], `${first.code}\n`)
  const { machine } = joined(there())!, key = readEnv(at(`.vocorum/${machine}.env`))['KIMAKI_BOT_TOKEN']!
  // Nobody was asked who is not at a terminal, and nothing changed.
  expect(argsOf(await who())).toContain(own())

  // A server the hub does not have stays where it is.
  const none = await vocorum(['discord', 'connect'])
  expect(none.code).toBe(1)
  expect(none.said).toContain('Garden Club is not in Vocorum yet')
  expect(argsOf(await who())).toContain(own())
  // One of the hub's own is not given to who only names it.
  const home0 = t.config.guildId, before = await guilds()
  await t.hub.store.addGuild('Only here', { id: '1500000000000000777' })
  await t.hub.reload()
  const named = async (servers: string[], code?: string, bot = BOT) => (await fetch(`${t.hub.localUrl}/hub/computer`, { method: 'POST', headers: { authorization: `Bot ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ discord_user_id: bot, name: 'Helper', servers, code }) })).json()
  expect(await named([home0, '1500000000000000777'])).toMatchObject({ servers: [] })
  expect(await guilds()).toEqual(before)

  await t.hub.mirror.guild(null, G, 'Garden Club')
  await t.hub.mirror.channel(null, { id: SHED, guild_id: G, type: 0, name: 'shed' } as never)
  // Added long ago: its key alone is not enough.
  await t.hub.store.db.execute({ sql: 'UPDATE computer_lines SET used_at = used_at - 86400000 WHERE machine = ?', args: [machine] })
  expect(await named([G])).toMatchObject({ why: 'code' })
  expect(await named([G], 'WRONGX')).toMatchObject({ why: 'none' })
  expect(await guilds()).not.toContain(G)

  const second = await line()
  for (let i = 0; i < 6; i++) expect(await named([G])).toMatchObject({ why: 'code' })
  // Another computer's bot: refused, and the code is still good.
  const other = '1500000000000000098'
  await t.hub.store.addBot('shed-mac')
  await t.hub.reload()
  await t.hub.mirror.machineBot('shed-mac', { discord_user_id: other, name: 'Shed' }, 'owner')
  expect(await named([G], second.code, other)).toMatchObject({ error: expect.any(String) })
  expect(await guilds()).not.toContain(G)
  expect(await good(['discord', 'connect'], `${second.code}\n`)).toContain('Helper answers on Discord and in Vocorum now: Garden Club.')
  expect(await guilds()).toContain(G)
  expect(await t.hub.mirror.machineBots()).toMatchObject({ [machine!]: { discord_user_id: BOT, name: 'Helper' } })
  expect(readSide(there())).toMatchObject({ stage: 'ready', was: { how: 'command' }, servers: [{ id: G }] })
  expect(argsOf(await who())).toContain(`--data-dir ${at('.kimaki')} --peer-data-dir ${at('.vocorum/kimaki-data')}`)
  expect(argsOf(await who())).toContain('--machine-name garden-mac')
  expect(agentArgs()).toContain(`--peer-data-dir ${at('.kimaki')}`)
  // It is in the server now: its key alone does not make it another bot.
  expect(await named([G], undefined, '1500000000000000097')).toMatchObject({ why: 'code' })
  expect(await named([G])).toMatchObject({ servers: [{ id: G }] })
  expect(await t.hub.mirror.machineBots()).toMatchObject({ [machine!]: { discord_user_id: BOT } })
  // The code is spent.
  expect(await owner.json('/client/computers')).toMatchObject({ line: null })

  // The line run again, which is how it gets new programs, leaves the two together.
  process.kill(runningPid(at('.vocorum/kimaki.pid'))!)
  await expect.poll(async () => (await t.hub.sessions.machines()).some((m) => m.name === machine && m.online), { timeout: 20_000 }).toBe(false)
  await good(['join'])
  expect(agentArgs()).toContain(`--peer-data-dir ${at('.kimaki')}`)
  await expect.poll(() => who().then(argsOf, () => ''), { timeout: 20_000 }).toContain('--peer-data-dir')

  expect((await vocorum(['discord', 'disconnect'])).said).toContain('Your own Kimaki runs on Discord again')
  await expect.poll(() => who().then(argsOf, () => ''), { timeout: 20_000 }).toContain(own())
  await expect.poll(() => agentArgs(), { timeout: 20_000 }).not.toContain('--peer-data-dir')

  // Gone altogether, his own answers as before.
  await good(['discord', 'connect'])
  await good(['uninstall', '--yes'])
  await expect.poll(() => who().then(argsOf, () => ''), { timeout: 20_000 }).toContain(own())
  expect(fs.existsSync(at('.vocorum/joined.json'))).toBe(false)
}, 280_000)
