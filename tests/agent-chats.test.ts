// A channel that is one conversation with its agent (src/agent-chats.ts): the hub shows and allows there what it does in
// a thread, as long as the computer whose agent works there says so. The whole of it, with a real Kimaki, is in the fork.
import { ChannelType } from 'discord-api-types/v10'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AgentChats } from '../src/agent-chats.ts'
import { folderKimaki } from './folder-kimaki.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

const FEATURES = ['delivery', 'delivery-v1', 'projects']
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, desk: Awaited<ReturnType<typeof folderKimaki>>, attic: typeof desk, app: string, plain: string

beforeAll(async () => {
  t = await startTestHub()
  const make = async (name: string, parentId?: string, type = ChannelType.GuildText) => (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name, type, ...(parentId && { parentId }) })).id
  const work = await make('Kimaki desk', undefined, ChannelType.GuildCategory)
  ;[app, plain] = [await make('app', work), await make('plain', work)]
  desk = await folderKimaki(t.hub, 'desk', '/srv/work', FEATURES)
  attic = await folderKimaki(t.hub, 'attic', '/srv/work', FEATURES)
  owner = await pairedDevice(t.hub)
}, 60_000)
afterAll(async () => {
  await Promise.all([desk?.stop(), attic?.stop()])
  await t?.cleanup()
})

const send = (id: string, device = owner) => device.fetch(`/client/channels/${id}/messages`, { method: 'POST', json: { content: 'hello', delivery: 'queue' } })

test('a channel has an agent as long as its computer says so, and only that computer', async () => {
  expect([t.hub.sessions.summaryOf(app), (await send(app)).status]).toEqual([undefined, 409])
  await desk.hello(FEATURES, [app, '404'])
  expect(t.hub.sessions.summaryOf(app)).toMatchObject({ title: 'app', project: 'app', machine: 'desk' })
  expect((await send(app)).status).toBe(200)
  expect((await send(plain)).status).toBe(409)
  await attic.hello(FEATURES, [app])
  expect(t.hub.agentChats.machineOf(app)).toBe('desk')
  await attic.hello(FEATURES, [])
  expect(t.hub.sessions.summaryOf(app)?.machine).toBe('desk')
})

test('what is written about it elsewhere points at it, as at a thread', async () => {
  await t.hub.sessions.links.whenReady()
  await t.hub.twin.simulateUserMessage({ channelId: plain, userId: t.config.ownerUserId!, content: `see <#${app}>` })
  const linked = () => t.hub.sessions.links.counts()?.[app] ?? 0
  await waitFor(() => linked() === 1)
  await desk.hello(FEATURES, [])
  await waitFor(() => linked() === 0)
  await desk.hello(FEATURES, [app])
  await waitFor(() => linked() === 1)
})

test('kept over a restart of the hub', async () => {
  const again = new AgentChats(t.hub)
  await again.start()
  expect(again.all()).toEqual([app])
})

test('a computer that left the hub does not keep it from the next one', async () => {
  await t.hub.store.db.execute({ sql: 'UPDATE agent_chats SET machine = ? WHERE channel = ?', args: ['gone', app] })
  await t.hub.agentChats.start()
  await desk.hello(FEATURES, [app])
  expect(t.hub.agentChats.machineOf(app)).toBe('desk')
})

test('writing to it takes the right to write in the channel, not in its threads', async () => {
  const sam = await memberDevice(t.hub, 'sam')
  await owner.json(`/client/channels/${app}/permissions/${t.config.guildId}`, { method: 'PUT', json: { type: 0, allow: '0', deny: String(1n << 11n) } })
  expect((await sam.device.fetch(`/client/threads/${app}/queue/actions`, { method: 'POST', json: { action: 'remove', item: 'm1' } })).status).toBe(403)
  expect((await send(app, sam.device)).status).toBe(403)
})

test('turned off, or an older Kimaki that says nothing: a plain channel again', async () => {
  await desk.hello(FEATURES)
  await waitFor(() => !t.hub.sessions.summaryOf(app))
  expect([t.hub.agentChats.all(), (await send(app)).status]).toEqual([[], 409])
})
