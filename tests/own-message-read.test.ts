// His own message is no news to him. One the hub posts for him (a scheduled message, one whose files came in with the
// phone put away) or that he sends from somewhere else turned the chat unread for himself (seen while filming, 23 Dec).
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, a: TestDevice, guild: string, socket: WebSocket
const heard: Array<{ t: string; d: { channel_id: string; message_id: string | null; manual: boolean } }> = []
let made = 0

beforeAll(async () => {
  t = await startTestHub()
  a = await pairedDevice(t.hub, 'owner-laptop')
  guild = t.config.guildId
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: a.origin, cookie: a.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => heard.push(JSON.parse(String(raw))))
  await waitFor(() => heard.length > 0)
}, 60_000)
afterAll(async () => { socket?.close(); await t?.cleanup() })

const room = async () => (await a.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: `own-${made++}`, type: 0 } })).id as string
const read = async (id: string) => (await t.hub.events.flush(), await a.json('/client/state')).read[id] as string | undefined
const newest = async (id: string) => (await t.hub.twin.prisma.message.findFirst({ where: { channelId: id }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }] }))!.id
const bot = (id: string, content: string) => t.hub.twin.simulateUserMessage({ channelId: id, userId: t.config.botUserId, content }) as Promise<{ id: string }>
async function due(channel_id: string, content: string) {
  const at = Date.now() + 3_000_000
  await a.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id, content, at } })
  await t.hub.schedules.runDue(at)
  const id = await newest(channel_id)
  expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })).content).toBe(content)
  return id
}

test('his scheduled message goes out where he had read everything: the chat stays read, and his devices are told', async () => {
  const id = await room(), first = await bot(id, 'Good morning')
  await a.fetch('/client/read', { method: 'PUT', json: { read: { [id]: first.id } } })
  const mine = await due(id, 'The weekly summary')
  expect(await read(id)).toBe(mine)
  await waitFor(() => heard.some((e) => e.t === 'MESSAGE_ACK' && e.d.channel_id === id && e.d.message_id === mine && !e.d.manual))
}, 30_000)

test('the first message of a chat is his own: read', async () => {
  const id = await room(), mine = await due(id, 'Hello')
  expect(await read(id)).toBe(mine)
}, 30_000)

test('something he has not read stands before it: that stays unread', async () => {
  const id = await room(), first = await bot(id, 'Good morning')
  await a.fetch('/client/read', { method: 'PUT', json: { read: { [id]: first.id } } })
  await bot(id, 'Are you there?')
  await due(id, 'The weekly summary')
  expect(await read(id)).toBe(first.id)
}, 30_000)

test('his read of the chat comes only after his message was sent: both are read; with another behind it, only what he read', async () => {
  const id = await room(), first = await bot(id, 'Good morning'), mine = await due(id, 'The weekly summary')
  await a.fetch('/client/read', { method: 'PUT', json: { read: { [id]: first.id } } })
  expect(await read(id)).toBe(mine)
  const next = await bot(id, 'Thanks'), last = await due(id, 'And the monthly one')
  await a.fetch('/client/read', { method: 'PUT', json: { read: { [id]: mine } } })
  expect(await read(id)).toBe(mine)
  await a.fetch('/client/read', { method: 'PUT', json: { read: { [id]: next.id } } })
  expect(await read(id)).toBe(last)
}, 30_000)

test('an old message of Discord, its ID a digit shorter, stands before it unread: that stays unread', async () => {
  const id = await room(), old = '999999999999999999'
  await t.hub.twin.prisma.message.create({ data: { id: old, channelId: id, authorId: t.config.botUserId, content: 'From 2022', timestamp: new Date('2022-07-22T11:22:59.000Z') } })
  const mine = await due(id, 'The weekly summary')
  expect(await read(id)).toBeUndefined()
  await a.fetch('/client/read', { method: 'PUT', json: { read: { [id]: old } } })
  expect(await read(id)).toBe(mine)
}, 30_000)

test('a chat he marked unread stays so', async () => {
  const id = await room(), first = await bot(id, 'Good morning')
  await a.fetch('/client/read', { method: 'PUT', json: { read: { [id]: first.id } } })
  await a.fetch('/client/read', { method: 'PUT', json: { unread: { [id]: first.id } } })
  const before = await read(id)
  await due(id, 'The weekly summary')
  expect(await read(id)).toBe(before)
}, 30_000)

test('he marked his own last message unread: a read from before, late from another device, does not undo it', async () => {
  const id = await room(), first = await bot(id, 'Good morning')
  await a.fetch('/client/read', { method: 'PUT', json: { read: { [id]: first.id } } })
  const mine = await due(id, 'The weekly summary')
  expect(await read(id)).toBe(mine)
  await a.fetch('/client/read', { method: 'PUT', json: { unread: { [id]: mine } } })
  const before = await read(id)
  await a.fetch('/client/read', { method: 'PUT', json: { read: { [id]: first.id } } })
  expect(await read(id)).toBe(before)
}, 30_000)

test('what he wrote on Discord, or as a new post, is no news to him either; a bot\'s from there is', async () => {
  const id = await room(), first = await bot(id, 'Good morning')
  await a.fetch('/client/read', { method: 'PUT', json: { read: { [id]: first.id } } })
  const live = async (userId: string) => {
    const message = String(BigInt(await newest(id)) + 1n)
    await t.hub.twin.mirrorMessage({ id: message, channelId: id, authorId: userId, content: 'From Discord', timestamp: new Date() })
    return message
  }
  const mine = await live(t.config.ownerUserId)
  expect(await read(id)).toBe(mine)
  await live(t.config.botUserId)
  expect(await read(id)).toBe(mine)
  const forum = (await a.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: 'own-forum', type: 15 } })).id
  const post = await a.json(`/client/channels/${forum}/threads`, { method: 'POST', json: { name: 'A post', content: 'Its first words' } })
  expect(await read(post.thread.id)).toBe(post.message.id)
}, 30_000)

test('who has not opened Vocorum yet gets no position from his words on Discord: at first sight all is read, not unread', async () => {
  const id = await room(), newcomer = await t.hub.twin.createUser({ username: 'newcomer' })
  await t.hub.twin.mirrorMessage({ id: String(BigInt(id) + 1n), channelId: id, authorId: newcomer, content: 'From Discord', timestamp: new Date() })
  await t.hub.events.flush()
  expect(await t.hub.store.readState(newcomer)).toEqual({})
}, 30_000)
