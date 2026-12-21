// Bulk channel moves (PATCH /client/guilds/:id/channels) from two people at once. Each request lands
// whole, in the order its guild gives it a turn, and is checked again on that turn. A failed write or
// a permission lost while it waited leaves nothing of it behind, in storage or on any socket.

import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { P } from '../src/access.ts'
import { memberDevice, pairedDevice, startTestHub, TestDevice } from './helpers.ts'

type Row = { id: string; position: number; parent_id: string | null }
type Move = { id: string; position?: number; parent_id?: string | null }

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let manager: TestDevice
let userId: string
let roleId: string
let guild: string
let path: string
let group: string
let other: string
let hidden: string
let restricted: string
let reader: DatabaseSync
const letters = ['A', 'B', 'C', 'D'] as const
const ids = new Map<string, string>()
const sockets: Array<{ ws: WebSocket; seen: string[] }> = []
// A to D as broadcast by the Twin, with the positions another connection reads at that moment.
const broadcasts: Array<{ code: string; stored: number[] }> = []
const ORIGINAL = [0, 1, 2, 3]

const id = (letter: string) => ids.get(letter)!
const name = (channel: string) => [...ids].find(([, v]) => v === channel)?.[0] ?? channel
const code = (row: { id: string; position: number }) => `${name(row.id)}${row.position}`
const order = (sequence: string) => [...sequence].map((letter, position) => ({ id: id(letter), position }))
const positions = (sequence: string) => letters.map((letter) => sequence.indexOf(letter))

// What another connection to the Twin database sees: only committed rows.
function stored() {
  const rows = reader.prepare('SELECT id, position FROM Channel WHERE id IN (?, ?, ?, ?)').all(...letters.map(id)) as Array<{ id: string; position: number }>
  return letters.map((letter) => Number(rows.find((row) => row.id === id(letter))!.position))
}

async function listed(device: TestDevice) {
  const state = await device.json<{ channels: Row[] }>('/client/state')
  return letters.map((letter) => state.channels.find((c) => c.id === id(letter))!.position)
}

async function send(device: TestDevice, body: unknown, url = path) {
  const response = await device.fetch(url, { method: 'PATCH', json: body })
  const json = (await response.json()) as { channels?: Row[]; error?: string }
  return { status: response.status, rows: (json.channels ?? []).map(code), error: json.error, channels: json.channels }
}

// The broadcasts since the last call. Both people's sockets got exactly these, in this order.
async function take() {
  await t.hub.events.flush()
  for (const { ws } of sockets) {
    const pong = once(ws, 'pong')
    ws.ping()
    await pong
  }
  const taken = broadcasts.splice(0)
  for (const socket of sockets) expect(socket.seen.splice(0)).toEqual(taken.map((b) => b.code))
  return taken
}

async function reset() {
  vi.restoreAllMocks()
  await send(owner, letters.map((letter, position) => ({ id: id(letter), position, parent_id: group })))
  await take()
  expect(stored()).toEqual(ORIGINAL)
}

// Stops requests at their guild's turn, so two can be made to meet there.
function turns() {
  const twin = t.hub.twin
  let entered = 0
  const waiting: Array<() => void> = []
  const enter = twin.setChannelPositions.bind(twin)
  vi.spyOn(twin, 'setChannelPositions').mockImplementation((guildId, moves, authorize) => {
    const work = enter(guildId, moves, authorize)
    entered++
    for (const resolve of waiting.splice(0)) resolve()
    return work
  })
  let pause: { after: number; release: Promise<void>; reached: () => void } | undefined
  const requireDevice = t.hub.auth.requireDevice.bind(t.hub.auth)
  // A request's turn starts by checking its session again: the first such check after it entered.
  vi.spyOn(t.hub.auth, 'requireDevice').mockImplementation(async (req) => {
    const p = pause
    if (p && entered > p.after) {
      pause = undefined
      p.reached()
      await p.release
    }
    return requireDevice(req)
  })
  const until = (mark: Promise<void>, work: Promise<unknown>) =>
    Promise.race([mark, work.then(() => { throw new Error('The request finished before it reached the point to stop at') })])
  return {
    // Holds a request once the guild has given it its turn, before it reads or writes anything.
    async hold<T>(start: () => Promise<T>) {
      const release = Promise.withResolvers<void>()
      const reached = Promise.withResolvers<void>()
      pause = { after: entered, release: release.promise, reached: reached.resolve }
      const work = start()
      await until(reached.promise, work)
      return { work, release: () => release.resolve() }
    },
    // Starts a request and returns once it waits for its guild.
    async queue<T>(start: () => Promise<T>) {
      const mark = Promise.withResolvers<void>()
      waiting.push(mark.resolve)
      const work = start()
      await until(mark.promise, work)
      return { work }
    },
  }
}

// The permission checks run inside the write transaction, with what another connection read then.
function insideChecks() {
  const seen: Array<{ stored: number[]; broadcasts: number }> = []
  const isCurrent = t.hub.access.isCurrent.bind(t.hub.access)
  vi.spyOn(t.hub.access, 'isCurrent').mockImplementation((view) => {
    const caller = new Error().stack!.split('\n').slice(1).find((line) => !/node_modules|settings-reorder\.test/.test(line)) ?? ''
    if (caller.includes('src/settings.ts')) seen.push({ stored: stored(), broadcasts: broadcasts.length })
    return isCurrent(view)
  })
  return seen
}

beforeAll(async () => {
  t = await startTestHub()
  reader = new DatabaseSync(t.paths.twinDb, { readOnly: true })
  owner = await pairedDevice(t.hub, 'phone')
  ;({ device: manager, userId } = await memberDevice(t.hub, 'sam'))
  guild = `/client/guilds/${t.config.guildId}`
  path = `${guild}/channels`
  const create = async (body: Record<string, unknown>) => (await owner.json<{ id: string }>(path, { method: 'POST', json: body })).id
  group = await create({ type: 4, name: 'First' })
  other = await create({ type: 4, name: 'Second' })
  hidden = await create({ type: 4, name: 'Third', permission_overwrites: [{ id: userId, type: 1, deny: String(P.VIEW_CHANNEL) }] })
  for (const [position, letter] of letters.entries()) ids.set(letter, await create({ name: `room-${letter.toLowerCase()}`, parent_id: group, position }))
  restricted = await create({ name: 'restricted', parent_id: other, position: 0, permission_overwrites: [{ id: userId, type: 1, deny: String(P.MANAGE_CHANNELS) }] })
  roleId = (await owner.json<{ id: string }>(`${guild}/roles`, { method: 'POST', json: { name: 'Organiser', permissions: String(P.MANAGE_CHANNELS) } })).id
  await owner.json(`${guild}/members/${userId}/roles`, { method: 'PUT', json: { roles: [roleId] } })
  t.hub.twin.observeDispatches((event, data) => {
    const row = data as { id?: string; position?: number }
    if (event === 'CHANNEL_UPDATE' && row.id && letters.some((letter) => id(letter) === row.id)) broadcasts.push({ code: code(row as Row), stored: stored() })
  })
  for (const device of [owner, manager]) {
    const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin } })
    const socket = { ws, seen: [] as string[] }
    ws.on('message', (data) => {
      const { t: event, d } = JSON.parse(String(data)) as { t: string; d: Row }
      if (event === 'CHANNEL_UPDATE' && letters.some((letter) => id(letter) === d.id)) socket.seen.push(code(d))
    })
    sockets.push(socket)
    await once(ws, 'open')
  }
  await take()
})

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(async () => {
  for (const { ws } of sockets) ws.terminate()
  reader?.close()
  await t?.cleanup()
})

test('two complete orders sent together land one after the other, never mixed', async () => {
  for (const [first, second, replies] of [
    ['ACBD', 'ABDC', [['C1', 'B2'], ['B1', 'D2', 'C3']]],
    ['BADC', 'CDAB', [['B0', 'A1', 'D2', 'C3'], ['C0', 'D1', 'A2', 'B3']]],
  ] as const) {
    await reset()
    const { hold, queue } = turns()
    const checks = insideChecks()
    const held = await hold(() => send(owner, order(first)))
    let queued: { work: Promise<Awaited<ReturnType<typeof send>>> } | undefined
    try {
      queued = await queue(() => send(manager, order(second)))
      // Both passed their first checks. Nothing is written or told yet.
      expect(stored()).toEqual(ORIGINAL)
      expect(await listed(owner)).toEqual(ORIGINAL)
      expect(await listed(manager)).toEqual(ORIGINAL)
    } finally {
      held.release()
    }
    const answers = [await held.work, await queued!.work]
    expect(answers.map((a) => [a.status, a.rows])).toEqual([[200, replies[0]], [200, replies[1]]])
    // Each batch was compared with the rows as the one before left them, and wrote last.
    expect(stored()).toEqual(positions(second))
    expect(await listed(manager)).toEqual(positions(second))
    const told = await take()
    expect(told.map((b) => b.code)).toEqual([...replies[0], ...replies[1]])
    // Every broadcast went out after its whole batch was committed.
    expect(told.map((b) => b.stored)).toEqual([...replies[0].map(() => positions(first)), ...replies[1].map(() => positions(second))])
    // Inside each transaction, after its writes, another connection still read the order before it.
    expect(checks).toEqual([
      { stored: ORIGINAL, broadcasts: 0 }, { stored: ORIGINAL, broadcasts: 0 },
      { stored: positions(first), broadcasts: replies[0].length }, { stored: positions(first), broadcasts: replies[0].length },
    ])
  }
})

test('a failed write leaves no row and no broadcast, and the next request still gets its turn', async () => {
  await reset()
  const db = t.hub.twin.prisma
  // The second of C1, B2 is refused after C1 was written.
  await db.$executeRawUnsafe(`CREATE TRIGGER refuse_b BEFORE UPDATE ON Channel WHEN NEW.id = '${id('B')}' AND NEW.position = 2 BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  try {
    const failed = await send(manager, order('ACBD'))
    expect([failed.status, failed.error, failed.channels]).toEqual([500, 'Internal error', undefined])
    expect(stored()).toEqual(ORIGINAL)
    expect(await take()).toEqual([])

    const { hold, queue } = turns()
    const held = await hold(() => send(owner, order('ACBD')))
    let queued: { work: Promise<Awaited<ReturnType<typeof send>>> } | undefined
    try {
      queued = await queue(() => send(manager, order('ABDC')))
    } finally {
      held.release()
    }
    expect((await held.work).status).toBe(500)
    expect((await queued!.work).rows).toEqual(['D2', 'C3'])
    expect(stored()).toEqual(positions('ABDC'))
    expect((await take()).map((b) => b.code)).toEqual(['D2', 'C3'])
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS refuse_b')
  }
})

test('permissions that change while a request waits are checked again on its turn', async () => {
  const spare = (await owner.json<{ id: string }>(path, { method: 'POST', json: { name: 'spare', parent_id: other, position: 1 } })).id
  const laptop = new TestDevice(t.hub, { 'tailscale-user-login': manager.tailscaleLogin })
  await laptop.pair(await t.hub.store.createPairing('laptop', { userId }))
  const laptopId = (await laptop.json<{ devices: Array<{ id: string; current: boolean }> }>('/client/devices')).devices.find((d) => d.current)!.id
  const overwrite = (channel: string, deny: bigint | null) => owner.json(`/client/channels/${channel}/permissions/${userId}`,
    deny === null ? { method: 'DELETE' } : { method: 'PUT', json: { type: 1, allow: '0', deny: String(deny) } })
  const roles = (list: string[]) => owner.json(`${guild}/members/${userId}/roles`, { method: 'PUT', json: { roles: list } })
  // Every entry these name is unchanged by the time its turn comes, except where it says.
  const cases: Array<[string, TestDevice, Move[], () => Promise<unknown>, () => Promise<unknown>, number]> = [
    ['Manage Channels removed', manager, order('ABDC'), () => roles([]), () => roles([roleId]), 403],
    ['denied on an unchanged entry', manager, order('ACBD'), () => overwrite(id('C'), P.MANAGE_CHANNELS), () => overwrite(id('C'), null), 403],
    ['an unchanged entry hidden', manager, order('ACBD'), () => overwrite(id('D'), P.VIEW_CHANNEL), () => overwrite(id('D'), null), 404],
    ['its category no longer managed', manager, [{ id: id('B'), parent_id: other, position: 1 }], () => overwrite(other, P.MANAGE_CHANNELS), () => overwrite(other, null), 400],
    ['an unchanged entry deleted', manager, [...order('ABDC'), { id: spare, position: 1 }], () => owner.json(`/client/channels/${spare}`, { method: 'DELETE' }), async () => {}, 404],
    ['its device signed out', laptop, order('ABDC'), () => manager.json(`/client/devices/${laptopId}`, { method: 'DELETE' }), async () => {}, 401],
  ]
  for (const [label, device, body, change, restore, status] of cases) {
    await reset()
    const { hold, queue } = turns()
    const held = await hold(() => send(owner, order('ACBD')))
    let queued: { work: Promise<Awaited<ReturnType<typeof send>>> } | undefined
    try {
      queued = await queue(() => send(device, body))
      await change()
    } finally {
      held.release()
    }
    expect((await held.work).rows, label).toEqual(['C1', 'B2'])
    const refused = await queued!.work
    expect([refused.status, refused.channels], label).toEqual([status, undefined])
    expect(stored(), label).toEqual(positions('ACBD'))
    expect((await take()).map((b) => b.code), label).toEqual(['C1', 'B2'])
    await restore()
  }
})

test('the request format and its answers are unchanged', async () => {
  await reset()
  const refusals: Array<[unknown, number]> = [
    [{ id: id('A'), position: 0 }, 400],
    [[{ id: id('B'), position: 0 }, { id: id('A'), position: 10_001 }], 400],
    [[{ id: id('B'), position: 0 }, { id: id('A'), position: 1.5 }], 400],
    [[{ id: id('B'), position: 0 }, { id: id('A'), parent_id: id('C') }], 400],
    [[{ id: id('B'), position: 0 }, { id: id('A'), parent_id: hidden }], 400],
    [[{ id: id('B'), position: 0 }, { id: restricted, position: 0 }], 403],
    [[{ id: id('B'), position: 0 }, { id: hidden, position: 3 }], 404],
    [[{ id: id('B'), position: 0 }, { id: '987', position: 3 }], 404],
    [Array.from({ length: 501 }, () => ({ id: id('B'), position: 0 })), 400],
  ]
  for (const [body, status] of refusals) expect((await send(manager, body)).status).toBe(status)
  expect(stored()).toEqual(ORIGINAL)
  expect(await take()).toEqual([])

  // Nothing to change: an empty answer and no broadcast.
  expect((await send(manager, order('ABCD'))).rows).toEqual([])
  expect((await send(manager, [{ id: id('A') }, { id: id('B'), parent_id: group, position: 1 }])).rows).toEqual([])
  expect(await take()).toEqual([])

  // Gaps, ties, a parent alone, detaching, and a category's parent ignored.
  expect((await send(manager, [{ id: id('D'), position: 9 }])).rows).toEqual(['D9'])
  expect((await send(manager, [{ id: id('D'), position: 1 }])).rows).toEqual(['D1'])
  expect(stored()).toEqual([0, 1, 2, 1])
  for (const parent of [other, null, group]) {
    const moved = await send(manager, [{ id: id('B'), parent_id: parent }])
    expect(moved.channels?.map((c) => [code(c), c.parent_id])).toEqual([['B1', parent]])
  }
  const category = await send(manager, [{ id: group, position: 5, parent_id: other }])
  expect(category.channels?.map((c) => [c.position, c.parent_id])).toEqual([[5, null]])
  await send(owner, [{ id: group, position: 0 }])
  expect((await take()).map((b) => b.code)).toEqual(['D9', 'D1', 'B1', 'B1', 'B1'])

  // A repeated id: each entry compared with the row as the request began, written in order.
  await reset()
  const repeated = await send(manager, [{ id: id('B'), position: 3, parent_id: other }, { id: id('B'), position: 1 }, { id: id('B'), position: 4, parent_id: group }, { id: id('B'), position: 4, parent_id: group }])
  expect(repeated.channels?.map((c) => [code(c), c.parent_id])).toEqual([['B3', other], ['B4', group], ['B4', group]])
  expect((await take()).map((b) => b.code)).toEqual(['B3', 'B4', 'B4'])

  // Positions worked out from an old list still apply as sent: the server cannot know the gesture.
  await reset()
  await send(owner, order('ACBD'))
  expect((await send(manager, order('ABDC').slice(2))).rows).toEqual(['D2', 'C3'])
  expect(stored()).toEqual([0, 2, 3, 2])
  await take()
})

test('a held reorder does not hold up another guild or a single channel edit', async () => {
  const elsewhere = await t.hub.store.addGuild('Elsewhere')
  await t.hub.refreshGuilds()
  const foreign = (await owner.json<{ id: string }>(`/client/guilds/${elsewhere.id}/channels`, { method: 'POST', json: { name: 'foreign', position: 0 } })).id
  await reset()
  const { hold } = turns()
  const held = await hold(() => send(owner, order('ACBD')))
  try {
    expect((await send(owner, [{ id: foreign, position: 5 }], `/client/guilds/${elsewhere.id}/channels`)).channels?.map((c) => [c.id, c.position])).toEqual([[foreign, 5]])
    // A single channel's settings do not take the guild's turn.
    expect((await manager.json<Row>(`/client/channels/${id('D')}/settings`, { method: 'PATCH', json: { position: 7 } })).position).toBe(7)
    expect(stored()).toEqual([0, 1, 2, 7])
  } finally {
    held.release()
  }
  // The batch reads that edit on its turn and lists every entry that differs from it.
  expect((await held.work).rows).toEqual(['C1', 'B2', 'D3'])
  expect(stored()).toEqual(positions('ACBD'))
  expect((await take()).map((b) => b.code)).toEqual(['D7', 'C1', 'B2', 'D3'])
})

// A bot's bulk move (Twin REST, Modify Guild Channel Positions) shares the guild's turn and its
// transaction with a person's. Before, it read and wrote entry by entry: with the person's move
// landing between its reads of B and D, both answered success and two channels shared position 2.
test('a bot\'s bulk move waits for the guild\'s turn and lands whole', async () => {
  await reset()
  const bot = await t.hub.store.addBot('reorder-bot')
  await t.hub.reload()
  await reset()
  const botPatch = (body: unknown) => fetch(`${t.hub.localUrl}/api/v10/guilds/${t.config.guildId}/channels`, {
    method: 'PATCH', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const { hold } = turns()
  const held = await hold(() => send(owner, order('CABD')))
  // The person's transaction has begun once its checks run inside it.
  const inside = Promise.withResolvers<void>()
  const isCurrent = t.hub.access.isCurrent.bind(t.hub.access)
  vi.spyOn(t.hub.access, 'isCurrent').mockImplementation((view) => {
    const caller = new Error().stack!.split('\n').slice(1).find((line) => !/node_modules|settings-reorder\.test/.test(line)) ?? ''
    if (caller.includes('src/settings.ts')) inside.resolve()
    return isCurrent(view)
  })
  // The bot's route either waits for the guild (the person is let go once it does), or reads its
  // rows itself: then the person is let go after B, and D is read once the person's move is inside.
  const enter = Object.getPrototypeOf(t.hub.twin).setChannelPositions.bind(t.hub.twin) as typeof t.hub.twin.setChannelPositions
  vi.spyOn(t.hub.twin, 'setChannelPositions').mockImplementation((...args) => {
    const work = enter(...args)
    held.release()
    return work
  })
  const channels = t.hub.twin.prisma.channel
  const find = channels.findUnique.bind(channels)
  vi.spyOn(channels, 'findUnique').mockImplementation((async (args: { where: { id: string } }) => {
    const fromBot = new Error().stack!.includes('discord-digital-twin/src/server.ts')
    const row = await find(args as never)
    if (fromBot && args.where.id === id('B')) held.release()
    if (fromBot && args.where.id === id('D')) await inside.promise
    return row
  }) as never)
  const botStatus = (await botPatch(order('ABDC'))).status
  const person = await held.work
  expect([person.status, botStatus]).toEqual([200, 204])
  // The person's move first, whole, then the bot's, compared with what the person left.
  expect(stored()).toEqual(positions('ABDC'))
  expect((await take()).map((b) => b.code)).toEqual(['C0', 'A1', 'B2', 'A0', 'B1', 'D2', 'C3'])
  expect(await listed(owner)).toEqual(positions('ABDC'))
})

test('a bot\'s bulk move naming a channel of another guild writes nothing', async () => {
  await reset()
  const bot = await t.hub.store.addBot('reorder-bot-2')
  await t.hub.reload()
  await reset()
  const response = await fetch(`${t.hub.localUrl}/api/v10/guilds/${t.config.guildId}/channels`, {
    method: 'PATCH', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify([{ id: id('A'), position: 3 }, { id: '1', position: 0 }]),
  })
  expect(response.status).toBe(404)
  expect(stored()).toEqual(ORIGINAL)
  expect(await take()).toEqual([])
})
