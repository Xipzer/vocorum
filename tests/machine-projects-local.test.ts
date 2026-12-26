// Projects for a Kimaki that cannot answer PROJECTS itself (npm Kimaki, as friends run) on the
// computer the hub runs on: the hub makes the folder, runs that Kimaki's own `kimaki project add`
// and reads the new channel, so the "New project" button works there too.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { initHub, loadConfig } from '../src/config.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const MACHINE = 'desk'
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-work-'))
const root = path.join(work, 'projects')
const elsewhere = path.join(work, 'elsewhere')
const calls = path.join(work, 'calls.log')
const repo = (dir: string) => (fs.mkdirSync(dir, { recursive: true }), execFileSync('git', ['init', '-q'], { cwd: dir }), dir)

// Stands in for npm Kimaki's CLI: `project add <dir> --data-dir D --guild G --machine-name M` makes the
// channel with its bot token and keeps it in its own database, as Kimaki does.
// In a folder with a space, as under C:\Users\Sam Smith.
const fake = path.join(work, 'Sam Smith', 'kimaki')
fs.mkdirSync(path.dirname(fake))
fs.writeFileSync(fake, `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), { DatabaseSync } = require('node:sqlite')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n')
const opt = (name) => args[args.indexOf(name) + 1]
const dir = args[2], dataDir = opt('--data-dir'), guild = opt('--guild')
const rest = (process.env.TEST_HUB_URL ?? process.env.KIMAKI_GATEWAY_PROXY_URL.replace(/^ws/, 'http')) + '/api/v10'
;(async () => {
  const r = await fetch(rest + '/guilds/' + guild + '/channels', { method: 'POST', headers: { authorization: 'Bot ' + process.env.KIMAKI_BOT_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ name: path.basename(dir), type: 0 }) })
  const channel = await r.json()
  fs.mkdirSync(dataDir, { recursive: true })
  const db = new DatabaseSync(path.join(dataDir, 'kimaki.db'))
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('CREATE TABLE IF NOT EXISTS channel_directories (channel_id TEXT PRIMARY KEY, directory TEXT NOT NULL, channel_type TEXT NOT NULL, guild_id TEXT)')
  db.prepare('INSERT INTO channel_directories VALUES (?, ?, ?, ?)').run(channel.id, dir, 'text', guild)
  process.stdout.write('Added <#' + channel.id + '> for ' + dir + '\\n')
})()
`, { mode: 0o755 })

beforeAll(async () => {
  repo(path.join(elsewhere, 'tool'))
  repo(path.join(elsewhere, 'mono'))
  fs.mkdirSync(path.join(elsewhere, 'mono', 'part'))
  t = await startTestHub()
  // The test hub listens on a port of its own, not the one in its config that the env file names.
  process.env['TEST_HUB_URL'] = t.hub.localUrl
  initHub(t.paths, { projectsRoot: root })
  const { kimakiSetup } = await import('../src/kimaki-setup.ts')
  await kimakiSetup(loadConfig(t.paths)!, t.paths, { machine: MACHINE, guilds: [], kimaki: fake, service: false, extraArgs: [] })
  await t.hub.reload()
  t.hub.machineProjects.scan = [elsewhere]
  owner = await pairedDevice(t.hub)
}, 60_000)

afterAll(async () => {
  delete process.env['TEST_HUB_URL']
  await t?.cleanup()
  fs.rmSync(work, { recursive: true, force: true })
})

const call = (p: string, init: { method?: string; json?: unknown } = {}) => owner.fetch(`/client/machines/${MACHINE}/projects${p}`, init)

test('the hub offers projects for the Kimaki on its own computer, and lists the folders it could add', async () => {
  const machine = ((await owner.json('/client/overview')).machines as Array<{ name: string; features?: string[] }>).find((m) => m.name === MACHINE)
  expect(machine?.features).toContain('projects')
  const listed = ((await (await call('')).json()) as any)
  expect(listed.root).toEqual({ path: root, how: 'chosen' })
  expect(listed.projects).toEqual([])
  expect(listed.candidates.map((c: { name: string }) => c.name).sort()).toEqual(['mono', 'tool'])
  // Vocorum's own clone lies among his folders: that is no project he forgot.
  const program = t.hub.machineProjects.program
  t.hub.machineProjects.program = path.join(elsewhere, 'tool')
  try { expect(((await (await call('')).json()) as any).candidates.map((c: { name: string }) => c.name)).toEqual(['mono']) } finally { t.hub.machineProjects.program = program }
})

test('a new project: its folder, a git repository, and a channel made by that Kimaki; again is 409', async () => {
  const made = await call('', { method: 'POST', json: { name: 'My App' } })
  expect(made.status).toBe(200)
  const body = (await made.json()) as any
  expect(body.directory).toBe(path.join(root, 'my-app'))
  expect(fs.existsSync(path.join(root, 'my-app', '.git'))).toBe(true)
  expect(await t.hub.twin.prisma.channel.findUnique({ where: { id: body.channel_id } })).toMatchObject({ name: 'my-app' })
  const args = JSON.parse(fs.readFileSync(calls, 'utf8').trim().split('\n').at(-1)!)
  expect(args.slice(0, 3)).toEqual(['project', 'add', path.join(root, 'my-app')])
  expect(args).toEqual(expect.arrayContaining(['--data-dir', path.join(t.paths.root, 'kimaki-data'), '--guild', t.config.guildId, '--machine-name', MACHINE]))
  expect((await call('', { method: 'POST', json: { name: 'my app' } })).status).toBe(409)
  const listed = ((await (await call('')).json()) as any)
  expect(listed.projects).toEqual([{ channel_id: body.channel_id, name: 'my-app', directory: path.join(root, 'my-app') }])
})

test('connecting a folder where it is, or moved; refused inside another repository or when taken', async () => {
  const kept = await call('/connect', { method: 'POST', json: { path: path.join(elsewhere, 'tool'), move: false } })
  expect([kept.status, ((await kept.json()) as any).directory]).toEqual([200, path.join(elsewhere, 'tool')])
  expect((await call('/connect', { method: 'POST', json: { path: path.join(elsewhere, 'tool'), move: false } })).status).toBe(409)
  expect((await call('/connect', { method: 'POST', json: { path: path.join(elsewhere, 'nothing'), move: false } })).status).toBe(400)
  expect((await call('/connect', { method: 'POST', json: { path: path.join(elsewhere, 'mono', 'part'), move: true } })).status).toBe(409)
  // The same folder by another name, the home folder, and the hub's own data.
  fs.symlinkSync(path.join(elsewhere, 'tool'), path.join(work, 'link'))
  for (const taken of [path.join(work, 'link'), os.homedir(), '/', t.paths.root]) expect((await call('/connect', { method: 'POST', json: { path: taken, move: false } })).status).toBe(409)
  const moved = await call('/connect', { method: 'POST', json: { path: path.join(elsewhere, 'mono'), move: true } })
  expect([moved.status, ((await moved.json()) as any).directory]).toEqual([200, path.join(root, 'mono')])
  expect(fs.existsSync(path.join(elsewhere, 'mono'))).toBe(false)
  expect((((await (await call('')).json()) as any)).candidates).toEqual([])
})

test('its projects folder is changed here; a file or a folder inside a repository is refused', async () => {
  const next = path.join(work, 'next')
  const put = (to: string) => call('/root', { method: 'PUT', json: { path: to } })
  fs.writeFileSync(path.join(work, 'a-file'), '')
  expect((await put(path.join(work, 'a-file'))).status).toBe(409)
  expect((await put(path.join(root, 'my-app'))).status).toBe(409)
  if (process.platform !== 'win32') expect((await put('C:\\Vocorum-not-here')).status).toBe(400)
  expect(await (await put(next)).json()).toMatchObject({ root: { path: next, how: 'chosen' } })
  expect(fs.statSync(next).isDirectory()).toBe(true)
  const row = ((await owner.json('/client/setup/health')) as { rows: Array<{ id: string; root?: unknown }> }).rows.find((r) => r.id === `projects ${MACHINE}`)
  expect(row?.root).toEqual({ machine: MACHINE, path: next })
  expect(((await (await call('')).json()) as any).root).toEqual({ path: next, how: 'chosen' })
})
