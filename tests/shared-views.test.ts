// Who may open what is worked out once for everybody with the same rights (access.ts), and must be, for each person alone,
// what the rules say. In a large server every change asks it for all who are here.
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { ALL, P, THREAD_TYPES, applyOverwrites, changedRights, type Rights } from '../src/access.ts'
import { CALL_RIGHTS, DM_RIGHTS } from '../src/dm-rights.ts'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
beforeAll(async () => { t = await startTestHub({ extensions: [] }) })
afterEach(() => void vi.restoreAllMocks())
afterAll(async () => void (await t?.cleanup()))
const db = () => t.hub.twin.prisma, guildId = () => t.config.guildId

// The same dice each time.
let seed = 20261229
const dice = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
const some = <T>(all: readonly T[], one = 3) => all.filter(() => !dice(one))
const BITS = [P.VIEW_CHANNEL, P.SEND_MESSAGES, P.READ_MESSAGE_HISTORY, P.MANAGE_THREADS, P.MANAGE_MESSAGES, P.CONNECT]
const bits = () => some(BITS, 2).reduce((a, b) => a | b, 0n)

/** The rules, for one person alone, from the database as it is. */
async function alone(userId: string) {
  const channels = new Map<string, bigint>(), listed = new Map<string, bigint>()
  const guild = await db().guild.findUniqueOrThrow({ where: { id: guildId() }, include: { roles: true } })
  const member = await db().guildMember.findUnique({ where: { guildId_userId: { guildId: guild.id, userId } } })
  const all = await db().channel.findMany(), overwrites = await t.hub.store.overwrites(), fixture = (id: string | null) => Boolean(id && t.hub.fixtures.has(id))
  let perms = 0n
  if (member) {
    const roles = JSON.parse(member.roles) as string[]
    for (const role of guild.roles) if (role.id === guild.id || roles.includes(role.id)) perms |= BigInt(role.permissions)
    const admin = guild.ownerId === userId || Boolean(perms & P.ADMINISTRATOR)
    if (admin) perms = ALL
    const right = (c: (typeof all)[number]) => (admin ? ALL : applyOverwrites(perms, overwrites.get(c.id) ?? [], { guildId: guild.id, roles, userId }))
    for (const c of all.filter((c) => c.guildId === guild.id)) {
      const place = THREAD_TYPES.has(c.type) ? all.find((p) => p.id === c.parentId) : c
      const may = place ? right(place) : 0n
      if (!(may & P.VIEW_CHANNEL)) continue
      if (c.type === 12 && !admin && !(may & P.MANAGE_THREADS) && c.ownerId !== userId && !(await db().threadMember.findFirst({ where: { channelId: c.id, userId } }))) continue
      channels.set(c.id, may)
      if (!fixture(c.id) && !fixture(place!.id) && !fixture(place!.parentId)) listed.set(c.id, may)
    }
  }
  for (const dm of t.hub.dms.of(userId)) {
    const other = dm.users.find((id) => id !== userId) ?? userId
    const near = member && (await db().guildMember.findUnique({ where: { guildId_userId: { guildId: guild.id, userId: other } } }))
    const may = near ? DM_RIGHTS | CALL_RIGHTS : P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY
    channels.set(dm.id, may)
    listed.set(dm.id, may)
  }
  return { perms, channels, listed }
}
const plain = (rights: Rights) => Object.fromEntries([...rights].sort(([a], [b]) => (a < b ? -1 : 1)))

test('for each person what is shared is what the rules say for him alone, through every kind of change', async () => {
  const { twin, store, access, dms } = t.hub
  const roles: string[] = [], people: string[] = [t.config.ownerUserId], channels: string[] = [], threads: string[] = []
  for (let i = 0; i < 9; i++) roles.push((await twin.createRole({ guildId: guildId(), name: `role ${i}`, permissions: String(i === 4 ? P.ADMINISTRATOR : bits()) })).id)
  for (let i = 0; i < 26; i++) {
    const userId = await twin.createUser({ username: `somebody-${i}` })
    if (i) await twin.addGuildMember({ userId, guildId: guildId(), roles: i % 5 ? some(roles.filter((_, n) => n !== 4)) : [] })
    people.push(userId)
  }
  await db().guildMember.update({ where: { guildId_userId: { guildId: guildId(), userId: people[9]! } }, data: { roles: JSON.stringify([roles[4]]) } })
  const make = async (type: number, parentId: string | null, ownerId: string | null = null) => {
    const id = String(900000000000000000n + BigInt(channels.length + threads.length))
    await twin.mirrorChannel({ id, guildId: guildId(), type, name: `place ${id.slice(-3)}`, parentId })
    if (ownerId) await db().channel.update({ where: { id }, data: { ownerId } })
    ;(THREAD_TYPES.has(type) ? threads : channels).push(id)
    return id
  }
  const rule = async (channel: string) => {
    const [type, id] = [[0, guildId()], [0, roles[dice(roles.length)]!], [0, roles[dice(roles.length)]!], [1, people[dice(people.length)]!]][dice(4)] as [0 | 1, string]
    await store.setOverwrite(channel, { id, type, allow: String(bits()), deny: String(bits()) })
  }
  for (let i = 0; i < 4; i++) await make(4, null)
  for (let i = 0; i < 18; i++) await make(i % 6 ? 0 : 2, i % 7 ? channels[dice(4)]! : null)
  for (const id of channels) for (let i = dice(4); i; i--) await rule(id)
  for (let i = 0; i < 30; i++) {
    const id = await make(i % 3 ? 11 : 12, channels[4 + dice(18)]!, people[1 + dice(26)]!)
    for (const userId of some(people, 8)) await db().threadMember.create({ data: { channelId: id, userId } })
  }
  for (const [a, b] of [[1, 2], [3, 4], [2, 5], [1, 7]] as const) await dms.between(people[a]!, people[b]!)

  const same = async (when: string) => {
    for (const [i, userId] of people.entries()) {
      const [view, his] = [await access.view(userId), await alone(userId)]
      expect(plain(view.channels), `${when}: what person ${i} may open`).toEqual(plain(his.channels))
      expect(plain(view.listed), `${when}: what person ${i} is shown`).toEqual(plain(his.listed))
      expect([view.channels.size, view.listed.size, await access.visibleChannels(userId), await access.listedChannels(userId)])
        .toEqual([his.channels.size, his.listed.size, new Set(his.channels.keys()), new Set(his.listed.keys())])
      expect(view.guilds.get(guildId())?.perms ?? 0n).toBe(his.perms)
    }
  }
  access.invalidate()
  await same('at first')

  const member = (i: number) => ({ where: { guildId_userId: { guildId: guildId(), userId: people[i]! } } })
  const changes: Array<[string, () => unknown]> = [
    ['a rule', () => rule(channels[6]!)],
    ['a rule for one person', () => store.setOverwrite(channels[8]!, { id: people[3]!, type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) })],
    ['a role may more', () => db().role.update({ where: { id: roles[2]! }, data: { permissions: String(P.VIEW_CHANNEL | P.MANAGE_THREADS) } })],
    ['everybody may less', () => db().role.update({ where: { id: guildId() }, data: { permissions: String(P.SEND_MESSAGES) } })],
    ['a role is given', () => db().guildMember.update({ ...member(6), data: { roles: JSON.stringify(roles.slice(0, 3)) } })],
    ['he is made an administrator', () => db().guildMember.update({ ...member(7), data: { roles: JSON.stringify([roles[4]]) } })],
    ['one leaves', () => db().guildMember.delete(member(2))],
    ['one joins', () => db().guildMember.create({ data: { guildId: guildId(), userId: people[1]!, roles: JSON.stringify([roles[1]]) } })],
    ['a thread is moved', () => db().channel.update({ where: { id: threads[4]! }, data: { parentId: channels[9]! } })],
    ['one is taken into a private thread', () => db().threadMember.upsert({ where: { channelId_userId: { channelId: threads[0]!, userId: people[11]! } }, create: { channelId: threads[0]!, userId: people[11]! }, update: {} })],
    ['a channel goes', () => db().channel.delete({ where: { id: channels[12]! } })],
  ]
  for (const [what, change] of changes) {
    const before = await Promise.all(people.map(async (id) => (await access.view(id)).listed))
    await change()
    access.invalidate()
    await same(what)
    for (const [i, userId] of people.entries()) {
      const now = (await access.view(userId)).listed, others = [...new Set([...before[i]!.keys(), ...now.keys()])].filter((id) => before[i]!.get(id) !== now.get(id))
      const told = [...changedRights(before[i]!, now)]
      expect(others.filter((id) => !told.includes(id)), `${what}: what person ${i} is not told of`).toEqual([])
    }
  }
}, 120_000)

test('after a change all who are here cost one reading of the rules', async () => {
  const people: string[] = []
  for (let i = 0; i < 60; i++) {
    people.push(await t.hub.twin.createUser({ username: `here-${i}` }))
    await t.hub.twin.addGuildMember({ userId: people[i]!, guildId: guildId() })
  }
  await Promise.all(people.map((id) => t.hub.access.peers(id)))
  let asked = 0
  const all = StatementSync.prototype.all
  vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args) {
    if (!/^PRAGMA/i.test(this.sourceSQL)) asked++
    return all.apply(this, args)
  })
  t.hub.access.invalidate()
  const views = await Promise.all(people.map(async (id) => [await t.hub.access.view(id), await t.hub.access.peers(id), await t.hub.access.listedChannels(id)] as const))
  expect(asked).toBeLessThan(10)
  expect(new Set(views.map(([view]) => view.listed)).size).toBe(1)
  expect(new Set(views.map(([, peers]) => peers)).size).toBe(1)
  expect(new Set(views.map(([, , listed]) => listed)).size).toBe(1)
})

test('who is in a server is never older than the database, whoever wrote to it and however', async () => {
  const { members, prisma } = t.hub.twin, outside = new DatabaseSync(t.paths.twinDb)
  const userId = await t.hub.twin.createUser({ username: 'comes-and-goes' }), where = { guildId_userId: { guildId: guildId(), userId } }
  const his = async () => [(await members.of(userId)).map((m) => m.roles), (await members.in([guildId()])).has(userId)]
  try {
    expect(await his()).toEqual([[], false])
    await prisma.guildMember.create({ data: { guildId: guildId(), userId } })
    expect(await his()).toEqual([['[]'], true])
    await prisma.guildMember.update({ where, data: { roles: '["1"]' } })
    expect(await his()).toEqual([['["1"]'], true])
    await prisma.$transaction(async (tx) => {
      await tx.guildMember.delete({ where })
      throw new Error('not after all')
    }).catch(() => {})
    expect(await his()).toEqual([['["1"]'], true])
    outside.prepare('UPDATE "GuildMember" SET roles = ? WHERE userId = ?').run('["2"]', userId)
    expect(await his()).toEqual([['["2"]'], true])
    await prisma.guildMember.updateMany({ data: { mute: false } })
    expect(await his()).toEqual([['["2"]'], true])
    outside.prepare('DELETE FROM "GuildMember" WHERE userId = ?').run(userId)
    expect(await his()).toEqual([[], false])
  } finally { outside.close() }
})
