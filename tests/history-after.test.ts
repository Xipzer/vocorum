// Message history pages forward with after=, as Discord's API does: the oldest messages
// newer than the given one, oldest first, and hasMore while newer ones remain.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { compareSnowflakes } from 'discord-digital-twin/src/snowflake'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let channel: string
const ids: string[] = []

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'laptop')
  channel = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  for (const n of [1, 2, 3, 4, 5]) ids.push((await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: `message ${n}` } })).id)
})

afterAll(async () => {
  await t?.cleanup()
})

const page = (query: string) => owner.json<{ messages: Array<{ id: string; content: string }>; hasMore: boolean; privateReplies?: unknown }>(`/client/channels/${channel}/messages?${query}`)

test('after= returns the next messages in order and says whether newer ones remain', async () => {
  const next = await page(`after=${ids[0]}&limit=2`)
  expect(next.messages.map((m) => m.content)).toEqual(['message 2', 'message 3'])
  expect(next.hasMore).toBe(true)
  const last = await page(`after=${ids[2]}&limit=2`)
  expect(last.messages.map((m) => m.content)).toEqual(['message 4', 'message 5'])
  expect(last.hasMore).toBe(true)
  const end = await page(`after=${ids[4]}&limit=2`)
  expect(end.messages).toEqual([])
  expect(end.hasMore).toBe(false)
  // A forward page is not the latest page: it carries no private replies.
  expect(next).not.toHaveProperty('privateReplies')
})

test('before= wins over after=, and the latest page is unchanged', async () => {
  const back = await page(`before=${ids[3]}&after=${ids[0]}&limit=2`)
  expect(back.messages.map((m) => m.content)).toEqual(['message 2', 'message 3'])
  const latest = await page('limit=2')
  expect(latest.messages.map((m) => m.content)).toEqual(['message 4', 'message 5'])
  expect(latest).toHaveProperty('privateReplies')
})

test('read= brings the stretch round the message he read last with the newest page, only where that does not hold it', async () => {
  type Stretch = { messages: Array<{ content: string }>; hasMore: boolean }
  const asked = (query: string) => owner.json<Stretch & { privateReplies?: unknown; read?: { newer: Stretch; older: Stretch; history: { instance: string; versions: Record<string, number> } } }>(`/client/channels/${channel}/messages?${query}`)
  const words = (stretch?: Stretch) => stretch?.messages.map((m) => m.content)
  const up = await asked(`limit=2&read=${ids[1]}`)
  expect(words(up)).toEqual(['message 4', 'message 5'])
  expect(up).toHaveProperty('privateReplies')
  expect([words(up.read?.older), words(up.read?.newer)]).toEqual([['message 1'], ['message 2', 'message 3', 'message 4', 'message 5']])
  expect([up.read?.older.hasMore, up.read?.newer.hasMore]).toEqual([false, false])
  // What the app compares later, to know whether the stretch still says what the hub has.
  const { instance, versions } = (await owner.json('/client/state')).history
  expect(up.read?.history).toEqual({ instance, versions: { [channel]: versions[channel] } })
  expect(await asked(`limit=2&read=${ids[3]}`)).not.toHaveProperty('read')
  // How far he had read is said all the same: a start draws the chat before the state that has it for all.
  expect(await asked(`limit=2&read=${ids[3]}`)).toMatchObject({ read_to: ids[3] })
  expect(await asked(`limit=50&read=${ids[0]}`)).not.toHaveProperty('read')
  expect(await asked(`limit=2&before=${ids[3]}&read=${ids[0]}`)).not.toHaveProperty('read')
  expect((await owner.fetch(`/client/channels/${channel}/messages?read=x`)).status).toBe(400)
})

// Messages copied from Discord keep their ids: 18 digits until July 2022, 19 since. As text
// a 19-digit id sorts below most 18-digit ones, so a page is never cut by comparing ids as text.
const EPOCH = 1420070400000n
const idAt = (iso: string, n: number) => String(((BigInt(Date.parse(iso)) - EPOCH) << 22n) + BigInt(n))
const older = [idAt('2022-07-01T10:00:00Z', 1), idAt('2022-07-10T10:00:00Z', 2), idAt('2022-07-20T10:00:00Z', 3)]
const newer = [idAt('2022-08-01T10:00:00Z', 4), idAt('2023-01-01T10:00:00Z', 5), idAt('2024-01-01T10:00:00Z', 6)]
const copied = (query: string, room: string) => owner.json<{ messages: Array<{ id: string }>; hasMore: boolean }>(`/client/channels/${room}/messages?${query}`)

test('pages cross the change from 18 to 19 digit ids, forward and back', async () => {
  expect([...older, ...newer].map((id) => id.length)).toEqual([18, 18, 18, 19, 19, 19])
  const room = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'copied', type: 0 } })).id as string
  for (const id of [...older, ...newer]) await t.hub.twin.mirrorMessage({ id, channelId: room, authorId: t.config.ownerUserId, content: `copied ${id.length}`, timestamp: new Date(Number((BigInt(id) >> 22n) + EPOCH)) }, {})
  const listed = async (query: string) => (await copied(query, room)).messages.map((m) => m.id)
  expect(await listed('limit=100')).toEqual([...older, ...newer])
  expect(await listed(`after=${older[0]}&limit=100`)).toEqual([...older.slice(1), ...newer])
  expect(await listed(`after=${newer[0]}&limit=100`)).toEqual(newer.slice(1))
  expect(await listed(`before=${newer[0]}&limit=100`)).toEqual(older)
  expect(await listed(`before=${older[0]}&limit=100`)).toEqual([])

  // Walking the whole history two at a time meets every message once, in order.
  const forward: string[] = [older[0]!]
  for (;;) {
    const page = await copied(`after=${forward.at(-1)}&limit=2`, room)
    forward.push(...page.messages.map((m) => m.id))
    if (!page.hasMore) break
  }
  expect(forward).toEqual([...older, ...newer])
  const back: string[] = [newer[2]!]
  for (;;) {
    const page = await copied(`before=${back[0]}&limit=2`, room)
    back.unshift(...page.messages.map((m) => m.id))
    if (!page.hasMore) break
  }
  expect(back).toEqual([...older, ...newer])

  // A cursor whose message is gone stands where its id was made.
  await t.hub.twin.prisma.message.delete({ where: { id: older[2]! } })
  expect(await listed(`after=${older[2]}&limit=100`)).toEqual(newer)
  expect(await listed(`before=${older[2]}&limit=100`)).toEqual(older.slice(0, 2))
  // A message of another channel is no cursor here either: only its id counts.
  expect(await listed(`after=${ids[0]}&limit=100`)).toEqual([])
})

test('a cursor that is not an id is refused', async () => {
  for (const query of ['before=abc', 'after=1%20OR%201', `after=${'9'.repeat(21)}`, 'before=-1']) expect((await owner.fetch(`/client/channels/${channel}/messages?${query}`)).status).toBe(400)
  // An empty cursor is no cursor.
  expect((await page('after=&limit=2')).messages.map((m) => m.content)).toEqual(['message 4', 'message 5'])
})

test('ids are ordered as numbers, whatever their length', () => {
  expect([...newer, ...older].sort(compareSnowflakes)).toEqual([...older, ...newer])
  expect([...newer, ...older].sort()).not.toEqual([...older, ...newer])
  expect(compareSnowflakes(older[0]!, older[0]!)).toBe(0)
  expect(compareSnowflakes(newer[0]!, older[2]!)).toBeGreaterThan(0)
  expect(compareSnowflakes(older[2]!, newer[0]!)).toBeLessThan(0)
  expect(compareSnowflakes('5', '')).toBeGreaterThan(0)
})

test('a page, the threads its messages started and the private threads a person is in are read through indexes', async () => {
  // Every statement run while these requests are answered, by its text.
  const { StatementSync } = await import('node:sqlite')
  const seen = new Set<string>()
  const all = StatementSync.prototype.all
  StatementSync.prototype.all = function (this: { sourceSQL: string }, ...args: unknown[]) {
    seen.add(this.sourceSQL)
    return all.apply(this as never, args as never)
  } as typeof all
  try {
    await page(`before=${ids[4]}&limit=3`)
    await page(`after=${ids[0]}&limit=3`)
    await page('limit=7')
    await owner.json('/client/state')
    expect((await owner.fetch(`/client/channels/${channel}/messages/${ids[1]}/threads`, { method: 'POST', json: { name: 'indexed' } })).status).toBe(200)
  } finally {
    StatementSync.prototype.all = all
  }
  const plans: string[] = []
  for (const sql of seen) {
    if (!/^\s*SELECT/i.test(sql) || !/FROM `main`\.`(Message|Channel|ThreadMember)`/.test(sql)) continue
    const steps = (await t.hub.twin.prisma.$queryRawUnsafe<Array<{ detail: string }>>(`EXPLAIN QUERY PLAN ${sql}`)).map((row) => row.detail)
    plans.push(`${steps.join(' | ')}  <=  ${sql}`)
  }
  const reads = (table: string) => plans.filter((plan) => plan.includes(`FROM \`main\`.\`${table}\``))
  // A page: found and ordered by the index on channel, time and id, with nothing sorted afterwards.
  const pages = reads('Message').filter((plan) => /ORDER BY `main`\.`Message`\.`timestamp`/.test(plan))
  expect(pages.length).toBeGreaterThanOrEqual(3)
  for (const plan of pages) {
    expect(plan).toContain('USING INDEX Message_channelId_timestamp_id_idx')
    expect(plan).not.toMatch(/TEMP B-TREE|SCAN Message/)
  }
  // The thread a message started, and a person's threads.
  const starters = reads('Channel').filter((plan) => /WHERE [^<]*`starterMessageId`/.test(plan.split('<=')[1]!))
  expect(starters.length).toBeGreaterThanOrEqual(1)
  for (const plan of starters) expect(plan).toContain('Channel_starterMessageId_idx')
  // A person's private threads, asked whenever their access is worked out again.
  const mine = (await t.hub.twin.prisma.$queryRawUnsafe<Array<{ detail: string }>>('EXPLAIN QUERY PLAN SELECT `channelId` FROM `main`.`ThreadMember` WHERE `userId` = ?')).map((row) => row.detail).join(' | ')
  expect(mine).toContain('ThreadMember_userId_idx')
})
