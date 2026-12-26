// What goes on in a thread beside its agent: how many, and what they are when it is asked (src/thread-background.ts).
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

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

// A card's pace is known once it was watched for a while: both clocks go on as the test says.
function passing() {
  const wall = Date.now, steady = performance.now
  let gone = 0
  const spies = [vi.spyOn(Date, 'now').mockImplementation(() => wall.call(Date) + gone), vi.spyOn(performance, 'now').mockImplementation(() => steady.call(performance) + gone)]
  return { by: (ms: number) => { gone += ms }, over: () => { for (const spy of spies) spy.mockRestore() } }
}
const MIN = 60_000
const card = async (value: number, more: object = {}, id = 'photos') => {
  const r = await hub(`/hub/jobs/${thread.id}/${id}`, 'PUT', { label: 'Read the photos', value, max: 100, ...more })
  expect(r.status).toBe(200)
  return ((await r.json()) as { job: { started_at: number; ends_at?: number } }).job
}
const ends = async () => { const { endsFrom, endsAt } = (await told()).activity; return endsFrom === undefined && endsAt === undefined ? null : [endsFrom, endsAt] }

test('of all that goes on the thread says when the last of it ends, a job card at its pace too: both times of that one, by its clock', async () => {
  const time = passing()
  // Three reports a minute apart, ten of a hundred each.
  const paced = async (from: number, more?: object) => { await card(from, more); time.by(MIN); await card(from + 10); time.by(MIN); return card(from + 20) }
  try {
    const now = Date.now(), said = { endsFrom: now - MIN, endsAt: now + 4 * MIN }, theirs = [said.endsFrom, said.endsAt]
    await report({ background: 2, ...said })
    expect(await ends()).toEqual(theirs)
    let job = await paced(10)
    expect((job.ends_at! - Date.now()) / MIN).toBeCloseTo(7, 1)
    expect(await ends()).toEqual([job.started_at, job.ends_at])
    // Another report of the computer, with nothing new in it, changes nothing.
    await report({ background: 2, ...said })
    expect(await ends()).toEqual([job.started_at, job.ends_at])
    // It waits for its turn, and goes on.
    await card(30, { waiting: true })
    await waitFor(async () => (await ends())?.[0] === theirs[0])
    expect(await ends()).toEqual(theirs)
    job = await paced(40)
    expect(await ends()).toEqual([job.started_at, job.ends_at])
    // What its agent said ends later still.
    const long = { endsFrom: Date.now() - 1_000, endsAt: Date.now() + 90 * MIN }
    await report({ background: 2, ...long })
    expect(await ends()).toEqual([long.endsFrom, long.endsAt])
    // Nothing is said but by the card; it is silent, goes on, and is through.
    await report({ background: 2 })
    expect(await ends()).toEqual([job.started_at, job.ends_at])
    await card(60, { state: 'stalled' })
    expect(await ends()).toBeNull()
    job = await paced(70)
    expect(await ends()).toEqual([job.started_at, job.ends_at])
    await card(100, { state: 'done' })
    expect(await ends()).toBeNull()
    // One taken away; and a card beside which nothing is counted: a time without a number would say nothing.
    job = await paced(10, {})
    expect(await ends()).toEqual([job.started_at, job.ends_at])
    await report({})
    expect(await ends()).toBeNull()
    await report({ background: 1 })
    expect(await ends()).toEqual([job.started_at, job.ends_at])
    expect((await hub(`/hub/jobs/${thread.id}/photos`, 'DELETE', undefined)).status).toBe(200)
    expect(await ends()).toBeNull()
  } finally {
    time.over()
  }
})

test('a card that tells how far it is all the time is told with the thread only as its end moves by more than a step', async () => {
  const time = passing(), frames: Array<{ t: string; d: { id?: string; thread_id?: string }; bytes: number }> = []
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push({ ...JSON.parse(String(raw)), bytes: String(raw).length }))
  try {
    await waitFor(() => frames.some((f) => f.t === 'HELLO'))
    await report({ background: 1 })
    // Most of twenty minutes, a report every four seconds, its pace now a fifth more and now a fifth less.
    let far = 0
    for (let i = 0; i < 280; i++) {
      await card(Math.round((far += (100 / 300) * (1 + 0.2 * Math.sin(i / 7))) * 100) / 100, {}, 'long')
      if (i % 3 === 0) await report({ background: 1 })
      time.by(4_000)
    }
    const beats = () => frames.filter((f) => f.t === 'THREAD_JOB' && f.d.thread_id === thread.id), states = frames.filter((f) => f.t === 'SESSION_STATE' && f.d.id === thread.id)
    await waitFor(() => beats().length > 250)
    expect(states.length).toBeGreaterThan(0)
    expect(states.length, 'frames of the thread for 280 reports').toBeLessThan(5)
    expect(Math.max(...states.map((f) => f.bytes))).toBeLessThan(600)
  } finally {
    time.over()
    socket.close()
    await card(100, { state: 'done' }, 'long')
    await report(null)
  }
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
