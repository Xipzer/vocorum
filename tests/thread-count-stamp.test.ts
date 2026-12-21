// Every thread count the Hub hands out carries its order: count_epoch (new at each Hub start) and
// count_revision (raised after each committed change to the thread's messages, then the count is
// read). A reader takes the revision before it reads the count, so no revision is ever paired with
// a count older than its own change. A THREAD_COUNT frame follows each change, quiet imports too;
// it holds no words or authors and reaches only those who may see the thread.

import { once } from 'node:events'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import path from 'node:path'
import { Hub } from '../src/hub.ts'
import { BOARD_FILE } from '../src/workspace-board.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let parent: TextChannel
let owner: TestDevice
let member: TestDevice
const mine: Array<{ t: string; d: any }> = []
const theirs: Array<{ t: string; d: any }> = []
const sockets: WebSocket[] = []
let barrier = 0

function incoming(channel_id: string, n: number) {
  const ms = Date.UTC(2026, 10, 2, 11, 0, n)
  return { channel_id, id: String((BigInt(ms) - 1420070400000n) << 22n), timestamp: new Date(ms).toISOString(),
    author: { id: '910000000000000009', username: 'fixture-writer' }, content: `Import ${n}` }
}

async function listen(who: TestDevice, frames: Array<{ t: string; d: any }>) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: who.origin, cookie: who.cookie!, 'tailscale-user-login': who.tailscaleLogin } })
  sockets.push(ws)
  ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot('thread-count')
  await t.hub.reload()
  owner = await pairedDevice(t.hub)
  member = (await memberDevice(t.hub, 'observer')).device
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
  const ready = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  parent = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'thread-count', type: ChannelType.GuildText })
  await listen(owner, mine)
  await listen(member, theirs)
}, 55000)

afterAll(async () => {
  for (const ws of sockets) ws.terminate()
  await bot?.destroy()
  await t?.cleanup()
})

// Every frame raised before this point has reached both sockets.
async function flush() {
  await t.hub.events.flush()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const n = ++barrier
  t.hub.events.send('SYNTHETIC_BARRIER', { n })
  await waitFor(() => [mine, theirs].every((frames) => frames.some((f) => f.t === 'SYNTHETIC_BARRIER' && f.d.n === n)))
}

async function stateRow(id: string, who = owner) {
  const state = await who.json('/client/state')
  return (state.threads as any[]).find((c) => c.id === id)
}
const counts = (frames: Array<{ t: string; d: any }>, id: string, from = 0) => frames.slice(from).filter((f) => f.t === 'THREAD_COUNT' && f.d.id === id).map((f) => f.d)

test('state stamps each thread, and a reply is followed by a higher stamped count', async () => {
  const th = await parent.threads.create({ name: 'Replies' })
  await th.send('First')
  await flush()
  const before = await stateRow(th.id)
  expect(before).toMatchObject({ message_count: 1, count_epoch: expect.any(String), count_revision: expect.any(Number) })
  const mark = mine.length
  await th.send('Second')
  await flush()
  const frames = mine.slice(mark).filter((f) => f.d?.id === th.id || f.d?.channel_id === th.id).map((f) => f.t)
  expect(frames.indexOf('MESSAGE_CREATE')).toBeLessThan(frames.indexOf('THREAD_COUNT'))
  const [count] = counts(mine, th.id, mark)
  expect(count).toEqual({ id: th.id, guild_id: t.config.guildId, parent_id: parent.id, message_count: 2, count_epoch: before.count_epoch, count_revision: expect.any(Number) })
  expect(count.count_revision).toBeGreaterThan(before.count_revision)
  expect(await stateRow(th.id)).toMatchObject({ message_count: 2, count_epoch: before.count_epoch, count_revision: count.count_revision })
})

test('the history card carries the same stamp as state', async () => {
  const th = await parent.threads.create({ name: 'Card' })
  await th.send('One')
  await flush()
  const row = await stateRow(th.id)
  const page = await owner.json(`/client/channels/${th.id}/messages?thread_card=1`)
  expect(page.thread_card).toMatchObject({ id: th.id, message_count: 1, count_epoch: row.count_epoch, count_revision: row.count_revision })
})

test('a quiet import raises one count frame, and no message frame', async () => {
  const th = await parent.threads.create({ name: 'Import' })
  await flush()
  const before = await stateRow(th.id)
  const mark = mine.length
  await t.hub.mirror.bulk([incoming(th.id, 7), incoming(th.id, 8), incoming(th.id, 9)])
  await flush()
  const frames = counts(mine, th.id, mark)
  expect(frames).toHaveLength(1)
  expect(frames[0]).toMatchObject({ message_count: 3, count_epoch: before.count_epoch })
  expect(frames[0].count_revision).toBeGreaterThan(before.count_revision)
  expect(mine.slice(mark).filter((f) => f.t === 'MESSAGE_CREATE' && f.d.channel_id === th.id)).toEqual([])
})

test('a count frame names no message, words or writer, and reaches only those who see the thread', async () => {
  const open = await parent.threads.create({ name: 'Open' })
  const closed = await parent.threads.create({ name: 'Private', type: ChannelType.PrivateThread })
  await flush()
  const mark = mine.length, seen = theirs.length
  await open.send('Visible to both')
  await closed.send('Only the owner')
  await flush()
  expect(Object.keys(counts(mine, open.id, mark)[0]).sort()).toEqual(['count_epoch', 'count_revision', 'guild_id', 'id', 'message_count', 'parent_id'])
  expect(counts(theirs, open.id, seen)).toHaveLength(1)
  expect(counts(mine, closed.id, mark)).toHaveLength(1)
  expect(counts(theirs, closed.id, seen)).toEqual([])
})

test('a revision is never paired with a count older than its own change', async () => {
  const th = await parent.threads.create({ name: 'Between' })
  await th.send('One')
  await flush()
  const prisma = t.hub.twin.prisma
  // A state read that reads the counts while a second reply commits, before its revision is raised.
  const read = prisma.channel.findMany.bind(prisma.channel)
  let during: any
  const spy = vi.spyOn(prisma.channel, 'findMany').mockImplementationOnce((async (args: any) => {
    await th.send('Two')
    return read(args)
  }) as any)
  try { during = await stateRow(th.id) } finally { spy.mockRestore() }
  await flush()
  const after = await stateRow(th.id)
  expect(during.message_count).toBe(2)
  expect(after).toMatchObject({ message_count: 2 })
  expect(after.count_revision).toBeGreaterThan(during.count_revision)
})

test('removing several messages at once raises one lower count, after their delete frames', async () => {
  const th = await parent.threads.create({ name: 'Removals' })
  const sent = [await th.send('One'), await th.send('Two'), await th.send('Three')]
  await flush()
  const before = await stateRow(th.id)
  const mark = mine.length
  const removed = await owner.fetch(`/client/channels/${th.id}/messages/bulk-delete`, { method: 'POST', json: { message_ids: [sent[0]!.id, sent[1]!.id] } })
  expect(removed.status).toBe(200)
  await flush()
  const frames = mine.slice(mark).filter((f) => f.d?.id === th.id || f.d?.channel_id === th.id).map((f) => f.t)
  expect(frames).toEqual(['MESSAGE_DELETE', 'MESSAGE_DELETE', 'THREAD_COUNT'])
  const [count] = counts(mine, th.id, mark)
  expect(count).toMatchObject({ message_count: 1, count_epoch: before.count_epoch })
  expect(count.count_revision).toBeGreaterThan(before.count_revision)
})

test('a removed thread forgets its revision, and stamps start again from 0', async () => {
  const th = await parent.threads.create({ name: 'Removed' })
  await th.send('One')
  await flush()
  expect((await stateRow(th.id)).count_revision).toBeGreaterThan(0)
  await th.delete()
  await flush()
  expect(t.hub.counts.stamps()(th.id).count_revision).toBe(0)
})

test('a board carrier raises a count without itself, sent or edited into one', async () => {
  const board = (v: number) => ({ name: BOARD_FILE, attachment: Buffer.from(`---\npanel: board\ntitle: Status\nv: ${v}\n---\nLocal evidence ${v}`) })
  for (const edited of [false, true]) {
    const th = await parent.threads.create({ name: edited ? 'Edited board' : 'Sent board' })
    await th.send('Visible')
    const second = edited ? await th.send('Second') : undefined
    await flush()
    const mark = mine.length
    if (second) await second.edit({ content: 'Board', attachments: [], files: [board(1)] })
    else await th.send({ content: 'Board', files: [board(1)] })
    await t.hub.boards.settled(th.id)
    await flush()
    const frames = counts(mine, th.id, mark)
    const last = frames.reduce((a, b) => (b.count_revision > a.count_revision ? b : a))
    expect(last.message_count).toBe(1)
    expect(await stateRow(th.id)).toMatchObject({ message_count: 1, count_revision: last.count_revision })
  }
})

// Second Reviewer: a carrier edited to drop its board stays a row, so the count goes back up with a new revision.
test('a carrier edited out of its board raises the count with itself', async () => {
  const board = (v: number) => ({ name: BOARD_FILE, attachment: Buffer.from(`---\npanel: board\ntitle: Status\nv: ${v}\n---\nLocal evidence ${v}`) })
  const th = await parent.threads.create({ name: 'Board dropped' })
  await th.send('Visible')
  const carrier = await th.send({ content: 'Board', files: [board(1)] })
  await t.hub.boards.settled(th.id)
  await flush()
  const before = await stateRow(th.id)
  expect(before.message_count).toBe(1)
  const mark = mine.length
  await carrier.edit({ content: 'No board now', attachments: [] })
  await t.hub.boards.settled(th.id)
  await flush()
  const frames = counts(mine, th.id, mark)
  expect(frames.length).toBeGreaterThan(0)
  const last = frames.reduce((a, b) => (b.count_revision > a.count_revision ? b : a))
  expect(last.count_revision).toBeGreaterThan(before.count_revision)
  expect(last.message_count).toBe(2)
  expect(await stateRow(th.id)).toMatchObject({ message_count: 2, count_revision: last.count_revision })
})

// Hub review: the frame must not depend on the count change being the last thing queued.
test('a count frame still follows when another event is queued behind it', async () => {
  const th = await parent.threads.create({ name: 'Busy queue' })
  const first = await th.send('First')
  await flush()
  const mark = mine.length
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const events = t.hub.events as unknown as { queue: Promise<void> }
  events.queue = events.queue.then(() => gate)
  await th.send('Second')
  await first.edit('First, edited')
  release()
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 200))
  await flush()
  expect(counts(mine, th.id, mark).at(-1)).toMatchObject({ message_count: 2 })
})

// A count stored before every write and removal kept it with its row is set from rows, once.
test('a recount sets each drifted count from its rows, raising and sending only where it changed', async () => {
  const drifted = await parent.threads.create({ name: 'Drifted' })
  await drifted.send('One')
  await drifted.send('Two')
  const exact = await parent.threads.create({ name: 'Exact' })
  await exact.send('One')
  await flush()
  await t.hub.twin.prisma.channel.update({ where: { id: drifted.id }, data: { messageCount: 5 } })
  const before = await stateRow(drifted.id), exactBefore = await stateRow(exact.id)
  expect(before.message_count).toBe(5)
  const mark = mine.length
  const fixed = await t.hub.counts.recount()
  expect(fixed).toContain(drifted.id)
  expect(fixed).not.toContain(exact.id)
  await flush()
  const sent = counts(mine, drifted.id, mark)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ message_count: 2, count_epoch: before.count_epoch })
  expect(sent[0].count_revision).toBeGreaterThan(before.count_revision)
  expect(await stateRow(drifted.id)).toMatchObject({ message_count: 2, count_revision: sent[0].count_revision })
  expect(counts(mine, exact.id, mark)).toEqual([])
  expect(await stateRow(exact.id)).toMatchObject({ message_count: 1, count_revision: exactBefore.count_revision })
  // Again: nothing is wrong, so nothing is raised or sent.
  const again = mine.length
  expect(await t.hub.counts.recount()).toEqual([])
  await flush()
  expect(mine.slice(again).filter((f) => f.t === 'THREAD_COUNT')).toEqual([])
})

test('a recount on a live hub keeps the messages sent while it runs', async () => {
  const th = await parent.threads.create({ name: 'Live recount' })
  await th.send('First')
  await t.hub.twin.prisma.channel.update({ where: { id: th.id }, data: { messageCount: 9 } })
  await Promise.all([t.hub.counts.recount(), ...[1, 2, 3, 4, 5].map((n) => th.send(`Live ${n}`))])
  const rows = await t.hub.twin.prisma.message.count({ where: { channelId: th.id } })
  expect(rows).toBe(6)
  expect((await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: th.id } })).messageCount).toBe(rows)
})

test('a recount of many threads commits in batches and lets other work run between them', async () => {
  const prisma = t.hub.twin.prisma
  const ids = Array.from({ length: 250 }, (_, i) => String(7000000 + i))
  await prisma.channel.createMany({ data: ids.map((id) => ({ id, guildId: t.config.guildId, parentId: parent.id, type: ChannelType.PublicThread, name: `Many ${id}`, messageCount: 3 })) })
  let turns = 0, writes = 0, running = true
  const turn = () => { if (running) { turns++; setImmediate(turn) } }
  const query = vi.spyOn(prisma, '$queryRawUnsafe'), execute = vi.spyOn(prisma, '$executeRawUnsafe')
  setImmediate(turn)
  try {
    expect((await t.hub.counts.recount()).filter((id) => ids.includes(id))).toHaveLength(ids.length)
    writes = [...query.mock.calls, ...execute.mock.calls].filter(([sql]) => String(sql).startsWith('UPDATE "Channel"')).length
  } finally { running = false; query.mockRestore(); execute.mockRestore() }
  expect(writes).toBe(3)
  expect(turns).toBeGreaterThanOrEqual(2)
  expect(await prisma.channel.count({ where: { id: { in: ids }, messageCount: { not: 0 } } })).toBe(0)
  await prisma.channel.deleteMany({ where: { id: { in: ids } } })
})

// Last: it replaces the hub the tests above listen to.
test('a hub start recounts by itself', async () => {
  const th = await parent.threads.create({ name: 'Drifted before a start' })
  await th.send('One')
  await th.send('Two')
  await t.hub.twin.prisma.channel.update({ where: { id: th.id }, data: { messageCount: 11 } })
  await bot.destroy()
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web'), extensions: [] })
  await t.hub.start()
  const stored = async () => (await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: th.id } })).messageCount
  await waitFor(async () => (await stored()) !== 11)
  expect(await stored()).toBe(2)
})
