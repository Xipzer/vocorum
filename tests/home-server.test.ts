// The home server is a setting (home-server.ts): the owner makes a server the hub already holds its
// home, and the server the hub made can then be removed, so no empty server of its own is left.

import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { initHub, readSecret } from '../src/config.ts'
import { choosePrimary, pickServer, removalRefused } from '../src/home-server.ts'
import { Hub } from '../src/hub.ts'
import { startTestHub } from './helpers.ts'

const PLAYGROUND = '123456789012345601'
const row = (id: string, name: string) => ({ id, name, icon: null, position: 0 })
let t: Awaited<ReturnType<typeof startTestHub>> | undefined

afterEach(async () => {
  await t?.cleanup()
  t = undefined
})

test('a home is chosen by id or by its one exact name, never the Admin server', () => {
  const guilds = [row('123456789012345600', 'Home'), row(PLAYGROUND, 'Playground'), row('123456789012345602', 'Twice'), row('123456789012345603', 'twice'), row('123456789012345604', 'Admin')]
  const config = { guildId: '123456789012345600', adminGuildId: '123456789012345604' }
  expect(choosePrimary(guilds, config, 'playground')).toEqual({ guildId: PLAYGROUND, guildName: 'Playground', homeChosen: true })
  expect(choosePrimary(guilds, config, '123456789012345602')).toMatchObject({ guildId: '123456789012345602' })
  expect(() => choosePrimary(guilds, config, 'Twice')).toThrow(/2 servers are called/)
  expect(() => choosePrimary(guilds, config, 'Nowhere')).toThrow(/No server/)
  expect(() => choosePrimary(guilds, config, 'Admin')).toThrow(/Admin server/)
  expect(removalRefused(config, '123456789012345600')).toMatch(/home server/)
  expect(removalRefused(config, '123456789012345604')).toMatch(/Admin server/)
  expect(removalRefused(config, PLAYGROUND)).toBeNull()
})

test('with a chosen home the hub makes no server of its own, invites go there, and the one it made can be removed', async () => {
  t = await startTestHub()
  const made = t.config.guildId
  await t.hub.store.addGuild('Playground', { id: PLAYGROUND })
  await t.hub.twin.createGuild({ id: PLAYGROUND, name: 'Playground', ownerId: t.config.ownerUserId, general: false })
  const general = (await t.hub.twin.simulateChannelCreate({ guildId: PLAYGROUND, name: 'general' })).id
  await t.hub.store.setBotGuilds('office', [made, PLAYGROUND])

  // The setting, as vocorum guilds primary writes it, then a restart.
  Object.assign(t.config, initHub(t.paths, choosePrimary(await t.hub.store.listGuilds(), t.config, 'Playground')))
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web') })
  await t.hub.start()

  const admin = (method: string, route: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${t!.hub.port}${route}`, { method, headers: { authorization: `Bearer ${readSecret(t!.paths.adminToken)}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

  // A person invited with no server joins the chosen home.
  const invited = (await (await admin('POST', '/admin/people', { username: 'guest' })).json()) as { user: { id: string } }
  expect((await t.hub.twin.prisma.guildMember.findMany({ where: { userId: invited.user.id } })).map((m) => m.guildId)).toEqual([PLAYGROUND])

  // A pending person of a mirrored home is on Discord: the home is not the hub's own any more.
  const pending = await t.hub.twin.createUser({ username: 'cousin' })
  await t.hub.twin.addGuildMember({ userId: pending, guildId: PLAYGROUND })
  expect([...(await t.hub.community.onDiscord(new Set([pending])))]).toEqual([pending])

  // The home cannot be removed; the server the hub made can, with what is in it.
  expect((await admin('DELETE', `/admin/guilds/${PLAYGROUND}`)).status).toBe(409)
  await t.hub.twin.mirrorMessage({ id: '123456789012345610', channelId: (await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: made } })).id, authorId: t.config.ownerUserId, content: 'litter', timestamp: new Date() })
  const removed = await admin('DELETE', `/admin/guilds/${made}`)
  expect([removed.status, await removed.json()]).toEqual([200, { removed: made, channels: 1, messages: 1 }])
  expect(await t.hub.twin.prisma.guild.findUnique({ where: { id: made } })).toBeNull()
  expect((await t.hub.store.listGuilds()).map((g) => g.id)).toEqual([PLAYGROUND])
  expect((await t.hub.store.botGuilds()).get('office')).toEqual([PLAYGROUND])
  expect(await t.hub.twin.prisma.channel.findUnique({ where: { id: general } })).not.toBeNull()

  // And it does not come back at the next start.
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web') })
  await t.hub.start()
  expect((await t.hub.store.listGuilds()).map((g) => g.id)).toEqual([PLAYGROUND])
  expect(await t.hub.twin.prisma.guild.findUnique({ where: { id: made } })).toBeNull()
})

test('a server to remove is named by id or its one exact name; an id never matches a name', () => {
  const guilds = [row('123456789012345600', '123456789012345601'), row(PLAYGROUND, 'Kimaki'), row('123456789012345602', 'test'), row('123456789012345603', 'Test')]
  expect(pickServer(guilds, PLAYGROUND).name).toBe('Kimaki')
  expect(pickServer(guilds, 'kimaki').id).toBe(PLAYGROUND)
  expect(() => pickServer(guilds, 'test')).toThrow(/2 servers are called/)
  expect(() => pickServer(guilds, 'Nowhere')).toThrow(/No server/)
})

test('removing a server takes what the hub keeps by its chats, and nothing of other servers', async () => {
  t = await startTestHub()
  const home = t.config.guildId
  await t.hub.store.addGuild('Garden', { id: PLAYGROUND })
  await t.hub.twin.createGuild({ id: PLAYGROUND, name: 'Garden', ownerId: t.config.ownerUserId, general: false })
  await t.hub.reload()
  const beds = (await t.hub.twin.simulateChannelCreate({ guildId: PLAYGROUND, name: 'beds' })).id
  const stays = (await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: home } })).id
  const say = (id: string, channelId: string) => t!.hub.twin.mirrorMessage({ id, channelId, authorId: t!.config.ownerUserId, content: `findable words ${id}`, timestamp: new Date() })
  await say('123456789012345610', beds)
  await say('123456789012345611', stays)
  // A Forward the hub made into the home server, of a message in the garden: its record carries
  // the source's server and must outlive it. One made inside the garden goes with it.
  await t.hub.store.recordForwardedFiles('123456789012345611', ['123456789012345690'], PLAYGROUND, true)
  await t.hub.store.recordForwardedFiles('123456789012345610', ['123456789012345691'], PLAYGROUND, false)
  const db = t.hub.store.db
  for (const channel of [beds, stays]) {
    await db.execute({ sql: 'INSERT INTO favourites (channel_id, created_at) VALUES (?, 0)', args: [channel] })
    await db.execute({ sql: "INSERT INTO schedules (id, user_id, kind, channel_id, status, created_at) VALUES (?, ?, 'send', ?, 'active', 0)", args: [`s-${channel}`, t.config.ownerUserId, channel] })
    await db.execute({ sql: "INSERT INTO jobs (thread_id, id, machine, json, ended) VALUES (?, 'j', 'office', '{}', 0)", args: [channel] })
  }
  await t.hub.search.flush()
  const count = async (sql: string, args: string[]) => Number((await db.execute({ sql, args })).rows[0]!['n'])
  const left = async (channel: string) => [
    await count('SELECT count(*) AS n FROM favourites WHERE channel_id = ?', [channel]),
    await count('SELECT count(*) AS n FROM schedules WHERE channel_id = ?', [channel]),
    await count('SELECT count(*) AS n FROM jobs WHERE thread_id = ?', [channel]),
    await count('SELECT count(*) AS n FROM message_index WHERE channel_id = ?', [channel]),
  ]
  expect([await left(beds), await left(stays)]).toEqual([[1, 1, 1, 1], [1, 1, 1, 1]])
  const fts = () => count("SELECT count(*) AS n FROM message_fts WHERE message_fts MATCH 'findable'", [])
  expect(await fts()).toBe(2)

  const admin = (method: string, route: string) => fetch(`http://127.0.0.1:${t!.hub.port}${route}`, { method, headers: { authorization: `Bearer ${readSecret(t!.paths.adminToken)}` } })
  // What a removal would take, before it is done.
  expect(await (await admin('GET', `/admin/guilds/${PLAYGROUND}`)).json()).toEqual({ id: PLAYGROUND, name: 'Garden', channels: 1, messages: 1 })
  expect(await t.hub.twin.prisma.channel.findUnique({ where: { id: beds } })).not.toBeNull()

  expect((await admin('DELETE', `/admin/guilds/${PLAYGROUND}`)).status).toBe(200)
  expect([await left(beds), await left(stays)]).toEqual([[0, 0, 0, 0], [1, 1, 1, 1]])
  expect(await fts()).toBe(1)
  expect(await t.hub.store.forwardedFile('123456789012345611', '123456789012345690')).toEqual({ guildId: PLAYGROUND, hubMade: true })
  expect(await t.hub.store.forwardedFile('123456789012345610', '123456789012345691')).toBeNull()
})

test('a server the config file already names as home cannot be removed before the restart', async () => {
  t = await startTestHub()
  await t.hub.store.addGuild('Garden', { id: PLAYGROUND })
  await t.hub.twin.createGuild({ id: PLAYGROUND, name: 'Garden', ownerId: t.config.ownerUserId, general: false })
  await t.hub.reload()
  // vocorum guilds primary writes the file only; the running hub still has the old home.
  initHub(t.paths, choosePrimary(await t.hub.store.listGuilds(), t.config, 'Garden'))
  const removed = await fetch(`http://127.0.0.1:${t.hub.port}/admin/guilds/${PLAYGROUND}`, { method: 'DELETE', headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}` } })
  expect(removed.status).toBe(409)
  expect(await t.hub.twin.prisma.guild.findUnique({ where: { id: PLAYGROUND } })).not.toBeNull()
})
