// A thread's member list (GET /client/channels/:id/thread-members) is for everyone who may read the
// thread, as on Discord, not only for those who joined it: 19 Dec, he had joined 97 of 1,055 threads,
// so nine in ten showed "Member list unavailable". Someone who may not read the thread still gets 404.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
const guild = () => `/client/guilds/${t.config.guildId}`

async function peer(username: string) {
  const { user, code } = await owner.json(`${guild()}/invites`, { method: 'POST', json: { username } })
  const login = `${username}@example.test`
  await t.hub.store.setProfile(user.id, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  const device = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await device.pair(code)
  return { id: user.id as string, device }
}

async function thread(parentName: string, name: string) {
  const { id: parent } = await owner.json(`${guild()}/channels`, { method: 'POST', json: { name: parentName } })
  const start = await owner.json(`/client/channels/${parent}/messages`, { method: 'POST', json: { content: 'Starter' } })
  const { id } = await owner.json(`/client/channels/${parent}/messages/${start.id}/threads`, { method: 'POST', json: { name } })
  return { parent: parent as string, id: id as string }
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
}, 60_000)

afterAll(() => t?.cleanup())

test('everyone who may read a thread sees who is in it, joined or not; nobody else does', async () => {
  const joiner = await peer('joiner'), reader = await peer('reader'), outsider = await peer('outsider')
  const { parent, id } = await thread('roster_readers', 'Open plans')
  await joiner.device.json(`/client/channels/${id}/thread-members/@me`, { method: 'PUT' })
  const roster = `/client/channels/${id}/thread-members`
  const joined = [joiner.id, t.config.ownerUserId].sort()
  const read = async (device: TestDevice) => ((await device.json(roster)) as { user_ids: string[] }).user_ids.sort()
  expect(await read(joiner.device)).toEqual(joined)
  // Never joined, may read it: the same list.
  expect(await read(reader.device)).toEqual(joined)
  // May not see the channel: the thread is unknown to them.
  await owner.json(`/client/channels/${parent}/permissions/${outsider.id}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  expect((await outsider.device.fetch(roster)).status).toBe(404)
  // Someone in the list who lost the thread is not shown to the others.
  await owner.json(`/client/channels/${parent}/permissions/${joiner.id}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  expect(await read(reader.device)).toEqual([t.config.ownerUserId])
})

test('the agent that made a thread is in its list, also when the thread arrived without its members', async () => {
  const { id } = await thread('roster_maker', 'Tidy the ledger')
  const bot = t.config.botUserId
  await t.hub.twin.prisma.channel.update({ where: { id }, data: { ownerId: bot } })
  await t.hub.twin.prisma.threadMember.deleteMany({ where: { channelId: id, userId: bot } })
  const ids = ((await owner.json(`/client/channels/${id}/thread-members`)) as { user_ids: string[] }).user_ids
  expect(ids.sort()).toEqual([bot, t.config.ownerUserId].sort())
})
