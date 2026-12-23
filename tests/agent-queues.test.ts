// Queued and forked sends: offered only where the thread's bot said it takes them on its current
// connection, the bot's reported list (vouched for or not), outcomes on messages, actions to that
// bot alone, schedules, and the messages a requests block may link.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type ButtonInteraction, type CategoryChannel, type Interaction, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { BOARD_FILE } from '../src/workspace-board.ts'
import { QUEUE_CAPS } from '../src/agent-queues.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Sent = { id: string; content: string; delivery?: string }
const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, member: TestDevice
let bot: Client<true> | null = null, token: string, peer: string, parent: TextChannel
const raws: Array<{ t: string; d: Record<string, unknown> }> = []
const clients: Client[] = []
const frames: Array<{ t: string; d: Record<string, unknown> }> = []
let socket: WebSocket

const connect = async (credential: string) => {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } })
  clients.push(client)
  const ready = once(client, 'clientReady')
  await client.login(credential)
  await ready
  return client as Client<true>
}
const hub = (path: string, method: string, body: unknown, credential = token) =>
  fetch(`${t.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const hello = (credential = token, features = ['delivery']) => hub('/hub/hello', 'POST', { features }, credential)
const report = (thread: string, body: unknown, credential = token) => hub(`/hub/queues/${thread}`, 'PUT', body, credential)
const summary = (id: string) => t.hub.sessions.summaryOf(id)
const send = (id: string, json: Record<string, unknown>, device = owner) => device.fetch(`/client/channels/${id}/messages`, { method: 'POST', json })
const queue = (id: string, device = owner) => device.json(`/client/threads/${id}/queue`)
const act = (id: string, json: unknown, device = owner) => device.fetch(`/client/threads/${id}/queue/actions`, { method: 'POST', json })
const message = (channel: string, id: string) => t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } }).then((m) => ({ ...m, extra: m.extra ? JSON.parse(m.extra) : {} })) as Promise<{ channelId: string; content: string; extra: Record<string, unknown> }>

// A session thread of the machine: in a project under its category, opened by its bot.
async function session(name: string) {
  const project = (await bot!.channels.fetch(parent.id)) as TextChannel
  const thread = (await project.threads.create({ name })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => summary(thread.id)?.machine === machine)
  return thread
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'reader@example.test' })
  const one = await t.hub.store.addBot(machine), two = await t.hub.store.addBot('fixture-peer')
  token = `${one.clientId}:${one.secret}`
  peer = `${two.clientId}:${two.secret}`
  await t.hub.reload()
  member = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
  await member.pair(invite.code)
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  bot = await connect(token)
  bot.on('raw', (p: { t: string; d: Record<string, unknown> }) => p.t === 'MESSAGE_CREATE' && raws.push(p))
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
})

afterAll(async () => {
  try {
    socket?.close()
    for (const client of clients) await client.destroy()
    if (t) await t.cleanup()
  } finally {
    vi.unstubAllEnvs()
  }
})

test('the choice is offered only after the bot says it takes it on a live connection, and a send that asks for it elsewhere is refused, never sent', async () => {
  const thread = await session('before-hello')
  const state = await owner.json('/client/state')
  expect(state.features).toContain('delivery')
  expect(summary(thread.id)).not.toHaveProperty('sendChoice')
  expect((await send(thread.id, { content: 'later please', delivery: 'queue' })).status).toBe(409)
  expect((await send(thread.id, { content: 'odd', delivery: 'side' })).status).toBe(400)
  // A bot with no gateway connection has nothing to hold a hello to.
  // Not a final no: a bot is told to ask again, or it gives up what a restart of the hub cut off.
  expect((await hello(peer)).status).toBe(503)
  // One that does not name the feature is not offered it.
  expect((await hello(token, ['something-else'])).status).toBe(200)
  expect(summary(thread.id)).not.toHaveProperty('sendChoice')
  const said = await hello()
  expect(await said.json()).toEqual({ features: ['delivery'], limits: { message: null } })
  // A send that happens once (nonce with enforce_nonce) is said when the bot asks for it.
  expect(await (await hello(token, ['delivery', 'send-once', 'not-a-feature'])).json()).toEqual({ features: ['delivery', 'send-once'], limits: { message: null } })
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  // A channel that is not a session, and a forward, never take one.
  expect((await send(parent.id, { content: 'x', delivery: 'queue' })).status).toBe(409)
  const first = await thread.send('A message to forward')
  expect((await send(thread.id, { message_reference: { type: 1, channel_id: thread.id, message_id: first.id }, delivery: 'fork' })).status).toBe(400)
  // Nothing was posted by the refused sends.
  expect((await t.hub.twin.prisma.message.findMany({ where: { channelId: thread.id, content: { in: ['later please', 'odd', 'x'] } } })).length).toBe(0)
})

test('a message in an archived thread opens it and reaches the bot, sent plainly or to the queue', async () => {
  const thread = await session('closed-last-week')
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  for (const delivery of [undefined, 'queue']) {
    expect((await owner.fetch(`/client/channels/${thread.id}`, { method: 'PATCH', json: { archived: true } })).status).toBe(200)
    await waitFor(() => !summary(thread.id))
    const res = await send(thread.id, { content: `one more thing, ${delivery ?? 'now'}`, ...(delivery && { delivery }) })
    expect(res.status).toBe(200)
    const sent = (await res.json()) as Sent
    const got = await waitFor(() => raws.find((p) => p.d['id'] === sent.id))
    expect(got.d['delivery']).toBe(delivery)
    await waitFor(async () => !(await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: thread.id } })).archived)
    await waitFor(() => summary(thread.id)?.sendChoice === true)
  }
})

test('a refused send leaves an archived thread archived', async () => {
  const thread = await session('closed-for-good')
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  for (const [id, body, status] of [[thread.id, { content: '', delivery: 'queue' }, 400], [thread.id, { content: '' }, 400], [thread.id, { content: 'and this', delivery: 'add' }, 409]] as const) {
    await owner.fetch(`/client/channels/${id}`, { method: 'PATCH', json: { archived: true } })
    expect((await send(id, body)).status).toBe(status)
    expect((await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id } })).archived).toBe(true)
  }
})

// A bot that started while the thread was archived was never told of it: its library hands on no message of a chat it does not know.
test('a bot that started after a thread was archived gets the message that opens it', async () => {
  const thread = await session('closed-before-the-start')
  await owner.fetch(`/client/channels/${thread.id}`, { method: 'PATCH', json: { archived: true } })
  const late = await connect(token), heard: string[] = []
  late.on('messageCreate', (m) => heard.push(m.content))
  expect(late.channels.cache.has(thread.id)).toBe(false)
  expect((await send(thread.id, { content: 'are you still there' })).status).toBe(200)
  await waitFor(() => heard.includes('are you still there'))
  await late.destroy()
})

test('a queued send reaches the bot beside its text, keeps it through an edit, and its outcome is what the bot reports', async () => {
  const thread = await session('queued-send')
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  const res = await send(thread.id, { content: 'run the tests after this', delivery: 'queue' })
  expect(res.status).toBe(200)
  const sent = (await res.json()) as Sent
  expect(sent.delivery).toBe('queue')
  expect(sent.content).toBe('run the tests after this')
  const got = await waitFor(() => raws.find((p) => p.d['id'] === sent.id))
  expect(got.d['delivery']).toBe('queue')
  expect(got.d['content']).toBe('run the tests after this')
  await owner.fetch(`/client/channels/${thread.id}/messages/${sent.id}`, { method: 'PATCH', json: { content: 'run the tests after this, all of them' } })
  expect((await message(thread.id, sent.id)).extra['delivery']).toBe('queue')

  const now = Date.now()
  const long = 'z'.repeat(400)
  const first = await report(thread.id, {
    seq: 10,
    items: [
      { id: 'q-1', messageId: sent.id, from: { kind: 'agent', name: 'ignored for a message' }, text: 'ignored too', queuedAt: now },
      { id: 'q-2', from: { kind: 'routine', name: 'nightly', userId: '42' }, text: `check the build, ${long}`, queuedAt: new Date(now).toISOString(), undelivered: 'password=letmein' },
      { id: 'q-3', messageId: '1234567890123456789', queuedAt: now },
    ],
    sleep: { until: now + 3_600_000, reason: 'rate limited until the hour' },
    merge_auto: true,
  })
  expect(first.status).toBe(200)
  expect(await first.json()).toEqual({ stored: 3, total: 3 })
  const list = await queue(thread.id)
  expect(list).toMatchObject({ channel_id: thread.id, machine, total: 3, vouched: true, merge_auto: true, sleep: { until: now + 3_600_000, reason: 'rate limited until the hour' } })
  expect((await report(thread.id, { seq: 11, items: [], merge_auto: 'yes' })).status).toBe(400)
  // A hub message speaks for itself; a message not in the thread is not linked.
  // Its author and text ride along (a device may not have that message loaded), never the bot's words.
  expect(list.items[0]).toMatchObject({ id: 'q-1', messageId: sent.id, queuedAt: now, text: 'run the tests after this, all of them', from: { kind: 'person' } })
  expect(list.items[1].text).toMatch(/^check the build, z+$/)
  expect([...list.items[1].text]).toHaveLength(160)
  expect(list.items[1]).toMatchObject({ from: { kind: 'routine', name: 'nightly' }, undelivered: 'password=[redacted]', queuedAt: now })
  expect(list.items[2]).toEqual({ id: 'q-3', queuedAt: now })
  expect(summary(thread.id)).toMatchObject({ sendChoice: true, queued: 3, sleep: { reason: 'rate limited until the hour' } })
  // Reports only move forward.
  expect((await report(thread.id, { seq: 10, items: [] })).status).toBe(409)
  expect((await report(thread.id, { seq: 11, items: [{ id: 'x', queuedAt: now }, { id: 'x', queuedAt: now }] })).status).toBe(400)
  // Another machine reports only where its bot is; this thread is in its servers too, but it is not the session's machine.
  expect((await report(thread.id, { seq: 1, items: [{ id: 'other', text: 'not shown', queuedAt: now }] }, peer)).status).toBe(200)
  expect((await queue(thread.id)).items.map((i: { id: string }) => i.id)).toEqual(['q-1', 'q-2', 'q-3'])

  // Another machine does not speak for this session's messages.
  expect((await report(thread.id, { seq: 2, items: [], left: [{ id: 'q-1', messageId: sent.id, outcome: 'removed' }] }, peer)).status).toBe(200)
  expect((await message(thread.id, sent.id)).extra).not.toHaveProperty('delivery_outcome')
  // Left as delivered: kept on its message. An item gone with no outcome says nothing.
  const version = async () => (await owner.json('/client/state')).history.versions[thread.id]
  const beforeOutcome = await version()
  expect((await report(thread.id, { seq: 12, items: [], left: [{ id: 'q-1', outcome: 'delivered' }] })).status).toBe(200)
  expect((await message(thread.id, sent.id)).extra).toMatchObject({ delivery: 'queue', delivery_outcome: 'delivered' })
  expect(await version()).toBeGreaterThan(beforeOutcome)
  // Readers get the whole message (they replace theirs with it) and the list.
  const update = await waitFor(() => frames.find((f) => f.t === 'MESSAGE_UPDATE' && f.d['id'] === sent.id && f.d['delivery_outcome']))
  expect(update.d).toMatchObject({ content: 'run the tests after this, all of them', delivery: 'queue', delivery_outcome: 'delivered', author: { id: t.config.ownerUserId } })
  expect(frames.findLast((f) => f.t === 'THREAD_QUEUE' && f.d['channel_id'] === thread.id)?.d).toMatchObject({ total: 0, items: [], vouched: true })
  expect(summary(thread.id)).not.toHaveProperty('queued')
  expect(summary(thread.id)).not.toHaveProperty('sleep')
  // An outcome goes only on a message sent with a delivery, in this thread.
  const plain = (await send(thread.id, { content: 'a plain interrupt' }).then((r) => r.json())) as Sent
  expect((await report(thread.id, { seq: 13, items: [], left: [{ id: 'p', messageId: plain.id, outcome: 'removed' }] })).status).toBe(200)
  expect((await message(thread.id, plain.id)).extra).not.toHaveProperty('delivery_outcome')
})

test("a sleep's reason reaches the app whole, while an undelivered note keeps its short cap", async () => {
  const thread = await session('long-sleep-reason')
  await hello()
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  const now = Date.now()
  const reason = `usage limit reached, resets at the hour; ${'r'.repeat(250)}`.slice(0, 250)
  const res = await report(thread.id, { seq: 1, items: [{ id: 'u-1', text: 'waiting', queuedAt: now, undelivered: 'u'.repeat(250) }], sleep: { until: now + 3_600_000, reason } })
  expect(res.status).toBe(200)
  const list = await queue(thread.id)
  expect(list.sleep.reason).toBe(reason)
  expect(summary(thread.id)?.sleep?.reason).toBe(reason)
  expect([...list.items[0].undelivered]).toHaveLength(QUEUE_CAPS.undelivered)
})

const ADDS = ['delivery', 'delivery-add']
async function addingSession(name: string) {
  const thread = await session(name)
  await hello(token, ADDS)
  await waitFor(() => summary(thread.id)?.sendAdd === true)
  return thread
}
const sentAs = async (id: string, json: Record<string, unknown>, device = owner) => {
  const res = await send(id, json, device)
  expect(res.status).toBe(200)
  return (await res.json()) as Sent
}
// As if he had last written there this long ago.
const lastWrote = (channelId: string, ms: number) => t.hub.twin.prisma.message.updateMany({ where: { channelId }, data: { timestamp: new Date(Date.now() - ms) } })

test('a message is added to the run only where the bot can, and stands first in its list until it is read', async () => {
  const thread = await session('adding')
  await hello()
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  expect(summary(thread.id)).not.toHaveProperty('sendAdd')
  expect((await send(thread.id, { content: 'and this', delivery: 'add' })).status).toBe(409)
  expect(await (await hello(token, ADDS)).json()).toEqual({ features: ADDS, limits: { message: null } })
  await waitFor(() => summary(thread.id)?.sendAdd === true)
  expect((await owner.json('/client/state')).features).toContain('delivery-add')
  const sent = await sentAs(thread.id, { content: 'and this', delivery: 'add' })
  expect(sent.delivery).toBe('add')
  expect((await waitFor(() => raws.find((p) => p.d['id'] === sent.id))).d['delivery']).toBe('add')
  const now = Date.now()
  await report(thread.id, { seq: 1, items: [{ id: 'a', messageId: sent.id, queuedAt: now, add: true }, { id: 'q', text: 'later', queuedAt: now, add: 'yes' }] })
  const { items } = await queue(thread.id)
  expect(items[0]).toMatchObject({ id: 'a', messageId: sent.id, add: true, text: 'and this' })
  expect(items[1]).not.toHaveProperty('add')
  await report(thread.id, { seq: 2, items: [], left: [{ id: 'a', outcome: 'delivered' }] })
  expect((await message(thread.id, sent.id)).extra).toMatchObject({ delivery: 'add', delivery_outcome: 'delivered' })
  // Set for later there is no run to add it to.
  expect((await owner.fetch('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: thread.id, content: 'x', at: now + 60_000, delivery: 'add' } })).status).toBe(400)
})

test('a message within 15 seconds of his last one joins it, by the hub\'s clock or by his own presses', async () => {
  const thread = await addingSession('joining')
  const join = async (extra: Record<string, unknown> = {}) => sentAs(thread.id, { content: 'the photo', join: true, ...extra })
  // Nothing of his is there yet: the bot's words are not his.
  expect(await join()).not.toHaveProperty('delivery')
  await lastWrote(thread.id, 14_000)
  const photo = await join()
  expect(photo.delivery).toBe('add')
  expect((await waitFor(() => raws.find((p) => p.d['id'] === photo.id))).d['delivery']).toBe('add')
  await lastWrote(thread.id, 16_000)
  expect(await join()).not.toHaveProperty('delivery')
  // Pressed 3 s after, and 25 s on its way.
  await lastWrote(thread.id, 25_000)
  expect((await join({ join_after: 3_000 })).delivery).toBe('add')
  // Written an hour apart without a connection, and sent in one go.
  expect((await join({ join_after: 3_600_000 })).delivery).toBe('add')
  for (const odd of [-1, 'soon', null, 16_000]) {
    await lastWrote(thread.id, 60_000)
    expect(await join({ join_after: odd })).not.toHaveProperty('delivery')
  }
  // What he picks himself is not touched, and without `join` nothing changes.
  expect((await join({ delivery: 'fork' })).delivery).toBe('fork')
  expect(await sentAs(thread.id, { content: 'plain' })).not.toHaveProperty('delivery')
  expect(await sentAs(thread.id, { content: 'plain again' })).not.toHaveProperty('delivery')
  // Where no agent works there is nothing to join.
  await sentAs(parent.id, { content: 'one' })
  expect(await sentAs(parent.id, { content: 'two', join: true })).not.toHaveProperty('delivery')
})

test('a message joins his last one where that went: behind a queued one, never into a fork, never after one he took back', async () => {
  const thread = await addingSession('joining-ways')
  const join = async () => (await sentAs(thread.id, { content: 'more', join: true })).delivery
  const left = (seq: number, id: string, outcome: string) => report(thread.id, { seq, items: [], left: [{ id: `m${id}`, messageId: id, outcome }] })
  await sentAs(thread.id, { content: 'after this', delivery: 'queue' })
  expect(await join()).toBe('queue')
  const second = await sentAs(thread.id, { content: 'after this too', delivery: 'queue' })
  await left(1, second.id, 'delivered')
  expect(await join()).toBe('add')
  const gone = await sentAs(thread.id, { content: 'no, not this', delivery: 'queue' })
  await left(2, gone.id, 'removed')
  expect(await join()).toBeUndefined()
  await sentAs(thread.id, { content: 'aside', delivery: 'fork' })
  expect(await join()).toBeUndefined()
  // A bot that cannot add: a joined message goes as it did before, and is never refused.
  await hello()
  await waitFor(() => summary(thread.id)?.sendAdd === undefined)
  expect(await join()).toBeUndefined()
  await sentAs(thread.id, { content: 'after this', delivery: 'queue' })
  expect(await join()).toBe('queue')
})

test('a message written to an open question answers it: it does not join, so nothing keeps it waiting', async () => {
  const thread = await addingSession('joining-question')
  await sentAs(thread.id, { content: 'put it live' })
  await (await bot!.channels.fetch(thread.id) as TextChannel).send({ content: '**Permission Required**\nMay I run the deploy?', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Accept', custom_id: 'permission:1:once' }] }] as never })
  await waitFor(() => summary(thread.id)?.state === 'waiting')
  expect(await sentAs(thread.id, { content: 'no, tomorrow', join: true })).not.toHaveProperty('delivery')
})

test('a joined send that comes again is the same message, and goes the way it went', async () => {
  const thread = await addingSession('joining-once')
  await sentAs(thread.id, { content: 'look at this' })
  const body = { content: 'the photo', join: true, join_after: 2_000, nonce: 'photo-1', enforce_nonce: true }
  const first = await sentAs(thread.id, body)
  expect(first.delivery).toBe('add')
  await sentAs(thread.id, { content: 'aside', delivery: 'fork' })
  await hello()
  await waitFor(() => summary(thread.id)?.sendAdd === undefined)
  const again = await sentAs(thread.id, body)
  expect([again.id, again.delivery]).toEqual([first.id, 'add'])
  expect(await t.hub.twin.prisma.message.count({ where: { channelId: thread.id, content: 'the photo' } })).toBe(1)
})

test('a fork records its thread once the bot reports it, only a thread of the same server', async () => {
  const thread = await session('fork-send')
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  const sent = (await send(thread.id, { content: 'look into the flaky test on the side', delivery: 'fork' }).then((r) => r.json())) as Sent
  expect(sent.delivery).toBe('fork')
  const side = await ((await bot!.channels.fetch(parent.id)) as TextChannel).threads.create({ name: 'side-thread' })
  expect((await report(thread.id, { seq: 1, items: [], left: [{ id: 'f', messageId: sent.id, outcome: 'delivered', thread: parent.id }] })).status).toBe(200)
  expect((await message(thread.id, sent.id)).extra).not.toHaveProperty('fork_thread')
  expect((await report(thread.id, { seq: 2, items: [], left: [{ id: 'f', messageId: sent.id, outcome: 'delivered', thread: side.id }] })).status).toBe(200)
  expect((await message(thread.id, sent.id)).extra).toMatchObject({ delivery: 'fork', delivery_outcome: 'delivered', fork_thread: side.id })
})

test('a merge: the parts leave as merged, the merged item carries them in order, read from their messages', async () => {
  const thread = await session('merge-parts')
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  const a = (await send(thread.id, { content: 'first part', delivery: 'queue' }).then((r) => r.json())) as Sent
  const form = new FormData()
  form.append('file', new Blob(['original report bytes']), 'report.txt')
  const file = await (await owner.fetch('/client/uploads', { method: 'POST', body: form })).json() as { id: string }
  const intent = { content: 'second part', delivery: 'queue', nonce: '100213', enforce_nonce: true, message_reference: { message_id: a.id }, allowed_mentions: { replied_user: false }, attachmentIds: [file.id], descriptions: { [file.id]: 'original description' } }
  const b = await (await send(thread.id, intent)).json() as Sent
  expect((await send(thread.id, intent).then(r => r.json()) as Sent).id).toBe(b.id)
  expect((await owner.fetch(`/client/channels/${thread.id}/messages/${b.id}`, { method: 'PATCH', json: { content: 'edited part' } })).status).toBe(200)
  const now = Date.now()
  expect((await report(thread.id, { seq: 1, items: [{ id: 'p1', messageId: a.id, queuedAt: now }, { id: 'p2', messageId: b.id, queuedAt: now }] })).status).toBe(200)
  // mergedInto only goes with delivered.
  expect((await report(thread.id, { seq: 2, items: [], left: [{ id: 'p1', outcome: 'removed', mergedInto: 'm' }] })).status).toBe(400)
  const merged = { id: 'msg_merged_1', from: { kind: 'person', name: 'someone' }, text: 'Merged 2 queued messages', queuedAt: now, parts: [{ id: 'p1', messageId: a.id, queuedAt: now }, { id: 'p2', messageId: b.id, text: 'ignored: the message speaks', queuedAt: now }] }
  expect((await report(thread.id, { seq: 3, items: [merged], left: [{ id: 'p1', outcome: 'delivered', mergedInto: 'msg_merged_1' }, { id: 'p2', outcome: 'delivered', mergedInto: 'msg_merged_1' }] })).status).toBe(200)
  for (const m of [a, b]) expect((await message(thread.id, m.id)).extra).toMatchObject({ delivery_outcome: 'delivered', delivery_merged: true })
  const parts = ((await queue(thread.id)) as { items: Array<{ parts: Array<{ messageId?: string; text?: string }> }> }).items[0]!.parts
  expect(parts.map((p) => [p.messageId, p.text])).toEqual([[a.id, 'first part'], [b.id, 'edited part']])
  const history = await owner.json(`/client/channels/${thread.id}/messages?limit=50`) as { messages: Sent[] }
  expect(history.messages.filter(m => m.id === b.id)).toMatchObject([{ content: 'edited part', message_reference: { message_id: a.id }, attachments: [{ id: file.id, description: 'original description' }] }])
})

test('a merged item\'s part ids must differ within it; the same id may be a part of two items', async () => {
  const thread = await session('merge-part-ids')
  const now = Date.now()
  const item = (id: string, parts: string[]) => ({ id, text: 'merged', queuedAt: now, parts: parts.map((p) => ({ id: p, text: p, queuedAt: now })) })
  const twice = await report(thread.id, { seq: 1, items: [item('m1', ['a', 'b', 'a'])] })
  expect(twice.status).toBe(400)
  expect(JSON.stringify(await twice.json())).toContain('part ids must differ')
  expect((await report(thread.id, { seq: 1, items: [item('m1', ['a', 'b']), item('m2', ['a', 'b'])] })).status).toBe(200)
  const kept = ((await queue(thread.id)) as { items: Array<{ parts: Array<{ id: string }> }> }).items
  expect(kept.map((i) => i.parts.map((p) => p.id))).toEqual([['a', 'b'], ['a', 'b']])
})

test('a runaway report: at most 50 parts of an item and 200 in the whole list are kept, in order', async () => {
  const thread = await session('merge-runaway')
  const now = Date.now()
  const item = (n: number, parts: number) => ({ id: `m${n}`, text: 'merged', queuedAt: now, parts: Array.from({ length: parts }, (_, k) => ({ id: `m${n}-p${k}`, text: `part ${k}`, queuedAt: now })) })
  // Six items of 60 parts: 50 of each are kept until 200 are, then none.
  expect((await report(thread.id, { seq: 1, items: Array.from({ length: 6 }, (_, n) => item(n, 60)) })).status).toBe(200)
  const kept = ((await queue(thread.id)) as { items: Array<{ id: string; parts: Array<{ id: string }> }> }).items
  expect(kept.map((i) => i.parts.length)).toEqual([50, 50, 50, 50, 0, 0])
  expect(kept.reduce((sum, i) => sum + i.parts.length, 0)).toBe(QUEUE_CAPS.parts)
  expect(kept[3]!.parts.at(-1)!.id).toBe('m3-p49')
})

test('competing queue mutations cannot pass a pending lookup or follow a cleared list', async () => {
  const thread = await session('overlapping queue actions')
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  const items = ['a', 'b'].map(id => ({ id, text: id, queuedAt: Date.now() }))
  expect((await report(thread.id, { seq: 1, items })).status).toBe(200)
  const clicks: string[] = []
  const onClick = (i: Interaction) => {
    if (!i.isButton() || i.channelId !== thread.id) return
    clicks.push(i.customId)
    void i.deferUpdate()
  }
  bot!.on('interactionCreate', onClick)
  const original = t.hub.boards.carriers.bind(t.hub.boards)
  const lookup = vi.spyOn(t.hub.boards, 'carriers')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  try {
    lookup.mockImplementationOnce(async ids => { await gate; return original(ids) })
    const merge = act(thread.id, { action: 'merge', item: 'all' })
    await waitFor(() => lookup.mock.calls.length > 0)
    const other = await pairedDevice(t.hub, 'queue-peer')
    const competitors = await Promise.all([{ action: 'merge', item: 'all' }, { action: 'first', item: 'b' }, { action: 'remove', item: 'a' }].map(body => act(thread.id, body, other)))
    expect.soft(competitors.map(r => r.status)).toEqual([409,409,409])
    expect((await report(thread.id, { seq: 2, items: [] })).status).toBe(200)
    release()
    expect.soft((await merge).status).toBe(409)
    expect.soft(clicks).toEqual([])
    expect((await report(thread.id, { seq: 3, items: [...items].reverse() })).status).toBe(200)
    expect((await act(thread.id, { action: 'first', item: 'a' })).status).toBe(200)
    expect(clicks).toEqual(['queue:first:a'])
  } finally {
    release()
    lookup.mockRestore()
    bot!.off('interactionCreate', onClick)
  }
})

test('an action is a click to the bot of that machine alone, and the app gets what it answered', async () => {
  const thread = await session('actions')
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  const now = Date.now()
  expect((await report(thread.id, { seq: 1, items: [{ id: 'a-1', text: 'first', queuedAt: now }, { id: 'a-2', text: 'second', queuedAt: now }] })).status).toBe(200)
  const peerBot = await connect(peer)
  const peerGot: string[] = [], got: string[] = []
  let answer: 'done' | 'started' | 'silent' = 'done'
  const onPeer = (i: Interaction) => void (i.isButton() && i.channelId === thread.id && peerGot.push(i.customId))
  const onBot = (i: Interaction) => {
    if (!i.isButton() || i.channelId !== thread.id) return
    got.push(i.customId)
    if (answer === 'silent') return
    const body = answer === 'started' ? { type: 6, data: { outcome: 'started' } } : { type: 6 }
    void fetch(`${t.hub.localUrl}/api/v10/interactions/${i.id}/${(i as ButtonInteraction).token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  }
  peerBot.on('interactionCreate', onPeer)
  bot!.on('interactionCreate', onBot)
  try {
    const first = await act(thread.id, { item: 'a-2', action: 'first' })
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ custom_id: 'queue:first:a-2', result: 'done' })
    answer = 'started'
    expect(await (await act(thread.id, { item: 'a-1', action: 'remove' })).json()).toEqual({ custom_id: 'queue:remove:a-1', result: 'started' })
    answer = 'silent'
    const silent = act(thread.id, { item: 'a-1', action: 'retry' })
    await waitFor(() => got.length === 3)
    // The same action again while the first waits for its answer: not sent twice.
    const twice = await act(thread.id, { item: 'a-1', action: 'retry' })
    expect([twice.status, ((await twice.json()) as { reason: string }).reason]).toEqual([409, 'waiting'])
    expect(await (await silent).json()).toEqual({ custom_id: 'queue:retry:a-1', result: 'unanswered' })
    expect(got).toEqual(['queue:first:a-2', 'queue:remove:a-1', 'queue:retry:a-1'])
    expect(peerGot).toEqual([])
    // Not in the list, or an unknown action: refused before any click.
    const gone = await act(thread.id, { item: 'nope', action: 'remove' })
    expect([gone.status, ((await gone.json()) as { reason: string }).reason]).toEqual([404, 'gone'])
    expect((await act(thread.id, { item: 'a-1', action: 'shuffle' })).status).toBe(400)
    expect(got).toHaveLength(3)
    // Merge is for the whole list or the thread's setting, not an item.
    answer = 'done'
    expect(await (await act(thread.id, { item: 'all', action: 'merge' })).json()).toEqual({ custom_id: 'queue:merge:all', result: 'done' })
    expect(await (await act(thread.id, { item: 'auto-on', action: 'merge' })).json()).toEqual({ custom_id: 'queue:merge:auto-on', result: 'done' })
    expect((await act(thread.id, { item: 'a-1', action: 'merge' })).status).toBe(400)
    expect(got.slice(3)).toEqual(['queue:merge:all', 'queue:merge:auto-on'])
  } finally {
    peerBot.off('interactionCreate', onPeer)
    bot!.off('interactionCreate', onBot)
    await peerBot.destroy()
  }
})

test('when the bot disconnects its lists are only as of a time, nothing is offered or clickable, and at the next connect its sweep is the truth', async () => {
  const thread = await session('reconnect')
  const kept = await session('reconnect-kept')
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  const now = Date.now()
  expect((await report(thread.id, { seq: 5, items: [{ id: 'r-1', text: 'waiting', queuedAt: now }] })).status).toBe(200)
  expect((await report(kept.id, { seq: 5, items: [{ id: 'k-1', text: 'still waiting', queuedAt: now }] })).status).toBe(200)
  await waitFor(() => summary(thread.id)?.queued === 1)
  await bot!.destroy()
  bot = null
  await waitFor(() => summary(thread.id)?.sendChoice === undefined)
  expect(summary(thread.id)).not.toHaveProperty('queued')
  expect(await queue(thread.id)).toMatchObject({ vouched: false, why: 'offline', total: 1, items: [{ id: 'r-1' }] })
  expect((await send(thread.id, { content: 'queue me', delivery: 'queue' })).status).toBe(409)
  const refused = await act(thread.id, { item: 'r-1', action: 'remove' })
  expect([refused.status, ((await refused.json()) as { reason: string }).reason]).toEqual([409, 'not-current'])

  bot = await connect(token)
  bot.on('raw', (p: { t: string; d: Record<string, unknown> }) => p.t === 'MESSAGE_CREATE' && raws.push(p))
  expect((await hello()).status).toBe(200)
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  // Said before this connection: not vouched for until reported again.
  expect(await queue(thread.id)).toMatchObject({ vouched: false, why: 'restarted' })
  const sweep = await hub('/hub/queues', 'PUT', { threads: [{ thread: kept.id, seq: 6, items: [{ id: 'k-1', text: 'still waiting', queuedAt: now }] }, { thread: '1', seq: 1, items: [] }] })
  expect(await sweep.json()).toEqual({ threads: 1, emptied: expect.any(Number), refused: [{ thread: '1', status: 404, message: 'Unknown thread' }] })
  expect(await queue(kept.id)).toMatchObject({ vouched: true, total: 1 })
  // Not in the sweep: it has nothing waiting now.
  expect(await queue(thread.id)).toMatchObject({ vouched: true, total: 0, items: [] })
  expect(await queue(thread.id)).not.toHaveProperty('why')
  await waitFor(() => summary(kept.id)?.queued === 1)
  expect(summary(thread.id)).not.toHaveProperty('queued')
  // The number still only grows.
  expect((await report(thread.id, { seq: 5, items: [] })).status).toBe(409)
})

test('a sweep does not empty a thread that reported while the sweep was being taken', async () => {
  const listed = await session('sweep-listed')
  const late = await session('sweep-late')
  const now = Date.now()
  // The sweep is held at its first thread; the other thread's own report arrives meanwhile.
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const queues = t.hub.queues as unknown as { thread: (machine: string, id: string) => Promise<string> }
  const thread = queues.thread.bind(queues)
  const spy = vi.spyOn(queues, 'thread').mockImplementationOnce(async (machine, id) => {
    await held
    return thread(machine, id)
  })
  const sweep = hub('/hub/queues', 'PUT', { threads: [{ thread: listed.id, seq: 1, items: [{ id: 's-1', text: 'listed', queuedAt: now }] }] })
  await waitFor(() => spy.mock.calls.length >= 1)
  expect((await report(late.id, { seq: 1, items: [{ id: 'l-1', text: 'said after the sweep left', queuedAt: now }] })).status).toBe(200)
  release()
  expect((await sweep).status).toBe(200)
  spy.mockRestore()
  expect(await queue(listed.id)).toMatchObject({ vouched: true, total: 1, items: [{ id: 's-1' }] })
  // Newer than the sweep: it stands. A thread the sweep left out and that said nothing since is emptied, as before.
  expect(await queue(late.id)).toMatchObject({ vouched: true, total: 1, items: [{ id: 'l-1' }] })
  const next = await hub('/hub/queues', 'PUT', { threads: [{ thread: listed.id, seq: 2, items: [] }] })
  expect(next.status).toBe(200)
  expect(await queue(late.id)).toMatchObject({ vouched: true, total: 0, items: [] })
})

test('a scheduled message keeps its delivery, and is refused when it comes due where it cannot be honoured', async () => {
  const thread = await session('scheduled')
  await waitFor(() => summary(thread.id)?.sendChoice === true)
  const at = Date.now() + 60_000
  expect((await owner.fetch('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: parent.id, content: 'x', at, delivery: 'queue' } })).status).toBe(409)
  expect((await owner.fetch('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: thread.id, content: 'x', at, delivery: 'queue' } })).status).toBe(400)
  const made = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: thread.id, content: 'scheduled for the queue', at, delivery: 'queue' } })
  expect(made.delivery).toBe('queue')
  await t.hub.schedules.runDue(at + 1)
  const posted = await t.hub.twin.prisma.message.findFirstOrThrow({ where: { channelId: thread.id, content: 'scheduled for the queue' } })
  expect(JSON.parse(posted.extra ?? '{}')).toEqual({ delivery: 'queue' })
  // Its bot gone, the next one fails and posts nothing.
  const later = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: thread.id, content: 'not as an interrupt', at, delivery: 'fork' } })
  await bot!.destroy()
  bot = null
  await waitFor(() => summary(thread.id)?.sendChoice === undefined)
  await t.hub.schedules.runDue(at + 2)
  const row = (await t.hub.store.db.execute({ sql: 'SELECT status, last_result FROM schedules WHERE id = ?', args: [later.id] })).rows[0]!
  expect(row['status']).toBe('failed')
  expect(String(row['last_result'])).toMatch(/does not take/)
  expect(await t.hub.twin.prisma.message.count({ where: { channelId: thread.id, content: 'not as an interrupt' } })).toBe(0)
  bot = await connect(token)
  expect((await hello()).status).toBe(200)
})

test("a requests block links only messages of its own thread", async () => {
  const thread = await session('requests')
  const asked = (await send(thread.id, { content: 'please fix the footer' }).then((r) => r.json())) as Sent
  const elsewhere = await ((await bot!.channels.fetch(parent.id)) as TextChannel).send('a message in the project channel')
  const block = { id: 'req', items: [
    { id: 'i1', at: new Date().toISOString(), words: 'please fix the footer', message: asked.id, asks: [{ id: 'a1', text: 'Fix the footer', state: 'doing' }] },
    { id: 'i2', at: new Date().toISOString(), words: 'elsewhere', message: elsewhere.id, asks: [{ id: 'a2', text: 'Something', state: 'waiting-you', note: 'Which page?' }] },
  ] }
  const text = `---\npanel: board\ntitle: Requests\nv: 1\n---\n\`\`\`board:requests\n${JSON.stringify(block)}\n\`\`\`\n`
  await thread.send({ content: 'Board updated', files: [{ name: BOARD_FILE, attachment: Buffer.from(text) }] })
  const view = await waitFor(async () => (await owner.json(`/client/threads/${thread.id}/panels`)).board)
  expect(view.messages).toEqual([asked.id])
})

test('in a server where several machines post through the hub, a thread is the machine that posted in it', async () => {
  const guild = bot!.guilds.cache.get(t.config.guildId)!
  const plain = (await guild.channels.create({ name: 'Text Channels', type: ChannelType.GuildCategory })) as CategoryChannel
  const general = (await guild.channels.create({ name: 'general', type: ChannelType.GuildText, parent: plain.id })) as TextChannel
  const peerBot = await connect(peer)
  try {
    const mine = (await general.threads.create({ name: 'runner question' })) as ThreadChannel
    await mine.send('Looking into it')
    const theirs = (await ((await peerBot.channels.fetch(general.id)) as TextChannel).threads.create({ name: 'peer question' })) as ThreadChannel
    await theirs.send('On it')
    await waitFor(() => summary(mine.id)?.machine === machine)
    await waitFor(() => summary(theirs.id)?.machine === 'fixture-peer')
    // The runner said hello earlier on this connection: the choice is offered in its thread only.
    expect((await hello()).status).toBe(200)
    await waitFor(() => summary(mine.id)?.sendChoice === true)
    expect(summary(theirs.id)).not.toHaveProperty('sendChoice')
    // Kept across a restart of the hub's state.
    expect((await t.hub.store.db.execute({ sql: 'SELECT machine FROM thread_machines WHERE thread = ?', args: [theirs.id] })).rows[0]?.['machine']).toBe('fixture-peer')
  } finally {
    await peerBot.destroy()
  }
})

test("a press on a failed run's Resume goes to the bot of that thread's machine alone", async () => {
  const thread = await session('resume-press')
  const peerBot = await connect(peer)
  const got: string[] = [], peerGot: string[] = []
  const onBot = (i: Interaction) => {
    if (!i.isButton() || i.channelId !== thread.id) return
    got.push(i.customId)
    void fetch(`${t.hub.localUrl}/api/v10/interactions/${i.id}/${(i as ButtonInteraction).token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 6 }) })
  }
  const onPeer = (i: Interaction) => void (i.isButton() && i.channelId === thread.id && peerGot.push(i.customId))
  bot!.on('interactionCreate', onBot)
  peerBot.on('interactionCreate', onPeer)
  try {
    const failure = await thread.send({ content: '✗ ECONNREFUSED', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Resume', custom_id: 'run-resume:1:network' }] }] as never })
    await waitFor(() => summary(thread.id)?.state === 'failed')
    const press = await owner.fetch('/client/interactions', { method: 'POST', json: { type: 'button', channelId: thread.id, messageId: failure.id, customId: 'run-resume:1:network' } })
    expect(press.status).toBe(200)
    expect(((await press.json()) as { acknowledged: boolean }).acknowledged).toBe(true)
    expect(got).toEqual(['run-resume:1:network'])
    expect(peerGot).toEqual([])
  } finally {
    bot!.off('interactionCreate', onBot)
    peerBot.off('interactionCreate', onPeer)
    await peerBot.destroy()
  }
})
