// "Add a Server" and "Leave Server": the hub's half.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let friend: TestDevice
let friendId: string
beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub)
  ;({ device: friend, userId: friendId } = await memberDevice(t.hub, 'friend'))
}, 60_000)
afterAll(async () => t?.cleanup())

const ask = async (device: TestDevice, method: string, route: string, json?: unknown) => {
  const res = await device.fetch(route, { method, ...(json !== undefined && { json }) })
  return { status: res.status, body: (await res.json().catch(() => null)) as any }
}

test('the owner makes a server once, with a #general and no machine in it', async () => {
  const bot = await t.hub.store.addBot('desk-pc')
  await t.hub.reload()
  const made = await ask(owner, 'POST', '/client/guilds', { name: '  Garden  ', attempt: 'press-1' })
  expect(made).toMatchObject({ status: 200, body: { name: 'Garden' } })
  expect((await ask(owner, 'POST', '/client/guilds', { name: 'Garden', attempt: 'press-1' })).body).toEqual(made.body)
  expect((await ask(owner, 'POST', '/client/guilds', { name: 'Other', attempt: 'press-1' })).status).toBe(409)
  const state = (await ask(owner, 'GET', '/client/state')).body
  expect(state.features).toContain('make-server')
  expect(state.guilds.filter((g: { name: string }) => g.name === 'Garden').map((g: { id: string }) => g.id)).toEqual([made.body.id])
  expect((await t.hub.twin.prisma.channel.findMany({ where: { guildId: made.body.id } })).map((c) => c.name)).toEqual(['general'])
  const sees = async (guild: string) => (await fetch(`${t.hub.localUrl}/api/v10/guilds/${guild}/channels`, { headers: { authorization: `Bot ${bot.clientId}:${bot.secret}` } })).ok
  expect([await sees(t.config.guildId), await sees(made.body.id)]).toEqual([true, false])
  // Machines are put into a server by its name: a second one of that name is refused.
  expect(await ask(owner, 'POST', '/client/guilds', { name: 'gardeN', attempt: 'press-2' })).toMatchObject({ status: 409 })
  expect((await t.hub.store.listGuilds()).filter((g) => g.name.toLowerCase() === 'garden')).toHaveLength(1)
  // The name is taken, for a new one and for a rename.
  for (const [method, route] of [['POST', '/client/guilds'], ['PATCH', `/client/guilds/${t.config.guildId}`]] as const) {
    expect(await ask(owner, method, route, { name: 'garden' })).toMatchObject({ status: 409, body: { error: 'There is already a server with this name.' } })
  }
  expect((await ask(owner, 'PATCH', `/client/guilds/${made.body.id}`, { name: 'Garden' })).status).toBe(200)
  for (const name of ['', '   ', 5, 'x'.repeat(101)]) expect((await ask(owner, 'POST', '/client/guilds', { name })).status).toBe(400)
})

test('nobody but the owner makes one, and the owner cannot leave; who leaves keeps no place for it', async () => {
  expect((await ask(friend, 'POST', '/client/guilds', { name: 'Mine' })).status).toBe(403)
  expect((await ask(friend, 'GET', '/client/state')).body.features).not.toContain('make-server')
  const { id } = (await ask(owner, 'POST', '/client/guilds', { name: 'Shared' })).body
  await t.hub.twin.addGuildMember({ guildId: id, userId: friendId })
  t.hub.access.invalidate()
  await t.hub.store.changeServerOrder(friendId, () => [id, t.config.guildId])
  expect((await ask(owner, 'DELETE', `/client/guilds/${id}/members/${t.config.ownerUserId}`)).status).toBe(403)
  expect((await ask(friend, 'DELETE', `/client/guilds/${id}/members/${friendId}`)).status).toBe(200)
  expect((await ask(friend, 'GET', '/client/state')).body.guilds.map((g: { id: string }) => g.id)).not.toContain(id)
  await expect.poll(async () => (await t.hub.store.serverOrder(friendId)).items).toEqual([t.config.guildId])
})
