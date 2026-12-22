// A machine is fully trusted or semi-trusted (config semiTrusted). A semi-trusted machine is in the
// servers named for it and nowhere else: never the home by default, and it cannot add itself to
// one. No machine joins a server already on the hub by mirroring it, nor renames one it is not in.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { machineGuilds, machineTrust } from '../src/machine-trust.ts'
import { saveConfig } from '../src/config.ts'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let full: string
let semi: string
let own: { id: string; name: string }
let other: { id: string; name: string }

const hubCall = (token: string, path: string, init: { method?: string; json?: unknown } = {}) =>
  fetch(`${t.hub.localUrl}${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
    ...(init.json !== undefined && { body: JSON.stringify(init.json) }),
  })

beforeAll(async () => {
  t = await startTestHub()
  const mint = async (machine: string) => {
    const minted = await t.hub.store.addBot(machine)
    return `${minted.clientId}:${minted.secret}`
  }
  full = await mint('desktop')
  semi = await mint('kiosk')
  own = await t.hub.store.addGuild('Kiosk Room')
  other = await t.hub.store.addGuild('Family')
  t.config.semiTrusted = ['kiosk']
  saveConfig(t.paths, t.config)
  await t.hub.reload()
})

afterAll(async () => {
  await t.cleanup()
})

test('the trust rule: semi-trusted machines never fall back to the home server', () => {
  const config = { guildId: 'home', semiTrusted: ['Kiosk'] }
  expect(machineTrust(config, 'kiosk')).toBe('semi')
  expect(machineTrust(config, 'desktop')).toBe('full')
  expect(machineGuilds(config, new Map(), 'desktop')).toEqual(['home'])
  expect(machineGuilds(config, new Map(), 'kiosk')).toEqual([])
  expect(machineGuilds(config, new Map([['kiosk', ['room']]]), 'kiosk')).toEqual(['room'])
})

test('two semi-trusted machines cannot share; neither Home nor Admin can be named', () => {
  const config = { guildId: 'home', adminGuildId: 'admin-room', adminBotReady: true, semiTrusted: ['Kiosk', 'hall', 'admin'] }
  const members = new Map([['kiosk', ['home', 'admin-room', 'shared', 'safe']], ['hall', ['shared']]])
  expect(machineGuilds(config, members, 'kiosk')).toEqual(['safe'])
  expect(machineGuilds(config, members, 'hall')).toEqual([])
  expect(machineGuilds(config, members, 'admin')).toEqual([])
})

test('a semi-trusted machine with no servers named is in none, not in the home', async () => {
  expect(await t.hub.machineInGuild('kiosk', t.config.guildId)).toBe(false)
  const general = await t.hub.twin.prisma.channel.findFirst({ where: { guildId: t.config.guildId, type: 0 } })
  expect((await hubCall(semi, `/api/v10/channels/${general!.id}/messages`)).status).toBe(403)
  expect(await t.hub.machineInGuild('desktop', t.config.guildId)).toBe(true)
})

test('a semi-trusted machine cannot add itself to a server, new or existing', async () => {
  expect((await hubCall(semi, `/hub/mirror/guilds/${other.id}`, { method: 'PUT', json: { name: 'Family' } })).status).toBe(403)
  expect((await hubCall(semi, '/hub/mirror/guilds/1234567890123', { method: 'PUT', json: { name: 'New' } })).status).toBe(403)
  expect(await t.hub.machineInGuild('kiosk', other.id)).toBe(false)
  expect(t.hub.guilds.some((g) => g.id === '1234567890123')).toBe(false)
})

test('the servers named for it are all it reaches', async () => {
  await t.hub.store.setBotGuilds('kiosk', [own.id])
  await t.hub.reload()
  expect(await t.hub.machineInGuild('kiosk', own.id)).toBe(true)
  expect(await t.hub.machineInGuild('kiosk', t.config.guildId)).toBe(false)
  const room = await t.hub.twin.prisma.channel.findFirst({ where: { guildId: own.id, type: 0 } })
  expect((await hubCall(semi, `/api/v10/channels/${room!.id}/messages`)).status).toBe(200)
  // Its bot names its own server first of all when it connects, and brings its channels: it may, and is in no other for it.
  expect((await hubCall(semi, `/hub/mirror/guilds/${own.id}`, { method: 'PUT', json: { name: 'Kiosk Hall' } })).status).toBe(200)
  expect((await hubCall(semi, '/hub/mirror/channels/3234567890123', { method: 'PUT', json: { type: 0, name: 'notes', guild_id: own.id } })).status).toBe(200)
  expect((await hubCall(semi, `/hub/mirror/guilds/${other.id}`, { method: 'PUT', json: { name: 'Taken' } })).status).toBe(403)
  expect((await hubCall(semi, `/hub/mirror/guilds/${t.config.guildId}`, { method: 'PUT', json: { name: 'Taken' } })).status).toBe(403)
  expect((await hubCall(semi, '/hub/mirror/guilds/1234567890123', { method: 'PUT', json: { name: 'New' } })).status).toBe(403)
  expect(await t.hub.guildsOf('kiosk')).toEqual([own.id])
  expect(t.hub.guilds.find((g) => g.id === own.id)?.name).toBe('Kiosk Hall')
})

test('a machine puts no thread or channel of its server under a channel of another', async () => {
  const room = await t.hub.twin.prisma.channel.findFirst({ where: { guildId: other.id, type: 0 } })
  const put = (id: string, json: object) => hubCall(semi, `/hub/mirror/channels/${id}`, { method: 'PUT', json: { guild_id: own.id, ...json } })
  expect((await put('3234567890555', { type: 11, name: 'planted', parent_id: room!.id })).status).toBe(409)
  expect((await put('3234567890556', { type: 0, name: 'planted', parent_id: room!.id })).status).toBe(409)
  // Its own stays where it is, and one named before its channel arrives is taken.
  expect((await put('3234567890557', { type: 11, name: 'notes thread', parent_id: '3234567890123' })).status).toBe(200)
  expect((await put('3234567890557', { type: 11, name: 'notes thread', parent_id: room!.id })).status).toBe(409)
  expect((await put('3234567890558', { type: 11, name: 'early', parent_id: '3234567890559' })).status).toBe(200)
  expect(await t.hub.twin.prisma.channel.findMany({ where: { parentId: room!.id } })).toEqual([])
})

test('a thread that names a channel the hub does not have yet does not end up in the server that channel comes with', async () => {
  const put = (id: string, json: unknown) => hubCall(semi, `/hub/mirror/channels/${id}`, { method: 'PUT', json })
  expect((await put('3234567890701', { guild_id: own.id, type: 11, name: 'planted', parent_id: '3234567890700' })).status).toBe(200)
  expect((await put('3234567890702', { guild_id: own.id, type: 11, name: 'early', parent_id: '3234567890703' })).status).toBe(200)
  await t.hub.twin.mirrorChannel({ id: '3234567890700', guildId: other.id, type: 0, name: 'theirs' })
  await t.hub.twin.mirrorChannels([
    { id: '3234567890703', guildId: own.id, type: 0, name: 'mine' },
    { id: '3234567890704', guildId: own.id, type: 11, name: 'together', parentId: '3234567890705' },
    { id: '3234567890705', guildId: other.id, type: 0, name: 'theirs too' },
  ])
  const parents = await t.hub.twin.prisma.channel.findMany({ where: { id: { in: ['3234567890701', '3234567890702', '3234567890704'] } }, select: { name: true, parentId: true }, orderBy: { id: 'asc' } })
  expect(parents).toEqual([{ name: 'planted', parentId: null }, { name: 'early', parentId: '3234567890703' }, { name: 'together', parentId: null }])
})

test('nor as a bot: a channel made or moved goes under a category of its own server only', async () => {
  const theirs = await t.hub.twin.prisma.channel.create({ data: { id: '3234567890600', guildId: other.id, type: 4, name: 'Theirs' } })
  const mine = await t.hub.twin.prisma.channel.create({ data: { id: '3234567890601', guildId: own.id, type: 4, name: 'Mine' } })
  const channels = (method: string, json: unknown) => hubCall(semi, `/api/v10/guilds/${own.id}/channels`, { method, json })
  expect((await channels('POST', { name: 'planted', parent_id: theirs.id })).status).toBe(400)
  const made = await channels('POST', { name: 'made here', parent_id: mine.id })
  expect(made.status).toBe(200)
  const { id } = await made.json() as { id: string }
  expect((await channels('PATCH', [{ id, parent_id: theirs.id }])).status).toBe(404)
  expect((await channels('PATCH', [{ id, parent_id: null }])).status).toBe(204)
  expect((await channels('PATCH', [{ id, parent_id: mine.id }])).status).toBe(204)
  expect(await t.hub.twin.prisma.channel.findMany({ where: { parentId: theirs.id } })).toEqual([])
})

test('a semi-trusted machine brings people of its server, and renames nobody the hub knows', async () => {
  const say = (id: string, author: Record<string, unknown>) => hubCall(semi, `/hub/mirror/messages/${id}`, { method: 'PUT', json: { channel_id: '3234567890123', author, content: 'hello', timestamp: new Date().toISOString() } })
  await t.hub.twin.mirrorUser({ id: '4234567890123', username: 'mira', globalName: 'Mira' })
  expect((await say('5234567890123', { id: '4234567890123', username: 'xx', global_name: 'Somebody Else' })).status).toBe(200)
  expect(await t.hub.twin.prisma.user.findUnique({ where: { id: '4234567890123' } })).toMatchObject({ username: 'mira', globalName: 'Mira' })
  expect((await say('5234567890124', { id: '4234567890124', username: 'new', global_name: 'New Person' })).status).toBe(200)
  expect(await t.hub.twin.prisma.user.findUnique({ where: { id: '4234567890124' } })).toMatchObject({ username: 'new', globalName: 'New Person' })
})

test('no machine joins or renames a server already on the hub by mirroring it', async () => {
  expect((await hubCall(full, `/hub/mirror/guilds/${other.id}`, { method: 'PUT', json: { name: 'Taken' } })).status).toBe(403)
  expect(await t.hub.machineInGuild('desktop', other.id)).toBe(false)
  expect(t.hub.guilds.find((g) => g.id === other.id)?.name).toBe('Family')
  // A server new to the hub is the mirroring machine's own, and it may rename it later.
  expect((await hubCall(full, '/hub/mirror/guilds/2234567890123', { method: 'PUT', json: { name: 'Desk Server' } })).status).toBe(200)
  expect(await t.hub.machineInGuild('desktop', '2234567890123')).toBe(true)
  expect(await t.hub.machineInGuild('desktop', t.config.guildId)).toBe(true)
  expect((await hubCall(full, '/hub/mirror/guilds/2234567890123', { method: 'PUT', json: { name: 'Desk Server 2' } })).status).toBe(200)
  expect(t.hub.guilds.find((g) => g.id === '2234567890123')?.name).toBe('Desk Server 2')
})

test('the copy settings a semi-trusted machine gets cover only its own servers', async () => {
  const general = await t.hub.twin.prisma.channel.findFirst({ where: { guildId: t.config.guildId, type: 0 } })
  const room = await t.hub.twin.prisma.channel.findFirst({ where: { guildId: own.id, type: 0 } })
  await t.hub.discordCopy.set(general!.id, true)
  await t.hub.discordCopy.set(room!.id, true)
  expect(await (await hubCall(semi, '/hub/discord-copy')).json()).toEqual({ hub: false, channels: { [room!.id]: true } })
  expect(Object.keys(((await (await hubCall(full, '/hub/discord-copy')).json()) as { channels: Record<string, boolean> }).channels).sort()).toEqual([general!.id, room!.id].sort())
})

test('a semi-trusted machine names no service as started by it', async () => {
  expect((await hubCall(semi, '/hub/services/started-by', { method: 'POST', json: { unit: 'web-api.service' } })).status).toBe(403)
})
