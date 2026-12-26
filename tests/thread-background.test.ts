// What goes on in a thread beside its agent: how many, and what they are when it is asked (src/thread-background.ts).
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const machine = 'fixture-runner'
const KEY = `sk-ant-api03-${'q7Zt'.repeat(20)}`
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
let bot: Client<true>, token: string, peer: string, thread: ThreadChannel
const asked: Array<Record<string, any>> = []

const hub = (pathname: string, method: string, body: unknown, credential = token) =>
  fetch(`${t.hub.localUrl}${pathname}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const read = (query = '', device = owner, id = thread.id) => device.fetch(`/client/threads/${id}/background${query}`)
const question = async (n: number) => (await waitFor(() => asked[n]))!

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const one = await t.hub.store.addBot(machine), two = await t.hub.store.addBot('fixture-peer')
  token = `${one.clientId}:${one.secret}`
  peer = `${two.clientId}:${two.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  bot.on('raw', (p: { t: string; d: Record<string, any> }) => void (p.t === 'THREAD_BACKGROUND' && asked.push(p.d)))
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  const parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  thread = (await parent.threads.create({ name: 'a run' })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === machine)
})

afterAll(async () => {
  await bot?.destroy()
  if (t) await t.cleanup()
  vi.unstubAllEnvs()
})

test('a Kimaki that does not tell it yet: said at once', async () => {
  expect((await read()).status).toBe(503)
  const hello = (await (await hub('/hub/hello', 'POST', { features: ['live', 'thread-background', 'activity-v1'] })).json()) as { features: string[]; activityEpoch: string }
  expect(hello.features).toContain('thread-background')
  expect((await owner.json('/client/state')).features).toContain('thread-background')
  epoch = hello.activityEpoch
})

let epoch = '', seq = 0
const report = (entry: object | null) => hub('/hub/activity', 'PUT', { epoch, seq: ++seq, threads: entry ? [{ id: thread.id, running: false, workers: false, waiting: false, ...entry }] : [] })
const state = () => t.hub.sessions.summaryOf(thread.id)
const told = async () => (await owner.json('/client/overview')).sessions.find((s: { id: string }) => s.id === thread.id)

test('the agent rests and its work goes on: said as such, not as the agent at work', async () => {
  expect((await report({ background: 9 })).status).toBe(200)
  expect(await told()).toMatchObject({ activity: { working: false, background: 9 } })
  expect((await told()).state).not.toBe('busy')
  // Subagents left in the background are such work too; a run of its own says more.
  await report({ workers: true, background: 2 })
  expect((await told()).activity).toMatchObject({ working: false, background: 2 })
  await report({ running: true, background: 2 })
  expect(await told()).toMatchObject({ state: 'busy', activity: { working: true, background: 2 } })
  // A Kimaki from before says no number: a subagent at work is all it can tell.
  await report({ workers: true })
  expect((await told()).activity).toMatchObject({ working: true })
  // When the last of it ends, as its agent said: told on as it is, also once the time has passed.
  await report({ background: 2, endsAt: 1_700_000_480_000, endsFrom: 1_700_000_000_000 })
  expect((await told()).activity).toMatchObject({ background: 2, endsAt: 1_700_000_480_000, endsFrom: 1_700_000_000_000 })
  await report({ background: 2 })
  expect((await told()).activity.endsAt).toBeUndefined()
  expect((await report({ background: 2, endsAt: 'soon' })).status).toBe(400)
  await report(null)
  expect((await told()).activity.background).toBeUndefined()
  expect((await report({ background: -1 })).status).toBe(400)
  expect(state()).toBeTruthy()
})

test('what they are is asked of that machine alone, and passed on without a key', async () => {
  const answer = read('?open=sh_1')
  const q = await question(0)
  expect(q).toMatchObject({ thread_id: thread.id, open: 'sh_1' })
  expect(Math.abs(q['now'] - Date.now())).toBeLessThan(5_000)
  const items = [{ id: 'sh_1', kind: 'shell', title: 'Make small copies', startedAt: 5, line: `key ${KEY}`, lineAt: 6, job: 'photos' }, { id: 'ses_1', kind: 'task', title: 'Find the beaches', startedAt: 7, endsAt: 9 }]
  const opened = { id: 'sh_1', command: `copy ${KEY}`, text: `a\n${KEY}\nb` }
  expect((await hub(`/hub/background/${q['request']}`, 'PUT', { items, opened }, peer)).status).toBe(404)
  expect((await hub(`/hub/background/${q['request']}`, 'PUT', { items: [{ id: 'x' }] })).status).toBe(400)
  expect((await hub(`/hub/background/${q['request']}`, 'PUT', { items, opened })).status).toBe(200)
  const got = await (await answer).json()
  expect(got).toEqual({ items: [{ ...items[0], line: 'key [redacted]' }, items[1]], opened: { id: 'sh_1', command: 'copy [redacted]', text: 'a\n[redacted]\nb' } })
  expect((await hub(`/hub/background/${q['request']}`, 'PUT', { items })).status).toBe(404)
  expect((await read('?open=../x')).status).toBe(400)
})

test('a job card measures its pace: its time goes before what the agent said', async () => {
  const now = Date.now()
  const pace = vi.spyOn(t.hub.jobs, 'endsAt').mockImplementation((_, id) => (id === 'photos' ? now + 70_000 : undefined))
  const answer = read(), q = await question(1), said = { kind: 'shell', title: 'x', startedAt: now, endsAt: now + 5_000 }
  await hub(`/hub/background/${q['request']}`, 'PUT', { items: [{ ...said, id: 'a', job: 'photos' }, { ...said, id: 'b', job: 'unknown' }, { ...said, id: 'c' }] })
  const { items } = (await (await answer).json()) as { items: Array<{ endsAt: number }> }
  expect(items.map((i) => i.endsAt - now)).toEqual([70_000, 5_000, 5_000])
  pace.mockRestore()
})

test('one is stopped by the owner alone; who may not read the thread sees nothing of it', async () => {
  const stop = (device = owner) => device.fetch(`/client/threads/${thread.id}/background/sh_1/stop`, { method: 'POST' })
  const answer = stop(), q = await question(2)
  expect(q).toMatchObject({ thread_id: thread.id, stop: 'sh_1' })
  await hub(`/hub/background/${q['request']}`, 'PUT', { items: [], stopped: true })
  expect(await (await answer).json()).toEqual({ stopped: true })
  const userId = await t.hub.twin.createUser({ username: 'stranger' })
  await t.hub.store.setProfile(userId, { tailscaleLogin: 'stranger@example.test' })
  await t.hub.refreshLogins()
  const stranger = new TestDevice(t.hub, { 'tailscale-user-login': 'stranger@example.test' })
  await stranger.pair(await t.hub.store.createPairing('stranger', { userId }))
  expect([403, 404]).toContain((await read('', stranger)).status)
  expect((await stop(stranger)).status).toBe(403)
  expect(asked).toHaveLength(3)
})
