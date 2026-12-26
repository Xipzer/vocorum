// Live runs (src/live-runs.ts): a thread's reasoning and tools as they happen, from its machine's
// hub bot to the thread's readers, kept for the run only; and the hello's message limit.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor, wallClockForward } from './helpers.ts'

type Frame = { t: string; d: { thread_id?: string; run?: string | null; seq?: number; reasoning?: { block: string; offset: number; text: string } | null; tools?: Array<{ id: string; status: string; progress: string | null }> } }
const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
let bot: Client<true>, token: string, peer: string, parent: TextChannel, socket: WebSocket
const frames: Frame[] = []

const hub = (pathname: string, method: string, body: unknown, credential = token) =>
  fetch(`${t.hub.localUrl}${pathname}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const live = (thread: string, body: unknown, credential = token) => hub(`/hub/live/${thread}`, 'PUT', body, credential)
const events = (thread: string) => frames.filter((f) => f.t === 'THREAD_LIVE' && f.d.thread_id === thread).map((f) => f.d)
// What a reader holds after applying every event in order.
const replay = (thread: string) => {
  let text = ''
  for (const d of events(thread)) {
    if (!d.reasoning) text = ''
    else text = text.slice(0, d.reasoning.offset) + d.reasoning.text
  }
  return text
}

async function session(name: string) {
  const project = (await bot.channels.fetch(parent.id)) as TextChannel
  const thread = (await project.threads.create({ name })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === machine)
  return thread
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const one = await t.hub.store.addBot(machine), two = await t.hub.store.addBot('fixture-peer')
  token = `${one.clientId}:${one.secret}`
  peer = `${two.clientId}:${two.secret}`
  await t.hub.reload()
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
})

afterAll(async () => {
  socket?.close()
  await bot?.destroy()
  if (t) await t.cleanup()
  vi.unstubAllEnvs()
})

test('the hello says a hub bot may send a message of any length, and a long reply arrives whole', async () => {
  const answer = await (await hub('/hub/hello', 'POST', { features: ['delivery', 'live'] })).json()
  expect(answer).toEqual({ features: ['delivery', 'live'], limits: { message: null } })
  const thread = await session('long reply')
  const long = 'word '.repeat(20_000)
  const sent = await thread.send(long)
  expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: sent.id } })).content.length).toBe(long.length)
})

test('reasoning streams to readers as deltas at full rate, tools with it, and the run is gone when it ends', async () => {
  const thread = await session('live run')
  let seq = 0
  let length = 0
  const words = Array.from({ length: 200 }, (_, i) => `thought ${i} `)
  for (const word of words) {
    const answer = (await (await live(thread.id, { seq: ++seq, run: 'exec_1', reasoning: { block: 'r1', offset: length, text: word }, tools: [{ id: 't1', name: 'bash', title: 'pnpm test', status: 'running', progress: `${seq} of 200` }] })).json()) as { length: number }
    length = answer.length
  }
  const whole = words.join('')
  await waitFor(() => events(thread.id).length === 200)
  expect(replay(thread.id)).toBe(whole)
  expect(events(thread.id).at(-1)!.tools).toEqual([{ id: 't1', name: 'bash', title: 'pnpm test', status: 'running', progress: '200 of 200' }])
  // A reader that opens the thread now gets the whole state at once.
  expect(await owner.json(`/client/threads/${thread.id}/live`)).toMatchObject({ run: 'exec_1', seq: 200, reasoning: { block: 'r1', offset: 0, text: whole } })
  // Late and out of order: ignored. A delta past what the hub has: sent whole again.
  expect(await (await live(thread.id, { seq: 150, run: 'exec_1', reasoning: { block: 'r1', offset: 0, text: 'old' } })).json()).toMatchObject({ stale: true })
  expect((await live(thread.id, { seq: ++seq, run: 'exec_1', reasoning: { block: 'r1', offset: length + 50, text: 'gap' } })).status).toBe(409)
  // The run ends.
  expect((await live(thread.id, { seq: ++seq, run: 'exec_1', reasoning: null, tools: [] })).status).toBe(200)
  await waitFor(() => events(thread.id).at(-1)?.run === null)
  expect(await owner.json(`/client/threads/${thread.id}/live`)).toEqual({ thread_id: thread.id, run: null })
})

test('readers are told of the tools that run, and of nothing while only the reply grows or a tool ends that they were not shown', async () => {
  const thread = await session('live tools')
  const tool = (n: number, status: string, progress?: string) => ({ id: `t${n}`, name: 'bash', title: `Step ${n}`, status, ...(progress && { progress }) })
  const over = Array.from({ length: 49 }, (_, n) => tool(n, n % 9 ? 'done' : 'failed'))
  let seq = 0
  const send = async (body: object) => expect((await live(thread.id, { seq: ++seq, run: 'exec_t', ...body })).status).toBe(200)
  const shown = () => events(thread.id).map((d) => d.tools?.map((x) => `${x.id} ${x.progress ?? ''}`.trim()))
  await send({ reasoning: { block: 'r', offset: 0, text: 'Looking' }, tools: over })
  await send({ tools: [...over, tool(49, 'running')] })
  // The reply as it is written, and what the bot tells again.
  for (let n = 0; n < 40; n++) await send({ answer: { block: 'a', offset: n * 5, text: 'word ' } })
  await send({ tools: [...over.slice(1), tool(49, 'running')] })
  await send({ reasoning: { block: 'r', offset: 0, text: 'Looking' } })
  await send({ tools: [...over, tool(49, 'running', '3 of 4')] })
  await send({ tools: [...over, tool(49, 'done', '4 of 4')] })
  await send({ tools: [...over.slice(9), tool(49, 'done')] })
  await send({ reasoning: { block: 'r', offset: 7, text: ' on' } })
  await waitFor(() => events(thread.id).some((d) => d.reasoning?.text === ' on'))
  expect(shown()).toEqual([[], ['t49'], ['t49 3 of 4'], [], []])
  expect(replay(thread.id)).toBe('Looking on')
  expect(await owner.json(`/client/threads/${thread.id}/live`)).toEqual({ thread_id: thread.id, run: 'exec_t', seq, reasoning: { block: 'r', offset: 0, text: 'Looking on' }, tools: [] })
  await send({ reasoning: null, tools: [] })
  await waitFor(() => events(thread.id).at(-1)?.run === null)
})

test('a secret is masked even when it arrives split across two deltas', async () => {
  const thread = await session('live secret')
  const first = (await (await live(thread.id, { seq: 1, run: 'exec_2', reasoning: { block: 'r', offset: 0, text: 'Setting OPENAI_API_KEY=sk-proj-abcdef' } })).json()) as { length: number }
  await live(thread.id, { seq: 2, run: 'exec_2', reasoning: { block: 'r', offset: first.length, text: '0123456789abcdef0123 and moving on' } })
  await waitFor(() => events(thread.id).length === 2)
  const seen = replay(thread.id)
  expect(seen).not.toContain('sk-proj-abcdef0123456789')
  expect(seen).toContain('[redacted]')
  expect(seen).toContain('and moving on')
})

test('first focus restores the active chat and typing even after twenty other subscriptions', async () => {
  const active = await session('active beyond the limit')
  const displaced = await session('last sidebar slot')
  await live(active.id, { seq: 1, run: 'current', reasoning: { block: 'r', text: 'Already here' } })
  await live(displaced.id, { seq: 1, run: 'other', reasoning: { block: 'r', text: 'Sidebar' } })
  await active.sendTyping()
  const seen: Frame[] = []
  const reader = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  reader.on('message', (raw) => seen.push(JSON.parse(String(raw))))
  try {
    await waitFor(() => seen.some((f) => f.t === 'HELLO'))
    const ids = [...Array.from({ length: 19 }, (_, n) => String(n + 1)), displaced.id, active.id]
    const focus = (id: string) => reader.send(JSON.stringify({ op: 'focus', d: { channel_id: id, visible: true, live: ids, typing: ids } }))
    const views = () => seen.filter((f) => f.t === 'THREAD_LIVE').map((f) => f.d)
    focus(active.id)
    await waitFor(() => views().length > 0)
    expect(views()).toMatchObject([{ thread_id: active.id, reasoning: { offset: 0, text: 'Already here' } }])
    await waitFor(() => seen.some((f) => f.t === 'TYPING_START'))
    focus(displaced.id)
    await waitFor(() => views().length === 2)
    expect(views()[1]).toMatchObject({ thread_id: displaced.id, reasoning: { text: 'Sidebar' } })
  } finally {
    reader.close()
  }
})

test('a late progress update cannot replace the next run, clear it or resurrect it after its end', async () => {
  const thread = await session('delayed progress')
  const progress = (run: string, seq: number) => live(thread.id, { seq, run, reasoning: { block: 'r', text: run } })
  const read = () => owner.json(`/client/threads/${thread.id}/live`)
  await progress('first', 1)
  await progress('second', 3)
  await progress('first', 2)
  expect(await read()).toMatchObject({ run: 'second', seq: 3, reasoning: { text: 'second' } })
  await live(thread.id, { seq: 4, run: 'first', reasoning: null, tools: [] })
  expect(await read()).toMatchObject({ run: 'second', seq: 3 })
  await live(thread.id, { seq: 6, run: 'second', reasoning: null, tools: [] })
  await progress('second', 5)
  expect(await read()).toMatchObject({ run: null })
  await progress('third', 7)
  expect(await read()).toMatchObject({ run: 'third', seq: 7 })
})

// A time sync that sets the wall clock forward is not ten minutes gone by (clock-step.test.ts).
test('a live run is not cleared as stale when the wall clock is set forward', async () => {
  const thread = await session('stale through a clock step')
  await live(thread.id, { seq: 1, run: 'kept', reasoning: { block: 'k', text: 'Kept' } })
  // The sweep runs each minute: its interval is driven by hand here, the clocks are not.
  t.hub.liveRuns.stop()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const back = wallClockForward(11 * 60_000)
  try {
    t.hub.liveRuns.start()
    vi.advanceTimersByTime(60_000)
  } finally {
    back()
    t.hub.liveRuns.stop()
    vi.useRealTimers()
    t.hub.liveRuns.start()
  }
  expect(await owner.json(`/client/threads/${thread.id}/live`)).toMatchObject({ run: 'kept', seq: 1 })
})

test('a late end for the preceding run does not clear its successor', async () => {
  const thread = await session('handover')
  await live(thread.id, { seq: 1, run: 'first', reasoning: { block: 'a', text: 'First' } })
  await live(thread.id, { seq: 3, run: 'second', reasoning: { block: 'b', text: 'Second' } })
  await live(thread.id, { seq: 4, run: 'first', reasoning: null, tools: [] })
  expect(await owner.json(`/client/threads/${thread.id}/live`)).toMatchObject({ run: 'second', seq: 3 })
})

test('a window that says which threads it shows is sent those only, and the run so far of one it adds', async () => {
  const shown = await session('live shown'), other = await session('live elsewhere')
  const seen: Frame[] = []
  const window = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  window.on('message', (raw) => seen.push(JSON.parse(String(raw))))
  const of = (thread: string) => seen.filter((f) => f.t === 'THREAD_LIVE' && f.d.thread_id === thread).map((f) => f.d)
  try {
    await waitFor(() => seen.some((f) => f.t === 'HELLO'))
    const focus = (live: string[]) => window.send(JSON.stringify({ op: 'focus', d: { channel_id: shown.id, visible: true, live } }))
    focus([shown.id])
    await waitFor(() => of(shown.id).length === 1)
    expect(of(shown.id)[0]).toMatchObject({ run: null })
    seen.length = 0
    await live(shown.id, { seq: 1, run: 'exec_w', reasoning: { block: 'r', offset: 0, text: 'Reading the file' } })
    await live(other.id, { seq: 1, run: 'exec_o', reasoning: { block: 'r', offset: 0, text: 'Elsewhere' } })
    await waitFor(() => of(shown.id).length === 1 && events(other.id).length === 1)
    // The window that never said gets both; this one only the thread it shows.
    expect(of(other.id)).toEqual([])
    // Hidden: nothing, and what it missed in one piece when it shows the thread again.
    focus([])
    await live(shown.id, { seq: 2, run: 'exec_w', reasoning: { block: 'r', offset: 16, text: ', then the tests' } })
    await waitFor(() => events(shown.id).length === 2)
    expect(of(shown.id)).toHaveLength(1)
    focus([shown.id, other.id])
    await waitFor(() => of(shown.id).length === 2 && of(other.id).length === 1)
    expect(of(shown.id)[1]).toMatchObject({ run: 'exec_w', seq: 2, reasoning: { block: 'r', offset: 0, text: 'Reading the file, then the tests' } })
    expect(of(other.id)[0]).toMatchObject({ run: 'exec_o', reasoning: { offset: 0, text: 'Elsewhere' } })
    // The end of a run it shows reaches it.
    await live(shown.id, { seq: 3, run: 'exec_w', reasoning: null, tools: [] })
    await waitFor(() => of(shown.id).at(-1)?.run === null)
  } finally {
    window.close()
  }
})

test.each(['SESSION_STATE', 'THREAD_LIVE'])('ordering: delayed %s cannot replace newer work at the socket', async event => {
  const id = parent.id
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const can = t.hub.access.can.bind(t.hub.access)
  const delayed = vi.spyOn(t.hub.access, 'can').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await release.promise
    return can(...args)
  })
  const states = () => event === 'THREAD_LIVE' ? events(id).map(f => f.run ?? 'idle') : frames.filter(f => f.t === event && (f.d as { id?: string }).id === id).map(f => (f.d as { state?: string }).state)
  const emit = (state: string) => event === 'SESSION_STATE' ? t.hub.events.send(event, { id, state }, { channelId: id }) :
    t.hub.events.send(event, state === 'idle' ? { thread_id: id, run: null } : { thread_id: id, run: state, seq: 2, tools: [], reasoning: null }, { channelId: id, live: id })
  try {
    emit('idle')
    await entered.promise
    emit('busy')
    await waitFor(() => states().includes('busy'))
    release.resolve()
    await delayed.mock.results[0]!.value
    await new Promise<void>(resolve => setImmediate(resolve))
    t.hub.events.send(`ORDER_BARRIER_${event}`, {})
    await waitFor(() => frames.some(f => f.t === `ORDER_BARRIER_${event}`))
    expect(states().at(-1)).toBe('busy')
  } finally { release.resolve(); delayed.mockRestore() }
})

test('ordering: typing replay awaiting visibility cannot follow a completed message', async () => {
  const channel = await session('replay typing')
  await channel.sendTyping()
  await waitFor(() => frames.some(f => f.t === 'TYPING_START' && (f.d as { channel_id?: string }).channel_id === channel.id))
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  const seen: { t: string; d: { channel_id?: string } }[] = []
  ws.on('message', raw => seen.push(JSON.parse(String(raw))))
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  await waitFor(() => seen.some(f => f.t === 'HELLO'))
  const can = t.hub.access.can.bind(t.hub.access)
  const delayed = vi.spyOn(t.hub.access, 'can').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await release.promise
    return can(...args)
  })
  try {
    ws.send(JSON.stringify({ op: 'focus', d: { typing: [channel.id] } }))
    await entered.promise
    await channel.send('Finished typing')
    await waitFor(() => seen.some(f => f.t === 'MESSAGE_CREATE' && f.d.channel_id === channel.id))
    release.resolve()
    await delayed.mock.results[0]!.value
    await new Promise<void>(resolve => setImmediate(resolve))
    t.hub.events.send('TYPING_BARRIER', {})
    await waitFor(() => seen.some(f => f.t === 'TYPING_BARRIER'))
    expect(seen.filter(f => f.t === 'TYPING_START')).toHaveLength(0)
  } finally { release.resolve(); delayed.mockRestore(); ws.close() }
})

test('typing notices go to the windows that show the channel, and one that starts to is told who types now', async () => {
  const shown = await session('typing shown'), other = await session('typing elsewhere')
  const seen: Array<{ t: string; d: { channel_id?: string } }> = []
  const window = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  window.on('message', (raw) => seen.push(JSON.parse(String(raw))))
  const typing = (list: Array<{ t: string; d: { channel_id?: string } }>, channel: string) => list.filter((f) => f.t === 'TYPING_START' && f.d.channel_id === channel).length
  try {
    await waitFor(() => seen.some((f) => f.t === 'HELLO'))
    window.send(JSON.stringify({ op: 'focus', d: { channel_id: shown.id, visible: true, typing: [shown.id] } }))
    await shown.sendTyping()
    await other.sendTyping()
    // The window that never said gets both; this one only the channel it shows.
    await waitFor(() => typing(seen, shown.id) === 1 && typing(frames as typeof seen, other.id) === 1)
    expect(typing(seen, other.id)).toBe(0)
    // It opens the other thread: the notice of a moment ago reaches it now.
    window.send(JSON.stringify({ op: 'focus', d: { channel_id: other.id, visible: true, typing: [other.id] } }))
    await waitFor(() => typing(seen, other.id) === 1)
    const left = (seen.find((f) => f.t === 'TYPING_START' && f.d.channel_id === other.id)!.d as { expires_in_ms?: number }).expires_in_ms
    expect(left).toBeGreaterThan(5000)
    expect(left).toBeLessThanOrEqual(10_000)
    // A message from the one typing ends the notice: a window that looks later is not told.
    await shown.send('Done')
    await waitFor(() => (frames as Array<{ t: string; d: { channel_id?: string; content?: string } }>).some((f) => f.t === 'MESSAGE_CREATE' && f.d.channel_id === shown.id && f.d.content === 'Done'))
    window.send(JSON.stringify({ op: 'focus', d: { channel_id: shown.id, visible: true, typing: [shown.id] } }))
    await new Promise((r) => setTimeout(r, 300))
    expect(typing(seen, shown.id)).toBe(1)
  } finally {
    window.close()
  }
})

// A time sync that sets the wall clock forward is not ten seconds of silence (clock-step.test.ts).
test('a typing notice lasts its ten seconds when the wall clock is set forward: a window that looks then is still told', async () => {
  const thread = await session('typing through a clock step'), elsewhere = await session('shown meanwhile')
  const seen: Array<{ t: string; d: { channel_id?: string; expires_in_ms?: number } }> = []
  const window = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  window.on('message', (raw) => seen.push(JSON.parse(String(raw))))
  const told = () => seen.find((f) => f.t === 'TYPING_START' && f.d.channel_id === thread.id)
  // The hub has taken the typing in: the thread reads as at work.
  const working = () => t.hub.sessions.list().find((s) => s.id === thread.id)?.activity?.working
  try {
    await waitFor(() => seen.some((f) => f.t === 'HELLO'))
    // The window shows another thread, so it is not told of this typing as it happens.
    window.send(JSON.stringify({ op: 'focus', d: { channel_id: elsewhere.id, visible: true, typing: [elsewhere.id] } }))
    await waitFor(() => t.hub.events.reading(t.config.ownerUserId, elsewhere.id).size > 0)
    await thread.sendTyping()
    await waitFor(() => working() === true)
    expect(told()).toBeUndefined()
    // More than the notice's ten seconds, on the wall clock alone.
    const back = wallClockForward(13_000)
    try {
      window.send(JSON.stringify({ op: 'focus', d: { channel_id: thread.id, visible: true, typing: [thread.id] } }))
      await waitFor(told)
      expect(told()!.d.expires_in_ms).toBeGreaterThan(5000)
    } finally {
      back()
    }
  } finally {
    window.close()
  }
})

test('a sidebar outside the detail set learns about a quiet run starting and ending without focus', async () => {
  const thread = await session('off screen')
  const state = async () => (await owner.json('/client/overview')).sessions.find((s: { id: string }) => s.id === thread.id)
  await live(thread.id, { run: 'quiet', seq: 1, tools: [{ id: 'check', name: 'read', status: 'running' }] })
  expect(await state()).toMatchObject({ activity: { working: true } })
  await live(thread.id, { run: 'quiet', seq: 2, tools: [], reasoning: null })
  expect(await state()).toMatchObject({ activity: { working: false } })
})

const activityHello = async () => (await hub('/hub/hello', 'POST', { features: ['live', 'activity-v1'] })).json() as Promise<{ activityEpoch: string }>

test('a complete machine report supersedes live detail, fences old connections and clears absent work', async () => {
  const thread = await session('remote worker')
  const put = (epoch: string, seq: number, threads: unknown[], ended?: unknown[]) => hub('/hub/activity', 'PUT', { epoch, seq, threads, ended })
  const first = await activityHello()
  expect(first.activityEpoch).toBeTruthy()
  const workers = [{ id: thread.id, running: false, workers: true, waiting: false }]
  expect((await put(first.activityEpoch, 1, workers)).status).toBe(200)
  const state = async () => (await owner.json('/client/overview')).sessions.find((s: { id: string }) => s.id === thread.id)
  expect(await state()).toMatchObject({ state: 'busy', activity: { working: true, workers: true } })
  await live(thread.id, { run: 'old', seq: 1, tools: [{ id: 'check', name: 'read', status: 'running' }] })
  expect((await put(first.activityEpoch, 2, [], [{ id: thread.id, how: 'finished', at: 12 }])).status).toBe(200)
  await put(first.activityEpoch, 1, workers)
  expect(await state()).toMatchObject({ state: 'idle', activity: { working: false, ended: { how: 'finished', at: 12 } } })
  const second = await activityHello()
  expect((await put(first.activityEpoch, 3, workers)).status).toBe(409)
  expect((await put(second.activityEpoch, 1, workers)).status).toBe(200)
  expect((await put(second.activityEpoch, 2, [{ id: thread.id }])).status).toBe(400)
  expect(await state()).toMatchObject({ activity: { working: true } })
})

test('what an agent does right now is answered while the disk is slow, and a message is not', async () => {
  const thread = await session('slow disk')
  const { activityEpoch: epoch } = await activityHello()
  const real = fs.fdatasync, waiting: Array<() => void> = []
  let open = false
  vi.spyOn(fs, 'fdatasync').mockImplementation(((fd: number, done: (error: Error | null) => void) => {
    if (open) real(fd, done)
    else waiting.push(() => real(fd, done))
  }) as typeof fs.fdatasync)
  let said = false
  const message = hub(`/api/v10/channels/${thread.id}/messages`, 'POST', { content: 'Kept' }).then((r) => { said = true; return r.status })
  try {
    await waitFor(async () => waiting.length > 0 && (await t.hub.twin.prisma.message.count({ where: { channelId: thread.id, content: 'Kept' } })) === 1)
    const quick = await Promise.race([
      Promise.all([
        live(thread.id, { run: 'now', seq: 1, tools: [{ id: 'check', name: 'read', status: 'running' }] }),
        hub('/hub/activity', 'PUT', { epoch, seq: 1, threads: [{ id: thread.id, running: true, workers: false, waiting: false, startedAt: Date.now() }] }),
        owner.fetch('/client/perf', { method: 'PUT', json: { slow: [] } }),
        owner.fetch('/client/telemetry', { method: 'POST', json: { gen: 0, events: [] } }),
      ]).then((all) => all.map((r) => r.status)),
      new Promise((resolve) => setTimeout(resolve, 5000, 'waits for the disk')),
    ])
    expect(quick).toEqual([200, 200, 204, 200])
    expect(said).toBe(false)
  } finally {
    open = true
    for (const go of waiting.splice(0)) go()
    vi.mocked(fs.fdatasync).mockRestore()
  }
  expect(await message).toBe(200)
})

test('warming a machine with a complete report skips its old journals, including idle threads', async () => {
  const active = await session('reported run'), idle = await session('reported idle')
  const { activityEpoch: epoch } = await activityHello()
  const startedAt = Date.now() - 3000
  const threads = [{ id: active.id, running: true, workers: false, waiting: false, startedAt }]
  expect((await hub('/hub/activity', 'PUT', { epoch, seq: 1, threads })).status).toBe(200)
  const reads = vi.spyOn(t.hub.sessions.journal, 'startedAt')
  try {
    for (const thread of [active, idle]) await t.hub.sessions.recompute(thread.id, { quiet: true })
    const rows = await t.hub.sessions.forView(new Set([active.id, idle.id]), new Set([active.id, idle.id]))
    expect(rows.find(s => s.id === active.id)).toMatchObject({ state: 'busy', runStartedAt: startedAt })
    expect(rows.find(s => s.id === idle.id)).toMatchObject({ activity: { working: false }, runStartedAt: null })
    expect(reads).not.toHaveBeenCalledWith(active.id)
    expect(reads).not.toHaveBeenCalledWith(idle.id)
    await hub('/hub/hello', 'POST', { features: ['live'] })
    await t.hub.sessions.recompute(idle.id, { quiet: true })
    expect(reads).toHaveBeenCalledWith(idle.id)
  } finally { reads.mockRestore() }
})

test('a worker report and the idle report after it keep a real unanswered mention visible', async () => {
  const thread = await session('unanswered mention')
  const question = await thread.send(`<@${t.config.ownerUserId}> Which file should I use?`)
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.ask?.messageId === question.id)
  const { activityEpoch: epoch } = await activityHello()
  for (const [seq, working] of [true, false].entries()) {
    const threads = working ? [{ id: thread.id, running: false, workers: true, waiting: false }] : []
    expect((await hub('/hub/activity', 'PUT', { epoch, seq, threads })).status).toBe(200)
    const state = (await owner.json('/client/overview')).sessions.find((s: { id: string }) => s.id === thread.id)
    expect(state).toMatchObject({ state: 'waiting', ask: { messageId: question.id }, activity: { working, workers: working } })
  }
  await owner.json(`/client/channels/${thread.id}/messages`, { method: 'POST', json: { content: 'Use the first file' } })
  await waitFor(() => !t.hub.sessions.summaryOf(thread.id)?.ask)
  expect(t.hub.sessions.list().find(s => s.id === thread.id)).toMatchObject({ state: 'idle', activity: { working: false } })
})

test('only the thread\'s machine may report it, and a machine that disconnects ends its live runs', async () => {
  const thread = await session('live owner')
  expect((await live(thread.id, { seq: 1, run: 'exec_3', reasoning: null, tools: [{ id: 'x', name: 'read', status: 'running' }] }, peer)).status).toBe(403)
  expect((await live(thread.id, { seq: 1, run: 'exec_3', reasoning: null, tools: [{ id: 'x', name: 'read', status: 'sleeping' }] })).status).toBe(400)
  expect((await live(thread.id, { seq: 1, run: 'exec_3', reasoning: null, tools: [{ id: 'x', name: 'read', status: 'running' }] })).status).toBe(200)
  await hub('/hub/hello', 'POST', { features: ['live'] })
  await bot.destroy()
  await waitFor(async () => (await owner.json(`/client/threads/${thread.id}/live`)).run === null)
})
