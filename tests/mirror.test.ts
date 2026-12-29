// Mirroring Discord into the hub: a machine copies its Discord guild, channels,
// threads and messages in with their Discord ids. Devices see them; bots on
// the hub never get mirrored messages (no prompt runs twice); a message typed
// in the hub reaches the machine and its Discord echo links back.

import { Readable } from 'node:stream'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits, type Message, type TextChannel } from 'discord.js'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

const OWNER_DISCORD = '900000000000000001'
const GUILD = '910000000000000001'
const CHANNEL = '920000000000000001'
const THREAD = '930000000000000001'
let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let token = ''
let otherToken = ''
let phone: TestDevice
const downloads: string[] = []
const botMessages: Message[] = []
const events: Array<{ t: string; d: any }> = []

beforeAll(async () => {
  t = await startTestHub()
  await t.hub.stop()
  t.config = initHub(t.paths, { ownerDiscordIds: [OWNER_DISCORD] })
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: `${t.paths.root}/web` })
  await t.hub.start()
  const minted = await t.hub.store.addBot('desktop')
  token = `${minted.clientId}:${minted.secret}`
  const other = await t.hub.store.addBot('homelab')
  otherToken = `${other.clientId}:${other.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  bot.on('messageCreate', (m) => botMessages.push(m))
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(token)
  await ready
  phone = await pairedDevice(t.hub)
  // No network in tests: the CDN download is a stub that records what it was asked for.
  t.hub.mirror.download = async (url) => (downloads.push(url ?? ''), url?.includes('gone') ? null : Buffer.from('89504e470d0a1a0a', 'hex'))
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: phone.origin, cookie: phone.cookie!, 'tailscale-user-login': LOGIN } })
  ws.on('message', (data) => events.push(JSON.parse(String(data))))
  await new Promise((resolve) => ws.once('open', resolve))
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
})

const put = (path: string, body: unknown, auth = token) =>
  fetch(`${t.hub.localUrl}/hub/mirror${path}`, { method: 'PUT', headers: { authorization: `Bot ${auth}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('a machine mirrors its Discord server, channels and threads with their own ids', async () => {
  expect((await put(`/guilds/${GUILD}`, { name: 'Side Projects' })).status).toBe(200)
  await waitFor(() => bot.guilds.cache.get(GUILD))
  expect((await put(`/channels/${CHANNEL}`, { guild_id: GUILD, type: 0, name: 'project', topic: 'a project' })).status).toBe(200)
  expect((await put(`/channels/${THREAD}`, { guild_id: GUILD, type: 11, name: 'Fix the footer', parent_id: CHANNEL, owner_id: OWNER_DISCORD })).status).toBe(200)
  const state = await phone.json('/client/state')
  expect(state.guilds.map((g: { id: string; name: string }) => [g.id, g.name])).toContainEqual([GUILD, 'Side Projects'])
  expect(state.threads.find((c: { id: string }) => c.id === THREAD)).toMatchObject({ name: 'Fix the footer', parent_id: CHANNEL, owner_id: t.config.ownerUserId })
  await waitFor(() => bot.channels.cache.get(THREAD))
  // Another machine has not joined this guild.
  expect((await put(`/channels/940000000000000001`, { guild_id: GUILD, type: 0, name: 'x' }, otherToken)).status).toBe(403)
  expect((await put(`/channels/940000000000000001`, { guild_id: GUILD, type: 0, name: 'x' }, 'nope:nope')).status).toBe(401)
})

test('old imported threads expose their Discord archive or reopen time across partial mirrors', async () => {
  const guild_id = t.config.guildId
  const parent = await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: guild_id, type: 0 } })
  const created = '2020-02-03T12:00:00.000Z'
  const old = ((BigInt(Date.parse(created)) - 1420070400000n) << 22n).toString()
  const legacy = String(BigInt(old) + 1n)
  const archived = '2020-03-04T13:10:00.000Z'
  const reopened = '2024-07-06T09:30:00.000Z'
  const thread = { id: old, guild_id, parent_id: parent.id, type: 11, name: 'Old discussion' }
  const meta = { auto_archive_duration: 60, archived: true }
  const batch = async (rows: unknown[]) => expect((await fetch(`${t.hub.localUrl}/admin/mirror/channels`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify(rows) })).status).toBe(200)
  const metadata = async (id: string) => (await phone.json('/client/state')).threads.find((c: { id: string }) => c.id === id).thread_metadata
  await batch([{ ...thread, thread_metadata: { ...meta, archive_timestamp: archived } }, { ...thread, id: legacy }])
  expect(Date.parse((await metadata(legacy)).archive_timestamp)).toBe(Date.parse(created))
  expect((await put(`/channels/${old}`, { ...thread, thread_metadata: meta })).status).toBe(200)
  expect(Date.parse((await metadata(old)).archive_timestamp)).toBe(Date.parse(archived))
  expect((await put(`/channels/${old}`, { ...thread, thread_metadata: { ...meta, archived: false, archive_timestamp: reopened } })).status).toBe(200)
  await batch([{ ...thread, thread_metadata: { ...meta, archived: false } }])
  expect(await metadata(old)).toMatchObject({ archived: false, auto_archive_duration: 60, archive_timestamp: reopened.replace('Z', '+00:00') })
})

test('a thread closed or opened here stays so through an import, until Discord says otherwise later', async () => {
  const id = '950000000000000071', parent = await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: t.config.guildId, type: 0 } })
  const said = async (archived: boolean, archive_timestamp: string) => {
    expect((await put(`/channels/${id}`, { id, guild_id: t.config.guildId, parent_id: parent.id, type: 11, name: 'Closed here', thread_metadata: { archived, archive_timestamp } })).status).toBe(200)
    return (await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id } })).archived
  }
  const early = '2026-01-02T03:04:05.000Z', hour = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString()
  expect(await said(false, early)).toBe(false)
  await phone.json(`/client/channels/${id}`, { method: 'PATCH', json: { archived: true } })
  expect(await said(false, early)).toBe(true)
  expect(await said(false, hour(1))).toBe(false)
  expect(await said(true, hour(2))).toBe(true)
})

test('a voice channel made on the hub is not doubled by Discord\'s channel of the same name', async () => {
  const guild_id = t.config.guildId
  const admin = { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }
  const batch = (rows: unknown[]) => fetch(`${t.hub.localUrl}/admin/mirror/channels`, { method: 'POST', headers: admin, body: JSON.stringify(rows) })
  const voices = async () => (await t.hub.twin.prisma.channel.findMany({ where: { guildId: guild_id, type: 2 }, select: { id: true, name: true } })).map((c) => c.id).sort()
  // Kimaki on the hub made its voice channel first.
  const hubMade = { id: '960000000000000009' }
  await t.hub.twin.simulateChannelCreate({ id: hubMade.id, guildId: guild_id, name: 'Kimaki voice desk', type: 2 })
  const fromDiscord = { id: '960000000000000001', guild_id, type: 2, name: 'Kimaki voice desk' }
  const other = { id: '960000000000000002', guild_id, type: 2, name: 'Lounge' }
  expect((await batch([fromDiscord, other])).status).toBe(200)
  expect(await voices()).toEqual([hubMade.id, other.id].sort())

  // A hub that an earlier import already doubled: the next import removes the empty copy.
  await t.hub.twin.simulateChannelCreate({ id: '960000000000000003', guildId: guild_id, name: 'Kimaki voice desk', type: 2 })
  expect(await voices()).toContain('960000000000000003')
  expect((await batch([{ ...fromDiscord, id: '960000000000000003' }, other])).status).toBe(200)
  expect(await voices()).toEqual([hubMade.id, other.id].sort())
})

test('messages: the owner\'s Discord account is the hub owner, bots are themselves, and hub bots never see them', async () => {
  const mine = await put('/messages/950000000000000001', { channel_id: THREAD, author: { id: OWNER_DISCORD, username: 'owner' }, content: `<@${OWNER_DISCORD}> note to self`, timestamp: '2026-11-24T10:00:00.000Z' })
  expect(await mine.json()).toEqual({ id: '950000000000000001', created: true })
  await put('/messages/950000000000000002', { channel_id: THREAD, author: { id: '960000000000000001', username: 'Desktop PC', bot: true, avatar: 'abc' }, content: 'on it', timestamp: '2026-11-24T10:00:01.000Z' })
  const { messages } = await phone.json(`/client/channels/${THREAD}/messages`)
  const byId = Object.fromEntries(messages.map((m: { id: string }) => [m.id, m]))
  expect(byId['950000000000000001']).toMatchObject({ author: { id: t.config.ownerUserId }, content: `<@${t.config.ownerUserId}> note to self`, origin: 'discord' })
  expect(byId['950000000000000002']).toMatchObject({ author: { id: '960000000000000001', username: 'Desktop PC', bot: true, avatar: 'abc' }, origin: 'discord' })
  expect(await waitFor(() => events.find((e) => e.t === 'MESSAGE_CREATE' && e.d.id === '950000000000000002'))).toMatchObject({ d: { origin: 'discord' } })
  // Edits are another PUT.
  await put('/messages/950000000000000002', { channel_id: THREAD, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: 'done', timestamp: '2026-11-24T10:00:01.000Z', edited_timestamp: '2026-11-24T10:01:00.000Z' })
  expect(await waitFor(() => events.find((e) => e.t === 'MESSAGE_UPDATE' && e.d.id === '950000000000000002'))).toMatchObject({ d: { content: 'done' } })
  await t.hub.search.flush()
  expect((await phone.json('/client/search?q=done')).results[0].message.id).toBe('950000000000000002')
  await new Promise((r) => setTimeout(r, 200))
  expect(botMessages.filter((m) => m.channelId === THREAD)).toEqual([])
  expect(await (await fetch(`${t.hub.localUrl}/hub/mirror/channels/${THREAD}/latest`, { headers: { authorization: `Bot ${token}` } })).json()).toEqual({ message_id: '950000000000000002' })
})

test('attachments sent with the message are stored on the hub', async () => {
  const form = new FormData()
  form.append('payload_json', JSON.stringify({ channel_id: THREAD, author: { id: OWNER_DISCORD, username: 'owner' }, content: 'diagram', attachments: [{ id: '970000000000000001', filename: 'flow.png', content_type: 'image/png', url: 'https://cdn.discordapp.com/x/flow.png' }] }))
  form.append('files[0]', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'flow.png')
  const res = await fetch(`${t.hub.localUrl}/hub/mirror/messages/950000000000000003`, { method: 'PUT', headers: { authorization: `Bot ${token}` }, body: form })
  expect(res.status).toBe(200)
  const { messages } = await phone.json(`/client/channels/${THREAD}/messages`)
  const url = messages.find((m: { id: string }) => m.id === '950000000000000003').attachments[0].url
  expect(url).toMatch(/^\/attachments\/970000000000000001\/flow\.png\?ex=/)
  expect((await phone.fetch(url)).status).toBe(200)
})

test('a message typed in the hub reaches the machine; its Discord echo links back instead of showing twice', async () => {
  const typed = await phone.json(`/client/channels/${THREAD}/messages`, { method: 'POST', json: { content: 'please also update the docs' } })
  const received = await waitFor(() => botMessages.find((m) => m.id === typed.id))
  expect(received.channelId).toBe(THREAD)
  // The machine posted "» owner (Vocorum): …" on Discord and mirrors it with echo_of.
  expect(await (await put('/messages/950000000000000004', { channel_id: THREAD, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: '» owner (Vocorum): please also update the docs', echo_of: typed.id })).json()).toEqual({ linked: typed.id })
  const { messages } = await phone.json(`/client/channels/${THREAD}/messages`)
  expect(messages.some((m: { id: string }) => m.id === '950000000000000004')).toBe(false)
  expect(messages.find((m: { id: string }) => m.id === typed.id)).toMatchObject({ discord_echo: '950000000000000004' })
})

test('the Discord copy of a hub thread never becomes a second thread: not live, not by the import', async () => {
  const admin = { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }
  const batch = async (rows: unknown[]) => (await fetch(`${t.hub.localUrl}/admin/mirror/channels`, { method: 'POST', headers: admin, body: JSON.stringify(rows) })).json()
  const exists = async (id: string) => Boolean(await t.hub.twin.prisma.channel.findUnique({ where: { id }, select: { id: true } }))
  // He starts a session in the hub (thread A); its machine shows it on Discord in thread B.
  const hubThread = '931000000000000001', copy = '931000000000000002', older = '931000000000000003', olderCopy = '931000000000000004'
  for (const id of [hubThread, older]) await t.hub.twin.simulateChannelCreate({ id, guildId: GUILD, name: 'Social Studio', type: 11, parentId: CHANNEL })
  // An earlier import already brought one copy in: it stays as it is (folding it is the owner's choice).
  await t.hub.twin.simulateChannelCreate({ id: olderCopy, guildId: GUILD, name: 'Social Studio', type: 11, parentId: CHANNEL })
  const copies = (body: unknown, auth = token) => put('/thread-copies', body, auth)
  // Checked: a thread of the machine's servers, in the same channel, ids only.
  expect((await copies({ copies: [{ copy, thread: '999999999999999999' }] })).status).toBe(404)
  expect((await copies({ copies: [{ copy, thread: CHANNEL }] })).status).toBe(404)
  expect((await copies({ copies: [{ copy: 'x', thread: hubThread }] })).status).toBe(400)
  expect((await copies({ copies: [{ copy: THREAD, thread: hubThread }] })).status).toBe(200)
  expect((await copies({ copies: [{ copy, thread: hubThread }] }, otherToken)).status).toBe(403)
  expect(await (await copies({ copies: [{ copy, thread: hubThread }, { copy: olderCopy, thread: older }] })).json()).toEqual({ copies: 2, added: 2 })
  expect(await (await copies({ copies: [{ copy, thread: hubThread }] })).json()).toEqual({ copies: 1, added: 0 })

  // Live: the machine mirroring the copy, or a message in it, writes nothing.
  expect(await (await put(`/channels/${copy}`, { guild_id: GUILD, type: 11, name: 'Social Studio', parent_id: CHANNEL })).json()).toEqual({ copy_of: hubThread })
  expect(await exists(copy)).toBe(false)
  expect(await (await put(`/messages/950000000000000901`, { id: '950000000000000901', channel_id: copy, author: { id: OWNER_DISCORD, username: 'owner' }, content: 'echo of the prompt', timestamp: new Date().toISOString() })).json()).toEqual({ linked: hubThread })
  expect(await t.hub.twin.prisma.message.findUnique({ where: { id: '950000000000000901' } })).toBeNull()

  // The import: the hub names the copies and makes none of them; other threads come in as before.
  const fresh = '931000000000000005'
  const answer = await batch([{ id: copy, guild_id: GUILD, type: 11, name: 'Social Studio', parent_id: CHANNEL }, { id: olderCopy, guild_id: GUILD, type: 11, name: 'Social Studio', parent_id: CHANNEL }, { id: fresh, guild_id: GUILD, type: 11, name: 'Started on Discord', parent_id: CHANNEL }])
  expect(answer).toEqual({ channels: 1, copies: [copy, olderCopy] })
  expect(await exists(copy)).toBe(false)
  expect(await exists(fresh)).toBe(true)
  // A copy already in the hub before its link was known is left as it was, and gets no new messages.
  expect(await exists(olderCopy)).toBe(true)
  const bulk = await fetch(`${t.hub.localUrl}/admin/mirror/messages`, { method: 'POST', headers: admin, body: JSON.stringify([{ id: '950000000000000902', channel_id: olderCopy, author: { id: OWNER_DISCORD, username: 'owner' }, content: 'a late render', timestamp: new Date().toISOString() }]) })
  expect(bulk.status).toBe(200)
  expect(await t.hub.twin.prisma.message.findUnique({ where: { id: '950000000000000902' } })).toBeNull()
})

test('Discord\'s "started a thread" row of a copy is left out, live and by the import, and goes when the link comes after it', async () => {
  const admin = { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }
  const [thread, copy, late, own, olderCopy] = ['931000000000000011', '931000000000000012', '931000000000000013', '931000000000000014', '931000000000000015'] as const
  await t.hub.twin.simulateChannelCreate({ id: thread, guildId: GUILD, name: 'Gift', type: 11, parentId: CHANNEL })
  await t.hub.twin.simulateChannelCreate({ id: olderCopy, guildId: GUILD, name: 'Gift', type: 11, parentId: CHANNEL })
  const row = (id: string) => ({ id, type: 18, channel_id: CHANNEL, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: 'Gift', timestamp: new Date().toISOString(), message_reference: { type: 0, channel_id: id, guild_id: GUILD } })
  const here = async () => (await t.hub.twin.prisma.message.findMany({ where: { id: { in: [copy, late, own, olderCopy] } }, select: { id: true }, orderBy: { id: 'asc' } })).map((m) => m.id)
  const bulk = async (rows: unknown[]) => (await fetch(`${t.hub.localUrl}/admin/mirror/messages`, { method: 'POST', headers: admin, body: JSON.stringify(rows) })).json()
  const pairs = (...copies: string[]) => put('/thread-copies', { copies: copies.map((id) => ({ copy: id, thread })) })
  expect((await pairs(copy)).status).toBe(200)

  // Live and by the import: nothing for the copy, the import is told so; a thread that is Discord's own keeps its row.
  expect(await (await put(`/messages/${copy}`, row(copy))).json()).toEqual({ linked: thread })
  expect(await bulk([row(copy), row(own)])).toMatchObject({ created: 1, left_out: [copy] })
  expect(await here()).toEqual([own])

  // The rows first, the links after: the dead one goes on every device. The one whose thread the hub has stays, like the thread.
  await put(`/messages/${late}`, row(late))
  await bulk([row(olderCopy)])
  const marks = async () => { const { read, mentions, channels } = await phone.json('/client/state'); return [read[CHANNEL], mentions[CHANNEL], channels.find((c: { id: string }) => c.id === CHANNEL).last_message_id] }
  const before = await marks()
  expect(before[2]).toBeTruthy()
  expect((await pairs(late, olderCopy, copy)).status).toBe(200)
  expect(await waitFor(() => events.find((e) => e.t === 'MESSAGE_DELETE' && e.d.id === late))).toBeTruthy()
  expect(await here()).toEqual([own, olderCopy])
  expect(await marks()).toEqual(before)
  // A machine that names a row typed or made on the hub as a copy removes nothing.
  await t.hub.twin.prisma.message.create({ data: { id: '931000000000000017', channelId: CHANNEL, authorId: t.config.ownerUserId, content: 'Made here', type: 18, timestamp: new Date() } })
  await pairs('931000000000000017')
  expect(await t.hub.twin.prisma.message.findUnique({ where: { id: '931000000000000017' } })).toBeTruthy()
})

test('naming a copy takes out only Discord\'s row in the server of its hub thread', async () => {
  const [thread, echoed, echo, room, elsewhere, late, moved] = ['931000000000000021', '931000000000000022', '931000000000000023', '931000000000000024', '931000000000000025', '931000000000000026', '931000000000000027'] as const
  await t.hub.twin.simulateChannelCreate({ id: thread, guildId: GUILD, name: 'Gift', type: 11, parentId: CHANNEL })
  const admin = { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }
  const bulk = async (path: string, body: unknown) => expect((await fetch(`${t.hub.localUrl}/admin/mirror/${path}`, { method: 'POST', headers: admin, body: JSON.stringify(body) })).status).toBe(200)
  // A server this machine is not in, and another channel of its own.
  await bulk('guild', { id: '931000000000000020', name: 'Elsewhere' })
  await bulk('channels', [{ id: room, guild_id: '931000000000000020', name: 'room', type: 0 }])
  await t.hub.twin.simulateChannelCreate({ id: '931000000000000028', guildId: GUILD, name: 'project', type: 0 })
  const row = (id: string, channel: string) => ({ id, type: 18, channel_id: channel, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: 'Gift', timestamp: new Date().toISOString(), message_reference: { type: 0, channel_id: id, guild_id: GUILD } })
  const has = async (id: string) => Boolean(await t.hub.twin.prisma.message.findUnique({ where: { id } }))
  // Made here, and shown on Discord: its echo came from there, it did not.
  await t.hub.twin.prisma.message.create({ data: { id: echoed, channelId: CHANNEL, authorId: t.config.ownerUserId, content: 'Made here', type: 18, timestamp: new Date() } })
  await t.hub.store.db.execute({ sql: "INSERT INTO message_origins (message_id, origin, echo_of) VALUES (?, 'echo', ?)", args: [echo, echoed] })
  await bulk('messages', [row(elsewhere, room)])
  // On Discord the copy can stand in another channel than the thread here.
  await put(`/messages/${moved}`, row(moved, '931000000000000028'))
  await put(`/messages/${late}`, row(late, CHANNEL))
  expect((await put('/thread-copies', { copies: [echoed, elsewhere, late, moved].map((copy) => ({ copy, thread })) })).status).toBe(200)
  expect([await has(echoed), await has(elsewhere), await has(late), await has(moved)]).toEqual([true, true, false, false])
})

test('a thread moved to another channel here takes no second copy of what Discord shows in the old one', async () => {
  const [old, made, now, foreign, room] = ['931000000000000031', '931000000000000032', '931000000000000033', '931000000000000034', '931000000000000035'] as const
  await t.hub.twin.simulateChannelCreate({ id: '931000000000000030', guildId: GUILD, name: 'new home', type: 0 })
  expect((await put(`/channels/${old}`, { id: old, guild_id: GUILD, parent_id: CHANNEL, name: 'Lamp', type: 11 })).status).toBe(200)
  const say = (id: string, content: string) => put(`/messages/${id}`, { id, channel_id: old, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content, timestamp: new Date().toISOString() })
  expect((await say('931000000000000041', 'before the move')).status).toBe(200)
  for (const [id, parentId] of [[now, '931000000000000030'], [made, CHANNEL]] as const) await t.hub.twin.simulateChannelCreate({ id, guildId: GUILD, name: 'Lamp', type: 11, parentId })
  const pair = (copy: string) => put('/thread-copies', { copies: [{ copy, thread: now }] })
  expect((await pair(old)).status).toBe(200)
  expect(await (await say('931000000000000042', 'after the move')).json()).toEqual({ linked: now })
  const words = async () => (await t.hub.twin.prisma.message.findMany({ where: { channelId: old } })).map((m) => m.content)
  expect(await words()).toEqual(['before the move'])
  // Made here, or in another server: no copy of a thread in another channel.
  expect((await pair(made)).status).toBe(409)
  // Among others it is named, and the others count.
  const [fine, unknown] = ['931000000000000036', '999999999999999999']
  const several = await put('/thread-copies', { copies: [{ copy: made, thread: now }, { copy: fine, thread: unknown }, { copy: fine, thread: now }] })
  expect([several.status, await several.json()]).toEqual([200, { copies: 1, added: 1, refused: [{ copy: made, thread: now, message: expect.stringContaining('another channel') }, { copy: fine, thread: unknown, message: expect.stringContaining('Unknown hub thread') }] }])
  const admin = { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }
  for (const [path, body] of [['guild', { id: '931000000000000036', name: 'Elsewhere too' }], ['channels', [{ id: room, guild_id: '931000000000000036', name: 'room', type: 0 }, { id: foreign, guild_id: '931000000000000036', parent_id: room, name: 'Lamp', type: 11 }]]] as const) expect((await fetch(`${t.hub.localUrl}/admin/mirror/${path}`, { method: 'POST', headers: admin, body: JSON.stringify(body) })).status).toBe(200)
  expect((await pair(foreign)).status).toBe(409)
})

test('a mirrored thread is a normal thread for the hub bot: it posts there and devices see it', async () => {
  const thread = await waitFor(() => bot.channels.cache.get(THREAD))
  const sent = await (thread as import('discord.js').ThreadChannel).send('rendered natively by the hub bot')
  expect(await waitFor(() => events.find((e) => e.t === 'MESSAGE_CREATE' && e.d.id === sent.id))).toMatchObject({ d: { channel_id: THREAD } })
  const { messages } = await phone.json(`/client/channels/${THREAD}/messages`)
  expect(messages.find((m: { id: string }) => m.id === sent.id).origin).toBeUndefined()
})

test('deletes follow Discord', async () => {
  await fetch(`${t.hub.localUrl}/hub/mirror/messages/950000000000000001`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  expect(await waitFor(() => events.find((e) => e.t === 'MESSAGE_DELETE' && e.d.id === '950000000000000001'))).toBeTruthy()
  await fetch(`${t.hub.localUrl}/hub/mirror/channels/${THREAD}`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  expect((await phone.fetch(`/client/channels/${THREAD}/messages`)).status).toBe(404)
})

test('import: attachments are copied to the hub, and imported history is read for the owner', async () => {
  const CH = '920000000000000009'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'history' })
  const admin = (path: string, body: string | Buffer, type = 'application/json') =>
    fetch(`${t.hub.localUrl}/admin/mirror/${path}`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': type }, body })
  // What the tests above brought in is told and done.
  await t.hub.events.importEnded(null)
  const old = { id: '980000000000000001', channel_id: CH, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: `<@${OWNER_DISCORD}> look at this`, timestamp: '2026-11-01T10:00:00.000Z', attachments: [{ id: '990000000000000001', filename: 'shot.png', content_type: 'image/png', url: 'https://cdn.discordapp.com/attachments/1/2/shot.png?ex=0' }] }
  const version = async () => (await phone.json('/client/state')).history.versions[CH] ?? 0
  const beforeImport = await version()
  expect((await admin('messages', JSON.stringify([old]))).status).toBe(200)
  const imported = await version()
  expect((await phone.json('/client/state')).mentions[CH]).toBe(1)
  const copied = (await (await admin(`attachments/${old.id}/990000000000000001`, Buffer.from('89504e470d0a1a0a', 'hex'), 'application/octet-stream')).json()) as { url: string }
  expect(copied.url).toMatch(/\/attachments\/990000000000000001\/shot\.png\?ex=/)
  const { messages } = await phone.json(`/client/channels/${CH}/messages`)
  const url = messages[0].attachments[0].url
  expect(url.startsWith('/attachments/')).toBe(true)
  expect((await phone.fetch(url)).status).toBe(200)
  // Both operations are quiet: a reconnect must see the local file even
  // though that message is still the newest in the channel.
  expect(imported).toBeGreaterThan(beforeImport)
  expect(await version()).toBeGreaterThan(imported)
  // Finishing the import marks it read: no badge, and the inbox agrees with the badge.
  // The windows read the server that came again, and not every other one with it. Nobody's rights changed.
  await t.hub.store.addGuild('Another server')
  await t.hub.reload()
  const told = vi.spyOn(t.hub.events, 'send')
  expect((await admin('finish', JSON.stringify({ guild_id: GUILD, threads: [] }))).status).toBe(200)
  // To the whole server: what one person gained is told to him alone, a moment later (access-news.ts).
  const ends = () => told.mock.calls.splice(0).flatMap(([event, d, to]) => (/^(ACCESS_CHANGED|HISTORY_IMPORTED)$/.test(event) && to && 'guildId' in to ? [[event, (d as { guild_id: string }).guild_id]] : []))
  expect(ends()).toEqual([['HISTORY_IMPORTED', GUILD]])
  // One that brings nothing new tells nobody, whichever server it names. A role does concern rights.
  expect((await admin('messages', JSON.stringify([old]))).status).toBe(200)
  for (const body of [{ threads: [] }, { guild_id: GUILD, threads: [] }]) expect((await admin('finish', JSON.stringify(body))).status).toBe(200)
  expect(ends()).toEqual([])
  expect((await admin(`guilds/${GUILD}/structure`, JSON.stringify({ roles: [{ id: '970000000000000077', name: 'Crew' }] }))).status).toBe(200)
  expect((await admin('finish', JSON.stringify({ threads: [] }))).status).toBe(200)
  expect(ends()).toEqual([['ACCESS_CHANGED', GUILD]])
  // Another name of who wrote is news, though no message changed.
  expect((await admin('messages', JSON.stringify([{ ...old, author: { ...old.author, global_name: 'Desktop' } }]))).status).toBe(200)
  expect((await admin('finish', JSON.stringify({ threads: [] }))).status).toBe(200)
  expect(ends()).toEqual([['HISTORY_IMPORTED', GUILD]])
  // What comes in while an end looks is told at the next one.
  t.hub.events.importedHistory('980000000000000999')
  const looks = t.hub.events.importEnded(null)
  t.hub.events.importedHistory(CH)
  await looks
  expect(ends()).toEqual([])
  await t.hub.events.importEnded(null)
  expect(ends()).toEqual([['HISTORY_IMPORTED', GUILD]])
  told.mockRestore()
  expect((await phone.json('/client/state')).mentions[CH]).toBeUndefined()
  const inbox = await phone.json('/client/inbox')
  expect(inbox.mentions.filter((m: { read: boolean }) => !m.read)).toEqual([])
})

test('a machine names its Discord bot; imported users and guilds get their Discord pictures', async () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  expect((await put('/machine-bot', { discord_user_id: '960000000000000001', name: 'Desktop PC' })).status).toBe(200)
  expect((await phone.json('/client/state')).machine_bots).toEqual({ desktop: { discord_user_id: '960000000000000001', name: 'Desktop PC', color: null } })
  const admin = (path: string, body: Buffer) => fetch(`${t.hub.localUrl}/admin/mirror/${path}`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/octet-stream' }, body })
  expect((await admin('avatars/960000000000000001', PNG)).status).toBe(200)
  expect((await phone.fetch('/client/avatars/960000000000000001')).headers.get('content-type')).toBe('image/png')
  expect((await admin(`guilds/${GUILD}/icon`, PNG)).status).toBe(200)
  expect((await phone.json('/client/state')).guilds.find((g: { id: string }) => g.id === GUILD).icon).toMatch(/^[0-9a-f]{32}$/)
})

test('the owner\'s Discord id is rewritten everywhere, embeds and components included, and listed as an alias', async () => {
  const CH = '920000000000000009'
  await put('/messages/980000000000000002', { channel_id: CH, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: 'status', embeds: [{ description: `for <@${OWNER_DISCORD}>` }], components: [{ type: 17, components: [{ type: 10, content: `ping <@!${OWNER_DISCORD}>` }] }] })
  const message = (await phone.json(`/client/channels/${CH}/messages`)).messages.find((m: { id: string }) => m.id === '980000000000000002')
  expect(JSON.stringify([message.embeds, message.components])).not.toContain(OWNER_DISCORD)
  expect(message.embeds[0].description).toBe(`for <@${t.config.ownerUserId}>`)
  expect((await phone.json('/client/state')).user_aliases).toEqual({ [OWNER_DISCORD]: t.config.ownerUserId })
})

test('live: a file sent only as a Discord link is downloaded to the hub once; a lost one is marked missing and stays so', async () => {
  const CH = '920000000000000010'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'files' })
  const shot = { id: '990000000000000010', filename: 'report.png', content_type: 'image/png', width: 640, height: 480, url: 'https://cdn.discordapp.com/attachments/1/2/report.png?ex=1' }
  const lost = { id: '990000000000000011', filename: 'old.csv', content_type: 'text/csv', url: 'https://cdn.discordapp.com/attachments/1/2/gone.csv?ex=1' }
  const message = { channel_id: CH, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: 'results', attachments: [shot, lost] }
  downloads.length = 0
  expect((await put('/messages/980000000000000010', message)).status).toBe(200)
  const load = async () => (await phone.json(`/client/channels/${CH}/messages`)).messages.find((m: { id: string }) => m.id === '980000000000000010').attachments
  let [copy, kept] = await load()
  expect(copy).toMatchObject({ filename: 'report.png', width: 640, height: 480 })
  expect(copy.url).toMatch(/^\/attachments\/990000000000000010\/report\.png\?ex=/)
  expect((await phone.fetch(copy.url)).status).toBe(200)
  // Only Discord's CDN is ever fetched.
  expect(downloads.every((u) => u.startsWith('https://cdn.discordapp.com/'))).toBe(true)
  // An edit keeps the hub copy without downloading again.
  downloads.length = 0
  expect((await put('/messages/980000000000000010', { ...message, content: 'results v2', edited_timestamp: '2026-11-24T20:00:00.000Z' })).status).toBe(200)
  expect(downloads).toEqual([lost.url])
  ;[copy, kept] = await load()
  expect(copy.url.startsWith('/attachments/')).toBe(true)
  expect(kept.url).toBe(lost.url)
  const admin = (path: string) => fetch(`${t.hub.localUrl}/admin/mirror/${path}`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: '{}' })
  expect((await admin(`attachments/980000000000000010/${lost.id}/missing`)).status).toBe(200)
  expect((await put('/messages/980000000000000010', { ...message, content: 'results v3', edited_timestamp: '2026-11-24T20:01:00.000Z' })).status).toBe(200)
  ;[copy, kept] = await load()
  expect(kept).toMatchObject({ filename: 'old.csv', missing: true, url: '' })
})

// Kimaki's uploads on Discord are Components V2 messages: the file is in a File component (or a
// gallery), not in the attachments list, behind a signed link that works for a day.
const shownFile = (attachment: string, name: string, extra: Record<string, unknown> = {}) => ({ url: `https://cdn.discordapp.com/attachments/1/${attachment}/${name}?ex=1&hm=2`, proxy_url: `https://media.discordapp.net/attachments/1/${attachment}/${name}?ex=1&hm=2`, attachment_id: attachment, ...extra })
const adminPost = (path: string, body: string | Buffer, type = 'application/json') =>
  fetch(`${t.hub.localUrl}/admin/mirror/${path}`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': type }, body })

test('live: files a message shows only through its components are copied to the hub, and the components point at the copies', async () => {
  const CH = '920000000000000012'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'uploads' })
  const report = shownFile('990000000000000020', 'report.md', { content_type: 'text/markdown' }), chart = shownFile('990000000000000021', 'chart.png', { content_type: 'image/png', width: 800, height: 600 })
  const components = [
    { type: 17, components: [{ type: 10, content: 'The report' }, { type: 13, file: report, name: 'report.md', size: 951 }] },
    { type: 12, items: [{ media: chart, description: 'chart' }] },
    { type: 9, components: [{ type: 10, content: 'Elsewhere' }], accessory: { type: 11, media: { url: 'https://example.com/logo.png' } } },
  ]
  const message = { channel_id: CH, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: '', flags: 32768, attachments: [], components }
  downloads.length = 0
  expect((await put('/messages/980000000000000020', message)).status).toBe(200)
  expect(downloads).toEqual([report.url, chart.url])
  const load = async () => (await phone.json(`/client/channels/${CH}/messages`)).messages.find((m: { id: string }) => m.id === '980000000000000020')
  let got = await load()
  expect(got.attachments).toMatchObject([{ id: '990000000000000020', filename: 'report.md', content_type: 'text/markdown' }, { id: '990000000000000021', filename: 'chart.png', width: 800, height: 600 }])
  for (const a of got.attachments) expect((await phone.fetch(a.url)).status).toBe(200)
  const stored = await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: '980000000000000020' } })
  expect(stored.components).not.toContain('discordapp')
  expect(stored.components).toContain('https://example.com/logo.png')
  expect(JSON.parse(stored.components)[0].components[1].file.url).toBe(JSON.parse(stored.attachments)[0].url)
  // Discord sends the same message again with fresh links: nothing is fetched twice, the copies stay.
  downloads.length = 0
  expect(await (await put('/messages/980000000000000020', message)).json()).toMatchObject({ created: false })
  expect(downloads).toEqual([])
  expect((await put('/messages/980000000000000020', { ...message, components: [{ type: 10, content: 'Edited' }, ...components], edited_timestamp: '2026-11-24T21:00:00.000Z' })).status).toBe(200)
  expect(downloads).toEqual([])
  got = await load()
  expect(got.attachments.map((a: { url: string }) => a.url.startsWith('/attachments/'))).toEqual([true, true])
  expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: '980000000000000020' } })).components).not.toContain('discordapp')
})

test('import: a file shown through a component is listed, copied like an attachment, and found again in copies made before files were kept', async () => {
  const CH = '920000000000000013'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'old-uploads' })
  const author = { id: '960000000000000001', username: 'Desktop PC', bot: true }
  const withFile = (id: string, attachment: string) => ({ id, channel_id: CH, author, content: '', flags: 32768, timestamp: '2026-11-01T10:00:00.000Z', attachments: [], components: [{ type: 13, file: shownFile(attachment, 'export.zip'), name: 'export.zip', size: 4 }] })
  const fresh = withFile('980000000000000030', '990000000000000030'), old = withFile('980000000000000031', '990000000000000031')
  expect((await adminPost('messages', JSON.stringify([fresh, old]))).status).toBe(200)
  // The older copy: as the hub stored such messages before, with the file in the component only.
  await t.hub.twin.prisma.message.update({ where: { id: old.id }, data: { attachments: '[]' } })
  const left = async () => ((await (await adminPost('files-left', JSON.stringify({ channel_id: CH }))).json()) as { files: Array<{ message_id: string; id: string; url: string; size: number | null }> }).files
  expect(await left()).toEqual([fresh, old].map((m) => ({ message_id: m.id, id: m.components[0]!.file.attachment_id, url: m.components[0]!.file.url, size: 4 })))
  for (const m of [fresh, old]) expect((await adminPost(`attachments/${m.id}/${m.components[0]!.file.attachment_id}`, Buffer.from('504b0304', 'hex'), 'application/octet-stream')).status).toBe(200)
  expect(await left()).toEqual([])
  for (const m of [fresh, old]) {
    const stored = await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: m.id } })
    const [file] = JSON.parse(stored.attachments)
    expect(file).toMatchObject({ id: m.components[0]!.file.attachment_id, filename: 'export.zip', size: 4 })
    expect(JSON.parse(stored.components)[0].file.url).toBe(file.url)
    expect((await phone.fetch(new URL(file.url).pathname + new URL(file.url).search)).status).toBe(200)
  }
  // Read again by a later import: the hub's copies and the components' links stay.
  expect((await adminPost('messages', JSON.stringify([{ ...fresh, pinned: true }, old]))).status).toBe(200)
  for (const m of [fresh, old]) expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: m.id } })).components).not.toContain('discordapp')
  // A hub message is never touched, whatever its components say.
  const own = await bot.channels.fetch(CH).then((c) => (c as TextChannel).send({ content: 'mine', components: [] }))
  await t.hub.twin.prisma.message.update({ where: { id: own.id }, data: { components: JSON.stringify(fresh.components) } })
  expect(await left()).toEqual([])
  expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: own.id } })).attachments).toBe('[]')
})

test('a link that is not Discord\'s CDN is never fetched', async () => {
  const { Mirror } = await import('../src/mirror.ts')
  const fresh = new Mirror({} as never)
  for (const url of ['http://cdn.discordapp.com/a', 'https://evil.example/cdn.discordapp.com/a', 'https://cdn.discordapp.com.evil.example/a', 'file:///etc/passwd', undefined]) expect(await fresh.download(url)).toBeNull()
})

test('a session belongs to the machine whose agent posts in it; a project-group category is not a machine', async () => {
  const admin = (p: string, body: unknown) => fetch(`${t.hub.localUrl}/admin/mirror/${p}`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await admin('machine-bots/desktop', { discord_user_id: '960000000000000001', name: 'Desktop PC' })).status).toBe(200)
  await put('/channels/920000000000000030', { guild_id: GUILD, type: 4, name: 'Kimaki Group Work' })
  await put('/channels/920000000000000031', { guild_id: GUILD, type: 0, name: 'shared-project', parent_id: '920000000000000030' })
  await put('/channels/930000000000000031', { guild_id: GUILD, type: 11, name: 'Look into the data', parent_id: '920000000000000031' })
  await put('/messages/940000000000000031', { channel_id: '930000000000000031', author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: 'Which source should I use?', timestamp: '2026-11-24T10:00:00.000Z' })
  const overview = await waitFor(async () => {
    const o = await phone.json('/client/overview')
    return o.sessions.some((s: { id: string; machine: string | null }) => s.id === '930000000000000031' && s.machine) ? o : null
  })
  expect(overview.sessions.find((s: { id: string }) => s.id === '930000000000000031').machine).toBe('desktop')
  expect(overview.machines.map((m: { name: string }) => m.name)).not.toContain('Group Work')
})

test('a machine reports its Kimaki routines; the hub shows them read-only and replaces the list each time', async () => {
  const routine = (id: string, extra: Record<string, unknown> = {}) => ({ id, prompt: 'Weekly report', schedule: '0 9 * * 1 (UTC)', channel_id: '920000000000000031', thread_id: null, agent: 'build', model: 'provider/model', next_run: '2026-11-30T09:00:00.000Z', status: 'active', ...extra })
  expect((await fetch(`${t.hub.localUrl}/hub/mirror/routines`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ routines: 'no' }) })).status).toBe(400)
  const send = (routines: unknown[]) => fetch(`${t.hub.localUrl}/hub/mirror/routines`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ routines }) })
  expect(await (await send([routine('7', { title: ' Weekly report\n of the shop ' }), routine('8', { channel_id: null, thread_id: '930000000000000031' }), routine('9', { channel_id: '999999999999999999' }), routine('10', { thread_id: '939999999999999999' })])).json()).toEqual({ machine: 'desktop', routines: 4 })
  let listed = (await phone.json('/client/routines')).machines.find((m: { machine: string }) => m.machine === 'desktop')
  // A routine in a channel nobody here can see is not shown.
  // A thread the hub never mirrored falls back to the routine's channel.
  expect(listed.routines.map((r: { id: string }) => r.id)).toEqual(['7', '8', '10'])
  // What it does, for a person: one line, or null from a Kimaki that does not say.
  expect(listed.routines.map((r: { title: string | null }) => r.title)).toEqual(['Weekly report of the shop', null, null])
  expect(listed.routines[0]).toMatchObject({ prompt: 'Weekly report', schedule: '0 9 * * 1 (UTC)', next_run: '2026-11-30T09:00:00.000Z' })
  await send([routine('8', { channel_id: null, thread_id: '930000000000000031' })])
  listed = (await phone.json('/client/routines')).machines.find((m: { machine: string }) => m.machine === 'desktop')
  expect(listed.routines.map((r: { id: string }) => r.id)).toEqual(['8'])
  // The same list again tells devices nothing; a changed one does.
  const told = () => events.filter((e) => e.t === 'ROUTINES_UPDATE').length
  await waitFor(() => told() > 0)
  const heard = told()
  expect((await send([routine('8', { channel_id: null, thread_id: '930000000000000031' })])).status).toBe(200)
  await send([routine('8', { channel_id: null, thread_id: '930000000000000031', next_run: '2026-12-07T09:00:00.000Z' })])
  await waitFor(() => told() === heard + 1)
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(told()).toBe(heard + 1)
})

test('history added later is marked read for just its channels', async () => {
  const admin = (p: string, body: unknown) => fetch(`${t.hub.localUrl}/admin/mirror/${p}`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await put('/channels/920000000000000040', { guild_id: GUILD, type: 0, name: 'live-channel' })
  await put('/messages/940000000000000040', { channel_id: '920000000000000040', author: { id: '960000000000000002', username: 'Someone' }, content: `<@${OWNER_DISCORD}> still unread`, timestamp: '2026-11-24T10:00:00.000Z' })
  expect((await admin('channels', [{ id: '930000000000000041', guild_id: GUILD, type: 11, name: 'old thread', parent_id: '920000000000000040', thread_metadata: { archived: true } }])).status).toBe(200)
  expect((await admin('messages', [{ id: '940000000000000041', channel_id: '930000000000000041', author: { id: '960000000000000002', username: 'Someone' }, content: `<@${OWNER_DISCORD}> old news`, timestamp: '2026-08-01T10:00:00.000Z' }])).status).toBe(200)
  expect((await admin('finish', { threads: ['930000000000000041'], channels: ['930000000000000041'] })).status).toBe(200)
  const state = await phone.json('/client/state')
  expect(state.mentions['930000000000000041']).toBeUndefined()
  expect(state.mentions['920000000000000040']).toBe(1)
})

test('pins copied from Discord follow Discord: an unpin there reaches the hub, a pin made on the hub stays', async () => {
  const CH = '920000000000000011'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'pins' })
  const admin = (path: string, body: unknown) =>
    fetch(`${t.hub.localUrl}/admin/mirror/${path}`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const card = (id: string, pinned: boolean) => ({ id, channel_id: CH, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: `card ${id}`, timestamp: '2026-11-04T10:00:00.000Z', pinned })
  expect((await admin('messages', [card('980000000000000101', true), card('980000000000000102', true), card('980000000000000103', false)])).status).toBe(200)
  const typed = await phone.json(`/client/channels/${CH}/messages`, { method: 'POST', json: { content: 'pinned on the hub' } })
  await phone.fetch(`/client/channels/${CH}/pins/${typed.id}`, { method: 'PUT' })
  const pinned = async () => ((await phone.json(`/client/channels/${CH}/pins`)) as { messages: Array<{ id: string }> }).messages.map((m) => m.id).sort()
  expect(await pinned()).toEqual(['980000000000000101', '980000000000000102', typed.id].sort())
  const before = (await t.hub.twin.prisma.message.count({ where: { channelId: CH } }))
  // Discord now pins only 102 and 103.
  expect(await (await admin('pins', { channel_id: CH, pinned: ['980000000000000102', '980000000000000103'] })).json()).toEqual({ changed: 2 })
  expect(await pinned()).toEqual(['980000000000000102', '980000000000000103', typed.id].sort())
  // No "pinned a message" line is added for a copied pin; the same list again changes nothing.
  expect(await t.hub.twin.prisma.message.count({ where: { channelId: CH } })).toBe(before)
  expect(await (await admin('pins', { channel_id: CH, pinned: ['980000000000000102', '980000000000000103'] })).json()).toEqual({ changed: 0 })
  expect((await admin('pins', { channel_id: CH, pinned: 'x' })).status).toBe(400)
})

test('import: the voice message a thread was started from is the copy in its thread, and one refused message does not stop a batch', async () => {
  const CH = '920000000000000012', STARTER = '980000000000000201'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'voice-starts' })
  // A session started from his voice message: its thread has the message's id, and the first prompt was copied into the thread.
  await put(`/channels/${STARTER}`, { guild_id: GUILD, type: 11, name: 'Voice session', parent_id: CH })
  const author = { id: OWNER_DISCORD, username: 'owner' }
  expect((await put(`/messages/${STARTER}`, { id: STARTER, channel_id: STARTER, author, content: 'transcript, first', flags: 8192, timestamp: '2026-11-20T10:00:00.000Z' })).status).toBe(200)
  const admin = (body: unknown) => fetch(`${t.hub.localUrl}/admin/mirror/messages`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  // A message typed in the hub: its id is the hub's own.
  const typed = await phone.json(`/client/channels/${CH}/messages`, { method: 'POST', json: { content: 'typed on the hub' } })
  // Discord lists the starter in the parent channel (voice, has a thread); a voice message under the hub's own id is refused; a plain one is new.
  const batch = [
    { id: STARTER, channel_id: CH, author, content: 'transcript, edited on Discord', flags: 8192 | 32, timestamp: '2026-11-20T10:00:00.000Z', edited_timestamp: '2026-11-20T11:00:00.000Z' },
    { id: typed.id, channel_id: CH, author, content: 'not this', flags: 8192, timestamp: '2026-11-20T10:01:00.000Z' },
    { id: '980000000000000202', channel_id: CH, author, content: 'a later line', timestamp: '2026-11-20T10:02:00.000Z' },
  ]
  const answer = await admin(batch)
  expect(answer.status).toBe(200)
  expect(await answer.json()).toMatchObject({ messages: 3, created: 1, updated: 1, refused: [typed.id] })
  // The starter stays in its thread, with Discord's newer text; the hub's own message is untouched.
  expect(await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: STARTER }, select: { channelId: true, content: true } })).toEqual({ channelId: STARTER, content: 'transcript, edited on Discord' })
  expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: typed.id } })).content).toBe('typed on the hub')
  // A plain (not voice) starter that changed is updated where it is, not moved.
  const PLAIN = '980000000000000203'
  await put(`/channels/${PLAIN}`, { guild_id: GUILD, type: 11, name: 'Text session', parent_id: CH })
  await put(`/messages/${PLAIN}`, { id: PLAIN, channel_id: PLAIN, author, content: 'first prompt', timestamp: '2026-11-21T10:00:00.000Z' })
  expect((await admin([{ id: PLAIN, channel_id: CH, author, content: 'first prompt, edited', timestamp: '2026-11-21T10:00:00.000Z', edited_timestamp: '2026-11-21T11:00:00.000Z' }])).status).toBe(200)
  expect(await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: PLAIN }, select: { channelId: true, content: true } })).toEqual({ channelId: PLAIN, content: 'first prompt, edited' })
})

test('a rename that says only the name keeps the rest of the thread as the hub has it', async () => {
  const CH = '920000000000000013', TH = '930000000000000013'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'renames', topic: 'What this channel is for', position: 4 })
  await put(`/channels/${TH}`, { id: TH, guild_id: GUILD, type: 11, name: 'First title', parent_id: CH, owner_id: OWNER_DISCORD, thread_metadata: { archived: true, locked: true, auto_archive_duration: 4320 } })
  const before = await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: TH } })
  expect(before).toMatchObject({ archived: true, locked: true, autoArchiveDuration: 4320, ownerId: t.config.ownerUserId })
  // As a bot sends a rename: the thread as on adoption, the channel with its name alone.
  expect((await put(`/channels/${TH}`, { id: TH, guild_id: GUILD, type: 11, name: 'Deploy Fixer', parent_id: CH })).status).toBe(200)
  expect((await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'renamed-channel' })).status).toBe(200)
  expect(await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: TH } })).toMatchObject({ name: 'Deploy Fixer', archived: true, locked: true, autoArchiveDuration: 4320, ownerId: t.config.ownerUserId, parentId: CH })
  expect(await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: CH } })).toMatchObject({ name: 'renamed-channel', topic: 'What this channel is for', position: 4 })
  // What it does say still changes: a cleared topic, an unarchived thread.
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'renamed-channel', topic: null })
  await put(`/channels/${TH}`, { id: TH, guild_id: GUILD, type: 11, name: 'Deploy Fixer', parent_id: CH, thread_metadata: { archived: false } })
  expect((await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: CH } })).topic).toBeNull()
  expect((await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: TH } })).archived).toBe(false)
})

test('a message typed on Discord opens a thread archived here; older history does not', async () => {
  const CH = '920000000000000016', TH = '930000000000000016'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'closed-work' })
  await put(`/channels/${TH}`, { id: TH, guild_id: GUILD, type: 11, name: 'Finished', parent_id: CH })
  await t.hub.twin.simulateThreadArchive({ channelId: TH, archived: true })
  const archived = async () => (await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: TH } })).archived
  const write = (id: string, timestamp: string) => put(`/messages/${id}`, { id, channel_id: TH, author: { id: OWNER_DISCORD, username: 'owner' }, content: 'one more thing', timestamp })
  expect((await write('980000000000000216', '2026-11-21T10:00:00.000Z')).status).toBe(200)
  await new Promise((r) => setTimeout(r, 200))
  expect(await archived()).toBe(true)
  expect((await write('980000000000000217', new Date(Date.now() + 1000).toISOString())).status).toBe(200)
  await expect.poll(archived).toBe(false)
})

test('a rename passed on with ?known=1 changes what the hub has and never makes a thread', async () => {
  const CH = '920000000000000014', TH = '930000000000000014', UNKNOWN = '930000000000000015'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'known' })
  await put(`/channels/${TH}`, { id: TH, guild_id: GUILD, type: 11, name: 'Old name', parent_id: CH })
  expect((await put(`/channels/${TH}?known=1`, { id: TH, guild_id: GUILD, type: 11, name: 'New name', parent_id: CH })).status).toBe(200)
  expect((await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: TH } })).name).toBe('New name')
  expect((await put(`/channels/${UNKNOWN}?known=1`, { id: UNKNOWN, guild_id: GUILD, type: 11, name: 'Only on Discord', parent_id: CH })).status).toBe(404)
  expect(await t.hub.twin.prisma.channel.findUnique({ where: { id: UNKNOWN } })).toBeNull()
  // Without it, as on adoption, the thread is made.
  expect((await put(`/channels/${UNKNOWN}`, { id: UNKNOWN, guild_id: GUILD, type: 11, name: 'Adopted', parent_id: CH })).status).toBe(200)
  expect(await t.hub.twin.prisma.channel.findUnique({ where: { id: UNKNOWN } })).not.toBeNull()
})

test('an edit passed on by /edit changes a message the hub has, and never makes one', async () => {
  const at = { channel_id: CHANNEL, author: { id: '940000000000000077', username: 'reporter', bot: true }, timestamp: '2026-11-20T10:00:00.000Z' }
  const id = '950000000000000481', unknown = '950000000000000482'
  await put(`/messages/${id}`, { ...at, content: 'Total: 5,078' })
  const edit = (which: string, content: string, when = '2026-11-20T11:00:00.000Z') => put(`/messages/${which}/edit`, { ...at, content, edited_timestamp: when })
  expect((await edit(id, 'Total: 5,079')).status).toBe(200)
  expect(await t.hub.twin.prisma.message.findUnique({ where: { id }, select: { content: true } })).toEqual({ content: 'Total: 5,079' })
  // One that comes late does not put older words back.
  await edit(id, 'Total: 5,078 and a half', '2026-11-20T10:30:00.000Z')
  expect((await t.hub.twin.prisma.message.findUnique({ where: { id } }))!.content).toBe('Total: 5,079')
  expect((await edit(unknown, 'A line of the session, drawn on Discord alone')).status).toBe(404)
  expect(await t.hub.twin.prisma.message.findUnique({ where: { id: unknown } })).toBeNull()
  // Another machine's bot, in a server that is not its own.
  expect((await put(`/messages/${id}/edit`, { ...at, content: 'Not theirs', edited_timestamp: '2026-11-20T12:00:00.000Z' }, otherToken)).status).toBeGreaterThanOrEqual(400)
  expect((await t.hub.twin.prisma.message.findUnique({ where: { id } }))!.content).toBe('Total: 5,079')
})

test('an edit from Discord leaves a pin made on the hub', async () => {
  const at = { channel_id: CHANNEL, author: { id: '940000000000000077', username: 'reporter', bot: true }, timestamp: '2026-11-20T10:00:00.000Z' }
  const id = '950000000000000483'
  await put(`/messages/${id}`, { ...at, content: 'Keep this' })
  await t.hub.twin.prisma.message.update({ where: { id }, data: { pinned: true } })
  expect((await put(`/messages/${id}/edit`, { ...at, content: 'Keep this one', pinned: false, edited_timestamp: '2026-11-20T11:00:00.000Z' })).status).toBe(200)
  expect(await t.hub.twin.prisma.message.findUnique({ where: { id }, select: { content: true, pinned: true } })).toEqual({ content: 'Keep this one', pinned: true })
})

test('with the Discord copy turned off, clearing Discord by hand takes nothing from the hub', async () => {
  const at = { author: { id: '940000000000000077', username: 'reporter', bot: true }, timestamp: '2026-11-20T10:00:00.000Z' }
  const CH = '920000000000000116', thread = '950000000000000485', id = '950000000000000484'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'private now' })
  await put(`/messages/${id}`, { ...at, channel_id: CH, content: 'Stays here' })
  // A thread's first message: Discord has it in the channel, the hub in the thread.
  await put(`/channels/${thread}`, { guild_id: GUILD, type: 11, name: 'a thread', parent_id: CH })
  await put(`/messages/${thread}`, { ...at, channel_id: thread, content: 'The first words' })
  const words = async (which: string) => (await t.hub.twin.prisma.message.findUnique({ where: { id: which }, select: { content: true } }))?.content
  const remove = (which: string) => fetch(`${t.hub.localUrl}/hub/mirror/messages/${which}`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  await t.hub.discordCopy.set(thread, false)
  expect((await put(`/messages/${thread}/edit`, { ...at, channel_id: CH, content: 'Emptied', edited_timestamp: '2026-11-20T11:00:00.000Z' })).status).toBe(409)
  expect((await remove(thread)).status).toBe(409)
  expect(await words(thread)).toBe('The first words')
  expect((await remove(id)).status).toBe(200)
  await put(`/messages/${id}`, { ...at, channel_id: CH, content: 'Stays here' })
  await t.hub.discordCopy.set(CH, false)
  expect((await remove(id)).status).toBe(409)
  expect(await words(id)).toBe('Stays here')
  await t.hub.discordCopy.set(CH, null)
  await t.hub.discordCopy.set(thread, null)
})

test('live: a file of any size is written to the hub as it arrives', async () => {
  const CH = '920000000000000115'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'big files' })
  const size = 60 * 1024 * 1024 + 5
  const before = t.hub.mirror.download
  // As fetch hands it over: a stream of pieces, past every old cap.
  t.hub.mirror.download = async () => Readable.from((function* () {
    let left = size
    while (left > 0) {
      const n = Math.min(left, 1024 * 1024)
      left -= n
      yield Buffer.alloc(n, 9)
    }
  })())
  try {
    const big = { id: '990000000000000120', filename: 'capture.mov', content_type: 'video/quicktime', url: 'https://cdn.discordapp.com/attachments/1/2/capture.mov?ex=1' }
    expect((await put('/messages/980000000000000120', { channel_id: CH, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: 'the screen capture', attachments: [big] })).status).toBe(200)
    const [copy] = (await phone.json(`/client/channels/${CH}/messages`)).messages.find((m: { id: string }) => m.id === '980000000000000120').attachments
    expect(copy.url).toMatch(/^\/attachments\/990000000000000120\/capture\.mov\?ex=/)
    expect((await t.hub.store.getAttachment('990000000000000120'))?.size).toBe(size)
  } finally {
    t.hub.mirror.download = before
  }
})

test('import: a copied file of any size is written as it arrives', async () => {
  const CH = '920000000000000116'
  await put(`/channels/${CH}`, { guild_id: GUILD, type: 0, name: 'old big files' })
  const admin = (path: string, body: string | Buffer, type = 'application/json') =>
    fetch(`${t.hub.localUrl}/admin/mirror/${path}`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': type }, body })
  const old = { id: '980000000000000121', channel_id: CH, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: 'old capture', timestamp: '2026-11-01T10:00:00.000Z', attachments: [{ id: '990000000000000121', filename: 'old.mov', content_type: 'video/quicktime', url: 'https://cdn.discordapp.com/attachments/1/2/old.mov?ex=1' }] }
  expect((await admin('messages', JSON.stringify([old]))).status).toBe(200)
  const body = Buffer.alloc(60 * 1024 * 1024 + 7, 3)
  const copied = (await (await admin(`attachments/${old.id}/990000000000000121`, body, 'application/octet-stream')).json()) as { url: string }
  expect(copied.url).toMatch(/\/attachments\/990000000000000121\/old\.mov\?ex=/)
  expect((await t.hub.store.getAttachment('990000000000000121'))?.size).toBe(body.length)
})

test('import: what he has not read stays unread, imported history does not add to it', async () => {
  const admin = async (path: string, body: unknown) => expect((await fetch(`${t.hub.localUrl}/admin/mirror/${path}`, { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status).toBe(200)
  const [waiting, read, fresh] = ['920000000000000021', '920000000000000022', '920000000000000023'] as const
  // The same moment in each of the three, under ids of their own.
  const at = (ms: number, id: string) => String(((BigInt(ms) - 1420070400000n) << 22n) + BigInt(id.slice(-2)))
  const now = Date.now()
  const says = (channel_id: string, ms: number) => ({ id: at(ms, channel_id), channel_id, author: { id: '960000000000000001', username: 'Desktop PC', bot: true }, content: `at ${ms}`, timestamp: new Date(ms).toISOString() })
  for (const id of [waiting, read, fresh]) {
    await put(`/channels/${id}`, { guild_id: GUILD, type: 0, name: `news-${id.slice(-2)}` })
    await admin('messages', [says(id, now - 60_000)])
  }
  // One of two messages read in the first, all of them in the second, never opened: the third.
  await admin('messages', [says(waiting, now - 50_000)])
  const marks = async () => (await phone.json('/client/state')).read as Record<string, string>
  expect((await phone.fetch('/client/read', { method: 'PUT', json: { read: { [waiting]: at(now - 60_000, waiting), [read]: at(now - 60_000, read) } } })).status).toBe(204)
  await admin('messages', [says(waiting, now - 40_000), says(read, now - 40_000), says(fresh, now - 40_000)])
  // A thread of the hub's own, in the same server, with an answer he has not seen.
  const own = '920000000000000024'
  await t.hub.twin.simulateChannelCreate({ id: own, guildId: GUILD, name: 'Own', type: 11, parentId: CHANNEL })
  await t.hub.twin.prisma.channel.update({ where: { id: own }, data: { lastMessageId: at(now, own) } })
  await admin('finish', { threads: [], guild_id: GUILD })
  const after = await marks()
  expect(after[waiting]).toBe(at(now - 60_000, waiting))
  expect(after[read]).toBe(at(now - 40_000, read))
  expect(after[fresh]).toBe(at(now - 40_000, fresh))
  expect(after[own]).toBeUndefined()
})
