// The channels and last messages a reconnecting app is told of are kept in memory (kept-rows.ts):
// never older than the database, whoever wrote to it and however, and not read again for each app.
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let outside: DatabaseSync
let device: TestDevice
let n = 0
beforeAll(async () => {
  t = await startTestHub()
  device = await pairedDevice(t.hub)
  outside = new DatabaseSync(t.paths.twinDb)
})
afterEach(() => void vi.restoreAllMocks())
afterAll(async () => {
  outside?.close()
  await t?.cleanup()
})

type State = { channels: Array<{ id: string; name: string }>; threads: Array<{ id: string; name: string; last_author_id?: string; last_message?: { content?: string; text?: string } | null }> }
const db = () => t.hub.twin.prisma
const make = async () => (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: `work-${++n}`, type: 0 })).id
const names = async (id: string) => [(await t.hub.twin.channels.get([id])).get(id)?.name, (await t.hub.twin.channels.all()).find((c) => c.id === id)?.name]

// The rows the database gives of channels and messages while `work` runs.
async function rowsRead(work: () => Promise<unknown>) {
  let rows = 0
  const all = StatementSync.prototype.all
  vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args) {
    const found = all.apply(this, args)
    if (/FROM `main`.`(Channel|Message)`/.test(this.sourceSQL)) rows += found.length
    return found
  })
  await work()
  vi.restoreAllMocks()
  return rows
}

test('an app that reconnects costs only what changed since the last one, and is told of it', async () => {
  const channel = await make()
  const threads: string[] = []
  for (let i = 0; i < 30; i++) {
    const thread = `90000000000000${100 + i}`
    await t.hub.twin.mirrorChannel({ id: thread, guildId: t.config.guildId, type: 11, name: `thread ${i}`, parentId: channel })
    await t.hub.twin.simulateUserMessage({ channelId: thread, userId: t.config.botUserId, content: `step ${i}` })
    threads.push(thread)
  }
  const state = () => device.json<State>('/client/state')
  const last = (s: State, id: string) => s.threads.find((c) => c.id === id)
  const first = await state()
  expect(JSON.stringify(last(first, threads[3]!)?.last_message)).toContain('step 3')
  let again!: State
  expect(await rowsRead(async () => { again = await state() })).toBe(0)
  expect(again.threads).toEqual(first.threads)
  expect(again.channels).toEqual(first.channels)

  const { id } = await t.hub.twin.simulateUserMessage({ channelId: threads[3]!, userId: t.config.ownerUserId, content: 'and now this' })
  // Less than one for each thread: the message is also being counted and indexed meanwhile.
  expect(await rowsRead(async () => { again = await state() })).toBeLessThan(threads.length)
  expect(last(again, threads[3]!)).toMatchObject({ last_author_id: t.config.ownerUserId })
  expect(JSON.stringify(last(again, threads[3]!)?.last_message)).toContain('and now this')
  await db().message.update({ where: { id }, data: { content: 'or rather this' } })
  expect(JSON.stringify(last(await state(), threads[3]!)?.last_message)).toContain('or rather this')
  expect((await state()).threads.filter((c) => c.id !== threads[3])).toEqual(first.threads.filter((c) => c.id !== threads[3]))
})

test('every way a channel can change is seen at once', async () => {
  const id = await make()
  const change: Array<[string, () => unknown, string | undefined]> = [
    ['one row', () => db().channel.update({ where: { id }, data: { name: 'one' } }), 'one'],
    ['many rows', () => db().channel.updateMany({ where: { id }, data: { name: 'many' } }), 'many'],
    ['insert or update', () => db().channel.upsert({ where: { id }, create: { id, type: 0 }, update: { name: 'upsert' } }), 'upsert'],
    ['plain SQL', () => db().$executeRawUnsafe(`UPDATE "Channel" SET name = 'sql' WHERE id = ?`, id), 'sql'],
    ['several at once', () => db().$transaction([db().channel.update({ where: { id }, data: { name: 'batch' } })]), 'batch'],
    ['another program', () => outside.prepare(`UPDATE "Channel" SET name = 'outside' WHERE id = ?`).run(id), 'outside'],
    ['removed', () => db().channel.delete({ where: { id } }), undefined],
    ['made again', () => db().channel.create({ data: { id, type: 0, name: 'again' } }), 'again'],
  ]
  for (const [how, write, after] of change) {
    // Kept before the write.
    await names(id)
    await write()
    expect(await names(id), how).toEqual([after, after])
  }
})

test('a channel removed with its server is gone', async () => {
  const guild = await db().guild.create({ data: { id: '777', name: 'other', ownerId: t.config.ownerUserId } })
  await db().channel.create({ data: { id: '778', guildId: guild.id, type: 0, name: 'there' } })
  expect(await names('778')).toEqual(['there', 'there'])
  await db().guild.delete({ where: { id: guild.id } })
  expect(await names('778')).toEqual([undefined, undefined])
})

test('a change that is undone was never there', async () => {
  const id = await make()
  const before = await names(id)
  let during!: Promise<unknown>
  await expect(db().$transaction(async (tx) => {
    await tx.channel.update({ where: { id }, data: { name: 'undone' } })
    during = names(id)
    throw new Error('no')
  })).rejects.toThrow('no')
  expect(await during).toEqual(before)
  expect(await names(id)).toEqual(before)
})

test('what is read while it changes is not kept', async () => {
  const id = await make()
  for (let i = 0; i < 30; i++) {
    await db().channel.update({ where: { id }, data: { topic: `${i}` } })
    if (i % 2) outside.prepare(`UPDATE "Channel" SET topic = 'x' WHERE id = ?`).run(id)
    const read = names(id)
    await Promise.resolve()
    await Promise.all([read, db().channel.update({ where: { id }, data: { name: `v${i}` } })])
    expect(await names(id)).toEqual([`v${i}`, `v${i}`])
  }
})

// Prisma asked for one channel or person by its id (kept-reads.ts).
const statements = async (work: () => Promise<unknown>) => {
  let asked = 0
  const all = StatementSync.prototype.all
  vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args) {
    if (/FROM `main`.`(Channel|User)`/.test(this.sourceSQL)) asked++
    return all.apply(this, args)
  })
  try { await work() } finally { vi.restoreAllMocks() }
  return asked
}

test('one row asked for by its id is what the database has, and is not read again while it stays', async () => {
  const id = await make(), person = t.config.ownerUserId
  const fromDatabase = { channel: await db().channel.findFirst({ where: { id } }), user: await db().user.findFirst({ where: { id: person } }) }
  await names(id)
  await db().user.findUnique({ where: { id: person } })
  expect(await statements(async () => {
    for (let i = 0; i < 3; i++) {
      expect(await db().channel.findUnique({ where: { id } })).toEqual(fromDatabase.channel)
      expect(await db().channel.findUniqueOrThrow({ where: { id } })).toEqual(fromDatabase.channel)
      expect(await db().user.findUnique({ where: { id: person } })).toEqual(fromDatabase.user)
      expect(await db().channel.findUnique({ where: { id }, select: { name: true, type: true, topic: false } })).toEqual({ name: fromDatabase.channel!.name, type: 0 })
    }
  })).toBe(0)
  // Whoever asked may write into what it got.
  const got = (await db().channel.findUnique({ where: { id } }))!
  got.name = 'written over'
  expect((await db().channel.findUnique({ where: { id } }))!.name).toBe(fromDatabase.channel!.name)
})

test('a row by its id changes with every way it can be written, and one that is not there is said so', async () => {
  const id = await make()
  const name = async () => (await db().channel.findUnique({ where: { id }, select: { name: true } }))?.name
  const change: Array<[string, () => unknown, string | undefined]> = [
    ['one row', () => db().channel.update({ where: { id }, data: { name: 'one' } }), 'one'],
    ['plain SQL', () => db().$executeRawUnsafe(`UPDATE "Channel" SET name = 'sql' WHERE id = ?`, id), 'sql'],
    ['another program', () => outside.prepare(`UPDATE "Channel" SET name = 'outside' WHERE id = ?`).run(id), 'outside'],
    ['removed', () => db().channel.delete({ where: { id } }), undefined],
    ['made again', () => db().channel.create({ data: { id, type: 0, name: 'again' } }), 'again'],
  ]
  for (const [how, write, after] of change) {
    await name()
    await write()
    expect(await name(), how).toBe(after)
    if (after === undefined) await expect(db().channel.findUniqueOrThrow({ where: { id } }), how).rejects.toMatchObject({ code: 'P2025' })
  }
  const person = (await db().user.create({ data: { id: '7770001', username: 'sam' } })).id
  expect((await db().user.findUnique({ where: { id: person } }))?.username).toBe('sam')
  await db().user.update({ where: { id: person }, data: { username: 'robin' } })
  expect((await db().user.findUnique({ where: { id: person } }))?.username).toBe('robin')
  await db().user.deleteMany({ where: { id: person } })
  expect(await db().user.findUnique({ where: { id: person } })).toBeNull()
})

test('what a row belongs to is still read with it, and a transaction reads what it has written itself', async () => {
  const id = await make()
  await names(id)
  expect((await db().channel.findUnique({ where: { id }, include: { guild: true } }))?.guild?.id).toBe(t.config.guildId)
  expect((await db().channel.findUnique({ where: { id }, select: { guild: { select: { id: true } } } }))?.guild?.id).toBe(t.config.guildId)
  expect((await db().channel.findUnique({ where: { id } }).guild())?.id).toBe(t.config.guildId)
  await db().$transaction(async (tx) => {
    await tx.channel.update({ where: { id }, data: { name: 'inside' } })
    expect((await tx.channel.findUnique({ where: { id } }))?.name).toBe('inside')
  })
  const [, inside] = await db().$transaction([db().channel.update({ where: { id }, data: { name: 'batch' } }), db().channel.findUnique({ where: { id } })])
  expect(inside?.name).toBe('batch')
  expect((await db().channel.findUnique({ where: { id } }))?.name).toBe('batch')
})

test('all channels read at once are what the database client gives, each of its fields', async () => {
  const parent = await make(), at = new Date('2026-01-02T03:04:05.678Z')
  await db().channel.create({ data: { id: '910000000000000001', guildId: t.config.guildId, type: 11, name: 'kept whole', topic: 'why', parentId: parent, position: 3, ownerId: t.config.ownerUserId, archived: true, locked: true,
    autoArchiveDuration: 60, archiveTimestamp: at, lastMessageId: '910000000000000002', messageCount: 4, memberCount: 2, totalMessageSent: 5, rateLimitPerUser: 7, starterMessageId: '910000000000000003', availableTags: '[]', appliedTags: '["1"]' } })
  outside.exec('PRAGMA user_version = 0') // Another program wrote: nothing kept counts any more.
  let direct = 0
  const all = StatementSync.prototype.all
  vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args) {
    if (/^SELECT "id".* FROM "Channel"$/.test(this.sourceSQL)) direct++
    return all.apply(this, args)
  })
  const rows = await t.hub.twin.channels.all()
  expect(direct).toBe(1)
  expect(rows).toStrictEqual(await db().channel.findMany())
  expect(rows.find((c) => c.id === '910000000000000001')).toMatchObject({ archived: true, locked: true, archiveTimestamp: at })
})
