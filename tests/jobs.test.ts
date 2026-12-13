// Long jobs (src/jobs.ts): a script's progress from the thread's machine to the thread's readers
// with no model turn, stored by the hub, which itself calls a silent job stalled.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Jobs, MAX_OPEN_PER_THREAD, type Job } from '../src/jobs.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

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
    await recovered.start()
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

test('the hub calls a job stalled when nothing came for stale_after_s, and running again at the next word', async () => {
  const thread = await session('stall')
  await put(thread.id, 'copy', { label: 'Copy', value: 1, max: 10, stale_after_s: 30 })
  await t.hub.jobs.sweep(Date.now() + 29_000)
  expect((await jobs(thread.id))[0]!.state).toBe('running')
  await t.hub.jobs.sweep(Date.now() + 31_000)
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
  // The hub's clock moves only when the test says, so the gaps between reports are exact.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  try {
    const state = async (id: string) => (await jobs(thread.id)).find((j) => j.id === id)!.state
    // Reports the job's PUTs `gaps` seconds apart, then says when it is first called stalled.
    const stalledAfter = async (id: string, gaps: number[], first: Record<string, unknown> = {}) => {
      expect((await put(thread.id, id, { label: id, value: 0, ...first })).status).toBe(200)
      for (const [i, gap] of gaps.entries()) {
        vi.setSystemTime(Date.now() + gap * 1000)
        expect((await put(thread.id, id, { value: i + 1 })).status).toBe(200)
      }
      const last = Date.now()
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
    vi.setSystemTime(Date.now() + 15_000)
    expect(((await (await put(thread.id, 'every-2s', { value: 9 })).json()) as { job: Job }).job.state).toBe('running')
    expect(await state('every-2s')).toBe('running')
    for (const id of ['every-2s', 'every-30s', 'uneven', 'settled', 'slow', 'single', 'explicit']) await put(thread.id, id, { state: 'done' })
  } finally {
    vi.useRealTimers()
  }
})

test('a job outlives a hub restart, and the wait for its next word starts then', async () => {
  const thread = await session('restart')
  const { job } = (await (await put(thread.id, 'train', { label: 'Training', value: 3, max: 9, stale_after_s: 10 })).json()) as { job: Job }
  const reborn = new Jobs(t.hub)
  await reborn.start()
  try {
    expect((await reborn.read(thread.id)).jobs).toEqual([job])
    await reborn.sweep(Date.now() + 9_000)
    expect((await reborn.read(thread.id)).jobs[0]!.state).toBe('running')
    await reborn.sweep(Date.now() + 11_000)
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
