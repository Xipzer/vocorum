// Moving roles in one request, as Discord's Modify Guild Role Positions: every listed role
// moves or none does, under the same rank rules as a single role. The single-role PATCH stays.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Client, GatewayIntentBits } from 'discord.js'
import { P } from '../src/access.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, manager: TestDevice
let guild: string, managerRole: string
const roles = (guildId = guild) => `/client/guilds/${guildId}/roles`
const position = async (id: string) => (await t.hub.twin.prisma.role.findUniqueOrThrow({ where: { id } })).position
const make = async (name: string, who = manager): Promise<string> => (await who.json(roles(), { method: 'POST', json: { name } })).id
const move = (body: unknown, who = manager) => who.fetch(roles(), { method: 'PATCH', json: body })

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  guild = t.config.guildId
  owner = await pairedDevice(t.hub)
  const user = await t.hub.twin.createUser({ username: 'arranger' })
  await t.hub.twin.addGuildMember({ guildId: guild, userId: user })
  managerRole = (await owner.json(roles(), { method: 'POST', json: { name: 'Manager', permissions: String(P.MANAGE_ROLES) } })).id
  await t.hub.twin.setMemberRoles({ guildId: guild, userId: user, roles: [managerRole] })
  const login = 'arranger@example.test'
  await t.hub.store.setProfile(user, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  manager = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await manager.pair(await t.hub.store.createPairing('synthetic', { userId: user }))
})
afterAll(async () => { await t?.cleanup() })

test('one request swaps two roles, and the hub answers with every role of the server', async () => {
  const orchard = await make('Orchard'), garden = await make('Garden')
  const [o, g] = [await position(orchard), await position(garden)]
  expect(o).not.toBe(g)
  const response = await move([{ id: orchard, position: g }, { id: garden, position: o }])
  expect(response.status).toBe(200)
  const list = await response.json() as Array<{ id: string; position: number }>
  expect(list.find(r => r.id === orchard)?.position).toBe(g)
  expect(list.find(r => r.id === garden)?.position).toBe(o)
  expect(list.some(r => r.id === managerRole)).toBe(true)
  expect([await position(orchard), await position(garden)]).toEqual([g, o])
})

test('a list with one role out of reach moves none of them', async () => {
  const low = await make('Low')
  const [before, top] = [await position(low), await position(managerRole)]
  for (const body of [
    [{ id: low, position: 1 }, { id: managerRole, position: 1 }],
    [{ id: low, position: 1 }, { id: (await make('High', owner)), position: 1 }],
    [{ id: low, position: top }],
  ]) expect((await move(body)).status).toBe(403)
  expect(await position(low)).toBe(before)
})

test('a malformed list is refused whole', async () => {
  const low = await make('Shape')
  const before = await position(low)
  for (const body of [
    {}, [], [{ id: low }], [{ id: low, position: 0 }], [{ id: low, position: 251 }], [{ id: low, position: 1.5 }],
    [{ id: low, position: 1 }, { id: low, position: 2 }],
    [{ id: low, position: 1 }, { id: guild, position: 2 }],
    [{ id: low, position: 1 }, { id: '1', position: 2 }],
  ]) expect([400, 404]).toContain((await move(body)).status)
  expect(await position(low)).toBe(before)
})

test('only the hub owner moves a role that controls agent access', async () => {
  const kimaki = await make('kimaki', owner), low = await make('Beside')
  expect((await owner.fetch(`${roles()}/${kimaki}`, { method: 'PATCH', json: { position: 1 } })).status).toBe(200)
  const [k, l] = [await position(kimaki), await position(low)]
  expect(k).toBeLessThan(await position(managerRole))
  expect((await move([{ id: kimaki, position: l }, { id: low, position: k }])).status).toBe(403)
  expect([await position(kimaki), await position(low)]).toEqual([k, l])
})

test('the single-role PATCH of older shells still moves one role', async () => {
  const one = await make('Single'), two = await make('Other')
  const target = await position(two)
  expect((await manager.fetch(`${roles()}/${one}`, { method: 'PATCH', json: { position: target } })).status).toBe(200)
  expect(await position(one)).toBe(target)
})

test('a bot moves roles with Discord\'s own request', async () => {
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  try {
    await ready
    const a = await make('Bot A'), b = await make('Bot B')
    const [pa, pb] = [await position(a), await position(b)]
    const server = await bot.guilds.fetch(guild)
    await server.roles.setPositions([{ role: a, position: pb }, { role: b, position: pa }])
    expect([await position(a), await position(b)]).toEqual([pb, pa])
  } finally { await bot.destroy() }
})
