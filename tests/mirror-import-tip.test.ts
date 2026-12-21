// A bulk import of Discord history commits its fresh rows, the chat's counters and
// its last message together, and moves the last message only to a later id. A bot
// reply written before, during or after the import keeps the chat preview, and a
// failure before commit leaves nothing behind for a replay to trip over.

import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { BOARD_FILE } from '../src/workspace-board.ts'
import { pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let parent: TextChannel
let reader: DatabaseSync
const frames: Array<{ t: string; d: any }> = []
let socket: WebSocket
let barrier = 0

const board = (v: number) => ({ name: BOARD_FILE, attachment: Buffer.from(`---\npanel: board\ntitle: Status\nv: ${v}\n---\nLocal evidence ${v}`) })
function incoming(channel_id: string, n: number) {
  const ms = Date.UTC(2026, 10, 2, 11, 0, n)
  return { channel_id, id: String((BigInt(ms) - 1420070400000n) << 22n), timestamp: new Date(ms).toISOString(),
    author: { id: '910000000000000009', username: 'fixture-writer' }, content: `Import ${n}` }
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot('import-tip')
  await t.hub.reload()
  const owner = await pairedDevice(t.hub)
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
  const ready = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  parent = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'import-tip', type: ChannelType.GuildText })
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': owner.tailscaleLogin } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  reader = new DatabaseSync(t.paths.twinDb, { readOnly: true })
}, 55000)

afterAll(async () => {
  reader?.close()
  socket?.terminate()
  await bot?.destroy()
  await t?.cleanup()
})

async function flush() {
  await t.hub.events.flush()
  const n = ++barrier
  t.hub.events.send('SYNTHETIC_BARRIER', { n })
  await t.hub.events.flush()
  await waitFor(() => frames.some((f) => f.t === 'SYNTHETIC_BARRIER' && f.d.n === n))
}

async function thread(name: string) {
  const th = await parent.threads.create({ name })
  await flush()
  return th
}

// What another connection sees: only committed rows, counters and the preview.
function committed(id: string) {
  const row = reader.prepare(`SELECT (SELECT COUNT(*) FROM Message m WHERE m.channelId = c.id) AS stored,
    c.messageCount AS physical, c.totalMessageSent AS sent, tip.content AS preview
    FROM Channel c LEFT JOIN Message tip ON tip.id = c.lastMessageId AND tip.channelId = c.id WHERE c.id = ?`).get(id) as any
  return { stored: Number(row.stored), physical: Number(row.physical), sent: Number(row.sent), preview: row.preview ?? null }
}
const settled = (n: number, preview: string | null) => ({ stored: n, physical: n, sent: n, preview })

// The newest visible row, as a device's state and history show it.
async function shown(id: string) {
  const db = t.hub.twin.prisma
  const stored = await db.message.findMany({ where: { channelId: id }, orderBy: [{ timestamp: 'asc' }, { id: 'asc' }] })
  const hidden = await t.hub.boards.carriers(stored.map((m) => m.id))
  const visible = stored.filter((m) => !hidden.has(m.id))
  const channel = await db.channel.findUniqueOrThrow({ where: { id } })
  return { newest: visible.at(-1)?.content ?? null, tipIsNewest: channel.lastMessageId === (visible.at(-1)?.id ?? null), tipIsCarrier: hidden.has(channel.lastMessageId ?? '') }
}

// Run inside the import's own transaction, after each write and before commit.
function during(visit: (step: string, tx: any) => Promise<void>) {
  const db = t.hub.twin.prisma
  const start = db.$transaction.bind(db) as any
  return vi.spyOn(db, '$transaction').mockImplementationOnce((async (fn: any, opts: any) => start(async (tx: any) => {
    const wrap = (table: string, operation: string) => new Proxy(tx[table], { get(obj, key) {
      if (key !== operation) return obj[key]
      return async (...args: any[]) => {
        const result = await obj[key](...args)
        await visit(operation, tx)
        return result
      }
    } })
    const message = wrap('message', 'createMany'), channel = wrap('channel', 'update')
    const value = await fn(new Proxy(tx, { get(obj, key) { return key === 'message' ? message : key === 'channel' ? channel : obj[key] } }))
    await visit('beforeCommit', tx)
    return value
  }, opts)) as any)
}

test('the first committed import is whole, and a bot reply after it keeps the preview', async () => {
  const th = await thread('After the import'), id = th.id
  const mark = frames.length
  let seen: ReturnType<typeof committed> | undefined
  const hook = during(async (step) => { if (step === 'beforeCommit') seen = committed(id) })
  try {
    expect((await t.hub.mirror.bulk([incoming(id, 7), incoming(id, 8)])).created).toBe(2)
  } finally { hook.mockRestore() }
  expect(seen).toEqual(settled(0, null))
  expect(committed(id)).toEqual(settled(2, 'Import 8'))
  await th.send('Later bot reply')
  await flush()
  expect(committed(id)).toEqual(settled(3, 'Later bot reply'))
  expect(await shown(id)).toMatchObject({ newest: 'Later bot reply', tipIsNewest: true })
  expect(frames.slice(mark).filter((f) => f.t === 'MESSAGE_CREATE' && f.d?.channel_id === id)).toHaveLength(1)
})

test('a bot reply committed after the import read its chats is not replaced by older rows', async () => {
  const th = await thread('Before the insert'), id = th.id
  const db = t.hub.twin.prisma
  const read = db.channel.findMany.bind(db.channel)
  const spy = vi.spyOn(db.channel, 'findMany').mockImplementationOnce((async (args: any) => {
    const rows = await read(args)
    await th.send('Already committed')
    await flush()
    return rows
  }) as any)
  try { await t.hub.mirror.bulk([incoming(id, 15), incoming(id, 14)]) } finally { spy.mockRestore() }
  expect(committed(id)).toEqual(settled(3, 'Already committed'))
  expect(await shown(id)).toMatchObject({ newest: 'Already committed', tipIsNewest: true })
})

for (const point of ['createMany', 'update', 'beforeCommit']) {
  test(`a failure at ${point} rolls back every chat, and a replay imports the rows once`, async () => {
    const a = (await thread(`First ${point}`)).id, b = (await thread(`Second ${point}`)).id
    const n = 80 + 10 * ['createMany', 'update', 'beforeCommit'].indexOf(point)
    const seed = incoming(a, n)
    await t.hub.mirror.bulk([seed])
    const fresh = [incoming(b, n + 1), incoming(a, n + 2), incoming(b, n + 3)]
    const before = [committed(a), committed(b)]
    const invalidated = vi.spyOn(t.hub.events, 'importedHistory')
    const hook = during(async (step) => { if (step === point) throw Error('injected') })
    try {
      await expect(t.hub.mirror.bulk([...fresh, { ...seed, content: 'Pending edit', edited_timestamp: '2026-11-02T12:00:00Z' }])).rejects.toThrow('injected')
      expect(invalidated).not.toHaveBeenCalled()
    } finally { hook.mockRestore(); invalidated.mockRestore() }
    expect([committed(a), committed(b)]).toEqual(before)
    expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: seed.id } })).content).toBe(seed.content)
    expect((await t.hub.mirror.origins(fresh.map((m) => m.id))).size).toBe(0)
    expect((await t.hub.mirror.bulk(fresh)).created).toBe(3)
    expect([committed(a), committed(b)]).toEqual([settled(2, fresh[1]!.content), settled(2, fresh[2]!.content)])
  })
}

test('a failure after commit keeps the committed rows, counters and preview together', async () => {
  const th = await thread('After commit'), id = th.id
  await th.send('Opening')
  await flush()
  const fail = vi.spyOn(t.hub.events, 'importedHistory').mockImplementationOnce(() => { throw Error('post-insert failure') })
  try { await expect(t.hub.mirror.bulk([incoming(id, 11), incoming(id, 12)])).rejects.toThrow('post-insert failure') } finally { fail.mockRestore() }
  expect(committed(id)).toEqual(settled(3, 'Opening'))
})

test('duplicate fresh ids refuse the whole insert, even across chats', async () => {
  const a = (await thread('Duplicates')).id, b = (await thread('Other chat')).id
  const row = incoming(a, 40)
  for (const dup of [row, { ...row, channel_id: b, content: 'Conflicting copy' }]) {
    await expect(t.hub.mirror.bulk([incoming(b, 39), row, dup])).rejects.toMatchObject({ code: 'P2002' })
  }
  expect([committed(a), committed(b)]).toEqual([settled(0, null), settled(0, null)])
})

test('a hidden board carrier is never chosen as the preview', async () => {
  const a = await thread('Carrier'), b = await thread('Only a board')
  await a.send('Visible bot text')
  await a.send({ content: 'Board A', files: [board(1)] })
  await b.send({ content: 'Board B', files: [board(1)] })
  await flush()
  await t.hub.mirror.bulk([incoming(a.id, 45), incoming(b.id, 46)])
  expect(await shown(a.id)).toEqual({ newest: 'Visible bot text', tipIsNewest: true, tipIsCarrier: false })
  expect(await shown(b.id)).toEqual({ newest: 'Import 46', tipIsNewest: true, tipIsCarrier: false })
  expect(committed(a.id)).toMatchObject({ stored: 3, physical: 3, sent: 3 })
})

test('ids compare as numbers across widths, and earlier counts are only added to', async () => {
  const id = (await thread('Width boundary')).id
  const row = (snowflake: string) => ({ ...incoming(id, 53), content: snowflake, id: snowflake, timestamp: new Date(Number((BigInt(snowflake) >> 22n) + 1420070400000n)).toISOString() })
  await t.hub.mirror.bulk([row('999999999990000000')])
  await t.hub.twin.prisma.channel.update({ where: { id }, data: { messageCount: 4, totalMessageSent: 9 } })
  await t.hub.mirror.bulk([row('1000000000000000000'), row('999999999960000000')])
  expect(committed(id)).toEqual({ stored: 3, physical: 6, sent: 11, preview: '1000000000000000000' })
})

test('a 200-message import and its replay leave one newest pointer and one history invalidation', async () => {
  const id = (await thread('Full batch')).id
  const batch = Array.from({ length: 200 }, (_, i) => incoming(id, 500 - i))
  const invalidated = vi.spyOn(t.hub.events, 'importedHistory')
  try {
    expect((await t.hub.mirror.bulk(batch)).created).toBe(200)
    expect((await t.hub.mirror.bulk(batch)).created).toBe(0)
    expect(invalidated).toHaveBeenCalledTimes(1)
  } finally { invalidated.mockRestore() }
  expect(committed(id)).toEqual(settled(200, 'Import 500'))
})
