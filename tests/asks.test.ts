// What the owner asked and what became of it, asked of each machine as the list is opened (src/asks.ts).
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { TestDevice, memberDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, thread: ThreadChannel
type Side = { token: string; bot: Client<true>; asked: Array<Record<string, any>> }
let yard: Side, shed: Side
const hub = (pathname: string, method: string, body: unknown, side: Side) =>
  fetch(`${t.hub.localUrl}${pathname}`, { method, headers: { authorization: `Bot ${side.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const since = Date.now() - 86_400_000
const list = () => owner.fetch(`/client/asks?since=${since}`)
const ask = (id: string, more = {}) => ({ id, thread_id: thread.id, message_id: '101', words: 'Paint the fence', state: 'open', note: null, created_at: '2026-01-02T10:00:00Z', updated_at: '2026-01-02T10:00:00Z', ...more })
async function side(name: string): Promise<Side> {
  const one = await t.hub.store.addBot(name), token = `${one.clientId}:${one.secret}`, asked: Side['asked'] = []
  await t.hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  bot.on('raw', (p: { t: string; d: Record<string, any> }) => void (p.t === 'ASKS' && asked.push(p.d)))
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  return { token, bot, asked }
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  t.config.ownerDiscordIds = ['100000000000000001']
  owner = await pairedDevice(t.hub)
  yard = await side('yard')
  shed = await side('shed')
  const guild = yard.bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: 'Kimaki yard', type: ChannelType.GuildCategory })) as CategoryChannel
  const parent = (await guild.channels.create({ name: 'garden', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  thread = (await parent.threads.create({ name: 'The fence' })) as ThreadChannel
}, 60_000)
afterAll(async () => { await yard?.bot.destroy(); await shed?.bot.destroy(); await t?.cleanup() })

test('no machine that tells it: the list is not offered, and an empty one names them', async () => {
  expect((await owner.json('/client/state')).features).not.toContain('asks')
  expect(await owner.json(`/client/asks?since=${since}`)).toEqual({ asks: [], missing: ['yard', 'shed'] })
  for (const one of [yard, shed]) expect(((await (await hub('/hub/hello', 'POST', { features: ['asks'] }, one)).json()) as { features: string[] }).features).toContain('asks')
  expect((await owner.json('/client/state')).features).toContain('asks')
})

test('every machine is asked; the newest first, secrets out, and nothing of a chat he cannot read', async () => {
  const reply = list()
  const [a, b] = [(await waitFor(() => yard.asked[0]))!, (await waitFor(() => shed.asked[0]))!]
  expect(a['since']).toBe(since)
  expect(a).not.toHaveProperty('thread')
  // Whose they are is the machine's to hold to: it is told who asks.
  expect([a, b].map((d) => [d['users'], d['unnamed']])).toEqual([[[t.config.ownerUserId, '100000000000000001'], true], [[t.config.ownerUserId, '100000000000000001'], true]])
  expect((await hub(`/hub/asks/${a['request']}`, 'PUT', { asks: [ask('s1:1'), ask('s1:2', { words: 'The gate, password: harbour22fence9931', state: 'done', note: 'It closes', updated_at: '2026-01-02T12:00:00Z' }), ask('s2:1', { thread_id: '99' })] }, shed)).status).toBe(404)
  await hub(`/hub/asks/${a['request']}`, 'PUT', { asks: [ask('s1:1'), ask('s1:2', { words: 'The gate, password: harbour22fence9931', state: 'done', note: 'It closes', updated_at: '2026-01-02T12:00:00Z' }), ask('s2:1', { thread_id: '99' }), ask('s1:4', { state: 'reading', created_at: '2026-01-01T10:00:00Z' })], partial: true, more: true }, yard)
  await hub(`/hub/asks/${(await waitFor(() => yard.asked[1]))!['request']}`, 'PUT', { asks: [] }, yard)
  await hub(`/hub/asks/${b['request']}`, 'PUT', { asks: [ask('s9:1', { words: null, created_at: '2026-01-03T10:00:00Z' })] }, shed)
  const got = await (await reply).json() as { asks: Array<Record<string, unknown>>; missing: string[] }
  expect(got.asks.map((x) => [x['machine'], x['id'], x['title'], x['state'], x['note']])).toEqual([['shed', 's9:1', 'The fence', 'open', undefined], ['yard', 's1:1', 'The fence', 'open', undefined], ['yard', 's1:2', 'The fence', 'done', 'It closes'], ['yard', 's1:4', 'The fence', 'doing', undefined]])
  expect(got).toMatchObject({ missing: ['yard'], more: true })
  expect(got.asks[0]!['words']).toBe('')
  expect(JSON.stringify(got)).not.toContain('harbour')
})

test('a list that is none is refused, and a machine that says nothing is named', async () => {
  const n = yard.asked.length, m = shed.asked.length, reply = list()
  const a = (await waitFor(() => yard.asked[n]))!, b = (await waitFor(() => shed.asked[m]))!
  expect((await hub(`/hub/asks/${b['request']}`, 'PUT', { asks: [{ id: 'x' }] }, shed)).status).toBe(400)
  await hub(`/hub/asks/${a['request']}`, 'PUT', { asks: [ask('s1:1')] }, yard)
  expect(await (await reply).json()).toMatchObject({ asks: [{ id: 's1:1' }], missing: ['shed'] })
}, 20_000)

test('his own word goes to the machine that has it; no one else may see or say', async () => {
  const n = yard.asked.length, post = owner.fetch('/client/asks/yard/s1:1', { method: 'POST', json: { state: 'done' } })
  const a = (await waitFor(() => yard.asked[n]))!
  expect(a).toMatchObject({ set: { id: 's1:1', state: 'done' }, users: [t.config.ownerUserId, '100000000000000001'], unnamed: true })
  await hub(`/hub/asks/${a['request']}`, 'PUT', { asks: [ask('s1:1', { state: 'done', note: 'He said so' })] }, yard)
  expect(await (await post).json()).toMatchObject({ ask: { id: 's1:1', state: 'done', note: 'He said so', machine: 'yard' } })
  const m = yard.asked.length, late = owner.fetch('/client/asks/yard/s1:1', { method: 'POST', json: { state: 'open' } })
  await hub(`/hub/asks/${(await waitFor(() => yard.asked[m]))!['request']}`, 'PUT', { asks: [ask('s1:1')], set: 'gone' }, yard)
  expect((await late).status).toBe(404)
  expect((await owner.fetch('/client/asks/yard/s1:1', { method: 'POST', json: { state: 'doing' } })).status).toBe(400)
  expect((await owner.fetch('/client/asks/barn/s1:1', { method: 'POST', json: { state: 'done' } })).status).toBe(503)
  const { device: other } = await memberDevice(t.hub, 'Sam')
  expect((await other.fetch(`/client/asks?since=${since}`)).status).toBe(403)
  expect((await other.json('/client/state')).features).not.toContain('asks')
})

test('of one thread: only what was asked there, and only the machine that runs it is asked', async () => {
  const before = [yard.asked.length, shed.asked.length], reply = owner.fetch(`/client/asks?since=${since}&thread=${thread.id}`)
  const a = (await waitFor(() => yard.asked[before[0]!]))!
  expect(a['thread']).toBe(thread.id)
  await hub(`/hub/asks/${a['request']}`, 'PUT', { asks: [ask('s1:1'), ask('s1:7', { thread_id: thread.parentId, words: 'The hedge' })] }, yard)
  expect(((await (await reply).json()) as { asks: Array<{ id: string }> }).asks.map((x) => x.id)).toEqual(['s1:1'])
  expect(shed.asked.length).toBe(before[1])
  expect((await owner.fetch(`/client/asks?since=${since}&thread=../x`)).status).toBe(400)
})

test('a machine that has more than it tells is asked for the open ones by themselves: an old one is never lost', async () => {
  const n = yard.asked.length, m = shed.asked.length, began = Date.now(), reply = list()
  await hub(`/hub/asks/${(await waitFor(() => shed.asked[m]))!['request']}`, 'PUT', { asks: [] }, shed)
  await hub(`/hub/asks/${(await waitFor(() => yard.asked[n]))!['request']}`, 'PUT', { more: true, asks: [ask('s1:9', { state: 'done', note: 'It stands' }), ask('s1:8')] }, yard)
  const again = (await waitFor(() => yard.asked[n + 1]))!
  // None closed before he asked: what is open stands in the answer whatever its age.
  expect(Number(again['since'])).toBeGreaterThanOrEqual(began)
  expect(Number(again['since'])).toBeLessThanOrEqual(Number(again['now']))
  expect(again).toMatchObject({ users: [t.config.ownerUserId, '100000000000000001'], unnamed: true })
  await hub(`/hub/asks/${again['request']}`, 'PUT', { partial: true, asks: [ask('s1:8'), ask('s1:1', { state: 'waiting-you', created_at: '2026-01-01T10:00:00Z' })] }, yard)
  const got = (await (await reply).json()) as { asks: Array<{ id: string }>; missing: string[]; more?: true }
  expect(got.asks.map((x) => x.id)).toEqual(['s1:9', 's1:8', 's1:1'])
  // Half of the second answer is no whole list either.
  expect(got).toMatchObject({ missing: ['yard'], more: true })
  expect(shed.asked.length).toBe(m + 1)
})

test('of a thread whose machine is off: it is named as missing, so that an empty list does not read as nothing asked', async () => {
  await yard.bot.destroy()
  const m = shed.asked.length
  await waitFor(() => !t.hub.queues.saying('asks').includes('yard'))
  const reply = owner.fetch(`/client/asks?since=${since}&thread=${thread.id}`)
  await hub(`/hub/asks/${(await waitFor(() => shed.asked[m]))!['request']}`, 'PUT', { asks: [] }, shed)
  expect(await (await reply).json()).toEqual({ asks: [], missing: ['yard'] })
  // So it is in the list of everything, where nobody else has one either.
  const n = shed.asked.length, whole = owner.fetch(`/client/asks?since=${since}`)
  await hub(`/hub/asks/${(await waitFor(() => shed.asked[n]))!['request']}`, 'PUT', { asks: [] }, shed)
  expect(await (await whole).json()).toEqual({ asks: [], missing: ['yard'] })
}, 20_000)
