// The search index under edits. An agent's streaming message is edited many times a second: the
// index writes a changed message once, with the text it has then, and several changed messages
// together. Nobody sees the wait: whatever reads the index writes what is pending first, and so
// does a stop.

import { performance } from 'node:perf_hooks'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { SearchIndex } from '../src/search.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let phone: TestDevice
let general: TextChannel

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  phone = await pairedDevice(t.hub)
  const state = await phone.json('/client/state')
  general = (await bot.channels.fetch(state.channels.find((c: { name: string }) => c.name === 'general').id)) as TextChannel
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
})

// At once: no flush and no wait before the request.
const total = async (q: string) => (await phone.json<{ total: number }>(`/client/search?q=${encodeURIComponent(q)}`)).total

// The index's own table of words, read without asking the index (which would write what is pending).
const stored = async (word: string) => Number((await t.hub.store.db.execute({ sql: 'SELECT count(*) n FROM message_fts WHERE message_fts MATCH ?', args: [`"${word}"`] })).rows[0]!['n'])

// Counts the index's write transactions until it is asked to stop counting.
function indexWrites() {
  const db = t.hub.store.db as unknown as { batch: (statements: Array<string | { sql: string }>, mode?: string) => Promise<unknown> }
  const batch = db.batch
  const seen = { transactions: 0, statements: 0, ms: 0 }
  db.batch = async function (statements, mode) {
    if (!statements.some((s) => typeof s !== 'string' && /\bmessage_(index|fts|mentions)\b/.test(s.sql))) return batch.call(this, statements, mode)
    const at = performance.now()
    try {
      return await batch.call(this, statements, mode)
    } finally {
      seen.transactions++
      seen.statements += statements.length
      seen.ms += performance.now() - at
    }
  }
  return { seen, stop: () => void (db.batch = batch) }
}

// What a failed count says: the measurement.
const said = (what: string, seconds: number, seen: { transactions: number; statements: number; ms: number }) => `${what} in ${seconds.toFixed(1)} s: ${seen.transactions} index transactions, ${seen.statements} statements, ${Math.round(seen.ms)} ms inside them`

test('200 edits of one message in a row are written to the index a few times, not 200, and a search at once finds the last text', async () => {
  const message = await general.send('stork draft 0')
  await t.hub.search.flush()
  const writes = indexWrites()
  const began = performance.now()
  for (let i = 1; i < 200; i++) await message.edit(`stork draft ${i}`)
  await message.edit('heron, the last text')
  const seconds = (performance.now() - began) / 1000
  expect(await total('heron')).toBe(1)
  expect(await total('stork')).toBe(0)
  await t.hub.search.flush()
  writes.stop()
  // At most one write for each second the edits took, and the one the search asked for.
  expect(writes.seen.transactions, said('200 edits of one message', seconds, writes.seen)).toBeLessThanOrEqual(Math.ceil(seconds) + 1)
})

test('messages that change close together are written in one transaction', async () => {
  await t.hub.search.flush()
  const writes = indexWrites()
  const began = performance.now()
  const sent = []
  for (let i = 0; i < 30; i++) sent.push(await general.send(`egret number ${i}`))
  for (const message of sent.slice(0, 10)) await message.edit('egret edited')
  await sent[29]!.delete()
  const seconds = (performance.now() - began) / 1000
  expect(await total('egret')).toBe(29)
  expect(await total('egret edited')).toBe(10)
  await t.hub.search.flush()
  writes.stop()
  expect(writes.seen.transactions, said('41 changes to 30 messages', seconds, writes.seen)).toBeLessThanOrEqual(Math.ceil(seconds) + 1)
})

test('what is read from the index right after a change has the change: a new message, an edit, a delete, a mention', async () => {
  const owner = t.config.ownerUserId
  const message = await general.send('a pelican arrives')
  expect(await total('pelican')).toBe(1)
  await message.edit('a cormorant instead')
  expect(await total('pelican')).toBe(0)
  expect(await total('cormorant')).toBe(1)
  await message.delete()
  expect(await total('cormorant')).toBe(0)
  const before = (await phone.json('/client/state')).mentions[general.id] ?? 0
  const ask = await general.send(`<@${owner}> the ibis needs a decision`)
  expect((await phone.json('/client/state')).mentions[general.id]).toBe(before + 1)
  expect((await phone.json('/client/inbox')).mentions[0]).toMatchObject({ message: { id: ask.id } })
  await ask.edit('the ibis decided by itself')
  expect((await phone.json('/client/state')).mentions[general.id] ?? 0).toBe(before)
})

test('a change reaches the index a moment later with nobody asking', async () => {
  const message = await general.send('a spoonbill waits')
  await message.edit('a flamingo waits')
  // Read from the table itself: asking the index would write what is pending.
  await waitFor(async () => (await stored('flamingo')) === 1)
  expect(await stored('spoonbill')).toBe(0)
})

test('a message edited and deleted before the index wrote it leaves nothing there', async () => {
  const message = await general.send('a bittern hides')
  await message.edit('a bittern booms')
  await message.delete()
  await t.hub.search.flush()
  expect(await stored('bittern')).toBe(0)
  expect(Number((await t.hub.store.db.execute({ sql: 'SELECT count(*) n FROM message_index WHERE id = CAST(? AS INTEGER)', args: [message.id] })).rows[0]!['n'])).toBe(0)
})

test('a hub that ends before the index wrote what changed finds it after its next start: an edit, a pin, a deletion, a mention', async () => {
  const [edited, pinned, deleted, asked] = [await general.send('a wigeon rests'), await general.send('a smew dives'), await general.send('a garganey leaves'), await general.send('nobody is asked')]
  await t.hub.search.flush()
  const waiting = async () => (await t.hub.twin.prisma.$queryRawUnsafe<Array<{ n: bigint }>>('SELECT count(*) AS n FROM hub_search_waits')).map((row) => Number(row.n))[0]
  expect(await waiting()).toBe(0)
  // It ends: nothing more is written, not even what waits.
  const hub = t.hub as unknown as { search: SearchIndex }, before = hub.search as unknown as { writePending: () => Promise<void> }
  before.writePending = async () => {}
  await edited.edit('a pintail rests')
  await pinned.pin()
  await deleted.delete()
  await asked.edit(`<@${t.config.ownerUserId}> is asked`)
  expect([await stored('wigeon'), await stored('garganey')]).toEqual([1, 1])
  await hub.search.stop()
  hub.search = new SearchIndex(t.hub)
  await hub.search.start()
  await hub.search.flush()
  expect([await stored('wigeon'), await stored('pintail'), await stored('garganey')]).toEqual([0, 1, 0])
  expect(await total('smew has:pin')).toBe(1)
  expect((await phone.json('/client/inbox')).mentions[0]).toMatchObject({ message: { id: asked.id } })
  expect(await waiting()).toBe(0)
})

test('a hub that begins with thousands to write counts his mentions right at once, and writes the rest beside that', async () => {
  const [gone, named] = [await general.send(`<@${t.config.ownerUserId}> the avocet is gone`), await general.send('nobody yet')]
  await t.hub.search.flush()
  const before = (await phone.json('/client/state')).mentions[general.id]
  const { prisma } = t.hub.twin, mark = async (sql: string, ...args: string[]) => void (await prisma.$executeRawUnsafe(sql, ...args))
  // As an import that was cut off, a deletion and an edit leave it: the messages are as they are now, and nothing has heard of it.
  await t.hub.search.stop()
  await mark(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 6000)
    INSERT INTO Message (id, channelId, authorId, content) SELECT CAST(CAST(?1 AS INTEGER) - 100000 + i AS TEXT), channelId, authorId, 'a phalarope ' || i FROM n, Message WHERE Message.id = ?1`, named.id)
  await mark('DELETE FROM Message WHERE id = ?1', gone.id)
  await mark(`UPDATE Message SET content = '<@${t.config.ownerUserId}> is asked', mentions = '["${t.config.ownerUserId}"]' WHERE id = ?1`, named.id)
  const hub = t.hub as unknown as { search: SearchIndex }, now = (hub.search = new SearchIndex(t.hub)) as unknown as { index: (ids: string[]) => Promise<void> }
  let written = 0
  const index = now.index.bind(now)
  now.index = async (ids) => { await index(ids); written += ids.length; await new Promise((done) => setTimeout(done, 100)) }
  await hub.search.start()
  // One mention left and one came.
  expect((await phone.json('/client/state')).mentions[general.id]).toBe(before)
  expect((await phone.json('/client/inbox')).mentions[0]).toMatchObject({ message: { id: named.id } })
  expect(written).toBeLessThan(5000)
  await hub.search.flush()
  expect(await stored('phalarope')).toBe(6000)
  expect((await phone.json('/client/state')).mentions[general.id]).toBe(before)
})

test('the words of a message that is long gone leave the index, once', async () => {
  const { db } = t.hub.store
  await db.batch([
    { sql: 'INSERT INTO message_index (id, channel_id, author_id, bot, ts, has_file, has_image, has_video, has_voice, has_link, pinned) VALUES (12345, ?, ?, 0, 1, 0, 0, 0, 0, 0, 0)', args: [general.id, t.config.ownerUserId] },
    "INSERT INTO message_fts (rowid, body) VALUES (12345, 'a dotterel of long ago')",
    "DELETE FROM search_meta WHERE key = 'gone'",
  ], 'write')
  expect(await stored('dotterel')).toBe(1)
  await t.hub.search.stop()
  const hub = t.hub as unknown as { search: SearchIndex }
  hub.search = new SearchIndex(t.hub)
  await hub.search.start()
  await hub.search.flush()
  expect([await stored('dotterel'), await stored('pintail')]).toEqual([0, 1])
})

test('one message that cannot be indexed does not take the others written with it', async () => {
  const good = await general.send('a curlew calls')
  const bad = await general.send('a dunlin runs')
  await t.hub.search.flush()
  await good.edit('a godwit calls')
  // A row no index can read (its components are not JSON), changed in the same moment.
  await t.hub.twin.prisma.message.update({ where: { id: bad.id }, data: { components: 'not json' } })
  t.hub.search.queueIndex(bad.id)
  const errors = console.error
  console.error = () => {}
  try {
    await t.hub.search.flush()
  } finally {
    console.error = errors
  }
  expect(await stored('godwit')).toBe(1)
  expect(await stored('curlew')).toBe(0)
  await t.hub.twin.prisma.message.delete({ where: { id: bad.id } })
  t.hub.search.queueIndex(bad.id)
})

// Last: it stops the index.
test('what is pending when the hub stops is written first', async () => {
  const edited = await general.send('an avocet wades')
  const quiet = await general.send('a plover runs')
  await t.hub.search.flush()
  await edited.edit('a lapwing wades')
  // A message changed without an event (an import), named to the index in the same moment as the stop.
  await t.hub.twin.prisma.message.update({ where: { id: quiet.id }, data: { content: 'a knot runs' } })
  t.hub.search.queueIndex(quiet.id)
  await t.hub.search.stop()
  expect([await stored('lapwing'), await stored('avocet'), await stored('knot'), await stored('plover')]).toEqual([1, 0, 1, 0])
})
