// What one piece of news and one start cost the hub in a server of many people (tests/large-kit.ts): not something for each of them
// again. Counted, not timed: the same on every computer.
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { TestDevice, memberDevice } from './helpers.ts'
import { startLarge } from './large-kit.ts'

type State = { users: Array<{ id: string; color: number | null; bio?: string; pending?: true }>; members: Record<string, Array<{ user_id: string; nick: string | null; roles: string[] }>>; channels: Array<{ id: string; permissions: string }> }
let t: Awaited<ReturnType<typeof startLarge>>, one: Awaited<ReturnType<typeof memberDevice>>, two: typeof one
beforeAll(async () => {
  t = await startLarge({ groups: 4, channels: 40, threads: 60, open: 20, people: 700, here: 80, emoji: 3, pins: 5, messages: 400, behind: 40, pictures: 2 })
  one = await memberDevice(t.hub, 'one-more')
  two = await memberDevice(t.hub, 'and-another')
  // Some who can be told have an app, of all who are in the server.
  for (const userId of t.of.people.slice(0, 80)) await t.hub.store.createDevice('phone', userId, 'app')
}, 120_000)
afterEach(() => void vi.restoreAllMocks())
afterAll(async () => void (await t?.cleanup()))
const state = (who: TestDevice) => who.json<State>('/client/state')

/** What the databases are asked while `work` runs, and how many rows they give. */
async function asked(work: () => Promise<unknown>) {
  const count = { questions: 0, rows: 0 }, all = StatementSync.prototype.all
  vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args) {
    const found = all.apply(this, args)
    count.questions++
    count.rows += found.length
    return found
  })
  await work()
  vi.restoreAllMocks()
  return count
}

test('a message to everybody asks nothing for each of them', async () => {
  const say = async (content: string) => {
    await t.hub.twin.simulateUserMessage({ channelId: t.of.chat, userId: t.of.people[3]!, content })
    await t.hub.events.flush()
    await t.hub.notifications.flush()
  }
  await say('the first makes what is kept')
  const { questions, rows } = await asked(() => say('and this one finds it'))
  expect(questions).toBeLessThan(120)
  expect(rows).toBeLessThan(t.size.people / 2)
}, 60_000)

test('the start of somebody else reads the people of the server no second time', async () => {
  await state(one.device)
  const { rows } = await asked(() => state(two.device))
  expect(rows).toBeLessThan(t.size.people)
}, 60_000)

test('and each still gets everybody as they are now, whoever changed them and how', async () => {
  const { prisma } = t.hub.twin, guildId = t.of.guildId, [him, her, gone] = [t.of.people[5]!, t.of.people[6]!, t.of.people[7]!]
  const seen = async (who: TestDevice) => {
    const s = await state(who), member = (id: string) => s.members[guildId]!.find((m) => m.user_id === id), user = (id: string) => s.users.find((u) => u.id === id)
    return { nick: member(him)?.nick, roles: member(him)?.roles, color: user(her)?.color, bio: user(her)?.bio, pending: user(her)?.pending, gone: Boolean(member(gone) ?? user(gone)) }
  }
  const both = async () => { const [a, b] = await Promise.all([seen(one.device), seen(two.device)]); expect(b).toEqual(a); return a }
  const first = await both()
  expect(first).toMatchObject({ color: null, gone: true })
  await prisma.guildMember.update({ where: { guildId_userId: { guildId, userId: him } }, data: { nick: 'Another Name', roles: JSON.stringify([t.of.roles[1]]) } })
  await t.hub.store.setProfile(her, { color: 0x123456, bio: 'a word of her own' })
  await prisma.guildMember.delete({ where: { guildId_userId: { guildId, userId: gone } } })
  expect(await both()).toEqual({ ...first, nick: 'Another Name', roles: [t.of.roles[1]], color: 0x123456, bio: 'a word of her own', gone: false })
  // A command of the hub's own writes beside it, in a process of its own.
  const hub = new DatabaseSync(t.paths.hubDb), twin = new DatabaseSync(t.paths.twinDb)
  hub.prepare('UPDATE profiles SET bio = NULL, color = NULL WHERE user_id = ?').run(her)
  twin.prepare('UPDATE "GuildMember" SET nick = NULL WHERE "userId" = ?').run(him)
  hub.close()
  twin.close()
  expect(await both()).toEqual({ ...first, nick: null, roles: [t.of.roles[1]], gone: false })
}, 60_000)

test('what each may do there stays his own', async () => {
  const channel = t.of.channels[1]!
  const bits = async (who: TestDevice) => BigInt((await state(who)).channels.find((c) => c.id === channel)?.permissions ?? '0')
  expect([await bits(one.device), await bits(two.device)].map((b) => (b & P.SEND_MESSAGES) !== 0n)).toEqual([true, true])
  await t.hub.store.setOverwrite(channel, { id: two.userId, type: 1, allow: '0', deny: String(P.SEND_MESSAGES) })
  t.hub.access.invalidate()
  expect([await bits(one.device), await bits(two.device)].map((b) => (b & P.SEND_MESSAGES) !== 0n)).toEqual([true, false])
}, 60_000)
