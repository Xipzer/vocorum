// What is kept beside a thread (Workspace items, jobs, the live run, the held queue) is read where
// its earlier messages may be read: a person who sees a channel without Read History gets none of it.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import WebSocket from 'ws'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, friend: TestDevice, friendId: string, bot: Client<true>, token: string, channel: TextChannel, thread: string
const machine = 'fixture-runner'
const told: Array<{ t: string; d: Record<string, unknown> }> = []
let socket: WebSocket
const hub = (where: string, init: { headers?: Record<string, string>; body: string }) =>
  fetch(`${t.hub.localUrl}${where}`, { method: 'PUT', body: init.body, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json', ...init.headers } })
const history = (allowed: boolean) => owner.json(`/client/channels/${channel.id}/permissions/${t.config.guildId}`, { method: 'PUT', json: { type: 0, allow: '0', deny: allowed ? '0' : String(P.READ_MESSAGE_HISTORY) } })

// All an agent puts beside its thread, once more.
async function publish(n: number) {
  for (const res of [
    await hub(`/hub/workspace/${thread}/items/page`, { body: `<p>report ${n}</p>`, headers: { 'x-ws-kind': 'html', 'x-ws-title': 'Report', 'x-ws-filename': 'report.html', 'content-type': 'text/html' } }),
    await hub(`/hub/jobs/${thread}/copy`, { body: JSON.stringify({ label: 'Copying', value: n, max: 5 }) }),
    await hub(`/hub/live/${thread}`, { body: JSON.stringify({ seq: n, run: 'r1', reasoning: { block: `b${n}`, offset: 0, text: 'Thinking' }, tools: [] }) }),
    await hub(`/hub/queues/${thread}`, { body: JSON.stringify({ seq: n, items: [], left: [], sleep: { until: Date.now() + n * 60_000, reason: 'Waiting' } }) }),
  ]) expect(res.status).toBe(200)
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-extras-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'desk')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'friend' } })
  friendId = invite.user.id
  await t.hub.store.setProfile(friendId, { tailscaleLogin: 'friend@example.test' })
  await t.hub.refreshLogins()
  friend = new TestDevice(t.hub, { 'tailscale-user-login': 'friend@example.test' })
  await friend.pair(invite.code)
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: friend.origin, cookie: friend.cookie!, 'tailscale-user-login': 'friend@example.test' } })
  socket.on('message', (raw) => told.push(JSON.parse(String(raw))))
  await waitFor(() => told.some((f) => f.t === 'HELLO'))
  const minted = await t.hub.store.addBot(machine)
  token = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  channel = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'plans', type: ChannelType.GuildText })
  const made = await channel.threads.create({ name: 'Work' })
  thread = made.id
  await made.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(thread)?.machine === machine)
  await publish(1)
}, 60_000)
afterAll(async () => {
  socket?.terminate()
  await bot?.destroy()
  await t?.cleanup()
  vi.unstubAllEnvs()
})

const kept = ['workspace', 'jobs', 'live', 'queue']
const reads = (device: TestDevice) => Promise.all(kept.map(async (what) => (await device.fetch(`/client/threads/${thread}/${what}`)).status))
const listed = async (device: TestDevice) => ((await device.json('/client/workspace')) as { items: Array<{ thread: string }> }).items.map((i) => i.thread)
const kinds = ['WORKSPACE_ITEM', 'THREAD_JOB', 'THREAD_LIVE', 'THREAD_QUEUE']
const heard = () => kinds.filter((kind) => told.some((f) => f.t === kind))
const act = (device: TestDevice, where: string, json: unknown) => device.fetch(`/client/threads/${thread}/${where}`, { method: 'POST', json }).then((r) => r.status)

test('without Read History: nothing of it, in no list, and no action on it', async () => {
  await history(true)
  await publish(2)
  expect(await reads(friend)).toEqual([200, 200, 200, 200])
  expect(await listed(friend)).toEqual([thread])
  expect(await act(friend, 'workspace/page/seen', { v: 1 })).toBe(200)

  await waitFor(() => heard().length === kinds.length)

  await history(false)
  await waitFor(async () => !(await t.hub.access.can(friendId, thread, P.READ_MESSAGE_HISTORY)))
  // They still see the thread, and may write in it.
  expect((await friend.fetch(`/client/channels/${thread}`)).status).toBe(200)
  expect(await reads(friend)).toEqual([403, 403, 403, 403])
  expect(await listed(friend)).toEqual([])
  expect(await act(friend, 'workspace/page/seen', { v: 1 })).toBe(403)
  expect(await act(friend, 'workspace/page/actions', { v: 1, name: 'go' })).toBe(403)
  expect(await act(friend, 'queue/actions', { action: 'remove', id: 'q1' })).toBe(403)
  told.length = 0
  await publish(3)
  await bot.channels.cache.get(thread)!.fetch().then((c) => (c as unknown as TextChannel).send('A new message still arrives'))
  await waitFor(() => told.some((f) => f.t === 'MESSAGE_CREATE'))
  expect(heard()).toEqual([])

  expect(await reads(owner)).toEqual([200, 200, 200, 200])
  expect(await listed(owner)).toEqual([thread])
})

test('how much an agent left running is told with the thread; how long it takes only to who may read there', async () => {
  const { activityEpoch: epoch } = await (await fetch(`${t.hub.localUrl}/hub/hello`, { method: 'POST', body: JSON.stringify({ features: ['activity-v1', 'thread-background'] }), headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' } })).json() as { activityEpoch: string }
  const ends = { endsFrom: Date.now() - 60_000, endsAt: Date.now() + 240_000 }
  const report = (seq: number, background: number) => hub('/hub/activity', { body: JSON.stringify({ epoch, seq, threads: [{ id: thread, running: false, workers: false, waiting: false, background, ...ends }] }) })
  const activity = async (device: TestDevice) => ((await device.json('/client/overview')) as { sessions: Array<{ id: string; activity: object }> }).sessions.find((s) => s.id === thread)!.activity
  const sent = (n: number) => waitFor(() => told.map((f) => (f.t === 'SESSION_STATE' && f.d['id'] === thread ? (f.d['activity'] as { background?: number }) : undefined)).find((a) => a?.background === n))
  await history(true)
  await waitFor(() => t.hub.access.can(friendId, thread, P.READ_MESSAGE_HISTORY))
  expect((await report(1, 2)).status).toBe(200)
  expect(await sent(2)).toMatchObject(ends)
  for (const device of [owner, friend]) expect(await activity(device)).toMatchObject({ background: 2, ...ends })
  await history(false)
  await waitFor(async () => !(await t.hub.access.can(friendId, thread, P.READ_MESSAGE_HISTORY)))
  await report(2, 3)
  for (const seen of [await sent(3), await activity(friend)]) {
    expect(seen).toMatchObject({ background: 3 })
    expect(Object.keys(seen)).not.toEqual(expect.arrayContaining(['endsAt']))
    expect(Object.keys(seen)).not.toEqual(expect.arrayContaining(['endsFrom']))
  }
  expect(await activity(owner)).toMatchObject({ background: 3, ...ends })
})
