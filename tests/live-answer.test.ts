// The reply as it is written (src/live-runs.ts `answer`): the machine's bot sends the agent's reply text
// with its live run, and the hub sends it on, masked, to the Talk bot only while a talk room is open on
// that thread, so talk mode speaks the first sentence before the whole reply is posted.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import { generateSnowflake } from 'discord-digital-twin/src'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Answer = { thread_id: string; run: string | null; block?: string; offset?: number; text?: string }
const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
let bot: Client<true>, talk: Client<true>, token: string, parent: TextChannel
const heard: Answer[] = []
const devices: Array<{ t: string; d: Record<string, unknown> }> = []

const live = (thread: string, body: unknown) =>
  fetch(`${t.hub.localUrl}/hub/live/${thread}`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const said = (thread: string) => {
  let text = ''
  for (const d of heard.filter((a) => a.thread_id === thread)) text = d.run === null ? '' : text.slice(0, d.offset) + d.text
  return text
}

async function room(channel: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${channel}&talk=1`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()))
  await once(ws, 'open')
  return { leave: async () => { ws.close(); await closed } }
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
  const one = await t.hub.store.addBot(machine), two = await t.hub.store.addBot('talk')
  await t.hub.store.setBotUser('talk', 'Talk', generateSnowflake)
  token = `${one.clientId}:${one.secret}`
  await t.hub.reload()
  const login = async (credential: string) => {
    const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
    const ready = once(client, 'clientReady')
    await client.login(credential)
    await ready
    return client
  }
  bot = await login(token)
  talk = await login(`${two.clientId}:${two.secret}`)
  talk.on('raw', (p: { t: string; d: Answer }) => { if (p.t === 'THREAD_ANSWER') heard.push(p.d) })
  const events = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  events.on('message', (raw) => devices.push(JSON.parse(String(raw))))
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
})

afterAll(async () => {
  await bot?.destroy()
  await talk?.destroy()
  if (t) await t.cleanup()
  vi.unstubAllEnvs()
})

test('the reply reaches the Talk bot as it is written while his talk room is open, and nobody else', async () => {
  const thread = await session('spoken reply')
  // No room yet: kept, not sent.
  let answer = await (await live(thread.id, { seq: 1, run: 'exec_1', answer: { block: 'a1', offset: 0, text: 'Sure. ' } })).json()
  expect(answer).toMatchObject({ answer_length: 6 })
  await new Promise((r) => setTimeout(r, 200))
  expect(heard).toEqual([])

  const r = await room(thread.id)
  try {
    // The room opened mid-reply: the whole text so far, then deltas.
    answer = await (await live(thread.id, { seq: 2, run: 'exec_1', answer: { block: 'a1', offset: 6, text: 'The plan has three steps.' } })).json()
    expect(answer).toMatchObject({ answer_length: 31 })
    await waitFor(() => (said(thread.id) === 'Sure. The plan has three steps.' ? true : undefined))
    expect(heard.at(-1)).toMatchObject({ offset: 0 })
    await live(thread.id, { seq: 3, run: 'exec_1', answer: { block: 'a1', offset: 31, text: ' First, the key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA is set.' } })
    await waitFor(() => (said(thread.id).endsWith('is set.') ? true : undefined))
    expect(said(thread.id)).not.toContain('sk-ant-api03')
    expect(heard.at(-1)).toMatchObject({ offset: 31 })
    // A delta past what the hub has is refused, as for reasoning.
    expect((await live(thread.id, { seq: 4, run: 'exec_1', answer: { block: 'a1', offset: 9999, text: 'x' } })).status).toBe(409)
    // The run ends: the Talk bot is told.
    await live(thread.id, { seq: 5, run: 'exec_1', reasoning: null, tools: [] })
    await waitFor(() => (heard.at(-1)?.run === null ? true : undefined))
  } finally {
    await r.leave()
  }
  // Devices never get the reply text this way: they see it when it is posted.
  expect(JSON.stringify(devices.filter((f) => f.t === 'THREAD_LIVE'))).not.toContain('three steps')
  // His room is closed: a new reply is not sent on.
  const count = heard.length
  await live(thread.id, { seq: 6, run: 'exec_2', answer: { block: 'b1', offset: 0, text: 'Later reply.' } })
  await new Promise((r) => setTimeout(r, 200))
  expect(heard.length).toBe(count)
})
