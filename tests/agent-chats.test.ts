// A channel that is one conversation with its agent (src/agent-chats.ts): the hub shows and allows there what it does in
// a thread, as long as the computer whose agent works there says so. The whole of it, with a real Kimaki, is in the fork.
import { readFileSync } from 'node:fs'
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

test('its agent asks for a key there, and whoever may write there answers', async () => {
  const asked = await desk.call('/hub/secret-asks', 'POST', { thread: app, names: ['SHOP_KEY'] })
  expect(asked.status).toBe(200)
  const { id } = (await asked.json()) as { id: string }
  const answer = (device: TestDevice) => device.fetch(`/client/threads/${app}/secret-asks/${id}/dismiss`, { method: 'POST', json: {} })
  expect((await answer((await memberDevice(t.hub, 'alex')).device)).status).toBe(403)
  expect((await answer(owner)).status).toBe(200)
  expect((await desk.call('/hub/secret-asks', 'POST', { thread: plain, names: ['SHOP_KEY'] })).status).toBe(404)
})

test('what he sends right after another joins it, as in a thread', async () => {
  expect((await send(app)).status).toBe(200)
  expect(await owner.json(`/client/channels/${app}/messages`, { method: 'POST', json: { content: 'and this', join: true } })).toMatchObject({ delivery: 'queue' })
  expect(await owner.json(`/client/channels/${plain}/messages`, { method: 'POST', json: { content: 'and this', join: true } })).not.toHaveProperty('delivery')
})

test('deleted, it takes along what its agent put beside it, by itself or with its server', async () => {
  const { id: guild } = await owner.json('/client/guilds', { method: 'POST', json: { name: 'Second' } })
  const made = async (guildId: string) => (await t.hub.twin.simulateChannelCreate({ guildId, name: 'shop', type: ChannelType.GuildText })).id
  const rows = async (chat: string) => (await Promise.all([['workspace_items', 'thread'], ['secret_asks', 'thread'], ['agent_chats', 'channel']].map(async ([table, column]) =>
    (await t.hub.store.db.execute({ sql: `SELECT 1 FROM ${table} WHERE ${column} = ?`, args: [chat] })).rows.length))).join()
  const one = await made(t.config.guildId), two = await made(guild)
  for (const chat of [one, two]) {
    await t.hub.store.db.batch([
      { sql: `INSERT INTO secret_asks (id, thread, machine, message, json, state, at) VALUES (?, ?, 'desk', '1', '{}', 'open', 1)`, args: [`a${chat}`, chat] },
      { sql: 'INSERT INTO agent_chats (channel, machine) VALUES (?, ?)', args: [chat, 'desk'] },
    ], 'write')
    await t.hub.agentChats.start()
    await t.hub.workspace.keep({ thread: chat, id: 'plan', title: 'Plan', machine: 'desk', at: 1, text: 'x', seen: [], after: null, note: () => ({ sql: 'SELECT 1', args: [] }) })
    expect(await rows(chat)).toBe('1,1,1')
  }
  await t.hub.twin.simulateChannelDelete({ channelId: one })
  await waitFor(async () => (await rows(one)) === '0,0,0')
  expect((await fetch(`${t.hub.localUrl}/admin/guilds/${guild}`, { method: 'DELETE', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}` } })).status).toBe(200)
  expect(await rows(two)).toBe('0,0,0')
  expect(t.hub.agentChats.all()).toEqual([app])
})

test('turned off, or an older Kimaki that says nothing: a plain channel again', async () => {
  await desk.hello(FEATURES)
  await waitFor(() => !t.hub.sessions.summaryOf(app))
  expect([t.hub.agentChats.all(), (await send(app)).status]).toEqual([[], 409])
})
