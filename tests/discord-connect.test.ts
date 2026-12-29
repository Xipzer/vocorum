// "Move from Discord" (src/discord/connect.ts) with a made-up Discord and a stand-in Kimaki: the person's own is
// stopped, the hub's Kimaki answers on both sides, and going back leaves all as it was. Nothing is installed and no
// service manager is touched. The rows and the sheet are tests/move-from-discord.browser.test.ts's.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { initHub, loadConfig } from '../src/config.ts'
import { connectDiscord, readsOf, withoutCopy } from '../src/discord/connect.ts'
import { disconnectDiscord, discordRuns, launchdJobs, lookAtDiscord, theirChoices } from '../src/discord/theirs.ts'
import { inStep, moveGoesOn, moveNow, moveStands } from '../src/discord/move.ts'
import { jobs } from '../src/discord/local.ts'
import { discordPeer, readSide } from '../src/discord/side.ts'
import { startedAt } from '../src/folder-owner.ts'
import { readEnv, runningPid } from '../src/platform.ts'
import { startTestHub } from './helpers.ts'
import { BOT, G, madeUpDiscord, onlyOneSetsUp, routes, SAM, SCHEMA, SHED, STAND_IN, THREAD, usedKimaki } from './move-kit.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, fake: http.Server, home: string, port: number, letOthers: (() => void) | undefined
const saved = { ...process.env }
const at = (...names: string[]) => path.join(home, ...names)
const started = () => (fs.existsSync(at('started')) ? fs.readFileSync(at('started'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { theirs: boolean; side: string; args: string[]; key: string | null; garden: string | null }) : [])
const freePort = () => new Promise<number>((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)) }) })
const whoAnswers = async () => ((await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { pid: number }).pid
const argsOf = (pid: number) => execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)]).toString()
const own = () => at('own/dist/cli.js')
const discordPid = () => parseInt(fs.readFileSync(path.join(t.paths.root, 'discord-side.pid'), 'utf8').replace(/^\D+/, ''))

async function startTheirs() {
  spawn(process.execPath, [own(), '--data-dir', at('.kimaki'), '--machine-name', 'garden-mac'], { env: { ...process.env, OPENAI_API_KEY: 'only-in-that-terminal', GARDEN_TOKEN: 'a b' }, stdio: 'ignore', detached: true }).unref()
  await expect.poll(() => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false), { timeout: 20_000 }).toBe(true)
}

beforeAll(async () => {
  letOthers = await onlyOneSetsUp()
  t = await startTestHub()
  home = t.paths.root
  initHub(t.paths, { port: Number(new URL(t.hub.localUrl).port) })
  port = await freePort()
  fake = madeUpDiscord()
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve))
  fs.mkdirSync(at('bin'))
  for (const name of ['systemctl', 'launchctl']) fs.writeFileSync(at('bin', name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  fs.writeFileSync(at('bin/opencode'), '#!/bin/sh\necho "opencode v2.5.1"\n', { mode: 0o755 })
  for (const dir of ['own', 'kimaki/node_modules/kimaki']) {
    fs.mkdirSync(at(dir, 'dist'), { recursive: true })
    fs.writeFileSync(at(dir, 'package.json'), '{"type":"module"}')
    fs.writeFileSync(at(dir, 'dist/cli.js'), STAND_IN)
  }
  fs.writeFileSync(at('schema.sql'), SCHEMA)
  fs.writeFileSync(at('.bash_profile'), 'export GARDEN_TOKEN="a b"\n')
  fs.mkdirSync(at('.kimaki'))
  usedKimaki(at('.kimaki'))
  for (const name of Object.keys(process.env)) if (/^(VOCORUM_DIR|KIMAKI_|OPENCODE_|OPENAI_|GEMINI_)/.test(name)) delete process.env[name]
  Object.assign(process.env, { PATH: `${at('bin')}${path.delimiter}${saved['PATH']}`, HOME: home, VOCORUM_THEIR_KIMAKI: at('.kimaki'), SHELL: '/bin/bash', XDG_STATE_HOME: at('state'), VOCORUM_DISCORD_API: `http://127.0.0.1:${(fake.address() as net.AddressInfo).port}/api/v10`, STAND_IN_ROOT: home, STAND_IN_PORT: String(port), STAND_IN_REPO: path.resolve(import.meta.dirname, '..'), STAND_IN_HUB: t.hub.localUrl })
}, 400_000)

afterAll(async () => {
  for (const pid of [await whoAnswers().catch(() => null), ...['kimaki.pid', 'discord-side.pid'].map((f) => runningPid(at(f)))]) if (pid) try { process.kill(pid) } catch {}
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name]
  Object.assign(process.env, saved)
  fake?.close()
  await t?.cleanup()
  letOthers?.()
})

test('what a person chose at the start of his own Kimaki goes on, and what the hub says does not', () => {
  expect(theirChoices(['node', 'cli.js', '--data-dir', '/x', '--machine-name', 'garden-mac', '--no-analytics', '--verbose', '--default-channel=9'])).toEqual(['--machine-name', 'garden-mac', '--no-analytics', '--default-channel=9'])
})

test('launchd is asked for what runs at the screen, also over ssh', () => {
  const printed = 'gui/501 = {\n\ttype = login\n\tservices = {\n\t\t     612      - \torg.example.kimaki\n\t\t       0      - \torg.example.off\n\t\t     700    (pe) \torg.example.other\n\t}\n\n\tunmanaged processes = {\n\t\t     9 - no\n\t}\n}'
  expect([...launchdJobs(printed)]).toEqual([[612, 'org.example.kimaki'], [700, 'org.example.other']])
  expect(launchdJobs('').size).toBe(0)
})

test("Kimaki's shared bot reaches its servers; whose they are is said only where nobody else is in them", async () => {
  const dir = at('shared')
  fs.mkdirSync(dir)
  usedKimaki(dir)
  const behind = (proxy: string) => {
    const db = new DatabaseSync(path.join(dir, 'kimaki.db'))
    db.prepare("UPDATE bot_tokens SET bot_mode = 'gateway', client_id = 'one', client_secret = 'two', proxy_url = ?").run(proxy)
    db.close()
  }
  behind('wss://discord-gateway.kimaki.dev')
  expect(await lookAtDiscord(dir)).toMatchObject({ shared: true, you: null, servers: [{ id: G }] })
  const members = `/guilds/${G}/members`, all = routes[members]
  routes[members] = (all as unknown[]).slice(0, 1)
  expect(await lookAtDiscord(dir)).toMatchObject({ you: { id: SAM } })
  routes[members] = all
  // Its login goes to its makers alone, and never in the clear.
  for (const other of ['http://discord-gateway.kimaki.dev', 'wss://kimaki.dev.example.com']) {
    behind(other)
    expect(await lookAtDiscord(dir)).toBeNull()
  }
})

test.skipIf(process.platform !== 'linux')('the hub finds it by itself, one that fails goes back, then both sides answer with one Kimaki, and Stop gives his own back', async () => {
  await startTheirs()
  const first = await whoAnswers()
  expect(await lookAtDiscord()).toMatchObject({ bot: { name: 'Helper' }, shared: false, you: { id: SAM, name: 'Sam' }, servers: [{ id: G, name: 'Garden Club' }], threads: 1 })
  const offer = await moveNow(t.paths, true)
  expect(offer).toMatchObject({ here: true, on: false, stage: null, found: { bot: 'Helper', you: 'Sam', threads: 1, keys: ['GARDEN_TOKEN', 'OPENAI_API_KEY'], without: false } })
  expect(JSON.stringify(offer)).not.toMatch(/only-in-that|a b/)
  const move = (log: string[] = []) => connectDiscord(loadConfig(t.paths)!, t.paths, { copy: true, log: (line) => { log.push(line); if (process.env['MOVE_LOG']) fs.appendFileSync(process.env['MOVE_LOG'], line + '\n') } })

  // Something else starts it again and again: two would answer with one login, so all stays as it was.
  process.kill(first)
  const loop = spawn('/bin/sh', ['-c', `while [ ! -e "$HOME/enough" ]; do "$0" "$1" --data-dir "$HOME/.kimaki"; sleep 1; done`, process.execPath, own()], { stdio: 'ignore' })
  await expect.poll(async () => argsOf(await whoAnswers().catch(() => process.pid)), { timeout: 20_000 }).toContain(own())
  // Pressed while the install still sets up this computer's agent: the move waits for that one's end, and is not refused.
  const install = spawn('/bin/sleep', ['4'], { stdio: 'ignore' })
  fs.writeFileSync(at('connect.json'), JSON.stringify({ machine: 'garden-mac', stage: 'setup', at: new Date().toISOString(), pid: install.pid, started: startedAt(install.pid!) }))
  const told: string[] = []
  await expect(move(told)).rejects.toThrow(/starts Kimaki on Discord again/)
  expect(told[0]).toMatch(/being set up/)
  expect(install.exitCode).toBe(0)
  expect(discordPeer(t.paths)).toBeNull()
  expect(execFileSync('ps', ['-eww', '-o', 'args=']).toString().split('\n').filter((line) => line.startsWith(`${process.execPath} ${own()}`))).toHaveLength(1)
  fs.writeFileSync(at('enough'), '')
  process.kill(await whoAnswers())
  await new Promise((resolve) => loop.on('exit', resolve))
  await startTheirs()

  // One that comes late, once both already ran together: the same.
  const rename = fs.renameSync
  const late = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to)
    if (path.basename(String(to)) !== 'discord-side.json' || !fs.readFileSync(to, 'utf8').includes('"history"')) return
    late.mockRestore()
    process.kill(discordPid(), 'SIGKILL')
    spawn(process.execPath, [own(), '--data-dir', at('.kimaki')], { stdio: 'ignore', detached: true }).unref()
  })
  await expect(move()).rejects.toThrow(/starts Kimaki on Discord again/)
  await expect.poll(() => whoAnswers().catch(() => 0)).not.toBe(0)
  expect(argsOf(await whoAnswers())).toContain(own())
  process.kill(await whoAnswers())
  await startTheirs()

  // The hub's Kimaki does not start on Discord: his own answers again, as he started it.
  fs.writeFileSync(at('break'), '')
  await expect(move()).rejects.toThrow()
  fs.rmSync(at('break'))
  expect(readSide(t.paths)).toMatchObject({ stage: 'failed', failed: expect.any(String) })
  expect(discordPeer(t.paths)).toBeNull()
  await expect.poll(() => whoAnswers().catch(() => 0), { timeout: 20_000 }).toBeGreaterThan(0)
  expect(argsOf(await whoAnswers())).toContain(`${own()} --data-dir ${at('.kimaki')} --machine-name garden-mac`)
  expect(started().findLast((s) => s.side === 'discord')).toMatchObject({ theirs: true, key: 'only-in-that-terminal', garden: 'a b' })

  // A Kimaki from before it could leave Discord alone is not told to.
  const cli = at('kimaki/node_modules/kimaki/dist/cli.js')
  fs.writeFileSync(cli, STAND_IN.replace('still answers', 'answers'))
  await expect(connectDiscord(loadConfig(t.paths)!, t.paths, { copy: false })).rejects.toThrow(/newer Kimaki/)
  fs.writeFileSync(cli, STAND_IN)
  expect(await withoutCopy(t.paths)).toBe(true)
  expect(argsOf(await whoAnswers())).toContain(own())

  const lines: string[] = []
  await move(lines)
  expect(readSide(t.paths)).toMatchObject({ stage: 'ready', copy: true, was: { how: 'command' }, servers: [{ id: G }] })
  expect(lines.join('\n')).not.toMatch(/only-in-that|a b"/)
  const now = started(), last = (side: string) => now.findLast((s) => s.side === side)!
  expect(last('discord')).toMatchObject({ theirs: false, key: 'only-in-that-terminal', garden: 'a b' })
  expect(last('discord').args.join(' ')).toContain(`--data-dir ${at('.kimaki')} --peer-data-dir ${at('kimaki-data')}`)
  expect(last('discord').args.join(' ')).toContain('--machine-name garden-mac')
  expect(last('hub')).toMatchObject({ theirs: false, key: 'only-in-that-terminal' })
  expect(last('hub').args.join(' ')).toContain(`--peer-data-dir ${at('.kimaki')}`)
  // Nobody else on this computer reads the keys.
  for (const file of ['discord-side.settings', `${(await t.hub.store.listBots())[0]!.machine}.env`]) expect(fs.statSync(at(file)).mode & 0o077).toBe(0)
  expect(await discordRuns(t.paths)).toBe(true)

  // His models hold on both sides.
  const ours = new DatabaseSync(at('kimaki-data/kimaki.db'), { readOnly: true })
  expect(ours.prepare('SELECT * FROM channel_models').all()).toEqual([{ channel_id: SHED, model_id: 'good/model' }])
  ours.close()
  // He has his own name, and what he said is his.
  expect(await t.hub.twin.prisma.user.findUnique({ where: { id: t.config.ownerUserId } })).toMatchObject({ globalName: 'Sam' })
  await expect.poll(() => t.hub.twin.prisma.message.findMany({ where: { channelId: THREAD }, orderBy: { id: 'asc' }, select: { content: true, authorId: true } }), { timeout: 40_000 }).toEqual([{ content: 'When do I cut them?', authorId: t.config.ownerUserId }, { content: 'In late winter.', authorId: BOT }])
  await expect.poll(() => inStep(t.paths), { timeout: 40_000, interval: 500 }).toEqual([{ id: G, name: 'Garden Club', state: 'step' }])
  // All was read once: from here on a run fetches only what is new.
  await expect.poll(() => readsOf(t.paths)[G]?.whole, { timeout: 40_000 }).toBe(true)

  // Pressed twice: the same again, nothing double.
  await move()
  expect(await t.hub.twin.prisma.message.count({ where: { channelId: THREAD } })).toBe(2)
  expect(readSide(t.paths)!.was).toMatchObject({ how: 'command' })
  expect(Object.keys(readEnv(at('discord-side.settings'))).filter((name) => name === 'GARDEN_TOKEN')).toHaveLength(1)

  // The computer goes off in the middle of the first move, before his choices are taken and with nothing on Discord: asked
  // for in the app, the hub goes on with all that is left of it. One typed in a Terminal may have been ended there.
  const whole = readSide(t.paths)!, side = (more: object) => fs.writeFileSync(at('discord-side.json'), JSON.stringify({ ...whole, settled: undefined, stage: 'switch', by: { pid: 2 ** 22 + 1, started: null }, ...more }))
  const models = new DatabaseSync(at('kimaki-data/kimaki.db'))
  models.exec('DELETE FROM channel_models')
  process.kill(discordPid())
  side({})
  expect([moveStands(t.paths), (await moveNow(t.paths, true)).stage]).toEqual([false, 'failed'])
  side({ job: true, cuts: 5 })
  expect([moveStands(t.paths), (await moveNow(t.paths, true)).stage]).toEqual([false, 'failed'])
  side({ job: true })
  expect([moveStands(t.paths), (await moveNow(t.paths, true)).stage]).toEqual(['cut', 'switch'])
  // With the internet gone nothing is done, and no try is used up.
  const discord = process.env['VOCORUM_DISCORD_API']
  process.env['VOCORUM_DISCORD_API'] = 'http://127.0.0.1:9/api/v10'
  await moveGoesOn(t.paths)
  const waits = (await jobs(t.paths)).find((job) => job.name === 'discord-connect')!
  await new Promise((resolve) => setTimeout(resolve, 6_000))
  expect([readSide(t.paths)!.stage, readSide(t.paths)!.cuts, moveStands(t.paths)]).toEqual(['switch', undefined, 'cut'])
  // It asks for minutes: the next look finds it at work and starts none beside it.
  await moveGoesOn(t.paths)
  expect((await jobs(t.paths)).find((job) => job.name === 'discord-connect')!.pid).toBe(waits.pid)
  try { process.kill(-waits.pid!) } catch {}
  // Meanwhile it was moved, or given back, by somebody else: one that hears from Discord only now ends there.
  let came = () => {}
  const gate = new Promise<void>((resolve) => { came = resolve })
  const slow = http.createServer((q, a) => void gate.then(async () => { const said = await fetch(`${discord}${q.url!.replace('/api/v10', '')}`, { headers: { authorization: q.headers.authorization ?? '' } }); a.writeHead(said.status, { 'content-type': 'application/json' }).end(await said.text()) }))
  await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve))
  process.env['VOCORUM_DISCORD_API'] = `http://127.0.0.1:${(slow.address() as net.AddressInfo).port}/api/v10`
  const slowly = connectDiscord(loadConfig(t.paths)!, t.paths, { copy: true, job: true }).then(() => 'moved', (error: Error) => error.message)
  await new Promise((resolve) => setTimeout(resolve, 500))
  fs.rmSync(at('discord-side.json'))
  came()
  expect(await slowly).toBe('Discord is being connected already.')
  expect(readSide(t.paths)).toBe(null)
  slow.close()
  side({ job: true })
  process.env['VOCORUM_DISCORD_API'] = discord
  await moveGoesOn(t.paths)
  await expect.poll(() => readSide(t.paths)!.cuts, { timeout: 60_000 }).toBe(1)
  await expect.poll(() => readSide(t.paths)!.stage, { timeout: 90_000, interval: 500 }).toBe('ready')
  expect(readSide(t.paths)).toMatchObject({ settled: true, was: { how: 'command' } })
  expect(readSide(t.paths)).not.toHaveProperty('cuts')
  expect(models.prepare('SELECT * FROM channel_models').all()).toEqual([{ channel_id: SHED, model_id: 'good/model' }])
  models.close()
  expect(started().findLast((s) => s.side === 'discord')).toMatchObject({ theirs: false, key: 'only-in-that-terminal', garden: 'a b' })
  await expect.poll(async () => (await jobs(t.paths)).some((job) => job.running), { timeout: 40_000 }).toBe(false)

  // Cut off once it was written down how his was started, and before that one was stopped: it came up again with the computer.
  process.kill(discordPid())
  await expect.poll(() => whoAnswers().catch(() => 0), { timeout: 20_000 }).toBe(0)
  await startTheirs()
  const again = await whoAnswers()
  fs.rmSync(at('discord-side.settings'))
  side({ job: true, settled: true })
  await moveGoesOn(t.paths)
  await expect.poll(() => readSide(t.paths)!.stage, { timeout: 90_000, interval: 500 }).toMatch(/ready|failed/)
  expect(readSide(t.paths)).toMatchObject({ stage: 'ready', was: { how: 'command' } })
  expect(() => process.kill(again, 0)).toThrow()
  expect(started().findLast((s) => s.side === 'discord')).toMatchObject({ theirs: false, key: 'only-in-that-terminal', garden: 'a b' })
  await expect.poll(async () => (await jobs(t.paths)).some((job) => job.running), { timeout: 40_000 }).toBe(false)

  await vi.waitFor(async () => expect((await inStep(t.paths))[0]!.state).toBe('step'), 40_000)
  expect(await disconnectDiscord(t.paths)).toBe(true)
  await expect.poll(() => whoAnswers().catch(() => 0), { timeout: 20_000 }).toBeGreaterThan(0)
  expect(argsOf(await whoAnswers())).toContain(own())
  await expect.poll(() => started().findLast((s) => s.side === 'hub')!.args, { timeout: 20_000 }).not.toContain('--peer-data-dir')
  expect(fs.readFileSync(at(`${(await t.hub.store.listBots())[0]!.machine}.env`), 'utf8')).not.toMatch(/GARDEN_TOKEN|only-in-that/)
  for (const file of ['discord-side.json', 'discord-side.settings', 'discord-side.kept']) expect(fs.existsSync(at(file)), file).toBe(false)
  expect(await disconnectDiscord(t.paths)).toBe(false)
}, 400_000)
