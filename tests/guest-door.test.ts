// The one door for a guest (src/guests.ts): he gets what stands in GUEST_ROUTES and GUEST_EVENTS, and nothing else there
// is. What there is, is read out of the sources, so a route or an event written later is asked for here on the same day.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { readSecret } from '../src/config.ts'
import { GUEST_EVENTS, GUEST_ROUTES } from '../src/guests.ts'
import { match } from '../src/http.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, sam: TestDevice, ws: WebSocket
let id = ''
const heard: any[] = []
// Everything that was not shared carries this word; nothing a guest gets may.
const WORD = 'quillfern'
const own: Record<string, string> = {}, shared: Record<string, string> = {}
const post = (channel: string, content: string, more: object = {}) => owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content, ...more } })
const login = 'sam@example.org'
const connect = (device: TestDevice, who: string, into: any[], route = '/client/events') => new Promise<WebSocket>((resolve, reject) => {
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}${route}`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': who } })
  socket.on('message', (data) => into.push(JSON.parse(String(data))))
  socket.once('open', () => resolve(socket))
  socket.once('unexpected-response', (_q, r) => reject(new Error(String(r.statusCode))))
  socket.once('error', reject)
})
const upload = async (name: string, text: string) => {
  const form = new FormData()
  form.append('file', new Blob([text], { type: 'text/plain' }), name)
  return (await owner.json('/client/uploads', { method: 'POST', body: form })).id as string
}
const thread = async (channel: string, name: string, first: string) => {
  const starter = await post(channel, first)
  return (await owner.json(`/client/channels/${channel}/messages/${starter.id}/threads`, { method: 'POST', json: { name } })).id as string
}

beforeAll(async () => {
  t = await startTestHub()
  t.config.guests = true
  owner = await pairedDevice(t.hub, `${WORD}-laptop`)
  const home = t.config.guildId
  own.channel = (await owner.json(`/client/guilds/${home}/channels`, { method: 'POST', json: { name: `plans-${WORD}`, type: 0 } })).id
  await t.hub.twin.prisma.channel.update({ where: { id: own.channel }, data: { topic: `topic ${WORD}` } })
  shared.channel = (await owner.json(`/client/guilds/${home}/channels`, { method: 'POST', json: { name: 'kimaki', type: 0 } })).id
  own.file = await upload(`${WORD}.txt`, `file ${WORD}`)
  own.message = (await post(own.channel!, `words ${WORD}`, { attachmentIds: [own.file] })).id
  own.thread = await thread(own.channel!, `thread ${WORD}`, `starts ${WORD}`)
  own.other = await thread(shared.channel!, `beside it ${WORD}`, `another ${WORD}`)
  shared.thread = await thread(shared.channel!, 'For Sam', 'the first message')
  shared.file = await upload('plan.txt', 'the plan')
  shared.message = (await post(shared.thread!, `see <#${own.channel}>`, { attachmentIds: [shared.file] })).id
  await post(shared.thread!, 'export API_TOKEN=abcd1234efgh5678')
  id = await t.hub.guests.make('sam', 'Sam')
  await t.hub.store.setProfile(id, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  sam = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await sam.pair(await t.hub.store.createPairing('sam', { userId: id }))
  await t.hub.guests.add(id, [{ kind: 'thread', guildId: t.config.guildId, refs: [shared.thread!], items: [shared.thread!], from: null, files: false }])
  ws = await connect(sam, login, heard)
}, 60_000)

afterAll(async () => {
  ws?.terminate()
  await t?.cleanup()
})

const root = path.resolve(import.meta.dirname, '../src')
const sources = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n')
// Every address that is written anywhere: in quotes, or as a pattern (/^\/admin\/people\/([^/]+)$/).
const addresses = [...new Set([
  ...[...sources.matchAll(/['"`](\/(?:client|hub|admin|w|kit|attachments)\/[^'"`\s?<>|]*)/g)].map((m) => m[1]!.replace(/\$\{[^}]*\}/g, ':x')),
  ...[...sources.matchAll(/\/\^(\\\/(?:client|hub|admin|w|kit|attachments)\\\/[^\n]*?)\$\//g)].map((m) => m[1]!.replaceAll('\\/', '/').replace(/\((?:[^()]|\([^()]*\))*\)\??/g, ':x')),
])].filter((a) => !a.includes('...')).sort()
// The names of everything that is ever told: words in capitals, wherever they stand.
const names = [...new Set([...sources.matchAll(/['"]([A-Z]{2,}(?:_[A-Z]+)*)['"]/g)].map((m) => m[1]!))].sort()

function* asked(address: string): Generator<string> {
  const i = address.split('/').findIndex((p) => p.startsWith(':') || p.includes(':x'))
  if (i < 0) return void (yield address)
  for (const value of [own.channel!, own.thread!, own.message!, own.file!, shared.channel!, t.config.guildId, t.config.ownerUserId, 'x']) {
    const parts = address.split('/')
    parts[i] = value
    yield* parts.slice(i + 1).some((p) => p.startsWith(':')) ? [parts.map((p) => (p.startsWith(':') ? value : p)).join('/')] : [parts.join('/')]
  }
}
const listed = (method: string, address: string) => GUEST_ROUTES.some((r) => r.method === method && match(r.path, address))

test('of everything this hub answers a guest gets what stands in his list; all else is not found', async () => {
  // Fewer than there are today: this test has gone blind, not the hub smaller.
  expect(addresses.filter((a) => a.startsWith('/client/')).length).toBeGreaterThanOrEqual(222)
  expect(addresses.length).toBeGreaterThanOrEqual(280)
  const open: string[] = []
  for (const pattern of addresses.filter((a) => !a.startsWith('/client/auth/'))) {
    for (const address of asked(pattern)) {
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        const r = await sam.fetch(address, { method, redirect: 'manual', ...(method !== 'GET' && { json: { content: 'x', name: 'x', ids: [own.channel], v: 1 } }) })
        const text = await r.text()
        if (listed(method, address)) {
          if (text.toLowerCase().includes(WORD)) open.push(`${method} ${address} -> ${r.status} says ${WORD}`)
          continue
        }
        // Discord sends a browser back here, whoever's: a state that was asked for elsewhere stands in for the sign-in.
        if (method === 'GET' && address.startsWith('/client/setup/discord-servers/') && r.status === 303 && r.headers.get('location')?.endsWith('discord_servers=failed')) continue
        const shut = address.startsWith('/client/') ? [404] : address.startsWith('/attachments/') ? [403, 404, 405] : [401, 403, 404, 405]
        if (!shut.includes(r.status)) open.push(`${method} ${address} -> ${r.status} ${text.slice(0, 80)}`)
      }
    }
  }
  expect(open).toEqual([])
}, 300_000)

test('a route written tomorrow is shut to him before anybody thinks of it', async () => {
  for (const address of ['/client/something-new', `/client/channels/${shared.thread}/something-new`, '/client/x/extension/anything', '/client/search?q=first', `/client/channels/${shared.thread}/pins`, `/client/threads/${shared.thread}/steps`, `/client/threads/${shared.thread}/workspace`]) {
    expect([address, (await sam.fetch(address)).status]).toEqual([address, 404])
  }
  // His session is none for whatever asks for a device without knowing guests.
  const req = { headers: { cookie: sam.cookie! } } as never
  expect(await t.hub.auth.device(req)).toBeNull()
  expect((await t.hub.auth.anyone(req))?.userId).toBe(id)
})

test('no socket but his events: no voice, no terminal, no site', async () => {
  const paths = [...new Set([...addresses.filter((a) => a.startsWith('/client/') && !a.includes(':')), `/client/voice?channel=${shared.channel}`, `/client/voice?channel=${shared.thread}`])]
  const taken: string[] = []
  for (const address of paths.filter((a) => a !== '/client/events')) {
    const socket = await connect(sam, login, [], address).catch(() => null)
    if (socket) taken.push(address)
    socket?.terminate()
  }
  expect(taken).toEqual([])
}, 60_000)

test('of every event there is, he hears those in his list and never a word that is not his', async () => {
  expect(names.length).toBeGreaterThanOrEqual(200)
  for (const known of ['SESSION_STATE', 'THREAD_LIVE', 'MESSAGE_UPDATE', 'THREAD_JOB', 'PRESENCE_UPDATE']) expect(names).toContain(known)
  expect(Object.keys(GUEST_EVENTS).filter((name) => !names.includes(name))).toEqual([])
  heard.length = 0
  const planted = { id: own.message, channel_id: own.channel, message_id: own.message, guild_id: t.config.guildId, content: WORD, name: WORD, title: WORD, words: WORD, timestamp: new Date().toISOString(), author: { id: t.config.ownerUserId, username: WORD }, embeds: [{ title: WORD }], extra: { deep: [WORD] } }
  for (const name of names) {
    // To him by name, about a chat of his, and as the Twin tells it.
    t.hub.events.send(name, planted, { userId: id })
    t.hub.events.send(name, planted, { channelId: shared.thread! })
    t.hub.events.send(name, planted)
    await (t.hub.events as any).dispatch(name, { ...planted, id: `${own.message}` }).catch(() => {})
  }
  const last = await post(shared.thread!, 'and this one is for you')
  await t.hub.events.flush()
  await waitFor(() => heard.some((e) => e.d?.id === last.id))
  expect([...new Set(heard.map((e) => e.t))].filter((name) => !Object.hasOwn(GUEST_EVENTS, name))).toEqual([])
  expect(heard.filter((e) => JSON.stringify(e).toLowerCase().includes(WORD))).toEqual([])
}, 60_000)

test('a frame or a message is put together from named fields: one made later is not in it', () => {
  const at = new Date().toISOString(), leak = (field: string) => `leak-${field}`
  const m: Record<string, any> = { id: shared.message, channel_id: shared.thread, guild_id: t.config.guildId, type: 19, timestamp: at, edited_timestamp: null, content: 'said', flags: 0,
    author: { id: '5', username: 'bot', global_name: 'Bot', bot: true, email: leak('email'), flags: leak('author') },
    mentions: [{ id: '77', username: leak('mention') }], mention_roles: ['88'], nonce: leak('nonce'), webhook_id: leak('hook'), application_id: leak('app'), origin: leak('origin'), inbox: { state: leak('inbox') }, delete_revision: leak('revision'),
    interaction_metadata: { user: { username: leak('interaction') } }, interaction: { name: leak('command') }, referenced_message: { content: leak('answered') }, message_reference: { channel_id: own.channel, message_id: own.message, x: leak('reference') },
    thread: { id: own.thread, name: leak('thread') }, reactions: [{ user: leak('reactor') }], reactions_summary: [{ emoji: '👍', count: 2, me: true, users: [leak('reactors')] }],
    attachments: [{ id: '9', filename: leak('file'), url: leak('url') }], embeds: [{ title: 'seen', image: { url: leak('image') }, unknown: leak('embed') }],
    components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Yes', custom_id: leak('press') }, { type: 3, custom_id: leak('menu'), options: [{ label: 'A', value: leak('value') }] }] }, { type: 13, file: { url: leak('part') } }, { type: 9, components: [{ type: 10, content: 'text' }], accessory: { type: 11, media: { url: leak('thumbnail') } } }],
    poll: { question: { text: 'Which?' }, answers: [{ answer_id: 1, poll_media: { text: 'One' } }], results: { answer_counts: [{ id: 1, count: 3, me_voted: true, voters: [leak('voter')] }] }, by: leak('poll') } }
  for (let i = 0; i < 5; i++) m[`made_later_${i}`] = leak(String(i))
  const given = t.hub.guests.message(id, m)!
  expect(JSON.stringify(given)).not.toContain('leak-')
  expect(given).toMatchObject({ type: 0, content: 'said', not_shared: ['files'], embeds: [{ title: 'seen' }] })
  expect(JSON.stringify(given)).toMatch(/"label":"Yes".*"label":"A".*"content":"text"/)
  for (const type of [1, 6, 7, 8, 18, 21, 24, 46]) expect(t.hub.guests.message(id, { ...m, type })).toBeNull()
  for (const more of [{ flags: 64 }, { board_carrier: true }, { channel_id: own.other, id: '1' }]) expect(t.hub.guests.message(id, { ...m, ...more })).toBeNull()
  for (const name of Object.keys(GUEST_EVENTS)) {
    const d = t.hub.guests.event(id, name, { ...m, id: name.startsWith('MESSAGE') ? shared.message : shared.thread, name: 'n', message_id: shared.message, type: name.startsWith('MESSAGE') ? 0 : 11, topic: leak('topic'), member: leak('member'), last_message: leak('last'), title_history: [leak('title')] })
    expect([name, JSON.stringify(d ?? null).includes('leak-')]).toEqual([name, false])
  }
})

test('his start: one thread in a channel that is a name, and nothing of the rest', async () => {
  const response = await sam.fetch('/client/state'), text = await response.text(), state = JSON.parse(text)
  expect(response.status).toBe(200)
  expect(state.guest).toBe(true)
  expect(text.toLowerCase()).not.toContain(WORD)
  for (const other of Object.values(own)) expect(text).not.toContain(other)
  expect(state.channels).toEqual([])
  const said = (await owner.json('/client/state')).threads.find((c: any) => c.id === shared.thread).message_count
  expect(state.threads.map((c: any) => [c.id, c.name, c.parent_id, c.message_count])).toEqual([[shared.thread, 'For Sam', shared.channel, said]])
  expect(state.frames.find((f: any) => f.id === shared.channel)).toEqual({ id: shared.channel, guild_id: t.config.guildId, type: 0, name: 'kimaki' })
  expect(state.users.map((u: any) => u.id).sort()).toEqual([id, t.config.ownerUserId, t.config.botUserId].sort())
  // Whatever the state is given for a member and he is not: named here, so that a new one is thought about.
  // `thread_counts` counts what changed in every thread of the hub, so he is not told it: his one count is taken as it comes.
  const all = Object.keys(await owner.json('/client/state'))
  expect(all.filter((key) => !Object.hasOwn(state, key)).sort()).toEqual(['admin_guild_id', 'category_machines', 'computers', 'discord', 'first_days', 'first_steps', 'full_access', 'guild_machines', 'help_in_bar', 'local_machine', 'open_lists', 'telemetry', 'telemetry_gen', 'thread_counts', 'tips', 'unattended_guilds'].filter((key) => all.includes(key)))
  for (const address of [`/client/channels/${shared.channel}`, `/client/channels/${shared.channel}/messages`, `/client/channels/${own.other}/messages`, `/client/channels/${shared.thread}/messages/${own.message}`]) expect([address, (await sam.fetch(address)).status]).toEqual([address, 404])
})

test('he reads it with its first message, keys covered; files are not shared and say so', async () => {
  const { messages, hasMore } = await sam.json(`/client/channels/${shared.thread}/messages`)
  expect(hasMore).toBe(false)
  expect(messages.map((m: any) => m.content).slice(0, 3)).toEqual(['the first message', `see <#${own.channel}>`, 'export API_TOKEN=[redacted]'])
  expect(messages[1]).toMatchObject({ attachments: [], not_shared: ['files'] })
  expect((await sam.fetch(`/attachments/${shared.file}`)).status).toBe(404)
  // A link made for somebody else opens nothing for him.
  const link = (await owner.json(`/client/channels/${shared.thread}/messages/${shared.message}`)).attachments[0].url as string
  expect(link).toContain('?')
  expect((await owner.fetch(link)).status).toBe(200)
  expect((await sam.fetch(link)).status).toBe(404)
  await t.hub.guests.add(id, [{ kind: 'thread', guildId: t.config.guildId, refs: [shared.thread!], items: [shared.thread!], from: null, files: true }])
  const [, second] = (await sam.json(`/client/channels/${shared.thread}/messages`)).messages
  expect(second.attachments[0].url).toMatch(/^\/attachments\/[^?]+$/)
  expect(await (await sam.fetch(second.attachments[0].url)).text()).toBe('the plan')
  expect((await sam.fetch(`/attachments/${own.file}`)).status).toBe(404)
})

test('words another agent sent there come without which one, from which thread or computer', async () => {
  const say = (content: string, options?: object) => t.hub.twin.simulateUserMessage({ channelId: shared.thread!, userId: t.config.botUserId, content, ...(options && { embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'ab', options })}` } }] }) })
  await say('Is it dry?', { question: 'q1', asker: { thread: own.thread, name: WORD, computer: WORD } })
  await say(`-# » **CLI:** and this\n-# from ${WORD} · thread ${own.thread} · session ses_abc`)
  for (const { id } of (await owner.json(`/client/channels/${shared.thread}/messages`)).messages.slice(-2)) await owner.json(`/client/channels/${shared.thread}/messages`, { method: 'POST', json: { message_reference: { type: 1, channel_id: shared.thread, message_id: id } } })
  const text = await (await sam.fetch(`/client/channels/${shared.thread}/messages`)).text()
  expect(text.split('Is it dry?')).toHaveLength(3)
  for (const hidden of [WORD, own.thread!, 'ses_abc']) expect(text.toLowerCase()).not.toContain(hidden)
})

test('his devices are his own, and signing one out ends its window', async () => {
  const { devices } = await sam.json('/client/devices')
  expect(devices).toMatchObject([{ name: 'sam', current: true }])
  const other = (await owner.json('/client/devices')).devices[0].id
  for (const method of ['PATCH', 'DELETE']) expect((await sam.fetch(`/client/devices/${other}`, { method, json: { name: 'mine' } })).status).toBe(404)
  const second = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await second.pair(await t.hub.store.createPairing('second', { userId: id }))
  const line = await connect(second, login, [])
  const closed = new Promise((r) => line.once('close', r))
  expect((await second.json(`/client/devices/${(await second.json('/client/devices')).devices.find((d: any) => d.current).id}`, { method: 'DELETE' })).signed_out).toBe(true)
  await closed
  expect((await second.fetch('/client/state')).status).toBe(401)
})

test('a private thread cannot be shared, a guest is made and let in only with the switch on', async () => {
  const secret = await t.hub.twin.prisma.channel.create({ data: { id: '9001', guildId: t.config.guildId, type: 12, name: 'private', parentId: shared.channel } })
  await expect(t.hub.guests.add(id, [{ kind: 'thread', guildId: t.config.guildId, refs: [secret.id], items: [secret.id], from: null, files: false }])).rejects.toThrow('private')
  await expect(t.hub.guests.add(t.config.ownerUserId, [{ kind: 'thread', guildId: t.config.guildId, refs: [shared.thread!], items: [shared.thread!], from: null, files: false }])).rejects.toThrow('Unknown guest')
  t.config.guests = undefined
  t.hub.access.invalidate()
  expect((await sam.fetch('/client/state')).status).toBe(404)
  await expect(connect(sam, login, [])).rejects.toThrow('403')
  await expect(t.hub.guests.make('alex', 'Alex')).rejects.toThrow()
  heard.length = 0
  await post(shared.thread!, 'nobody hears this')
  await t.hub.events.flush()
  // Told to read his state again, which is not found: that may come now or a moment later.
  expect(heard.filter((e) => e.t !== 'ACCESS_CHANGED')).toEqual([])
  t.config.guests = true
  t.hub.access.invalidate()
  // Read from the disk again, he is a guest still and never a member.
  await t.hub.guests.load()
  expect(t.hub.guests.is(id)).toBe(true)
  expect((await sam.json('/client/state')).threads).toHaveLength(1)
  expect((await fetch(`http://127.0.0.1:${t.hub.port}/admin/people`, { headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}` } })).status).toBe(200)
  expect(LOGIN).not.toBe(login)
})
