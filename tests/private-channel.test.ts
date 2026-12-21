// A channel made private or open again: both rules in one write or neither, for the people the page showed.
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { channelAudience } from '../src/channel-audience.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, manager: TestDevice
let guild: string, boss: string, user: string, guest: string, managers: string, picked: string, channel: string
const events: string[] = []
const list = async () => (await t.hub.store.overwrites()).get(channel) ?? []
const sees = (id: string) => t.hub.access.can(id, channel, P.VIEW_CHANNEL)
const override = (id: string, type: 0 | 1, allow: bigint, deny = 0n) => owner.json(`/client/channels/${channel}/permissions/${id}`, { method: 'PUT', json: { type, allow: String(allow), deny: String(deny) } })
// What this person's page shows, from the state the hub gave him.
async function shown(who = owner) {
  const state = await who.json('/client/state')
  const overwrites = state.channels.find((c: { id: string }) => c.id === channel).permission_overwrites
  return channelAudience({ guildId: guild, overwrites, roles: state.roles[guild], members: state.members[guild], botId: state.bot.id })
}
const ask = (on: boolean, seen: string, who = owner) => who.fetch(`/client/channels/${channel}/private`, { method: 'PUT', json: { private: on, seen } })
const role = async (name: string, permissions = 0n): Promise<string> => (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name, permissions: String(permissions) } })).id

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  guild = t.config.guildId
  boss = t.config.ownerUserId
  owner = await pairedDevice(t.hub)
  user = await t.hub.twin.createUser({ username: 'manager' })
  guest = await t.hub.twin.createUser({ username: 'guest' })
  for (const userId of [user, guest]) await t.hub.twin.addGuildMember({ guildId: guild, userId })
  picked = await role('Picked')
  managers = await role('Manager', P.MANAGE_ROLES)
  await t.hub.twin.setMemberRoles({ guildId: guild, userId: user, roles: [managers] })
  const login = 'manager@example.test'
  await t.hub.store.setProfile(user, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  manager = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await manager.pair(await t.hub.store.createPairing('synthetic', { userId: user }))
  const send = t.hub.events.send.bind(t.hub.events)
  vi.spyOn(t.hub.events, 'send').mockImplementation((event, ...rest) => { events.push(event); return send(event, ...rest) })
})
afterAll(async () => { await t?.cleanup() })
beforeEach(async () => {
  channel = (await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { type: 0, name: 'garden' } })).id
  await t.hub.twin.setMemberRoles({ guildId: guild, userId: guest, roles: [] })
  t.hub.access.invalidate()
  await t.hub.events.flush()
  events.length = 0
})

test('private: who asks keeps access and nobody else sees it, told once; open again leaves the rest as it was', async () => {
  await override(guild, 0, P.ATTACH_FILES, P.ADD_REACTIONS)
  events.length = 0
  const reply = await ask(true, await shown(manager), manager)
  expect(reply.status).toBe(200)
  const both = [
    { id: guild, type: 0, allow: String(P.ATTACH_FILES), deny: String(P.ADD_REACTIONS | P.VIEW_CHANNEL) },
    { id: user, type: 1, allow: String(P.VIEW_CHANNEL), deny: '0' },
  ].sort((a, b) => a.id.localeCompare(b.id))
  const sorted = (l: Array<{ id: string }>) => [...l].sort((a, b) => a.id.localeCompare(b.id))
  expect(sorted((await reply.json() as { permission_overwrites: Array<{ id: string }> }).permission_overwrites)).toEqual(both)
  expect(sorted(await list())).toEqual(both)
  expect([await sees(user), await sees(guest)]).toEqual([true, false])
  expect(events.filter((e) => e === 'CHANNEL_PERMISSIONS_UPDATE' || e === 'ACCESS_CHANGED')).toEqual(['CHANNEL_PERMISSIONS_UPDATE', 'ACCESS_CHANGED'])
  expect((await ask(false, await shown())).status).toBe(200)
  expect(await list()).toContainEqual({ id: guild, type: 0, allow: String(P.ATTACH_FILES), deny: String(P.ADD_REACTIONS) })
  expect(await sees(guest)).toBe(true)
})

test('a rule that says nothing any more goes', async () => {
  expect((await ask(true, await shown())).status).toBe(200)
  expect((await ask(false, await shown())).status).toBe(200)
  expect((await list()).map((o) => o.id)).toEqual([boss])
})

test('an audience that changed since the page was read is refused, and the channel stays as it was', async () => {
  await override(picked, 0, P.VIEW_CHANNEL)
  for (const change of [
    () => t.hub.twin.setMemberRoles({ guildId: guild, userId: guest, roles: [picked] }),
    () => override(guest, 1, P.VIEW_CHANNEL),
    () => role('Second admin', P.ADMINISTRATOR),
  ]) {
    const seen = await shown()
    await change()
    await t.hub.events.flush()
    const before = await list()
    expect((await ask(true, seen)).status).toBe(409)
    expect(await list()).toEqual(before)
  }
  // Nothing that lets anyone in: no reason to ask him again.
  const seen = await shown()
  await role('Decoration')
  await t.hub.events.flush()
  expect((await ask(true, seen)).status).toBe(200)
})

test('both rules or neither: a rule he may not set, a change in the last moment, a device signed out, a disk that fails', async () => {
  const stored = async (run: () => Promise<Response>) => {
    const before = await list()
    const { status } = await run()
    expect(await list()).toEqual(before)
    return status
  }
  // He may not view-deny what he cannot see himself, and a guest may not change anything.
  await t.hub.twin.setMemberRoles({ guildId: guild, userId: user, roles: [] })
  t.hub.access.invalidate()
  expect(await stored(async () => ask(true, await shown(manager), manager))).toBe(403)
  await t.hub.twin.setMemberRoles({ guildId: guild, userId: user, roles: [managers] })
  t.hub.access.invalidate()

  const write = t.hub.store.setOverwrites.bind(t.hub.store)
  const late = vi.spyOn(t.hub.store, 'setOverwrites')
  const other = { id: guest, type: 1 as const, allow: String(P.VIEW_CHANNEL), deny: '0' }
  late.mockImplementationOnce(async (...args) => { await t.hub.store.setOverwrite(channel, other); const done = await write(...args); await t.hub.store.setOverwrite(channel, { id: guest, remove: true }); return done })
  expect(await stored(async () => ask(true, await shown()))).toBe(409)
  late.mockImplementationOnce(async (...args) => { t.hub.access.invalidate(); return write(...args) })
  expect(await stored(async () => ask(true, await shown()))).toBe(409)
  const second = await pairedDevice(t.hub, 'closing')
  late.mockImplementationOnce(async (...args) => { await t.hub.store.revokeDevice(args[3]); return write(...args) })
  expect(await stored(async () => ask(true, await shown(second), second))).toBe(409)
  // The second of the two cannot be written.
  await t.hub.store.db.execute(`CREATE TRIGGER full_disk BEFORE INSERT ON channel_overwrites WHEN NEW.type = 1 BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  try { expect(await stored(async () => ask(true, await shown()))).toBe(500) } finally { await t.hub.store.db.execute('DROP TRIGGER full_disk') }
  expect(await sees(guest)).toBe(true)
  late.mockRestore()
})

test('only a channel he can see and manage, and only the words the hub knows', async () => {
  const seen = await shown()
  expect((await owner.fetch(`/client/channels/${channel}/private`, { method: 'PUT', json: { private: true } })).status).toBe(400)
  expect((await owner.fetch(`/client/channels/${channel}/private`, { method: 'PUT', json: { seen } })).status).toBe(400)
  expect((await ask(true, seen)).status).toBe(200)
  expect((await ask(false, await shown(), manager)).status).toBe(404)
  const thread = await t.hub.twin.simulateChannelCreate({ name: 'topic', type: 11, guildId: guild, parentId: channel })
  t.hub.access.invalidate()
  expect((await owner.fetch(`/client/channels/${thread.id}/private`, { method: 'PUT', json: { private: true, seen } })).status).toBeGreaterThanOrEqual(400)
  expect((await t.hub.store.overwrites()).get(thread.id)).toBeUndefined()
})
