// The order of his servers and their folders, as Discord's (src/server-order.ts): steps, what a second device does
// at the same time, and what the hub keeps and tells whom.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { WebSocket } from 'ws'
import { afterStep, readItems, readStep, serversOf, shownOrder, withServers, type ServerItem, type ServerStep } from '../src/server-order.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

const F = 'faaaaaaaa', G = 'fbbbbbbbb'
const folder = (id: string, ...servers: string[]): ServerItem => ({ id, name: null, color: null, servers })
const run = (items: ServerItem[], ...steps: ServerStep[]) => steps.reduce<readonly ServerItem[]>(afterStep, items)

test('a server goes before or after another, and into and out of a folder', () => {
  expect(run(['1', '2', '3'], { move: '3', side: 'before', of: '1', in: null })).toEqual(['3', '1', '2'])
  expect(run(['1', '2', '3'], { move: '1', side: 'after', of: '2', in: null })).toEqual(['2', '1', '3'])
  expect(run(['1', folder(F, '2', '3')], { move: '1', side: 'after', of: '2', in: F })).toEqual([folder(F, '2', '1', '3')])
  expect(run(['1', folder(F, '2', '3')], { move: '3', side: 'before', of: '1', in: null })).toEqual(['3', '1', folder(F, '2')])
  expect(run(['1', folder(F, '2', '3')], { move: '2', side: 'after', of: '3', in: F })).toEqual(['1', folder(F, '3', '2')])
  expect(run(['1', folder(F, '2', '3')], { move: '1', into: F })).toEqual([folder(F, '2', '3', '1')])
  expect(run(['1', '2', folder(F, '3')], { move: F, side: 'before', of: '1', in: null })).toEqual([folder(F, '3'), '1', '2'])
})

test('one server on another makes a folder where that one stood; the last one out takes the folder with it', () => {
  const made = run(['1', '2', '3'], { group: '1', with: '3', folder: F })
  expect(made).toEqual(['2', folder(F, '3', '1')])
  const one = run([...made], { move: '1', side: 'before', of: '2', in: null })
  expect(one).toEqual(['1', '2', folder(F, '3')])
  expect(run([...one], { move: '3', side: 'before', of: '1', in: null })).toEqual(['3', '1', '2'])
  expect(run(['1', folder(F, '3'), '2'], { move: '3', side: 'before', of: F, in: null })).toEqual(['1', '3', '2'])
  expect(run([folder(F, '3')], { move: F, side: 'before', of: '3', in: null })).toEqual([folder(F, '3')])
  expect(run([...made], { folder: F, name: 'Machines', color: 0xff0000 })).toEqual(['2', { id: F, name: 'Machines', color: 0xff0000, servers: ['3', '1'] }])
})

test('the same step twice changes nothing the second time', () => {
  const steps: ServerStep[] = [
    { move: '3', side: 'before', of: '1', in: null }, { group: '1', with: '2', folder: F }, { move: '4', into: F },
    { move: '4', side: 'before', of: '2', in: F }, { move: F, side: 'before', of: '3', in: null }, { folder: F, name: 'A', color: 1 },
  ]
  let items: readonly ServerItem[] = ['1', '2', '3', '4']
  for (const step of steps) {
    items = afterStep(items, step)
    expect(afterStep(items, step), JSON.stringify(step)).toBe(items)
    expect([...serversOf(items)].sort()).toEqual(['1', '2', '3', '4'])
  }
})

test('two devices at once: the later step finds its place in what the other one left', () => {
  // He dropped 1 beside 2; on the other device 2 had just gone into a folder: beside that folder.
  expect(run(['1', '2', '3'], { group: '2', with: '3', folder: F }, { move: '1', side: 'after', of: '2', in: null })).toEqual([folder(F, '3', '2'), '1'])
  // Into a folder beside one that has left it: still into the folder.
  expect(run(['1', folder(F, '2', '3')], { move: '2', side: 'before', of: '1', in: null }, { move: '1', side: 'after', of: '2', in: F })).toEqual(['2', folder(F, '3', '1')])
  // Both make a folder on the same server: one folder, both in it.
  expect(run(['1', '2', '3'], { group: '1', with: '3', folder: F }, { group: '2', with: '3', folder: G })).toEqual([folder(F, '3', '1', '2')])
  // The folder is gone: beside the server he saw there.
  expect(run(['1', '2'], { move: '1', side: 'after', of: '2', in: F })).toEqual(['2', '1'])
  // What it names is gone: nothing moves.
  const items: ServerItem[] = ['1', '2']
  expect(afterStep(items, { move: '1', side: 'after', of: '9', in: null })).toBe(items)
  expect(afterStep(items, { move: '9', side: 'after', of: '1', in: null })).toBe(items)
  expect(afterStep(items, { move: '1', into: F })).toBe(items)
})

test('a new server stands first and moves nothing else; one he is not in is not shown and keeps its place', () => {
  expect(withServers(['2', folder(F, '1')], ['1', '2', '3'])).toEqual(['3', '2', folder(F, '1')])
  expect(shownOrder(['2', folder(F, '1', '4'), folder(G, '5'), '3'], ['1', '2', '3'])).toEqual(['2', folder(F, '1'), '3'])
  expect(shownOrder([], ['1', '2'])).toEqual(['1', '2'])
})

test('nothing but a step gets in, and nothing but an order comes out of storage', () => {
  for (const bad of [{}, { move: '1' }, { move: '1', side: 'after', of: '1', in: null }, { move: '1', side: 'up', of: '2', in: null }, { move: '1', side: 'after', of: '2' },
    { move: F, side: 'after', of: '2', in: G }, { move: F, into: G }, { group: '1', with: '1', folder: F }, { group: '1', with: '2', folder: 'x' },
    { folder: F }, { folder: F, color: -1 }, { folder: F, name: 4 }, { move: ['1'], side: 'after', of: '2', in: null }]) expect(readStep(bad), JSON.stringify(bad)).toBeNull()
  expect(readStep({ folder: F, name: `  ${'x'.repeat(40)} `, extra: 1 })).toEqual({ folder: F, name: 'x'.repeat(32) })
  expect(readStep({ folder: F, name: '  ' })).toEqual({ folder: F, name: null })
  expect(readItems('nonsense')).toEqual([])
  expect(readItems(JSON.stringify(['1', '1', 4, null, { id: F, servers: ['1', '2'] }, { id: G, servers: [] }]))).toEqual(['1', folder(F, '2')])
})

let t: Awaited<ReturnType<typeof startTestHub>>
let phone: TestDevice, desk: TestDevice, friend: TestDevice
const guilds: string[] = []
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  phone = await pairedDevice(t.hub, 'phone')
  desk = await pairedDevice(t.hub, 'desk')
  const invite = await phone.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'friend' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'friend@example.test' })
  await t.hub.refreshLogins()
  friend = new TestDevice(t.hub, { 'tailscale-user-login': 'friend@example.test' })
  await friend.pair(invite.code)
  guilds.push(t.config.guildId)
  for (const name of ['Second', 'Third', 'Fourth']) guilds.push((await t.hub.store.addGuild(name)).id)
  await t.hub.reload()
}, 60_000)
afterAll(async () => { await t?.cleanup() })

async function listen(device: TestDevice, login: string, events: Array<{ t: string; d: any }>) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
  ws.on('message', (raw) => void events.push(JSON.parse(String(raw))))
  await new Promise((resolve) => ws.once('open', resolve))
  return ws
}
const order = async (d: TestDevice) => (await d.json('/client/state')).server_order
const step = (d: TestDevice, json: object) => d.fetch('/client/server-order', { method: 'PATCH', json })

test('kept per person, told to his own devices only, and both of two moves at once stay', async () => {
  const [a, b, c, d] = guilds as [string, string, string, string]
  const mine: Array<{ t: string; d: any }> = [], theirs: Array<{ t: string; d: any }> = []
  const sockets = [await listen(desk, LOGIN, mine), await listen(friend, 'friend@example.test', theirs)]
  try {
    expect((await phone.json('/client/state')).features).toContain('server-order')
    expect(await order(phone)).toEqual({ revision: 0, items: [] })
    const first = await (await step(phone, { move: d, side: 'before', of: a, in: null })).json()
    expect(first).toEqual({ revision: 1, items: [d, a, b, c] })
    await waitFor(() => mine.find((e) => e.t === 'SERVER_ORDER_UPDATE'))
    expect(mine.filter((e) => e.t === 'SERVER_ORDER_UPDATE').map((e) => e.d)).toEqual([first])
    // The same once more: nothing changes, nobody is told.
    expect(await (await step(phone, { move: d, side: 'before', of: a, in: null })).json()).toEqual(first)
    await Promise.all([step(phone, { move: b, side: 'before', of: d, in: null }), step(desk, { group: c, with: a, folder: 'fgggggggg' })])
    const both = await order(desk)
    expect(both).toEqual({ revision: 3, items: [b, d, { id: 'fgggggggg', name: null, color: null, servers: [a, c] }] })
    expect((await step(phone, { folder: 'fgggggggg', name: 'Machines', color: 0x3ba55c })).status).toBe(200)
    expect((await step(phone, { move: 'x' })).status).toBe(400)
    expect(await order(friend)).toEqual({ revision: 0, items: [] })
    expect(theirs.some((e) => e.t === 'SERVER_ORDER_UPDATE')).toBe(false)
  } finally { for (const s of sockets) s.terminate() }
})

test('a removed server leaves the order, a folder with it; what he cannot see is not named to him', async () => {
  const [a, b, c, d] = guilds as [string, string, string, string]
  await t.hub.store.removeGuild(c, [], [])
  await t.hub.reload()
  expect((await order(phone)).items).toEqual([b, d, { id: 'fgggggggg', name: 'Machines', color: 0x3ba55c, servers: [a] }])
  const friendId = (await friend.json('/client/state')).me.id
  await t.hub.store.changeServerOrder(friendId, () => [b, a])
  expect((await order(friend)).items).toEqual([a])
  await t.hub.store.dropGuildSettings(friendId, b)
  expect((await t.hub.store.serverOrder(friendId)).items).toEqual([a])
  await step(phone, { move: a, side: 'before', of: b, in: null })
  expect((await order(phone)).items).toEqual([a, b, d])
})
