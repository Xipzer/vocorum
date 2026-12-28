// A computer that was removed says nothing more: what waited for its word ends with it, in what the hub tells and after a
// restart, and another one added by the same name starts with none of it.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Hub } from '../src/hub.ts'
import type { Job } from '../src/jobs.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

const machine = 'Old-Runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
const bots: Client[] = []

async function comes(name: string) {
  const { clientId, secret } = await t.hub.store.addBot(name), token = `${clientId}:${secret}`
  await t.hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } })
  bots.push(bot)
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  const post = (at: string, method: string, body: unknown) => fetch(`${t.hub.localUrl}${at}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => {
    if (!r.ok) throw new Error(`${method} ${at}: ${r.status}`)
    return r.json() as Promise<any>
  })
  const { activityEpoch } = await post('/hub/hello', 'POST', { features: ['live', 'activity-v1', 'delivery-v1'] })
  return { bot, post, activity: (threads: unknown[], seq = 1) => post('/hub/activity', 'PUT', { epoch: activityEpoch, seq, ended: [], threads }) }
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
})
afterAll(async () => {
  for (const bot of bots) await bot.destroy()
  await t.cleanup()
  vi.unstubAllEnvs()
})

test('what a removed computer owed, ran, asked and planned ends with it', async () => {
  const { bot, post, activity } = await comes(machine)
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  const project = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  const asks = await project.threads.create({ name: 'Asks' }), fails = await project.threads.create({ name: 'Fails' }), runs = await project.threads.create({ name: 'Runs' })
  await runs.send('Working on it')
  await asks.send('**Question:** Which lamp first?')
  await fails.send({ flags: 1 << 15, components: [{ type: 17, accent_color: 0xef4444, components: [{ type: 10, content: 'The build failed.' }] }] } as never)
  const state = (id: string) => t.hub.sessions.toldOf(id)?.state
  await waitFor(() => state(asks.id) === 'waiting' && state(fails.id) === 'failed')
  await post(`/hub/jobs/${runs.id}/copy`, 'PUT', { label: 'Copying the maps', value: 40, max: 100, at: Date.now() })
  await post('/hub/mirror/routines', 'PUT', { routines: [{ id: '7', prompt: 'Look at the tide', schedule: '0 9 * * *', channel_id: project.id, status: 'failed' }] })
  await activity([{ id: runs.id, running: true, workers: false, waiting: false, startedAt: Date.now() }])
  await post('/hub/usage/plans', 'PUT', { accounts: [{ id: 'claude:sam', provider: 'Claude', kind: 'plan', name: 'Max', account: 'sam@example.com', status: 'login', active: true, limits: [] }] })
  const logins = async () => [((await owner.json('/client/state')).login_news ?? []).length, ((await owner.json('/client/usage/plans')) as { accounts: unknown[] }).accounts.length]
  await waitFor(async () => (await logins()).join() === '1,1')
  const key = await post('/hub/secret-asks', 'POST', { thread: asks.id, names: ['TIDE_KEY'] })
  await bot.destroy()
  const message = (await owner.json(`/client/channels/${runs.id}/messages`, { method: 'POST', json: { content: 'And the pier?' } })) as { id: string }
  const inbox = async () => ((await owner.json(`/client/channels/${runs.id}/messages`)) as { messages: Array<{ id: string; inbox?: { state: string; reason?: string } }> }).messages.find((m) => m.id === message.id)?.inbox
  const job = async () => ((await owner.json(`/client/threads/${runs.id}/jobs`)) as { jobs: Job[] }).jobs[0]!
  const routines = async () => ((await owner.json('/client/routines')) as { machines: Array<{ machine: string }> }).machines.filter((m) => m.machine === machine)
  expect((await inbox())?.state).toBe('committed')
  expect((await job()).state).toBe('running')
  expect(await routines()).toHaveLength(1)

  const card = async () => ((await owner.json(`/client/channels/${asks.id}/messages`)) as { messages: Array<{ id: string; secret_ask?: { state: string } }> }).messages.find((m) => m.id === key.message_id)?.secret_ask?.state
  expect(await card()).toBe('open')

  await t.hub.store.revokeBot(machine)
  await t.hub.reload()
  const ended = async () => {
    expect(await card()).toBe('dismissed')
    expect(await inbox()).toMatchObject({ state: 'failed', reason: 'This computer was removed.' })
    expect(await job()).toMatchObject({ state: 'failed', error: 'This computer was removed.' })
    expect(await routines()).toEqual([])
    expect(await logins()).toEqual([0, 0])
    expect([state(asks.id), state(fails.id), state(runs.id)]).toEqual(['idle', 'idle', 'idle'])
    expect(t.hub.sessions.toldOf(runs.id)?.activity?.outOfReach).toBeUndefined()
  }
  await ended()
  // Whatever happens in its chats afterwards works them out anew: from then on only their place says whose they were.
  for (const id of [asks.id, fails.id]) await t.hub.sessions.recompute(id)
  expect(t.hub.sessions.summaryOf(asks.id)).toMatchObject({ machine: null, state: 'waiting' })
  await ended()
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: `${t.paths.root}/web`, extensions: [] })
  const { twin } = t.hub, listen = twin.listen.bind(twin), first: unknown[] = []
  twin.listen = () => { first.push(state(asks.id), state(fails.id)); return listen() }
  await t.hub.start()
  // What the first device that comes back is shown, and an icon counted from it.
  expect(first).toEqual(['idle', 'idle'])
  owner = await pairedDevice(t.hub, 'after')
  await ended()

  // One of that name again: it is asked for nothing of before, and can be waited for as any other.
  const next = await comes(machine)
  expect((await inbox())?.state).toBe('failed')
  expect(await logins()).toEqual([0, 0])
  const again = (await next.bot.channels.fetch(asks.id)) as unknown as { send(text: string): Promise<unknown> }
  await again.send('**Question:** And which one now?')
  await waitFor(() => state(asks.id) === 'waiting')
}, 60_000)

test('a hub from before one of these lists starts with a computer that was removed long ago', async () => {
  const old = await startTestHub({ extensions: [] })
  await old.hub.store.addBot('Attic')
  await old.hub.store.revokeBot('Attic')
  await old.hub.store.db.execute('DROP TABLE secret_asks')
  await old.hub.stop()
  old.hub = new Hub({ paths: old.paths, config: old.config, port: 0, webDir: `${old.paths.root}/web`, extensions: [] })
  try {
    await old.hub.start()
    expect(old.hub.gone.has('attic')).toBe(true)
  } finally {
    await old.cleanup()
  }
}, 60_000)

test('what an agent out of reach had asked waits until he writes there, and nothing says then that it works or did', async () => {
  const name = 'Far-Runner', { bot, activity } = await comes(name)
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${name}`, type: ChannelType.GuildCategory })) as CategoryChannel
  const project = (await guild.channels.create({ name: 'far-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  const asks = await project.threads.create({ name: 'Asks from afar' })
  await asks.send('Two lamps would do.')
  const told = () => t.hub.sessions.toldOf(asks.id)
  await waitFor(() => told()?.machine === name)
  // Its computer alone knows of the question: nothing in the chat asks.
  await activity([{ id: asks.id, running: true, workers: false, waiting: true, startedAt: Date.now() }])
  await waitFor(() => told()?.state === 'waiting')
  await bot.destroy()
  t.hub.sessions.activity.forget(name.toLowerCase())
  expect(told()).toMatchObject({ state: 'waiting', activity: { source: 'stale', outOfReach: true } })
  await owner.json(`/client/channels/${asks.id}/messages`, { method: 'POST', json: { content: 'The second one' } })
  await waitFor(() => told()?.state === 'idle')
  expect(told()?.activity).toEqual({ working: false, workers: false, source: 'stale' })
})
