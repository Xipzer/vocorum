// Trust changes apply to a bot already connected, including rows written by older hubs.
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { loadConfig, readSecret, saveConfig, snowflake } from '../src/config.ts'
import { startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let desk: string, kiosk: string, shared: string, room: string
const mint = async (machine: string) => {
  const bot = await t.hub.store.addBot(machine)
  return `${bot.clientId}:${bot.secret}`
}
const cli = (...args: string[]) => promisify(execFile)(process.execPath, ['bin/vocorum.js', ...args], {
  env: { ...process.env, VOCORUM_DIR: t.paths.root },
}).then(({ stdout }) => stdout, (e: { stderr: string }) => `refused: ${e.stderr}`)
const bind = async (token: string, id: string, name: string) => (await fetch(`${t.hub.localUrl}/hub/mirror/machine-bot`, {
  method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ discord_user_id: id, name }),
})).status
const access = async (token: string, guild: string) => (await fetch(`${t.hub.localUrl}/api/v10/guilds/${guild}/channels`, {
  headers: { authorization: `Bot ${token}` },
})).status
const importBots = async (guild: string) => {
  const response = await fetch(`${t.hub.localUrl}/admin/mirror/machine-bots`, {
    method: 'POST', headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ guild_id: guild }),
  })
  expect(response.status).toBe(200)
  return (await response.json() as { ids: string[] }).ids
}

beforeEach(async () => {
  t = await startTestHub({ extensions: [] })
  desk = await mint('desk')
  kiosk = await mint('kiosk')
  shared = (await t.hub.store.addGuild('Office')).id
  room = (await t.hub.store.addGuild('Studio')).id
  await t.hub.store.setBotGuilds('desk', [t.config.guildId, shared])
  await t.hub.store.setBotGuilds('kiosk', [room])
  saveConfig(t.paths, { ...t.config, port: t.hub.port, semiTrusted: ['Kiosk'] })
  await t.hub.reload()
})
afterEach(async () => { await t?.cleanup() })

test('a semi-trusted login cannot publish a bot identity or change routing', async () => {
  expect(await bind(desk, '701', 'Laptop')).toBe(200)
  for (const id of ['702', '701', t.config.ownerUserId]) expect(await bind(kiosk, id, 'Laptop')).toBe(403)
  expect(await t.hub.mirror.machineBots()).not.toHaveProperty('kiosk')
  expect(t.hub.sessions.machineOf('Kimaki Laptop')).toBe('desk')
  expect(t.hub.sessions.machineOfAuthor('701', t.config.guildId)).toBe('desk')
  expect(t.hub.sessions.machineOfAuthor(t.config.ownerUserId, t.config.guildId)).toBeNull()
})

test('a full login cannot bind a person, hub identity, another bot or its alias', async () => {
  const peer = await mint('peer')
  await t.hub.store.setBotUser('peer', 'Helper', snowflake)
  const helper = (await t.hub.store.botUsers()).get('peer')!
  const person = await t.hub.twin.createUser({ username: 'member' })
  saveConfig(t.paths, { ...loadConfig(t.paths)!, ownerDiscordIds: ['705'] })
  await t.hub.reload()
  expect(await bind(desk, '701', 'Laptop')).toBe(200)
  expect(await bind(desk, '701', 'Laptop')).toBe(200)
  for (const id of ['701', t.config.ownerUserId, '705', person, t.config.botUserId, helper.userId]) {
    expect(await bind(peer, id, 'Workshop')).toBe(409)
  }
  for (const name of ['DESK', ' laptop ', 'Kimaki Laptop']) expect(await bind(peer, '702', name)).toBe(409)
  expect(await bind(peer, '702', 'Workshop')).toBe(200)
  expect(await bind(peer, '703', 'Workshop')).toBe(409)
  expect(t.hub.sessions.machineOf('Kimaki Laptop')).toBe('desk')
  expect(t.hub.sessions.machineOfAuthor('701', shared)).toBe('desk')
  expect(t.hub.sessions.machineOfAuthor('702', t.config.guildId)).toBe('peer')
})

test('simultaneous registrations cannot both claim the same identity', async () => {
  const peer = await mint('peer')
  await t.hub.reload()
  expect((await Promise.all([bind(desk, '706', 'Left'), bind(peer, '706', 'Right')])).sort()).toEqual([200, 409])
})

test('only the owner can bind a semi-trusted bot and that binding is local to its own server', async () => {
  expect(await bind(desk, '701', 'Laptop')).toBe(200)
  expect(await cli('bots', 'identity', 'kiosk', '701', 'Studio')).toMatch(/^refused:/)
  expect(await cli('bots', 'identity', 'kiosk', '702', 'Studio')).not.toMatch(/^refused:/)
  expect(await bind(kiosk, '702', 'Other')).toBe(403)
  expect(t.hub.sessions.machineOfAuthor('702', room)).toBe('kiosk')
  expect(t.hub.sessions.machineOfAuthor('702', shared)).toBeNull()
  expect(t.hub.sessions.machineOfAuthor('701', room)).toBeNull()
  expect(t.hub.sessions.machineOf('Kimaki Studio', room)).toBe('kiosk')
  expect(t.hub.sessions.machineOf('Kimaki Studio', shared)).toBeNull()
  expect(t.hub.sessions.machineOf('desk', room)).toBeNull()
  expect(t.hub.sessions.machineOf('Kimaki Laptop', room)).toBeNull()
  expect(t.hub.sessions.machineOf('Kimaki Laptop', shared)).toBe('desk')
  expect(await importBots(room)).toEqual(['702'])
  expect(await importBots(shared)).toEqual(['701'])
})

test('a reload never gives an old conflicting registration control of another machine or the owner', async () => {
  expect(await bind(desk, '701', 'Laptop')).toBe(200)
  const row = async (id: string) => {
    await t.hub.store.db.execute({ sql: 'INSERT OR REPLACE INTO machine_bots (machine, discord_user_id, name) VALUES (?, ?, ?)', args: ['kiosk', id, 'Laptop'] })
    await t.hub.reload()
  }
  await row('701')
  expect(t.hub.sessions.machineOfAuthor('701', shared)).toBe('desk')
  expect(t.hub.sessions.machineOf('Kimaki Laptop', shared)).toBe('desk')
  await row(t.config.ownerUserId)
  expect(t.hub.sessions.machineOfAuthor(t.config.ownerUserId, room)).toBeNull()
  expect(await t.hub.mirror.machineBots()).not.toHaveProperty('kiosk')
  expect(await importBots(room)).toEqual([])
})

test('a downgrade removes stored Home and shared memberships from an already connected bot', async () => {
  saveConfig(t.paths, { ...loadConfig(t.paths)!, semiTrusted: [] })
  await t.hub.reload()
  await t.hub.store.setBotGuilds('kiosk', [t.config.guildId, shared, room])
  await t.hub.reload()
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  try {
    const ready = new Promise<void>((resolve) => client.once('clientReady', () => resolve()))
    await client.login(kiosk)
    await ready
    expect(client.guilds.cache.size).toBe(3)
    expect(await access(kiosk, shared)).toBe(200)
    const result = await cli('bots', 'trust', 'kiosk', 'semi')
    expect((await t.hub.store.botGuilds()).get('kiosk')).toEqual([room])
    expect(result).toMatch(/removed/i)
    await waitFor(() => client.guilds.cache.size === 1 || null)
    expect(client.guilds.cache.has(room)).toBe(true)
    for (const id of [shared, t.config.guildId]) {
      expect(await t.hub.machineInGuild('kiosk', id)).toBe(false)
      expect(await access(kiosk, id)).toBe(403)
    }
    expect(await access(kiosk, room)).toBe(200)
    expect(await access(desk, shared)).toBe(200)
  } finally { await client.destroy() }
}, 30_000)

test('a downgrade with only unsafe rows leaves no server, including after another machine leaves', async () => {
  saveConfig(t.paths, { ...loadConfig(t.paths)!, semiTrusted: [] })
  await t.hub.reload()
  await t.hub.store.setBotGuilds('kiosk', [shared])
  await t.hub.reload()
  expect(await access(kiosk, shared)).toBe(200)
  const result = await cli('bots', 'trust', 'kiosk', 'semi')
  expect(await t.hub.guildsOf('kiosk')).toEqual([])
  expect(result).toMatch(/no server/i)
  await t.hub.store.setBotGuilds('desk', [])
  await t.hub.reload()
  expect(await access(kiosk, shared)).toBe(403)
  expect(await access(kiosk, t.config.guildId)).toBe(403)
})

test('membership commands reject overlap in either direction before changing rows or creating a bot', async () => {
  for (const args of [
    ['bots', 'guilds', 'kiosk', 'Home'],
    ['bots', 'guilds', 'kiosk', 'Office,Studio'],
    ['bots', 'guilds', 'desk', 'Studio'],
    ['bots', 'add', 'extra', '--guild', 'Studio', '--out', path.join(t.paths.root, 'extra.env')],
    ['guilds', 'primary', 'Studio'],
  ]) expect(await cli(...args)).toMatch(/^refused: .*semi-trusted/is)
  const memberships = await t.hub.store.botGuilds()
  expect(memberships.get('kiosk')).toEqual([room])
  expect(memberships.get('desk')).toEqual([t.config.guildId, shared])
  expect((await t.hub.store.listBots()).some((b) => b.machine === 'extra')).toBe(false)
  expect(loadConfig(t.paths)!.guildId).toBe(t.config.guildId)
  const next = await t.hub.store.addGuild('Orchard')
  expect(await cli('bots', 'guilds', 'kiosk', 'Orchard')).not.toMatch(/^refused:/)
  expect(await access(kiosk, next.id)).toBe(200)
  expect(await access(kiosk, room)).toBe(403)
}, 30_000)

test('reload filters legacy assignments, including the pending Home and a later shared server', async () => {
  const config = loadConfig(t.paths)!
  saveConfig(t.paths, { ...config, semiTrusted: [] })
  await t.hub.reload()
  await t.hub.store.setBotGuilds('kiosk', [t.config.guildId, shared, room])
  await t.hub.reload()
  expect(await access(kiosk, shared)).toBe(200)
  saveConfig(t.paths, config)
  await t.hub.reload()
  expect(await t.hub.guildsOf('KIOSK')).toEqual([room])
  expect(await access(kiosk, shared)).toBe(403)
  expect(await access(kiosk, t.config.guildId)).toBe(403)
  expect(await access(kiosk, room)).toBe(200)
  await expect(t.hub.store.setBotGuilds('desk', [shared, room])).rejects.toThrow(/semi-trusted/)
  // Simulate a row left by an older writer that did not know about isolation.
  await t.hub.store.db.execute({ sql: 'INSERT INTO bot_guilds (machine, guild_id) VALUES (?, ?)', args: ['desk', room] })
  await t.hub.reload()
  expect(await access(kiosk, room)).toBe(403)
  await t.hub.store.setBotGuilds('desk', [shared])
  await t.hub.reload()
  expect(await access(kiosk, room)).toBe(403)
  await t.hub.store.setBotGuilds('kiosk', [room])
  saveConfig(t.paths, { ...config, guildId: room })
  await t.hub.reload()
  expect(await t.hub.guildsOf('kiosk')).toEqual([])
  expect(await access(kiosk, room)).toBe(403)
  const { semiTrusted: _, ...full } = config
  saveConfig(t.paths, full)
  await t.hub.reload()
  expect(await access(kiosk, t.config.guildId)).toBe(200)
})
