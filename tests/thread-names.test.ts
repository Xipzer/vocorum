// Thread names that last (src/thread-names.ts): every title kept, the first one as original_title
// and findable by search; a role line the machine's bot or the owner sets; and the lifecycle the
// hub works out (live, routine, done). Devices read them in /client/state and thread updates.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createClient } from '@libsql/client'
import type { Hub } from '../src/hub.ts'
import { ThreadNames } from '../src/thread-names.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Fields = { id: string; name: string; original_title: string | null; title_history: Array<{ name: string; at: string }>; role_line: string | null; lifecycle: string | null; output: boolean }
type Frame = { t: string; d: Fields }
const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
let bot: Client<true>, token: string, parent: TextChannel, socket: WebSocket
const frames: Frame[] = []

const hub = (pathname: string, method: string, body: unknown, credential = token) =>
  fetch(`${t.hub.localUrl}${pathname}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const state = async (id: string) => ((await owner.json('/client/state')) as { threads: Fields[] }).threads.find((th) => th.id === id)!
const updates = (id: string) => frames.filter((f) => f.t === 'THREAD_UPDATE' && f.d.id === id).map((f) => f.d)

async function thread(name: string) {
  const project = (await bot.channels.fetch(parent.id)) as TextChannel
  return (await project.threads.create({ name })) as ThreadChannel
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const one = await t.hub.store.addBot(machine)
  token = `${one.clientId}:${one.secret}`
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

test('a renamed thread keeps its first title, every title in order, and is found by search under an old name', async () => {
  const th = await thread('please look at why the deploy script fails on the mac')
  expect((await state(th.id)).original_title).toBe('please look at why the deploy script fails on the mac')
  await th.setName('Deploy Fixer')
  await waitFor(() => updates(th.id).some((u) => u.name === 'Deploy Fixer'))
  const update = updates(th.id).find((u) => u.name === 'Deploy Fixer')!
  expect(update.original_title).toBe('please look at why the deploy script fails on the mac')
  await th.setName('Billing Backend Manager')
  const now = await state(th.id)
  expect(now.name).toBe('Billing Backend Manager')
  expect(now.original_title).toBe('please look at why the deploy script fails on the mac')
  expect(now.title_history.map((h) => h.name)).toEqual(['please look at why the deploy script fails on the mac', 'Deploy Fixer', 'Billing Backend Manager'])
  // A rename to the same name adds nothing.
  await th.setName('Billing Backend Manager')
  expect((await state(th.id)).title_history).toHaveLength(3)
  await th.send('the fix is in')
  const search = (q: string) => owner.json(`/client/search?q=${encodeURIComponent(q)}`)
  await waitFor(async () => JSON.stringify(await search('in:"deploy fixer" fix')).includes('the fix is in'))
  expect(JSON.stringify(await search('in:"some other name" fix'))).not.toContain('the fix is in')
})

test('the role line: the machine bot or the owner sets it, every device hears it, and it is one line', async () => {
  const th = await thread('role line')
  const answer = await hub(`/hub/threads/${th.id}/meta`, 'PUT', { role_line: 'Keeps the hub\n  deploys   green' })
  expect(answer.status).toBe(200)
  expect(((await answer.json()) as Fields).role_line).toBe('Keeps the hub deploys green')
  await waitFor(() => updates(th.id).some((u) => u.role_line === 'Keeps the hub deploys green'))
  expect((await state(th.id)).role_line).toBe('Keeps the hub deploys green')
  // No length cap (Vocorum keeps whatever is sent).
  const long = 'word '.repeat(2000).trim()
  await owner.json(`/client/channels/${th.id}`, { method: 'PATCH', json: { role_line: long } })
  expect((await state(th.id)).role_line).toBe(long)
  await owner.json(`/client/channels/${th.id}`, { method: 'PATCH', json: { role_line: null } })
  expect((await state(th.id)).role_line).toBeNull()
  // A bot reads what a device set: all the threads of its servers, or one.
  await owner.json(`/client/channels/${th.id}`, { method: 'PATCH', json: { role_line: 'Set from a phone' } })
  const read = async (query = '') => ((await (await fetch(`${t.hub.localUrl}/hub/threads/meta${query}`, { headers: { authorization: `Bot ${token}` } })).json()) as { threads: Array<Record<string, unknown>> }).threads
  expect((await read()).find((row) => row['thread'] === th.id)).toEqual({ thread: th.id, name: 'role line', original_title: 'role line', role_line: 'Set from a phone', lifecycle: null, output: false, machine })
  expect(await read(`?thread=${th.id}`)).toHaveLength(1)
  expect((await read()).length).toBeGreaterThan(1)
  expect((await fetch(`${t.hub.localUrl}/hub/threads/meta?thread=x`, { headers: { authorization: `Bot ${token}` } })).status).toBe(400)
  await owner.json(`/client/channels/${th.id}`, { method: 'PATCH', json: { role_line: null } })
  expect((await hub(`/hub/threads/${th.id}/meta`, 'PUT', { role_line: 5 })).status).toBe(400)
  expect((await hub('/hub/threads/123/meta', 'PUT', { role_line: 'x' })).status).toBe(404)
})

test('a thread that only reports: its bot says so, every device hears it, and it outlives a restart', async () => {
  const th = await thread('treasury'), other = await thread('a chat')
  expect((await hub(`/hub/threads/${th.id}/meta`, 'PUT', { output: true })).status).toBe(200)
  await waitFor(() => updates(th.id).some((u) => u.output))
  expect([(await state(th.id)).output, (await state(other.id)).output]).toEqual([true, false])
  // What is left out stays, and one that is wrong changes nothing.
  await hub(`/hub/threads/${th.id}/meta`, 'PUT', { routine: true })
  expect((await hub(`/hub/threads/${th.id}/meta`, 'PUT', { output: false, routine: 'no' })).status).toBe(400)
  expect(await state(th.id)).toMatchObject({ output: true, lifecycle: 'routine' })
  const again = new ThreadNames(t.hub)
  await again.start()
  expect([again.fields(th.id, false).output, again.fields(other.id, false).output]).toEqual([true, false])
  await hub(`/hub/threads/${th.id}/meta`, 'PUT', { output: false })
  expect((await state(th.id)).output).toBe(false)
})

test('a hub whose thread facts are from before keeps them, and none of its threads is a feed', async () => {
  const db = createClient({ url: 'file::memory:' })
  await db.execute('CREATE TABLE thread_meta (thread TEXT PRIMARY KEY, role_line TEXT, routine INTEGER NOT NULL DEFAULT 0)')
  await db.execute("INSERT INTO thread_meta VALUES ('1', 'Checks the deploys', 1)")
  const names = new ThreadNames({ store: { db }, sessions: { toldOf: () => undefined } } as unknown as Hub)
  await names.start()
  await names.start()
  expect(names.fields('1', false)).toMatchObject({ role_line: 'Checks the deploys', lifecycle: 'routine', output: false })
  db.close()
})

test('lifecycle: routine when a routine started it, live while its agent works, done when archived', async () => {
  const th = await thread('nightly report')
  expect((await state(th.id)).lifecycle).toBeNull()
  await hub(`/hub/threads/${th.id}/meta`, 'PUT', { routine: true })
  expect((await state(th.id)).lifecycle).toBe('routine')
  await th.send('Working on it')
  await th.sendTyping()
  await waitFor(() => t.hub.sessions.summaryOf(th.id)?.state === 'busy')
  await waitFor(() => updates(th.id).some((u) => u.lifecycle === 'live'))
  expect((await state(th.id)).lifecycle).toBe('live')
  await th.setArchived(true)
  await waitFor(() => updates(th.id).some((u) => u.lifecycle === 'done'))
  expect((await state(th.id)).lifecycle).toBe('done')
})

test('a thread that was live when the hub started again: a device that read it so hears when it ends', async () => {
  const th = await thread('evening report')
  await th.send('Working on it')
  await th.sendTyping()
  await waitFor(() => updates(th.id).some((u) => u.lifecycle === 'live'))
  // The hub of now has told nobody anything yet; a device reads the state from it.
  const names = t.hub.threadNames as unknown as { told: Map<string, unknown>; read: Set<string> }
  names.told.clear()
  names.read.clear()
  expect((await state(th.id)).lifecycle).toBe('live')
  await th.send('Done.\n-# *sample-project ⋅ main ⋅ 1m 2s ⋅ 5% ⋅ claude-opus-5-5*')
  await waitFor(() => t.hub.sessions.summaryOf(th.id)?.state === 'done')
  await waitFor(() => updates(th.id).at(-1)?.lifecycle === null)
})

test('a run its own computer tells of is live from its start to its end, whatever its messages look like', async () => {
  const th = await thread('quiet report')
  await th.send('Ready.')
  await waitFor(() => t.hub.sessions.summaryOf(th.id))
  const { activityEpoch: epoch } = await (await hub('/hub/hello', 'POST', { features: ['live', 'activity-v1'] })).json() as { activityEpoch: string }
  const report = (seq: number, threads: object[]) => hub('/hub/activity', 'PUT', { epoch, seq, threads, ended: [] })
  await report(1, [{ id: th.id, running: true, workers: false, waiting: false, startedAt: Date.now() }])
  await waitFor(() => updates(th.id).at(-1)?.lifecycle === 'live')
  expect((await state(th.id)).lifecycle).toBe('live')
  await report(2, [])
  await waitFor(() => updates(th.id).at(-1)?.lifecycle === null)
  expect((await state(th.id)).lifecycle).toBeNull()
})

test('first titles from before the hub kept them: added once, never over what the hub saw, and only for the bot`s own servers', async () => {
  const th = await thread('Hub Ops')
  const first = new Date(Date.now() - 86_400_000).toISOString()
  const r = await (await hub('/hub/threads/titles', 'POST', { titles: [{ thread: th.id, name: 'can you set up the routines for the hub', at: first }] })).json()
  expect(r).toEqual({ added: 1 })
  expect((await state(th.id)).original_title).toBe('can you set up the routines for the hub')
  // Later than what the hub has, or already there: nothing changes.
  expect(await (await hub('/hub/threads/titles', 'POST', { titles: [{ thread: th.id, name: 'later', at: new Date().toISOString() }, { thread: th.id, name: 'Hub Ops', at: first }] })).json()).toEqual({ added: 0 })
  expect((await state(th.id)).title_history.map((h) => h.name)).toEqual(['can you set up the routines for the hub', 'Hub Ops'])
  expect((await hub('/hub/threads/titles', 'POST', { titles: [{ thread: 'nope', name: 'x' }] })).status).toBe(400)
})

test('a deleted thread takes what was kept about it with it', async () => {
  const th = await thread('short lived')
  await hub(`/hub/threads/${th.id}/meta`, 'PUT', { role_line: 'gone soon' })
  await th.delete()
  await waitFor(async () => (await t.hub.store.db.execute({ sql: 'SELECT COUNT(*) AS n FROM thread_titles WHERE thread = ?', args: [th.id] })).rows[0]!['n'] === 0)
  expect((await t.hub.store.db.execute({ sql: 'SELECT COUNT(*) AS n FROM thread_meta WHERE thread = ?', args: [th.id] })).rows[0]!['n']).toBe(0)
})

test('two quick changes to one thread reach devices in the order they were made', async () => {
  const th = await thread('quick roles')
  const real = t.hub.boards.withoutCarriers.bind(t.hub.boards)
  // The first change's count read answers last.
  const slow = vi.spyOn(t.hub.boards, 'withoutCarriers').mockImplementationOnce(async (rows) => { await new Promise((r) => setTimeout(r, 300)); return real(rows) })
  try {
    await t.hub.threadNames.setRole(th.id, 'First')
    await t.hub.threadNames.setRole(th.id, 'Second')
    await waitFor(() => updates(th.id).filter((u) => u.role_line).length >= 2)
  } finally { slow.mockRestore() }
  expect(updates(th.id).map((u) => u.role_line).filter(Boolean)).toEqual(['First', 'Second'])
})
