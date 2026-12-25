// A thread that is not everybody's, in a channel that is: who may not see it is told nothing of it, who is taken out of
// it is told at once, and what he held of it (its files' links, its live site) ends with it.
import { once } from 'node:events'
import http from 'node:http'
import WebSocket from 'ws'
import { ChannelType, Client, GatewayIntentBits, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { WorkspaceSites } from '../src/workspace-sites.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Frame = { t: string; d: any }
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, friend: TestDevice, friendId: string, bot: Client<true>, channel: TextChannel
let started: string, line: string
const told: Frame[] = [], ownerTold: Frame[] = []
const sockets: WebSocket[] = []
const NAME = 'quillfern plans'

async function listen(device: TestDevice, login: string, into: Frame[]) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
  ws.on('message', (raw) => into.push(JSON.parse(String(raw))))
  sockets.push(ws)
  await waitFor(() => into.some((f) => f.t === 'HELLO'))
}
const sees = (thread: string) => t.hub.access.can(friendId, thread, P.VIEW_CHANNEL)
const makePrivate = async (id: string) => {
  await t.hub.twin.prisma.channel.update({ where: { id }, data: { type: ChannelType.PrivateThread } })
  t.hub.access.invalidate()
}
const accessNews = () => told.filter((f) => f.t === 'ACCESS_CHANGED').length
// Long enough for a second telling to have come.
const settled = async () => { await new Promise((r) => setTimeout(r, 600)); await t.hub.events.flush() }

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'desk')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'friend' } })
  friendId = invite.user.id
  await t.hub.store.setProfile(friendId, { tailscaleLogin: 'friend@example.test' })
  await t.hub.refreshLogins()
  friend = new TestDevice(t.hub, { 'tailscale-user-login': 'friend@example.test' })
  await friend.pair(invite.code)
  await listen(friend, 'friend@example.test', told)
  await listen(owner, LOGIN, ownerTold)
  const minted = await t.hub.store.addBot('fixture-runner')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  channel = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'plans', type: ChannelType.GuildText })
  const starter = await channel.send('What shall we do')
  started = (await starter.startThread({ name: NAME })).id
  const alone = await channel.threads.create({ name: NAME, type: ChannelType.PublicThread })
  // The line Discord writes for it, as the import brings it.
  line = (await channel.send(NAME)).id
  // It is one of these from its first moment there: here its words go into the index first, and out again.
  const indexed = { sql: 'SELECT 1 FROM message_fts WHERE rowid = CAST(? AS INTEGER)', args: [line] }
  await waitFor(async () => (await t.hub.store.db.execute(indexed)).rows.length > 0)
  await t.hub.store.db.execute({ ...indexed, sql: indexed.sql.replace('SELECT 1', 'DELETE') })
  await t.hub.twin.prisma.message.update({ where: { id: line }, data: { type: 18, messageReference: JSON.stringify({ type: 0, channel_id: alone.id, guild_id: t.config.guildId }) } })
  for (const id of [started, alone.id]) await makePrivate(id)
  expect([await sees(started), await sees(alone.id)]).toEqual([false, false])
}, 60_000)
afterAll(async () => {
  for (const ws of sockets) ws.terminate()
  await bot?.destroy()
  await t?.cleanup()
})

test('who sees the channel and not the thread: no name, count or address of it on a message', async () => {
  const history = await friend.json(`/client/channels/${channel.id}/messages`)
  const mine = await owner.json(`/client/channels/${channel.id}/messages`)
  const list = (reply: any): any[] => reply.messages ?? reply
  expect(list(history).map((m) => m.id)).toEqual(list(mine).map((m) => m.id))
  expect(list(mine).find((m) => m.id === started)).toMatchObject({ thread: { name: NAME } })
  expect(JSON.stringify(history)).not.toContain('quillfern')
  expect(list(history).find((m) => m.id === started)).not.toHaveProperty('thread')
  expect(list(history).find((m) => m.id === started).flags & 32).toBe(0)
  expect(list(history).find((m) => m.id === line)).not.toHaveProperty('message_reference')
})

test('nor on one that changes while he looks', async () => {
  await settled()
  told.length = ownerTold.length = 0
  await (await channel.messages.fetch(started)).edit('What shall we do now')
  const update = (f: Frame) => f.t === 'MESSAGE_UPDATE' && f.d.id === started && f.d.content === 'What shall we do now'
  await waitFor(() => told.some(update) && ownerTold.some(update))
  await channel.threads.fetch(started).then((thread) => (thread as ThreadChannel).send('A first answer'))
  await settled()
  expect(JSON.stringify(told)).not.toContain('quillfern')
})

test('a thread that closes is told to who could see it', async () => {
  await waitFor(() => t.hub.sessions.summaryOf(started) != null)
  told.length = ownerTold.length = 0
  await ((await channel.threads.fetch(started)) as ThreadChannel).setArchived(true)
  await waitFor(() => ownerTold.some((f) => f.t === 'SESSION_STATE' && f.d.id === started && f.d.removed))
  await settled()
  expect(JSON.stringify(told)).not.toContain(started)
})

test('search finds no hidden name, in the line of a thread or by its other words', async () => {
  for (const q of ['quillfern', 'in:plans quillfern', 'in:plans']) {
    const found = await friend.json(`/client/search?q=${encodeURIComponent(q)}`)
    expect(JSON.stringify(found), q).not.toContain('quillfern')
    if (q.includes('quillfern')) expect(found.total, q).toBe(0)
  }
})

test('an index from before finds the line by its words no more', async () => {
  const db = t.hub.store.db
  await db.execute({ sql: 'INSERT INTO message_fts (rowid, body) VALUES (CAST(? AS INTEGER), ?)', args: [line, NAME] })
  const total = async () => (await friend.json('/client/search?q=quillfern')).total
  expect(await total()).toBe(1)
  await db.execute("DELETE FROM search_meta WHERE key = 'thread-lines'")
  await (t.hub.search as unknown as { backfill(): Promise<void> }).backfill()
  expect(await total()).toBe(0)
})

test('put in a moment after it was made: told, and a hidden one that goes is told to nobody else', async () => {
  await settled()
  told.length = ownerTold.length = 0
  const thread = await channel.threads.create({ name: 'At once', type: ChannelType.PrivateThread }) as ThreadChannel
  await thread.members.add(friendId)
  await waitFor(() => accessNews() === 1)
  await settled()
  expect(accessNews()).toBe(1)
  const hidden = await channel.threads.create({ name: 'Never his', type: ChannelType.PrivateThread }) as ThreadChannel
  await hidden.send('x')
  await settled()
  await hidden.delete()
  await waitFor(() => ownerTold.some((f) => f.t === 'THREAD_DELETE' && f.d.id === hidden.id))
  await settled()
  expect(JSON.stringify(told)).not.toContain(hidden.id)
  expect(ownerTold.filter((f) => f.t === 'ACCESS_CHANGED')).toEqual([])
})

test('back after a thread was made while he was away: his windows read all of it as they connect, and are told of no change', async () => {
  await settled()
  sockets[0]!.close()
  await waitFor(() => sockets[0]!.readyState === WebSocket.CLOSED)
  const thread = await channel.threads.create({ name: 'While he was out' }) as ThreadChannel
  told.length = 0
  await listen(friend, 'friend@example.test', told)
  expect((await friend.json('/client/state')).threads.map((x: any) => x.id)).toContain(thread.id)
  await settled()
  expect(accessNews()).toBe(0)
  // From here on he is told as before.
  await makePrivate(thread.id)
  await waitFor(() => accessNews() === 1)
})

test('put in and taken out: told once each time, and nobody else', async () => {
  const thread = await channel.threads.create({ name: 'Two of us', type: ChannelType.PrivateThread }) as ThreadChannel
  await thread.send('Come in')
  await settled()
  told.length = ownerTold.length = 0
  await thread.members.add(friendId)
  await waitFor(() => accessNews() === 1)
  expect((await friend.json('/client/state')).threads.map((x: any) => x.id)).toContain(thread.id)
  await settled()
  expect(accessNews()).toBe(1)
  await t.hub.twin.simulateThreadMember({ channelId: thread.id, userId: friendId, joined: false })
  await waitFor(() => accessNews() === 2)
  expect((await friend.json('/client/state')).threads.map((x: any) => x.id)).not.toContain(thread.id)
  await settled()
  expect(accessNews()).toBe(2)
  expect(ownerTold.filter((f) => f.t === 'ACCESS_CHANGED')).toEqual([])
  // A thread made or deleted has its own event.
  await (await channel.threads.create({ name: 'Open to all' })).delete()
  await settled()
  expect(accessNews()).toBe(2)
})

test('a file of the thread: its signed link ends for him when he is taken out', async () => {
  const thread = await channel.threads.create({ name: 'Files', type: ChannelType.PrivateThread }) as ThreadChannel
  await thread.members.add(friendId)
  const sent = await thread.send({ files: [{ attachment: Buffer.from('for the two of us'), name: 'note.txt' }] })
  const url = new URL([...sent.attachments.values()][0]!.url)
  const link = url.pathname + url.search
  await waitFor(() => sees(thread.id))
  expect((await friend.fetch(link)).status).toBe(200)
  await t.hub.twin.simulateThreadMember({ channelId: thread.id, userId: friendId, joined: false })
  await waitFor(async () => !(await sees(thread.id)))
  expect((await friend.fetch(link)).status).toBe(404)
  // A program with the link and no sign-in (an agent, a player) keeps it, as on Discord.
  expect((await fetch(`${t.hub.localUrl}${link}`)).status).toBe(200)
  expect((await owner.fetch(link)).status).toBe(200)
})

test('a live site opens only for who may write in its thread', async () => {
  const thread = await channel.threads.create({ name: 'Site' }) as ThreadChannel
  const sites = new WorkspaceSites(t.hub)
  // Tailscale says who asks; there is no tailnet here.
  const hub = t.hub as { privateListener: unknown }
  const admitted = async () => {
    const listener = hub.privateListener
    hub.privateListener = { checkPeer: async () => 'friend@example.test' }
    try { return await sites.admit({} as http.IncomingMessage, thread.id) } finally { hub.privateListener = listener }
  }
  expect(await admitted()).toBe(true)
  const rule = (deny: bigint) => owner.json(`/client/channels/${channel.id}/permissions/${t.config.guildId}`, { method: 'PUT', json: { type: 0, allow: '0', deny: String(deny) } })
  await rule(P.SEND_MESSAGES_IN_THREADS)
  await waitFor(async () => !(await t.hub.access.can(friendId, thread.id, P.SEND_MESSAGES_IN_THREADS)))
  expect(await t.hub.access.can(friendId, thread.id, P.READ_MESSAGE_HISTORY)).toBe(true)
  expect(await admitted()).toBe(false)
  await rule(0n)
})
