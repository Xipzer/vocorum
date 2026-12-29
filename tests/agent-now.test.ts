// What a thread's agent runs on now, as its own computer says it (docs/thread-activity.md, `now`): during a run, after a
// compaction and after a change no line tells of, the lines of the chat do not say it.
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, bot: Client, token: string, epoch: string, seq = 0
const post = async (at: string, method: string, body: unknown) => {
  const r = await fetch(`${t.hub.localUrl}${at}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(r.status, at).toBe(200)
  return r.json() as Promise<any>
}
const hello = async (features = ['live', 'activity-v1', 'agent-now-v1']) => {
  const answer = await post('/hub/hello', 'POST', { features })
  epoch = answer.activityEpoch
  return answer.features as string[]
}
const report = (now?: unknown) => post('/hub/activity', 'PUT', { epoch, seq: ++seq, ended: [], threads: [], ...(now !== undefined && { now }) })
const FOOT = '-# *main ⋅ 2m 10s ⋅ 71% ⋅ claude-opus-5-5#high*'
let project: TextChannel
const thread = async (...lines: string[]) => {
  const one = await project.threads.create({ name: 'Lamps' })
  for (const line of lines) await one.send(line)
  await waitFor(() => told(one.id)?.model)
  return one
}
const told = (id: string) => { const s = t.hub.sessions.toldOf(id); return s && { model: s.model, context: s.context } }

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const added = await t.hub.store.addBot('Runner')
  token = `${added.clientId}:${added.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } })
  const ready = once(bot, 'clientReady')
  await bot.login(token); await ready
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: 'Kimaki Runner', type: ChannelType.GuildCategory })) as CategoryChannel
  project = (await guild.channels.create({ name: 'sample', type: ChannelType.GuildText, parent: category.id })) as TextChannel
}, 60_000)
afterAll(async () => { await bot?.destroy(); await t?.cleanup() })

test('the newer word counts, and the end of a run chooses nothing', async () => {
  expect(await hello()).toContain('agent-now-v1')
  const { id, send } = await thread(FOOT).then((one) => ({ id: one.id, send: (line: string) => one.send(line) }))
  expect(told(id)).toEqual({ model: { id: 'claude-opus-5-5', effort: 'high' }, context: 71 })
  // Changed with no line, and compacted.
  await report([{ id, model: 'anthropic/claude-sonnet-5', effort: 'low', context: null, at: Date.now() }])
  expect(told(id)).toEqual({ model: { provider: 'anthropic', id: 'claude-sonnet-5', effort: 'low' }, context: 'compacted' })
  // The run that was on its way ends on the model before: how full it is is news, the model is not.
  await send(FOOT)
  await expect.poll(() => told(id)).toEqual({ model: { provider: 'anthropic', id: 'claude-sonnet-5', effort: 'low' }, context: 71 })
  await report([{ id, model: 'anthropic/claude-sonnet-5', effort: 'low', context: 12, at: Date.now() }])
  expect(told(id)?.context).toBe(12)
  // Said after a new hello, before it has measured: the model the chat's last number was of.
  await report([{ id, model: 'anthropic/claude-opus-5-5', effort: 'high', at: Date.now() }])
  expect(told(id)?.context).toBe(71)
  // Not known for a model without a window; an entry from before, or one nobody can read, changes nothing.
  await report([{ id, model: 'local/spare', at: Date.now() }])
  expect(told(id)).toEqual({ model: { provider: 'local', id: 'spare' }, context: undefined })
  await report([{ id, model: 'anthropic/claude-opus-5-5', context: 3, at: Date.now() - 60_000 }, { id, model: 'nothing', at: Date.now() }, { id: 'x' }, null])
  expect(told(id)?.model?.id).toBe('spare')
  // Chosen in the chat after it.
  await send('-# Switched model to Claude Opus 5.5 (high)')
  await expect.poll(() => told(id)?.model).toMatchObject({ name: 'Claude Opus 5.5', effort: 'high' })
})

test('it stands while its computer is away, and a Kimaki that does not tell it leaves the word to the chat', async () => {
  await hello()
  const { id } = await thread(FOOT)
  await report([{ id, model: 'anthropic/claude-sonnet-5', context: 40, at: Date.now() }])
  await report([])
  expect(told(id)).toMatchObject({ model: { id: 'claude-sonnet-5' }, context: 40 })
  const kept = t.hub.sessions.activity.leave()
  expect(JSON.parse(JSON.stringify(kept)).now).toEqual([{ machine: 'runner', told: expect.arrayContaining([[id, expect.objectContaining({ model: 'claude-sonnet-5', context: 40 })]]) }])
  await hello(['live', 'activity-v1'])
  expect(told(id)).toEqual({ model: { id: 'claude-opus-5-5', effort: 'high' }, context: 71 })
})
