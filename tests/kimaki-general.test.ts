// "#general is the litterbox": the first machine's Kimaki answers in Home #general. Kimaki makes
// its own default channel on its first start; the hub points that channel's row in Kimaki's
// database at #general and removes the extra channel when nothing but Kimaki's welcome is in it.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { DiscordRest } from '../src/discord/rest.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>

beforeAll(async () => {
  t = await startTestHub()
})

afterAll(async () => {
  await t?.cleanup()
})

type Channel = { id: string; name: string; type: number; parent_id?: string | null }

// What a fresh Kimaki leaves behind: its category, its default channel with its welcome, a voice
// room, and the rows in its own database.
async function freshKimaki(machine: string, { personSays }: { personSays?: string } = {}) {
  const { kimakiSetup } = await import('../src/kimaki-setup.ts')
  const result = await kimakiSetup(t.config, t.paths, { machine, guilds: [], kimaki: '/usr/bin/true', service: false, extraArgs: [] })
  await t.hub.reload()
  const token = /^KIMAKI_BOT_TOKEN=(.+)$/m.exec(fs.readFileSync(result.envFile, 'utf8'))![1]!
  const bot = new DiscordRest(token, `${t.hub.localUrl}/api/v10`)
  const guild = t.config.guildId
  const category = (await bot.call<Channel>('POST', `/guilds/${guild}/channels`, { name: `Kimaki ${machine}`, type: 4 })).data!
  const own = (await bot.call<Channel>('POST', `/guilds/${guild}/channels`, { name: 'kimaki', type: 0, parent_id: category.id })).data!
  const voice = (await bot.call<Channel>('POST', `/guilds/${guild}/channels`, { name: 'kimaki-voice', type: 2, parent_id: category.id })).data!
  await bot.call('POST', `/channels/${own.id}/messages`, { content: 'Welcome to Kimaki' })
  const { generateSnowflake } = await import('discord-digital-twin/src')
  if (personSays) await t.hub.twin.mirrorMessage({ id: generateSnowflake(), channelId: own.id, authorId: t.config.ownerUserId, content: personSays, timestamp: new Date() })
  const directory = path.join(result.dataDir, 'projects', 'kimaki')
  fs.mkdirSync(result.dataDir, { recursive: true })
  const db = new DatabaseSync(path.join(result.dataDir, 'kimaki.db'))
  db.exec(`CREATE TABLE IF NOT EXISTS channel_directories (channel_id TEXT PRIMARY KEY NOT NULL, directory TEXT NOT NULL, channel_type TEXT NOT NULL, guild_id TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS guild_categories (guild_id TEXT PRIMARY KEY NOT NULL, category_id TEXT, audio_category_id TEXT)`)
  db.prepare('INSERT INTO channel_directories (channel_id, directory, channel_type, guild_id) VALUES (?, ?, ?, ?)').run(own.id, directory, 'text', guild)
  db.prepare('INSERT INTO channel_directories (channel_id, directory, channel_type, guild_id) VALUES (?, ?, ?, ?)').run(voice.id, directory, 'voice', guild)
  db.prepare('INSERT OR REPLACE INTO guild_categories (guild_id, category_id) VALUES (?, ?)').run(guild, category.id)
  db.close()
  return { result, bot, category, own, voice, directory }
}

const general = async () => (await t.hub.twin.prisma.channel.findMany({ where: { guildId: t.config.guildId, name: 'general', type: 0 } }))

test('the first machine\'s Kimaki answers in Home #general, and its empty extra channel goes', async () => {
  const k = await freshKimaki('desk')
  const { kimakiGeneral } = await import('../src/kimaki-general.ts')
  const done = await kimakiGeneral(loadConfig(t.paths)!, t.paths, { machine: 'desk', waitMs: 5_000, hubUrl: t.hub.localUrl })
  const [home] = await general()
  expect(done.channelId).toBe(home!.id)
  const db = new DatabaseSync(path.join(k.result.dataDir, 'kimaki.db'), { readOnly: true })
  expect(db.prepare("SELECT channel_id, guild_id FROM channel_directories WHERE channel_type = 'text'").all()).toEqual([{ channel_id: home!.id, guild_id: t.config.guildId }])
  db.close()
  expect(await t.hub.twin.prisma.channel.findUnique({ where: { id: k.own.id } })).toBeNull()
  // Its voice room stays, so the category does too.
  expect(await t.hub.twin.prisma.channel.findUnique({ where: { id: k.voice.id } })).not.toBeNull()
  expect(loadConfig(t.paths)!.generalAgent).toEqual({ channelId: home!.id, machine: 'desk' })
  const owner = await pairedDevice(t.hub)
  expect((await owner.json('/client/state')).general_agent).toEqual({ channel_id: home!.id, machine: 'desk' })
  // Again: nothing to do.
  expect((await kimakiGeneral(loadConfig(t.paths)!, t.paths, { machine: 'desk', waitMs: 1_000, hubUrl: t.hub.localUrl })).channelId).toBe(home!.id)
})

test('a Home server without #general gets one, and an extra channel someone wrote in is kept', async () => {
  for (const c of await general()) await t.hub.twin.prisma.channel.delete({ where: { id: c.id } })
  // One hub Kimaki per computer: this one starts from its own fresh database.
  fs.rmSync(path.join(t.paths.root, 'kimaki-data', 'kimaki.db'), { force: true })
  const k = await freshKimaki('laptop', { personSays: 'my notes' })
  const { kimakiGeneral } = await import('../src/kimaki-general.ts')
  const done = await kimakiGeneral(loadConfig(t.paths)!, t.paths, { machine: 'laptop', waitMs: 5_000, hubUrl: t.hub.localUrl })
  const [home] = await general()
  expect(home).toBeTruthy()
  expect(done.channelId).toBe(home!.id)
  expect(done.kept).toEqual([k.own.id])
  expect(await t.hub.twin.prisma.channel.findUnique({ where: { id: k.own.id } })).not.toBeNull()
})
