// A new agent's greeting is a text of ours, there before the agent starts, so nothing asks a model before the person writes.
// The Kimaki here is a stand-in with the few functions that are used; a real one: FIRST_START_KIMAKI=<its package folder>.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { hears } from '../src/connect-machine.ts'
import { firstStart, greeting } from '../src/first-start.ts'
import { kimakiArgs } from '../src/kimaki-setup.ts'
import { kimakiName } from '../src/machine-names.ts'
import { startTestHub } from './helpers.ts'

const DB = `
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
export async function openDb({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true })
  const at = new DatabaseSync(path.join(dataDir, 'kimaki.db'))
  at.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS channel_directories (channel_id TEXT PRIMARY KEY, directory TEXT, channel_type TEXT, guild_id TEXT)")
  const db = { insert: () => ({ values: async (row) => at.prepare('INSERT INTO channel_directories VALUES (?, ?, ?, ?)').run(row.channel_id, row.directory, row.channel_type, row.guild_id) }) }
  return { db, close: () => at.close() }
}`
const PROJECT = `
import path from 'node:path'
export const defaultProjectDirectory = ({ dataDir }) => path.join(dataDir, 'projects', 'kimaki')
export const defaultMachineName = () => 'attic'
export const defaultChannelName = () => 'kimaki'
export function createApi({ token, restUrl }) {
  const call = async (method, at, body) => {
    const r = await fetch(restUrl + '/v10' + at, { method, headers: { authorization: 'Bot ' + token, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    if (!r.ok) throw new Error(method + ' ' + at + ': ' + r.status)
    return r.json()
  }
  return { call, channels: { getMessages: (id) => call('GET', '/channels/' + id + '/messages?limit=1'), createMessage: (id, body) => call('POST', '/channels/' + id + '/messages', body) } }
}
export async function addProjectChannel({ api, db, guildId, directory, name, topic, machine }) {
  const category = await api.call('POST', '/guilds/' + guildId + '/channels', { name: 'Kimaki ' + machine, type: 4 })
  const made = await api.call('POST', '/guilds/' + guildId + '/channels', { name, topic, type: 0, parent_id: category.id })
  await db.insert().values({ channel_id: made.id, directory, channel_type: 'text', guild_id: guildId })
  return { channelId: made.id }
}`

let t: Awaited<ReturnType<typeof startTestHub>>, command: string
beforeAll(async () => {
  t = await startTestHub()
  const real = process.env['FIRST_START_KIMAKI']
  if (real) { command = path.join(real, 'dist/cli.js'); return }
  const at = path.join(t.paths.root, 'stand-in')
  fs.mkdirSync(path.join(at, 'dist'), { recursive: true })
  for (const [file, text] of Object.entries({ 'package.json': '{"type":"module"}', 'dist/cli.js': '', 'dist/onboarding.js': '', 'dist/db.js': DB, 'dist/project.js': PROJECT, 'dist/schema.js': 'export const channel_directories = {}' })) fs.writeFileSync(path.join(at, file), text)
  command = path.join(at, 'dist/cli.js')
})
afterAll(async () => { await t?.cleanup() })

const rows = () => {
  const db = new DatabaseSync(path.join(t.paths.root, 'kimaki-data/kimaki.db'), { readOnly: true })
  try { return db.prepare("SELECT channel_id, directory, guild_id FROM channel_directories WHERE channel_type = 'text'").all() as Array<{ channel_id: string; directory: string; guild_id: string }> } finally { db.close() }
}
const messages = (channelId: string) => t.hub.twin.prisma.message.findMany({ where: { channelId } })
const directory = () => path.join(t.paths.root, 'kimaki-data/projects/kimaki')
const again = () => fs.rmSync(path.join(t.paths.root, 'kimaki-data'), { recursive: true, force: true })

test('the first agent stands in Home #general with its greeting before it has started, and no session is there', async () => {
  const { kimakiSetup } = await import('../src/kimaki-setup.ts')
  await kimakiSetup({ ...t.config, port: t.hub.port }, t.paths, { machine: 'desk', guilds: [], kimaki: command, service: false, general: true, extraArgs: [] })
  const home = (await t.hub.twin.prisma.channel.findFirst({ where: { guildId: t.config.guildId, name: 'general', type: 0 } }))!
  expect(rows()).toEqual([{ channel_id: home.id, directory: directory(), guild_id: t.config.guildId }])
  expect((await messages(home.id)).map((m) => m.content)).toEqual([greeting('desk')])
  expect(await t.hub.twin.prisma.channel.count({ where: { parentId: home.id } })).toBe(0)
  expect(await t.hub.twin.prisma.channel.count({ where: { name: { startsWith: 'Kimaki' } } })).toBe(0)
  expect(fs.readFileSync(path.join(directory(), 'AGENTS.md'), 'utf8')).toContain('kimaki project add')
  // What is written while it starts reaches it by itself, so the hub does not give it a second time.
  expect(hears(t.paths, home.id)).toBe(true)
  expect(hears(t.paths, '1')).toBe(false)
  // The hub's own way to #general finds it done.
  const { kimakiGeneral } = await import('../src/kimaki-general.ts')
  expect(await kimakiGeneral(loadConfig(t.paths)!, t.paths, { machine: 'desk', waitMs: 1000, hubUrl: t.hub.localUrl })).toEqual({ channelId: home.id, created: false, removed: [], kept: [] })
  // One that has started before is left as it is.
  expect(await firstStart(t.paths, { machine: 'desk', command: [process.execPath, command], ca: null, guild: t.config.guildId })).toBe(false)
})

test('where somebody wrote already there is no greeting; a later computer greets in a channel of its own', async () => {
  const home = rows()[0]!.channel_id
  again()
  const give = { machine: 'desk', command: [process.execPath, command], ca: null, guild: t.config.guildId }
  expect(await firstStart(t.paths, { ...give, general: async () => home })).toBe(true)
  expect(await messages(home)).toHaveLength(1)
  again()
  expect(await firstStart(t.paths, give)).toBe(true)
  const own = rows()[0]!.channel_id
  expect(own).not.toBe(home)
  expect((await messages(own)).map((m) => m.content)).toEqual([greeting('desk')])
  // Its projects stand under the name the hub has for it: another computer here may be called the same.
  const channel = await t.hub.twin.prisma.channel.findUnique({ where: { id: own } })
  expect(await t.hub.twin.prisma.channel.findUnique({ where: { id: channel!.parentId! } })).toMatchObject({ name: 'Kimaki Desk' })
})

test('Kimaki is told a name only where the hub has another than the computer itself', () => {
  expect(kimakiName('attic', 'Attic.local')).toBeUndefined()
  expect(kimakiName('web-1-example-com', 'web-1.example.com')).toBeUndefined()
  expect(kimakiName('attic-2', 'attic')).toBe('Attic-2')
  expect(kimakiArgs(t.paths, 'desk').slice(-2)).toEqual(['--machine-name', 'Desk'])
  expect(kimakiArgs(t.paths, 'desk', ['--machine-name', 'Mine']).slice(-2)).toEqual(['--machine-name', 'Mine'])
})

test('a Kimaki it does not fit starts as it always did', async () => {
  again()
  const give = { machine: 'desk', ca: null, guild: t.config.guildId }
  expect(await firstStart(t.paths, { ...give, command: ['/usr/bin/true'] })).toBe(false)
  const other = path.join(t.paths.root, 'other')
  fs.mkdirSync(path.join(other, 'dist'), { recursive: true })
  for (const file of ['package.json', 'dist/cli.js', 'dist/onboarding.js', 'dist/db.js']) fs.writeFileSync(path.join(other, file), file === 'package.json' ? '{"type":"module"}' : '')
  expect(await firstStart(t.paths, { ...give, command: [process.execPath, path.join(other, 'dist/cli.js')] })).toBe(false)
})
