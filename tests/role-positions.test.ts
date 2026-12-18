// Moving roles in one request, as Discord's Modify Guild Role Positions: every listed role
// moves or none does, under the same rank rules as a single role. The single-role PATCH stays.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Client, GatewayIntentBits } from 'discord.js'
import { P } from '../src/access.ts'
import { placeRoles } from '../vendor/discord-digital-twin/src/role-order.ts'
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

// Positions stay one strict order, as Discord's: a partial list or two reorders at once renumber the
// rest instead of leaving two roles on one position (where rank and list order would disagree).
const strict = async () => {
  const all = await t.hub.twin.prisma.role.findMany({ where: { guildId: guild } })
  const taken = all.filter(r => r.id !== guild).map(r => r.position)
  return new Set(taken).size === taken.length
}

test('a partial list renumbers the rest, so no two roles share a position', async () => {
  const lower = await make('Partial lower'), upper = await make('Partial upper')
  const at = await position(lower)
  expect((await move([{ id: upper, position: at }])).status).toBe(200)
  expect(await position(upper)).toBe(at)
  expect(await position(lower)).toBe(at + 1)
  expect(await strict()).toBe(true)
})

test('two reorders at once over a shared role still leave a strict order', async () => {
  const a = await make('Shared a'), b = await make('Shared b'), c = await make('Shared c')
  const [pa, pb, pc] = [await position(a), await position(b), await position(c)]
  const answers = await Promise.all([move([{ id: a, position: pb }, { id: b, position: pa }]), move([{ id: b, position: pc }, { id: c, position: pb }])])
  expect(answers.map(r => r.status)).toEqual([200, 200])
  expect(await strict()).toBe(true)
})

test('a list that puts two roles on one position is refused', async () => {
  const a = await make('Same spot a'), b = await make('Same spot b')
  const at = await position(a)
  expect((await move([{ id: a, position: at }, { id: b, position: at }])).status).toBe(400)
})

test('a bot\'s list with a role twice is refused, as Discord refuses a malformed list', async () => {
  const minted = await t.hub.store.addBot('studio')
  await t.hub.reload()
  const x = await make('Twice'), before = await position(x)
  const response = await fetch(`${t.hub.localUrl}/api/v10/guilds/${guild}/roles`, { method: 'PATCH', headers: { authorization: `Bot ${minted.clientId}:${minted.secret}`, 'content-type': 'application/json' }, body: JSON.stringify([{ id: x, position: 1 }, { id: x, position: 7 }]) })
  expect(response.status).toBe(400)
  expect(await position(x)).toBe(before)
})

// batch340 R1: a number in a gap (every delete used to leave one) must still be read as a number. A
// role sent to a number below the actor's top role ends below it, whatever the gaps and ties.
const order = async () => (await t.hub.twin.prisma.role.findMany({ where: { guildId: guild } })).filter(r => r.id !== guild).sort((a, b) => a.position - b.position).map(r => r.position)
// A gap of `size` laid out in the database, just under a role (a delete used to leave one there).
const gapUnder = async (id: string, size: number) => {
  const top = await position(id)
  const above = await t.hub.twin.prisma.role.findMany({ where: { guildId: guild, position: { gte: top } } })
  for (const r of above.sort((a, b) => b.position - a.position)) await t.hub.twin.prisma.role.update({ where: { id: r.id }, data: { position: r.position + size } })
}

test('deleting a role numbers the rest again, so no gap is left', async () => {
  const a = await make('Delete a'), b = await make('Delete b'), c = await make('Delete c')
  expect((await manager.fetch(`${roles()}/${b}`, { method: 'DELETE' })).status).toBe(200)
  const numbers = await order()
  expect(numbers).toEqual(numbers.map((_, i) => i + 1))
  expect(Math.abs(await position(a) - await position(c))).toBe(1)
})

test('with a gap under the manager, a move to a number in it stays below the manager', async () => {
  const x = await make('Gap X'), a = await make('Gap A')
  await gapUnder(managerRole, 3)
  const top = await position(managerRole)
  expect((await move([{ id: x, position: top - 1 }])).status).toBe(200)
  expect(await position(x)).toBeLessThan(await position(managerRole))
  expect(await position(a)).toBeLessThan(await position(managerRole))
  expect(await strict()).toBe(true)
})

test('after deletes, neighbour swaps of the manager\'s own roles keep them all below him', async () => {
  // The deleted roles are under the three, where a gap shifts every number above it.
  const gone = [await make('Swap gone 1'), await make('Swap gone 2')]
  const [a, b, c] = [await make('Swap a'), await make('Swap b'), await make('Swap c')]
  for (const id of gone) expect((await manager.fetch(`${roles()}/${id}`, { method: 'DELETE' })).status).toBe(200)
  const lowest = (await Promise.all([a, b, c].map(async id => ({ id, at: await position(id) })))).sort((x, y) => x.at - y.at)[0]!.id
  await gapUnder(lowest, 2)
  for (const [one, two] of [[a, b], [b, c], [a, c]]) {
    const [p1, p2] = [await position(one!), await position(two!)]
    expect((await move([{ id: one, position: p2 }, { id: two, position: p1 }])).status).toBe(200)
    // The pair trades places; the gap below closes, so the numbers themselves may come down.
    expect(Math.sign(await position(one!) - await position(two!))).toBe(Math.sign(p2 - p1))
  }
  const top = await position(managerRole)
  for (const id of [a, b, c]) expect(await position(id!)).toBeLessThan(top)
  expect(await strict()).toBe(true)
})

test('a bot\'s move to a number in a gap is read as a number too', async () => {
  const minted = await t.hub.store.addBot('gapbot')
  await t.hub.reload()
  const x = await make('Bot gap X'), y = await make('Bot gap Y')
  await gapUnder(managerRole, 4)
  const top = await position(managerRole)
  const response = await fetch(`${t.hub.localUrl}/api/v10/guilds/${guild}/roles`, { method: 'PATCH', headers: { authorization: `Bot ${minted.clientId}:${minted.secret}`, 'content-type': 'application/json' }, body: JSON.stringify([{ id: x, position: top - 1 }]) })
  expect(response.status).toBe(200)
  expect(await position(x)).toBeGreaterThan(await position(y))
  expect(await position(x)).toBeLessThan(await position(managerRole))
})

// batch340 R2: an older shell's single-role PATCH is one move, renumbered like a list.
test('the single-role PATCH into a gap or onto a tie leaves a strict order below the manager', async () => {
  const one = await make('Single gap'), two = await make('Single tie')
  await gapUnder(managerRole, 3)
  const top = await position(managerRole)
  expect((await manager.fetch(`${roles()}/${one}`, { method: 'PATCH', json: { position: top - 1 } })).status).toBe(200)
  expect(await position(one)).toBeLessThan(await position(managerRole))
  expect((await manager.fetch(`${roles()}/${two}`, { method: 'PATCH', json: { position: await position(one), name: 'Single tie renamed' } })).status).toBe(200)
  expect(await strict()).toBe(true)
  expect((await t.hub.twin.prisma.role.findUniqueOrThrow({ where: { id: two } })).name).toBe('Single tie renamed')
  for (const id of [one, two]) expect(await position(id)).toBeLessThan(await position(managerRole))
})

test('the review trace: X sent to 10 under Manager at 11, with 8 and 9 empty, ends under Manager', () => {
  const roles = [{ id: 'g', position: 0 }, { id: 'x', position: 6 }, { id: 'a', position: 7 }, { id: 'b', position: 10 }, { id: 'm', position: 11 }]
  const next = placeRoles(roles, 'g', [{ id: 'x', position: 10 }])
  expect(next.get('x')).toBeLessThan(next.get('m')!)
  expect([...next].sort((p, q) => p[1] - q[1]).map(([id]) => id)).toEqual(['a', 'b', 'x', 'm'])
})

test('a result the check refuses is not written: the reorder is one transaction', async () => {
  const a = await make('Checked a'), b = await make('Checked b')
  const [pa, pb] = [await position(a), await position(b)]
  await expect(t.hub.twin.setRolePositions({ guildId: guild, positions: [{ id: a, position: pb }, { id: b, position: pa }], check: () => { throw new Error('refused') } })).rejects.toThrow('refused')
  expect([await position(a), await position(b)]).toEqual([pa, pb])
})

// batch350 R1: a delete that renumbers between the rank checks and the reorder's transaction moves
// the manager's own role down. The result check reads his rank inside the transaction, from his
// roles, so the role he moves still ends below him.
test('a delete wedged before the reorder\'s transaction cannot leave a role above the manager', async () => {
  const x = await make('Wedge X'), d = await make('Wedge D')
  const top = await position(managerRole)
  const twin = t.hub.twin
  const original = twin.setRolePositions.bind(twin)
  let deleted: number | undefined
  twin.setRolePositions = async (args) => {
    twin.setRolePositions = original
    deleted = (await manager.fetch(`${roles()}/${d}`, { method: 'DELETE' })).status
    return original(args)
  }
  try {
    const response = await move([{ id: x, position: top - 1 }])
    expect(deleted).toBe(200)
    expect([200, 403]).toContain(response.status)
    expect(await position(x)).toBeLessThan(await position(managerRole))
  } finally { twin.setRolePositions = original }
})
