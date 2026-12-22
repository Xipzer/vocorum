// A stretch of a thread's steps, asked of the machine that ran its agent (src/thread-steps.ts).
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { snowflakeTime } from '../src/discord/rest.ts'
import { MachineAsk } from '../src/machine-ask.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const machine = 'fixture-runner'
const KEY = `sk-ant-api03-${'q7Zt'.repeat(20)}`
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
let bot: Client<true>, token: string, peer: string, thread: ThreadChannel
const asked: Array<Record<string, any>> = []

const hub = (pathname: string, method: string, body: unknown, credential = token) =>
  fetch(`${t.hub.localUrl}${pathname}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const read = (query = '', device = owner, id = thread.id) => device.fetch(`/client/threads/${id}/steps${query}`)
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
  bot.on('raw', (p: { t: string; d: Record<string, any> }) => void (p.t === 'THREAD_STEPS' && asked.push(p.d)))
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

test('a Kimaki that does not tell its steps yet: said at once, nothing is waited for', async () => {
  expect((await read()).status).toBe(503)
  expect(asked).toEqual([])
  const hello = (await (await hub('/hub/hello', 'POST', { features: ['live', 'thread-steps'] })).json()) as { features: string[] }
  expect(hello.features).toContain('thread-steps')
  expect((await owner.json('/client/state')).features).toContain('thread-steps')
})

test('the stretch between two messages is asked of its machine by time, and only that machine may answer', async () => {
  const [after, before] = [(await thread.send('one')).id, (await thread.send('two')).id]
  const answer = read(`?after=${after}&before=${before}`)
  const q = await question(0)
  expect(q).toMatchObject({ thread_id: thread.id, from: snowflakeTime(after), to: snowflakeTime(before), limit: 200 })
  expect(Math.abs(q['now'] - Date.now())).toBeLessThan(5_000)
  const steps = [{ id: 'p/msg_1/0', at: 5, line: '-# thought · 3s · Look', text: `Look with ${KEY}` }, { id: 't/msg_1/c1', at: 6, line: '-# ┣ read _notes.md_' }]
  expect((await hub(`/hub/steps/${q['request']}`, 'PUT', { steps, next: null }, peer)).status).toBe(404)
  expect((await hub('/hub/steps/never-asked', 'PUT', { steps, next: null })).status).toBe(404)
  expect((await hub(`/hub/steps/${q['request']}`, 'PUT', { steps: [{ line: 7 }] })).status).toBe(400)
  expect((await hub(`/hub/steps/${q['request']}`, 'PUT', { steps, next: '6.12' })).status).toBe(200)
  const got = await (await answer).json()
  expect(got).toEqual({ steps: [{ ...steps[0], text: 'Look with [redacted]' }, steps[1]], next: '6.12' })
  expect((await hub(`/hub/steps/${q['request']}`, 'PUT', { steps, next: null })).status).toBe(404)
  // On from there, up to now.
  const rest = read(`?after=${after}&next=6.12`)
  const more = await question(1)
  expect(more).toMatchObject({ to: null, next: '6.12' })
  await hub(`/hub/steps/${more['request']}`, 'PUT', { steps: [], next: null })
  expect(await (await rest).json()).toEqual({ steps: [], next: null })
})

test('who may not read the thread may not read its steps; a wrong question is not passed on', async () => {
  const userId = await t.hub.twin.createUser({ username: 'stranger' })
  await t.hub.store.setProfile(userId, { tailscaleLogin: 'stranger@example.test' })
  await t.hub.refreshLogins()
  const stranger = new TestDevice(t.hub, { 'tailscale-user-login': 'stranger@example.test' })
  await stranger.pair(await t.hub.store.createPairing('stranger', { userId }))
  expect([403, 404]).toContain((await read('', stranger)).status)
  expect((await read('?after=yesterday')).status).toBe(400)
  expect((await read('?next=6;drop')).status).toBe(400)
  const notes = (await thread.guild.channels.create({ name: 'notes', type: ChannelType.GuildText })) as TextChannel
  const quiet = (await notes.threads.create({ name: 'nobody worked here' })) as ThreadChannel
  t.hub.access.invalidate()
  expect((await read('', owner, quiet.id)).status).toBe(404)
  expect(asked).toHaveLength(2)
})

test('a machine that does not answer is not waited for longer than said', async () => {
  const ask = new MachineAsk(t.hub, { event: 'THREAD_STEPS', feature: 'thread-steps', waitMs: 50, away: { status: 503, message: 'away' } })
  await expect(ask.ask(machine, {})).rejects.toMatchObject({ status: 504 })
  expect(() => ask.asked(asked.at(-1)!['request'], machine)).toThrow('Nothing was asked for')
})
