// Each computer as it is, wherever its agents write: a category is its computer's also where the two have different
// words for it, and one that is away says whether it sleeps or only its agent has stopped.

import os from 'node:os'
import { afterEach, expect, test } from 'vitest'
import { Client, GatewayIntentBits } from 'discord.js'
import { WebSocket } from 'ws'
import type { AwayAs } from '../src/computer-state.ts'
import { Hub, type HubOptions } from '../src/hub.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>> | undefined
const clients: Client[] = []
afterEach(async () => {
  for (const c of clients.splice(0)) await c.destroy()
  await t?.cleanup()
  t = undefined
})

async function hub(more: Partial<HubOptions> = {}) {
  t = await startTestHub()
  if (Object.keys(more).length) await again(more)
  return t
}
async function again(more: Partial<HubOptions> = {}) {
  await t!.hub.stop()
  t!.hub = new Hub({ paths: t!.paths, config: t!.config, port: 0, ...more })
  await t!.hub.start()
}

async function mint(machine: string) {
  const bot = await t!.hub.store.addBot(machine)
  await t!.hub.reload()
  return `${bot.clientId}:${bot.secret}`
}
async function connect(token: string, body: Record<string, unknown> = {}) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t!.hub.localUrl}/api`, version: '10' } })
  clients.push(client)
  const ready = new Promise<void>((resolve) => client.once('clientReady', () => resolve()))
  await client.login(token)
  await ready
  const hello = await fetch(`${t!.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ features: ['delivery-v1'], ...body }) })
  expect(hello.status).toBe(200)
  return client
}
const node = (hostname: string, dns = `${hostname}.tail.example.`) => ({ hostname, tailnet: { host_name: hostname, dns_name: dns } })
const away = async (name: string): Promise<AwayAs | undefined> => (await t!.hub.sessions.machines()).find((m) => m.name === name)?.away

async function category(owner: TestDevice, name: string) {
  const made = async (json: Record<string, unknown>) => (await owner.json<{ id: string }>(`/client/guilds/${t!.config.guildId}/channels`, { method: 'POST', json })).id
  const parent = await made({ name, type: 4 })
  return { parent, inside: await made({ name: 'garden', type: 0, parent_id: parent }) }
}

test('a category under another word than the computer’s is known by its projects, or by the computer’s own name', async () => {
  await hub()
  const guildId = t!.config.guildId
  const owner = await pairedDevice(t!.hub)
  const [desk, attic] = [await mint('desk'), await mint('attic')]
  const copied = await category(owner, 'Kimaki Garden Bot'), own = await category(owner, 'Kimaki Sams-Laptop.local'), people = await category(owner, 'Family')
  const shared = await category(owner, 'Kimaki Both')
  await connect(desk, { projects: [copied.inside, people.inside, shared.inside], node: node('Sams-Laptop.local') })
  await connect(attic, { projects: [shared.inside], node: node('attic') })
  const { sessions } = t!.hub
  expect(sessions.machineOf('Kimaki Garden Bot', guildId)).toBe('desk')
  expect(sessions.machineOf('Kimaki Sams-Laptop.local', guildId)).toBe('desk')
  // Another server's category of that name is not known by it, a category of people is nobody's, and one of two is neither's.
  expect(sessions.machineOf('Kimaki Garden Bot', '1')).toBe(null)
  expect(sessions.machineOf('Family', guildId)).toBe(null)
  expect(sessions.machineOf('Kimaki Both', guildId)).toBe(null)
  const state = await owner.json('/client/state') as { category_machines: Record<string, string> }
  expect(state.category_machines).toEqual({ [copied.parent]: 'desk', [own.parent]: 'desk' })
  // Kept over a restart, while the computer is away.
  for (const c of clients.splice(0)) await c.destroy()
  await again()
  expect(t!.hub.sessions.machineOf('Kimaki Garden Bot', guildId)).toBe('desk')
  expect(t!.hub.sessions.machineOf('Kimaki Sams-Laptop.local', guildId)).toBe('desk')
}, 60_000)

test('a member learns no computer from a category that only its projects tell', async () => {
  await hub()
  const guildId = t!.config.guildId, owner = await pairedDevice(t!.hub), { userId, device: friend } = await memberDevice(t!.hub, 'sam')
  const [desk, attic] = [await mint('desk'), await mint('attic')]
  const copied = await category(owner, 'Kimaki Garden Bot'), own = await category(owner, 'Kimaki attic')
  await connect(desk, { projects: [copied.inside] })
  await connect(attic, { projects: [own.inside] })
  expect(t!.hub.sessions.machineOf('Kimaki Garden Bot', guildId)).toBe('desk')
  const state = await friend.json('/client/state') as { channels: Array<{ id: string }>; machines: string[]; category_machines: Record<string, string> }
  expect(state.channels.map((c) => c.id)).toEqual(expect.arrayContaining([copied.parent, own.parent]))
  expect(state.machines).toEqual(['attic'])
  expect(state.category_machines).toEqual({})
  expect([...await t!.hub.visibleMachines(userId)]).toEqual(['attic'])
}, 60_000)

test('what a computer says of a server it has no work in takes no category away, and two of one name are nobody’s', async () => {
  await hub()
  const guildId = t!.config.guildId, owner = await pairedDevice(t!.hub)
  const copied = await category(owner, 'Kimaki Garden Bot'), one = await category(owner, 'Kimaki Twin'), two = await category(owner, 'Kimaki Twin')
  const { sessions } = t!.hub, routes = sessions.routesTo.bind(sessions)
  // As one that is held to a server of its own.
  sessions.routesTo = (machine, guild) => machine.toLowerCase() !== 'stranger' && routes(machine, guild)
  const [desk, attic, stranger] = [await mint('desk'), await mint('attic'), await mint('stranger')]
  await connect(desk, { projects: [copied.inside, one.inside], node: node('desk') })
  await connect(attic, { projects: [two.inside] })
  await connect(stranger, { projects: [copied.inside], node: node('Garden Bot') })
  expect(sessions.machineOf('Kimaki Garden Bot', guildId)).toBe('desk')
  expect(sessions.machineOf('Kimaki Twin', guildId)).toBe(null)
}, 60_000)

test('when a computer was here last is known after a hub that ended without a word, and goes with the computer', async () => {
  await hub()
  const kept = async () => (await t!.hub.queues['db'].execute('SELECT machine, at FROM machines_heard ORDER BY machine')).rows.map((r) => [r['machine'], Number(r['at'])] as const)
  for (const name of ['desk', 'attic']) await connect(await mint(name), { node: node(name) })
  const first = await kept()
  await new Promise((r) => setTimeout(r, 20))
  await t!.hub.queues.noteHeard()
  for (const [at, [name, when]] of (await kept()).entries()) expect([name, when > first[at]![1]]).toEqual([first[at]![0], true])
  await t!.hub.store.revokeBot('attic')
  await t!.hub.reload()
  expect((await kept()).map(([name]) => name)).toEqual(['desk'])
  expect(t!.hub.queues.lastHeard('attic')).toBe(null)
  expect(t!.hub.queues.machineNodes().map((n) => n.machine)).toEqual(['desk'])
}, 60_000)

test('a computer that is away: asleep, or on with an agent that stopped, or not known', async () => {
  const on = new Map([['attic.tail.example.', false], ['shed.tail.example.', true]])
  let running = true
  await hub({ looksOver: async (hosts) => running ? new Map(hosts.flatMap((h) => (on.has(h) ? [[h, on.get(h)!] as const] : []))) : null, looksOverMs: 40 })
  const tokens = { attic: await mint('attic'), shed: await mint('shed'), cellar: await mint('cellar'), home: await mint('home'), plain: await mint('plain'), never: await mint('never') }
  for (const [name, token] of Object.entries(tokens)) if (name !== 'never') await connect(token, name === 'plain' ? {} : { node: node(name === 'home' ? os.hostname() : name) })
  expect(await away('attic')).toBeUndefined()
  const before = Date.now()
  for (const c of clients.splice(0)) await c.destroy()
  // Nobody looks at the hub: no other computer is asked, and its own needs none.
  await expect.poll(() => away('home').then((a) => a?.why)).toBe('stopped')
  expect((await away('attic'))?.why).toBe(null)
  const owner = await pairedDevice(t!.hub)
  const ws = new WebSocket(`${t!.hub.localUrl.replace('http', 'ws')}/client/events`, { headers: { cookie: owner.cookie!, origin: owner.origin, 'tailscale-user-login': owner.tailscaleLogin } })
  await expect.poll(() => away('attic').then((a) => a?.why)).toBe('asleep')
  expect((await away('shed'))?.why).toBe('stopped')
  expect((await away('cellar'))?.why).toBe(null)
  expect((await away('plain'))?.why).toBe(null)
  expect(await away('never')).toEqual({ why: null, since: null })
  for (const name of ['attic', 'shed', 'cellar', 'home', 'plain']) expect((await away(name))!.since).toBeGreaterThanOrEqual(before)
  // It woke, and only its agent is not back: then it is that.
  on.set('attic.tail.example.', true)
  await expect.poll(() => away('attic').then((a) => a?.why)).toBe('stopped')
  running = false
  await expect.poll(() => away('attic').then((a) => a?.why)).toBe(null)
  // Two of one name: neither is taken for the hub's own.
  expect(t!.hub.computerStates.isHere('home')).toBe(true)
  const twin = await connect(await mint('twin'), { node: node(os.hostname(), 'twin.tail.example.') })
  expect(t!.hub.computerStates.isHere('home')).toBe(false)
  await twin.destroy()
  await t!.hub.store.revokeBot('twin')
  await t!.hub.reload()
  const since = (await away('attic'))!.since
  ws.close()
  await again()
  expect((await away('attic'))!.since).toBe(since)
  expect((await away('home'))!.why).toBe('stopped')
}, 60_000)
