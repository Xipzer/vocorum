// Long jobs (src/jobs.ts): a script's progress from the thread's machine to the thread's readers
// with no model turn, stored by the hub, which itself calls a silent job stalled.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Jobs, MAX_OPEN_PER_THREAD, type Job } from '../src/jobs.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor, wallClockForward } from './helpers.ts'

type Frame = { t: string; d: { thread_id?: string; job?: Job; id?: string; deleted?: boolean } }
const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
let bot: Client<true>, token: string, peer: string, parent: TextChannel, socket: WebSocket
const frames: Frame[] = []

const hub = (pathname: string, method: string, body?: unknown, credential = token) =>
  fetch(`${t.hub.localUrl}${pathname}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const put = (thread: string, id: string, body: unknown, credential = token) => hub(`/hub/jobs/${thread}/${id}`, 'PUT', body, credential)
const events = (thread: string) => frames.filter((f) => f.t === 'THREAD_JOB' && f.d.thread_id === thread).map((f) => f.d)
const jobs = async (thread: string) => ((await owner.json(`/client/threads/${thread}/jobs`)) as { jobs: Job[] }).jobs

async function session(name: string) {
  const project = (await bot.channels.fetch(parent.id)) as TextChannel
  const thread = (await project.threads.create({ name })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === machine)
  return thread
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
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

test('the hello names the jobs feature to a bot that asks for it, and the state to every app', async () => {
  expect(((await owner.json('/client/state')) as { features: string[] }).features).toContain('jobs')
  expect(await (await hub('/hub/hello', 'POST', { features: ['delivery', 'jobs'] })).json()).toMatchObject({ features: ['delivery', 'jobs'] })
  expect(await (await hub('/hub/hello', 'POST', { features: ['delivery'] })).json()).toMatchObject({ features: ['delivery'] })
})

test('a stalled job nothing is heard of any more ends, but not while its computer is away or has only just come back', async () => {
  const { id } = await session('given up')
  await put(id, 'copy', { label: 'Copy the maps', value: 4, max: 10, run_id: 'run-of-the-maps-1', at: 20 })
  const job = async () => ((await owner.json(`/client/threads/${id}/jobs`)) as { jobs: Job[] }).jobs.find((j) => j.id === 'copy')
  const start = performance.now(), minutes = (n: number) => t.hub.jobs.sweep(start + n * 60_000)
  await minutes(5)
  expect(await job()).toMatchObject({ state: 'stalled' })
  const entry = [...t.hub.jobs['open'].values()].find((e) => e.job.id === 'copy' && e.job.thread_id === id)!
  await minutes(30)
  expect(await job()).toMatchObject({ state: 'stalled' })
  entry.job.updated_at -= 13 * 3_600_000
  const online = vi.spyOn(t.hub.inbox, 'online').mockReturnValue(false)
  await minutes(60)
  expect(await job()).toMatchObject({ state: 'stalled' })
  online.mockReturnValue(true)
  await minutes(61)
  await minutes(65)
  expect(await job()).toMatchObject({ state: 'stalled' })
  await minutes(72)
  expect(await job()).toMatchObject({ state: 'failed', error: 'Nothing more was heard of it.', value: 4 })
  // A late word of a run is an old one: it stays ended. A new one: that very run goes on.
  const late = await put(id, 'copy', { run_id: 'run-of-the-maps-1', at: 5, value: 5 })
  expect((await late.json() as { job?: Job }).job?.state).not.toBe('running')
  expect((await put(id, 'copy', { run_id: 'run-of-the-maps-1', at: 30, value: 6 })).status).toBe(200)
  expect(await job()).toMatchObject({ state: 'running', error: null, ended_at: null, value: 6, label: 'Copy the maps' })
  expect((await put(id, 'copy', { run_id: 'run-of-the-maps-1', at: 31, state: 'done' })).status).toBe(200)
  expect(await job()).toMatchObject({ state: 'done' })
  online.mockRestore()
})

test('the stall watch runs only while jobs are open, including after recovery', async () => {
  const { id } = await session('stall watch')
  const watch = () => t.hub.jobs['timer']
  expect(watch()).toBeNull()
  await put(id, 'one', { label: 'One' })
  const first = watch()
  expect(first).not.toBeNull()
  await put(id, 'two', { label: 'Two' })
  await put(id, 'one', { state: 'done' })
  expect(watch()).toBe(first)
  await put(id, 'two', { state: 'failed' })
  expect(watch()).toBeNull()
  await put(id, 'three', { label: 'Three' })
  expect(watch()).not.toBeNull()
  const recovered = new Jobs(t.hub)
  try {
    await recovered.init()
    expect(recovered['timer']).toBeNull()
    recovered.start()
    expect(recovered['timer']).not.toBeNull()
  } finally {
    recovered.stop()
  }
  expect(recovered['timer']).toBeNull()
  await hub(`/hub/jobs/${id}/three`, 'DELETE')
  expect(watch()).toBeNull()
})

test('a job reaches the readers as it goes: made, progress with the newest last, done at once', async () => {
  const thread = await session('download')
  // A new job needs its label.
  expect((await put(thread.id, 'fetch', { value: 1 })).status).toBe(400)
  const made = (await (await put(thread.id, 'fetch', { label: 'Model downloads', value: 1.5, max: 304.5, unit: 'GB', detail: '8 files' })).json()) as { job: Job }
  expect(made.job).toMatchObject({ id: 'fetch', thread_id: thread.id, machine, label: 'Model downloads', state: 'running', value: 1.5, max: 304.5, unit: 'GB', detail: '8 files', error: null, message_id: null, stale_after_s: 120, ended_at: null })
  expect(made.job.started_at).toBe(made.job.updated_at)
  await waitFor(() => events(thread.id).length === 1)
  expect(events(thread.id)[0]!.job).toEqual(made.job)

  // A burst of progress: every PUT is taken, the readers get the newest within about a second
  // and far fewer events than PUTs.
  const card = await thread.send('Model downloads: 1.5 of 304.5 GB')
  for (let i = 2; i <= 30; i++) expect((await put(thread.id, 'fetch', { value: i, message_id: card.id })).status).toBe(200)
  await waitFor(() => events(thread.id).at(-1)?.job?.value === 30)
  expect(events(thread.id).length).toBeLessThan(6)
  expect((await jobs(thread.id))[0]).toMatchObject({ id: 'fetch', value: 30, max: 304.5, label: 'Model downloads', message_id: card.id, state: 'running' })
  // The bot after a restart reads its own.
  expect(((await (await hub('/hub/jobs', 'GET')).json()) as { jobs: Job[] }).jobs.map((j) => j.id)).toContain('fetch')
  expect(((await (await hub(`/hub/jobs/${thread.id}`, 'GET')).json()) as { jobs: Job[] }).jobs.map((j) => j.id)).toEqual(['fetch'])

  const before = events(thread.id).length
  const done = (await (await put(thread.id, 'fetch', { state: 'done', value: 304.5 })).json()) as { job: Job }
  expect(done.job).toMatchObject({ state: 'done', value: 304.5 })
  expect(done.job.ended_at).toBe(done.job.updated_at)
  await waitFor(() => events(thread.id).length > before && events(thread.id).at(-1)?.job?.state === 'done')
  expect(await jobs(thread.id)).toEqual([done.job])
  expect(((await (await hub('/hub/jobs', 'GET')).json()) as { jobs: Job[] }).jobs.map((j) => j.id)).not.toContain('fetch')
  // Said done once more: the same job. Told to run again: a new one under the old name.
  expect(((await (await put(thread.id, 'fetch', { state: 'done' })).json()) as { job: Job }).job.ended_at).toBe(done.job.ended_at)
  const again = ((await (await put(thread.id, 'fetch', { value: 0 })).json()) as { job: Job }).job
  expect(again).toMatchObject({ state: 'running', label: 'Model downloads', value: 0, max: null, ended_at: null })
  expect(again.started_at).toBeGreaterThanOrEqual(done.job.ended_at!)
  expect((await put(thread.id, 'fetch', { state: 'failed', error: 'disk full' })).status).toBe(200)
  expect((await jobs(thread.id))[0]).toMatchObject({ state: 'failed', error: 'disk full' })
})

// A time sync that sets the wall clock forward is not a second gone by (clock-step.test.ts).
test('progress keeps its pace of an event a second when the wall clock is set forward', async () => {
  const thread = await session('pace through a clock step')
  // When the hub sends this thread's job to the readers, on the monotonic clock.
  const sent: number[] = []
  const send = t.hub.events.send.bind(t.hub.events)
  const spy = vi.spyOn(t.hub.events, 'send').mockImplementation((...args: Parameters<typeof send>) => {
    if (args[0] === 'THREAD_JOB' && (args[1] as { thread_id?: string }).thread_id === thread.id) sent.push(performance.now())
    return send(...args)
  })
  try {
    expect((await put(thread.id, 'copy', { label: 'Copy', value: 1 })).status).toBe(200)
    await waitFor(() => sent.length === 1)
    const back = wallClockForward(2000)
    try {
      expect((await put(thread.id, 'copy', { value: 2 })).status).toBe(200)
      await waitFor(() => sent.length === 2)
    } finally {
      back()
    }
    expect(sent[1]! - sent[0]!).toBeGreaterThanOrEqual(950)
  } finally {
    spy.mockRestore()
    await put(thread.id, 'copy', { state: 'done' })
  }
})

test('the hub calls a job stalled when nothing came for stale_after_s, and running again at the next word', async () => {
  const thread = await session('stall')
  await put(thread.id, 'copy', { label: 'Copy', value: 1, max: 10, stale_after_s: 30 })
  await t.hub.jobs.sweep(performance.now() + 29_000)
  expect((await jobs(thread.id))[0]!.state).toBe('running')
  await t.hub.jobs.sweep(performance.now() + 31_000)
  await waitFor(() => events(thread.id).at(-1)?.job?.state === 'stalled')
  expect((await jobs(thread.id))[0]).toMatchObject({ state: 'stalled', value: 1 })
  expect(((await (await put(thread.id, 'copy', { value: 2 })).json()) as { job: Job }).job.state).toBe('running')
  await waitFor(() => events(thread.id).at(-1)?.job?.state === 'running')
  // The bot may say it itself.
  expect(((await (await put(thread.id, 'copy', { state: 'stalled' })).json()) as { job: Job }).job.state).toBe('stalled')
  await put(thread.id, 'copy', { state: 'done' })
})

test('a job that sets no stale_after_s is called stalled after three of its longest recent gaps, from 10 s up to 120 s', async () => {
  const thread = await session('pace')
  // The stall watch counts on the monotonic clock. Here that clock moves only when the test says,
  // and from a whole millisecond: that clock reads in fractions, and sums of fractions round, so a
  // gap of 30 s could measure a hair over and the job read stalled a second late.
  let tick = Math.floor(performance.now())
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => tick)
  try {
    const state = async (id: string) => (await jobs(thread.id)).find((j) => j.id === id)!.state
    // Reports the job's PUTs `gaps` seconds apart, then says when it is first called stalled.
    const stalledAfter = async (id: string, gaps: number[], first: Record<string, unknown> = {}) => {
      expect((await put(thread.id, id, { label: id, value: 0, ...first })).status).toBe(200)
      for (const [i, gap] of gaps.entries()) {
        tick += gap * 1000
        expect((await put(thread.id, id, { value: i + 1 })).status).toBe(200)
      }
      const last = tick
      let s = 1
      for (; s <= 400; s++) {
        await t.hub.jobs.sweep(last + s * 1000)
        if ((await state(id)) === 'stalled') break
      }
      return s
    }
    // 3 x 2 s is under the floor of 10 s.
    expect(await stalledAfter('every-2s', [2, 2, 2, 2, 2, 2])).toBe(10)
    expect(await stalledAfter('every-30s', [30, 30, 30])).toBe(90)
    // Uneven: the longest recent gap counts, not the last.
    expect(await stalledAfter('uneven', [2, 20, 2])).toBe(60)
    // A gap older than the last five no longer counts.
    expect(await stalledAfter('settled', [30, 4, 4, 4, 4, 4])).toBe(12)
    expect(await stalledAfter('slow', [60, 60])).toBe(120)
    expect(await stalledAfter('single', [])).toBe(120)
    expect(await stalledAfter('explicit', [2, 2, 2], { stale_after_s: 300 })).toBe(300)
    expect((await jobs(thread.id)).find((j) => j.id === 'every-2s')!.stale_after_s).toBe(120)

    // A stalled job that reports again is running again.
    tick += 15_000
    expect(((await (await put(thread.id, 'every-2s', { value: 9 })).json()) as { job: Job }).job.state).toBe('running')
    expect(await state('every-2s')).toBe('running')
    for (const id of ['every-2s', 'every-30s', 'uneven', 'settled', 'slow', 'single', 'explicit']) await put(thread.id, id, { state: 'done' })
  } finally {
    clock.mockRestore()
  }
})

// A time sync that sets the wall clock forward is not silence (clock-step.test.ts).
test('a job is not called stalled because the wall clock was set forward', async () => {
  const thread = await session('stall watch through a clock step')
  await put(thread.id, 'copy', { label: 'Copy', value: 1, stale_after_s: 10 })
  const back = wallClockForward(11_000)
  try {
    // The watch's own look, at this moment.
    await t.hub.jobs.sweep()
    expect((await jobs(thread.id))[0]!.state).toBe('running')
  } finally {
    back()
    await put(thread.id, 'copy', { state: 'done' })
  }
})

test('a job outlives a hub restart, and the wait for its next word starts then', async () => {
  const thread = await session('restart')
  const { job } = (await (await put(thread.id, 'train', { label: 'Training', value: 3, max: 9, stale_after_s: 10 })).json()) as { job: Job }
  const reborn = new Jobs(t.hub)
  await reborn.init()
  reborn.start()
  try {
    expect((await reborn.read(thread.id)).jobs).toEqual([job])
    await reborn.sweep(performance.now() + 9_000)
    expect((await reborn.read(thread.id)).jobs[0]!.state).toBe('running')
    await reborn.sweep(performance.now() + 11_000)
    expect((await reborn.read(thread.id)).jobs[0]!.state).toBe('stalled')
  } finally {
    reborn.stop()
  }
  await hub(`/hub/jobs/${thread.id}/train`, 'DELETE')
})

test('only the thread\'s machine writes its jobs; bad input is named; a late PUT changes nothing; secrets are masked', async () => {
  const thread = await session('rules')
  expect((await put(thread.id, 'a', { label: 'A' }, peer)).status).toBe(403)
  expect((await put('1', 'a', { label: 'A' })).status).toBe(404)
  expect((await put(thread.id, 'a', { label: 'A' }, 'nobody:nothing')).status).toBe(401)
  for (const body of [{ label: 'A', state: 'sleeping' }, { label: '' }, { label: 'A', max: 0 }, { label: 'A', value: 'much' }, { label: 'A', stale_after_s: 5 }, { label: 'A', message_id: 'x' }, { label: 'A', unit: 'x'.repeat(17) }]) {
    expect((await put(thread.id, 'a', body)).status).toBe(400)
  }
  expect((await put(thread.id, 'bad id', { label: 'A' })).status).toBe(400)
  expect((await owner.fetch(`/client/threads/1/jobs`)).status).toBe(404)

  await put(thread.id, 'a', { label: 'A', value: 5, at: 2000 })
  expect(await (await put(thread.id, 'a', { value: 4, at: 1000 })).json()).toMatchObject({ stale: true, job: { value: 5 } })
  expect((await jobs(thread.id))[0]!.value).toBe(5)

  const { job } = (await (await put(thread.id, 'a', { detail: 'export OPENAI_API_KEY=sk-proj-abcdef0123456789abcdef0123456789', at: 3000 })).json()) as { job: Job }
  expect(job.detail).not.toContain('sk-proj-abcdef0123456789')
  expect(JSON.stringify(await jobs(thread.id))).not.toContain('sk-proj-abcdef0123456789')
  // Cleared with null.
  expect(((await (await put(thread.id, 'a', { detail: null, value: null, at: 4000 })).json()) as { job: Job }).job).toMatchObject({ detail: null, value: null })
})

test('a completed card keeps its progress through late reports and a newer retry replaces it', async () => {
  const { id } = await session('job retry')
  const report = async (body: unknown) => (await put(id, 'checks', body)).json()
  const card = { label: 'Checks', message_id: '123', value: 4, max: 4, unit: 'stages', detail: 'Six files' }
  await report({ ...card, at: 10 })
  await report({ state: 'done', at: 20 })
  await report({ state: 'done' })
  for (const state of ['running', 'failed']) {
    expect(await report({ state, at: 15, value: 1, message_id: '456' })).toMatchObject({ stale: true, job: { ...card, state: 'done' } })
  }
  expect((await t.hub.jobs.read(id)).jobs).toMatchObject([{ ...card, state: 'done' }])
  await report({ ...card, value: 2, at: 30 })
  await report({ state: 'failed', error: 'A check failed', at: 40 })
  expect(await report({ state: 'done', at: 20 })).toMatchObject({ stale: true })
  expect((await t.hub.jobs.read(id)).jobs).toMatchObject([{ ...card, state: 'failed', value: 2, error: 'A check failed' }])
})

test('a page of messages brings the jobs whose cards stand on it, to an app that asks for them', async () => {
  const thread = await session('cards on a page'), sent: { id: string }[] = []
  for (let i = 0; i < 6; i++) sent.push(await thread.send(`Line ${i}`))
  await put(thread.id, 'old', { label: 'Old', message_id: sent[0]!.id })
  await put(thread.id, 'new', { label: 'New', message_id: sent[5]!.id })
  await put(thread.id, 'bare', { label: 'No card' })
  const page = async (query: string) => (await owner.json(`/client/channels/${thread.id}/messages?${query}`)) as { jobs?: Job[]; messages: unknown[]; read?: unknown }
  expect((await page('limit=2&jobs=1')).jobs?.map((j) => j.id)).toEqual(['new'])
  // The stretch round the message he read last is on the page too.
  const read = await page(`limit=2&read=${sent[0]!.id}&jobs=1`)
  expect(read.read).toBeTruthy()
  expect(read.jobs?.map((j) => j.id).sort()).toEqual(['new', 'old'])
  // None there: not a word of them, and none to who does not ask.
  expect(await page(`limit=2&before=${sent[4]!.id}&jobs=1`)).not.toHaveProperty('jobs')
  expect(await page('limit=2')).not.toHaveProperty('jobs')
  // They cannot be read: the messages come all the same.
  const failed = vi.spyOn(t.hub.jobs, 'read').mockRejectedValue(new Error('unreadable')), said = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const bare = await page('limit=2&jobs=1')
    expect(bare.messages).toHaveLength(2)
    expect(bare).not.toHaveProperty('jobs')
    expect(said).toHaveBeenCalledWith(expect.stringContaining('left out'), expect.any(Error))
  } finally { failed.mockRestore(); said.mockRestore() }
})

test('a reused job id on a different message leaves the previous card readable only in history', async () => {
  const thread = await session('job history')
  const first = await thread.send('First card')
  const second = await thread.send('Second card')
  const report = (body: unknown) => put(thread.id, 'run', body)
  await report({ label: 'Checks', message_id: first.id, value: 4, max: 4, detail: 'Six files' })
  await report({ state: 'done' })
  await report({ label: 'Checks', message_id: second.id, value: 1, max: 3 })
  const history = await jobs(thread.id)
  expect(history).toMatchObject([
    { id: 'run', message_id: second.id, state: 'running', value: 1, max: 3 },
    { message_id: first.id, state: 'done', value: 4, max: 4, detail: 'Six files' },
  ])
  expect(history[1]!.id).not.toBe('run')
  await waitFor(() => events(thread.id).some((e) => e.job?.id === history[1]!.id))
  const bot = await (await hub(`/hub/jobs/${thread.id}`, 'GET')).json() as { jobs: Job[] }
  expect(bot.jobs.map((j) => j.id)).toEqual(['run'])
  await first.delete()
  await waitFor(async () => (await jobs(thread.id)).length === 1)
  expect((await jobs(thread.id))[0]?.message_id).toBe(second.id)
  await report({ state: 'done' })
  // A fast run may finish before the first progress update leaves the bot.
  const third = await thread.send('Third card')
  await report({ label: 'Fast', message_id: third.id, state: 'failed', error: 'No input' })
  expect(await jobs(thread.id)).toHaveLength(2)
  expect((await jobs(thread.id)).find((j) => j.id === 'run')).toMatchObject({ message_id: third.id, value: null, max: null })
})

const firstRun = '00000000-0000-4000-8000-000000000001'
const nextRun = '00000000-0000-4000-8000-000000000002'
const requestStop = (id: string, run_id = firstRun, device = owner) => device.fetch(`/client/threads/${id}/jobs/task/cancel`, { method: 'POST', json: { run_id } })
const pending = async (credential = token) => (await (await hub('/hub/jobs/cancellations', 'GET', undefined, credential)).json() as { jobs: Job[] }).jobs
const opted = { label: 'Copy', run_id: firstRun, cancellable: true, value: 3, at: 10 }

test('a completed run cannot return after its replacement finishes, even with a later timestamp',async()=>{
  const {id}=await session('attempt fence')
  const report=(data:object)=>put(id,'task',{...opted,...data})
  await report({})
  await report({state:'done',at:12})
  expect((await report({run_id:nextRun,at:12})).status).toBe(409)
  expect((await report({run_id:nextRun,at:13})).status).toBe(200)
  const [done,late]=await Promise.all([report({run_id:nextRun,state:'done',at:14}),report({state:'failed',at:14})])
  expect(done.status).toBe(200);expect(late.status).toBe(409)
  expect((await report({at:16})).status).toBe(409)
  expect(await jobs(id)).toMatchObject([{state:'done',run_id:nextRun}])
})

test('a committed cancellation wakes only the subscribed machine with the request id, once', async () => {
  const { id } = await session('hooked copy')
  const other = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } })
  const wakes: unknown[] = [], leaked: unknown[] = []
  const receive = (packet: { t?: string; d?: unknown }) => {
    if (packet.t === 'JOB_CANCEL_REQUESTED') wakes.push(packet.d)
  }
  bot.on('raw', receive)
  other.on('raw', packet => { if (packet.t === 'JOB_CANCEL_REQUESTED') leaked.push(packet.d) })
  const hello = (credential: string, features = ['jobs', 'job-cancel', 'job-cancel-hook']) => hub('/hub/hello', 'POST', { features }, credential)
  try {
    const ready = once(other, 'clientReady')
    await other.login(peer)
    await ready
    await hello(peer)
    expect(await (await hello(token)).json()).toMatchObject({ features: ['jobs', 'job-cancel', 'job-cancel-hook'] })
    await put(id, 'task', opted)
    expect((await requestStop(id, nextRun)).status).toBe(409)
    const response = await requestStop(id)
    const { job } = await response.json() as { job: Job }
    await waitFor(() => wakes.length > 0)
    const cancel_id = job.cancel!.id
    const row = await t.hub.store.db.execute({ sql: 'SELECT json FROM jobs WHERE thread_id = ? AND id = ?', args: [id, 'task'] })
    expect(JSON.parse(String(row.rows[0]!['json'])).cancel.id).toBe(cancel_id)
    await requestStop(id)
    expect(await pending(peer)).toEqual([])
    expect(await pending()).toEqual([job])
    await put(id, 'task', { run_id: firstRun, at: 20, state: 'done' })
    await hello(token, ['jobs', 'job-cancel'])
    await put(id, 'task', { ...opted, run_id: nextRun, at: 30 })
    await requestStop(id, nextRun)
    await hello(token)
    expect(await pending()).toMatchObject([{ run_id: nextRun, cancel: { state: 'requested' } }])
    expect(wakes).toEqual([{ cancel_id }])
    expect(leaked).toEqual([])
    await put(id, 'task', { run_id: nextRun, at: 40, state: 'done' })
  } finally {
    bot.off('raw', receive)
    await other.destroy()
  }
})

test('only the owner can ask a cooperating run to stop, and only that machine can confirm', async () => {
  const { id } = await session('cooperative copy')
  expect((await owner.json('/client/state')).features).toContain('job-cancel')
  expect(await (await hub('/hub/hello', 'POST', { features: ['jobs', 'job-cancel'] })).json()).toMatchObject({ features: ['jobs', 'job-cancel'] })
  expect((await put(id, 'task', { label: 'Copy', cancellable: true })).status).toBe(400)
  await put(id, 'task', { label: 'Copy' })
  expect((await requestStop(id)).status).toBe(409)
  await put(id, 'task', { state: 'done' })
  await put(id, 'task', opted)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'reader@example.test' })
  await t.hub.reload()
  const reader = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
  await reader.pair(invite.code)
  expect((await requestStop(id, firstRun, reader)).status).toBe(403)
  expect((await requestStop(id, nextRun)).status).toBe(409)
  const waiting = hub('/hub/jobs/cancellations?wait=1', 'GET')
  const other = await pairedDevice(t.hub, 'other-owner-device')
  const both = await Promise.all([requestStop(id), requestStop(id, firstRun, other)])
  const [one, two] = await Promise.all(both.map(r => r.json() as Promise<{ job: Job }>))
  expect(one!.job).toMatchObject({ state: 'running', cancel: { state: 'requested', id: expect.any(String) } })
  expect(two).toEqual(one)
  expect(await (await waiting).json()).toEqual({ jobs: [one!.job] })
  expect(await pending(peer)).toEqual([])
  const recovered = new Jobs(t.hub)
  try {
    await recovered.init()
    expect((await recovered.read(id)).jobs).toEqual([one!.job])
    expect(await recovered.cancel(id, 'task', firstRun)).toEqual(one)
  } finally { recovered.stop() }
  const result = { run_id: firstRun, cancel_id: one!.job.cancel!.id, cancel_result: 'cancelled', state: 'failed', at: 20 }
  expect((await put(id, 'task', result, peer)).status).toBe(403)
  expect((await put(id, 'task', { ...result, cancel_id: nextRun })).status).toBe(409)
  expect(await pending()).toEqual([one!.job])
  for (let i = 0; i < 2; i++) expect((await put(id, 'task', result)).status).toBe(200)
  expect(await pending()).toEqual([])
  expect(await (await requestStop(id)).json()).toMatchObject({ job: { cancel: { state: 'cancelled', id: result.cancel_id } } })
  await put(id, 'task', { ...opted, at: 25, state: 'done' })
  expect(await jobs(id)).toMatchObject([{ state: 'failed', value: 3, cancel: { state: 'cancelled' } }])
  await put(id, 'task', { ...opted, at: 30, run_id: nextRun })
  expect((await hub(`/hub/jobs/${id}/task`, 'DELETE')).status).toBe(409)
  expect((await requestStop(id)).status).toBe(409)
  expect((await put(id, 'task', { ...result, at: 40 })).status).toBe(409)
  expect(await jobs(id)).toMatchObject([{ run_id: nextRun, state: 'running' }])
  await put(id, 'task', { run_id: nextRun, state: 'done', at: 50 })
})

test('a lost request response is recovered by the runner, and neither stale progress nor opt-out can erase it', async () => {
  const { id } = await session('lost cancellation response')
  await put(id, 'task', opted)
  const lost = await requestStop(id)
  await lost.body?.cancel()
  const [job] = await pending()
  expect(job?.cancel?.state).toBe('requested')
  await waitFor(() => events(id).some(e => e.job?.cancel?.id === job!.cancel!.id))
  expect((await put(id, 'task', { ...opted, cancellable: false, at: 11 })).status).toBe(409)
  await put(id, 'task', { ...opted, at: 12, value: 5 })
  await t.hub.jobs.sweep(performance.now() + 130_000)
  expect(await pending()).toMatchObject([{ state: 'stalled', value: 5, cancel: job!.cancel }])
  await put(id, 'task', { run_id: firstRun, at: 13, state: 'done' })
  expect(await pending()).toEqual([])
  expect((await requestStop(id)).status).toBe(409)
})

test('a refusal keeps progress live and a natural finish wins over a late cancellation', async () => {
  const { id } = await session('stop refused')
  await put(id, 'task', opted)
  await requestStop(id)
  const result = { run_id: firstRun, cancel_id: (await pending())[0]!.cancel!.id, cancel_result: 'failed', cancel_error: 'Not available', at: 12 }
  await put(id, 'task', result)
  expect(await jobs(id)).toMatchObject([{ state: 'running', cancel: { state: 'failed', error: 'Not available' } }])
  expect(await pending()).toEqual([])
  await put(id, 'task', { run_id: firstRun, at: 14, state: 'done' })
  await put(id, 'task', { ...opted, run_id: nextRun, at: 16 })
  await requestStop(id, nextRun)
  const cancel_id = (await pending())[0]!.cancel!.id
  await put(id, 'task', { run_id: nextRun, at: 18, state: 'done' })
  await put(id, 'task', { run_id: nextRun, cancel_id, cancel_result: 'cancelled', at: 20, state: 'failed' })
  expect(await jobs(id)).toMatchObject([{ state: 'done' }])
  expect((await jobs(id))[0]?.cancel).toBeUndefined()
})

test('a job goes with its delete, with its card\'s message and with its thread; a thread takes 50 unfinished jobs', async () => {
  const thread = await session('removal')
  const card = await thread.send('Copy: 1 of 2')
  await put(thread.id, 'one', { label: 'One', message_id: card.id })
  await put(thread.id, 'two', { label: 'Two' })
  expect((await hub(`/hub/jobs/${thread.id}/two`, 'DELETE', undefined, peer)).status).toBe(403)
  expect((await hub(`/hub/jobs/${thread.id}/two`, 'DELETE')).status).toBe(200)
  await waitFor(() => events(thread.id).some((d) => d.id === 'two' && d.deleted === true))
  expect((await jobs(thread.id)).map((j) => j.id)).toEqual(['one'])
  await card.delete()
  await waitFor(async () => (await jobs(thread.id)).length === 0)
  expect(events(thread.id).some((d) => d.id === 'one' && d.deleted === true)).toBe(true)

  for (let i = 0; i < MAX_OPEN_PER_THREAD; i++) expect((await put(thread.id, `j${i}`, { label: `Job ${i}` })).status).toBe(200)
  expect((await put(thread.id, 'one-more', { label: 'One more' })).status).toBe(409)
  // A finished one makes room.
  await put(thread.id, 'j0', { state: 'done' })
  expect((await put(thread.id, 'one-more', { label: 'One more' })).status).toBe(200)
  await thread.delete()
  await waitFor(async () => (await t.hub.store.db.execute({ sql: 'SELECT count(*) AS n FROM jobs WHERE thread_id = ?', args: [thread.id] })).rows[0]!['n'] === 0)
  expect(((await (await hub('/hub/jobs', 'GET')).json()) as { jobs: Job[] }).jobs.filter((j) => j.thread_id === thread.id)).toEqual([])
})

test('a job its bot says waits is marked waiting, read by the apps, until a later word without it', async () => {
  const thread = await session('queued')
  const made = (await (await put(thread.id, 'build', { label: 'Build', detail: 'test lock', waiting: true })).json()) as { job: Job }
  expect(made.job).toMatchObject({ state: 'running', waiting: true, detail: 'test lock' })
  await waitFor(() => events(thread.id).at(-1)?.job?.waiting === true)
  expect((await jobs(thread.id))[0]).toMatchObject({ id: 'build', waiting: true })
  expect((await put(thread.id, 'build', { waiting: 'yes' })).status).toBe(400)
  // The next word without it: running, no longer waiting.
  const going = (await (await put(thread.id, 'build', { value: 1, max: 4 })).json()) as { job: Job }
  expect(going.job.state).toBe('running')
  expect(going.job.waiting).toBeUndefined()
  await waitFor(() => events(thread.id).at(-1)?.job?.value === 1)
  expect(events(thread.id).at(-1)!.job!.waiting).toBeUndefined()
  // A finished job never waits.
  const done = (await (await put(thread.id, 'build', { state: 'done', waiting: true })).json()) as { job: Job }
  expect(done.job.waiting).toBeUndefined()
})

test('the readers are told when it is through, by the hub\'s clock; not while it waits, and not once it ended', async () => {
  const thread = await session('A job with a pace')
  const clock = vi.spyOn(performance, 'now'), real = performance.timeOrigin
  let ahead = 0
  clock.mockImplementation(() => Date.now() - real + ahead)
  try {
    const say = async (value: number, more: object = {}) => {
      expect((await put(thread.id, 'pace', { label: 'Read the photos', value, max: 100, ...more })).status).toBe(200)
      return (await jobs(thread.id)).find((j) => j.id === 'pace')!
    }
    expect((await say(10)).ends_at).toBeUndefined()
    ahead += 60_000
    expect((await say(20)).ends_at).toBeUndefined()
    ahead += 60_000
    const job = await say(30)
    expect((job.ends_at! - Date.now()) / 60_000).toBeCloseTo(7, 1)
    expect(t.hub.jobs.endsAt(thread.id, 'pace')).toBe(job.ends_at)
    // A pace that moves a little moves nothing: what was told stands until it is off by more than a step.
    ahead += 30_000
    expect((await say(34)).ends_at).toBe(job.ends_at)
    expect((await say(30, { waiting: true })).ends_at).toBeUndefined()
    expect(t.hub.jobs.endsAt(thread.id, 'pace')).toBeUndefined()
    for (const value of [40, 50, 60]) { ahead += 60_000; await say(value) }
    expect((await jobs(thread.id)).find((j) => j.id === 'pace')!.ends_at).toBeDefined()
    expect((await say(100, { state: 'done' })).ends_at).toBeUndefined()
  } finally { clock.mockRestore() }
})
