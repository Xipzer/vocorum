// A login's own limit (src/plan-usage.ts, docs/plan-usage.md): its owner sets how much of its week agents use, on
// every machine or on one. The hub keeps it and tells each machine's bot what holds there, by that machine's own ids.
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'
import { ownLimitOn, theWeek } from '../src/own-limit.ts'
import { PlanUsage } from '../src/plan-usage.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
type Bot = { credential: string; client: Client; told: Array<Record<string, number>>; says?: object }
const bots: Record<string, Bot> = {}
const H = 3_600_000
const call = (m: string, path: string, method: string, body: unknown) =>
  fetch(`${t.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${bots[m]!.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const login = (id: string, who: string, used: number, more: object = {}) => ({
  id, provider: 'Claude', kind: 'plan', name: 'Max', account: `${who}@example.com`, status: 'ok', active: false, read_at: Date.now(),
  limits: [{ id: 'five_hour', label: '5-hour limit', used: 95, window: 5 * H }, { id: 'seven_day', label: 'Weekly limit', used, window: 168 * H, resets_at: Date.now() + 40 * H }, { id: 'seven_day_big', label: 'Big model', used: 99, window: 168 * H }], ...more,
})
const report = async (m: string, accounts: unknown[]) => expect((await call(m, '/hub/usage/plans', 'PUT', { accounts })).status).toBe(200)
const connect = async (m: string, features: string[]) => {
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } })
  client.on('raw', (p: { t: string; d: Record<string, unknown> }) => {
    if (p.t === 'OWN_LIMITS') bots[m]!.told.push(p.d['limits'] as Record<string, number>)
    if (p.t === 'PLAN_ACCOUNT') void call(m, `/hub/usage/plans/actions/${p.d['request']}`, 'PUT', { ok: true, ...bots[m]!.says })
  })
  const ready = once(client, 'clientReady')
  await client.login(bots[m]!.credential); await ready
  bots[m]!.client = client
  expect((await call(m, '/hub/hello', 'POST', { features })).status).toBe(200)
}
const put = (id: string, week: unknown, by = owner) => by.fetch(`/client/usage/plans/${encodeURIComponent(id)}/limit`, { method: 'PUT', json: { week } })
const line = async (who = 'sam') => ((await owner.json('/client/usage/plans')) as { accounts: Array<Record<string, unknown>> }).accounts.find((a) => a['account'] === `${who}@example.com`)!
const features = async () => (await owner.json('/client/state')).features as string[]

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  for (const m of ['Desk', 'laptop', 'older']) { const b = await t.hub.store.addBot(m); bots[m] = { credential: `${b.clientId}:${b.secret}`, client: null!, told: [] } }
  await t.hub.reload()
  await connect('older', ['plan-account'])
  await report('older', [login('claude:old', 'sam', 60)])
}, 60_000)
afterAll(async () => { for (const b of Object.values(bots)) await b.client?.destroy(); if (t) await t.cleanup() })

test('it is offered once a bot goes by it, and only its machines are named', async () => {
  expect(await features()).not.toContain('own-limit')
  expect(await line()).not.toHaveProperty('own_limit_on')
  await connect('Desk', ['plan-account', 'own-limit']); await connect('laptop', ['plan-account', 'own-limit'])
  // Connected before it has reported: told all the same, that there is none.
  expect(bots['Desk']!.told).toEqual([{}])
  await report('Desk', [login('claude:desk', 'sam', 60, { active: true }), login('claude:spare', 'harbour', 20)])
  await report('laptop', [login('claude:lap', 'sam', 60), login('claude:lap2', 'harbour', 20)])
  expect(await features()).toContain('own-limit')
  expect(await line()).toMatchObject({ own_limit_on: ['Desk', 'laptop'], machines: ['Desk', 'laptop', 'older'] })
  expect(await line()).not.toHaveProperty('at_own_limit')
})

test('one number for all, one for a machine before it; each bot is told its own by its own ids', async () => {
  const id = String((await line())['id'])
  expect(await (await put(id, { all: 70, on: { LAPTOP: 50 } })).json()).toEqual({ own_limit: { all: 70, on: { laptop: 50 } } })
  await expect.poll(() => bots['Desk']!.told.at(-1)).toEqual({ 'claude:desk': 70 })
  await expect.poll(() => bots['laptop']!.told.at(-1)).toEqual({ 'claude:lap': 50 })
  expect(bots['older']!.told).toEqual([])
  // 60 per cent of the week: reached on the laptop alone. The five hours at 95 and one model's week do not count.
  expect(await line()).toMatchObject({ status: 'ok', own_limit: { all: 70, on: { laptop: 50 } }, at_own_limit: ['laptop'] })
  // Not told again by a report that changes nothing of it.
  const before = bots['Desk']!.told.length
  await report('Desk', [login('claude:desk', 'sam', 69.9, { active: true }), login('claude:spare', 'harbour', 20)])
  expect((await line())['at_own_limit']).toEqual(['laptop'])
  await report('Desk', [login('claude:desk', 'sam', 70, { active: true }), login('claude:spare', 'harbour', 20)])
  expect((await line())['at_own_limit']).toEqual(['Desk', 'laptop'])
  expect(bots['Desk']!.told.length).toBe(before)
  // Its own id for the login changed: told again.
  await report('Desk', [login('claude:desk-new', 'sam', 71, { active: true }), login('claude:spare', 'harbour', 20)])
  await expect.poll(() => bots['Desk']!.told.at(-1)).toEqual({ 'claude:desk-new': 70 })
})

test('raised, it is under it again; the week starting anew too; a machine not named keeps its own', async () => {
  const id = String((await line())['id'])
  expect(await (await put(id, { all: 90 })).json()).toEqual({ own_limit: { all: 90, on: { laptop: 50 } } })
  expect((await line())['at_own_limit']).toEqual(['laptop'])
  await report('laptop', [login('claude:lap', 'sam', 71, { read_at: Date.now() + 1000, limits: [{ id: 'seven_day', label: 'Weekly limit', used: 71, window: 168 * H, resets_at: Date.now() - 1000 }] }), login('claude:lap2', 'harbour', 20)])
  expect(await line()).not.toHaveProperty('at_own_limit')
  expect(await (await put(id, { on: { laptop: null, desk: 40 } })).json()).toEqual({ own_limit: { on: { desk: 40 } } })
  await expect.poll(() => bots['laptop']!.told.at(-1)).toEqual({})
  await expect.poll(() => bots['Desk']!.told.at(-1)).toEqual({ 'claude:desk-new': 40 })
  // By the machine's own spelling.
  expect((await line())['own_limit']).toEqual({ on: { Desk: 40 } })
})

test('kept over a restart of the hub, and said to a bot as it connects again', async () => {
  const again = new PlanUsage(t.hub); await again.init()
  expect((await again.read()).accounts.find((a) => a.account === 'sam@example.com')?.own_limit).toEqual((await line())['own_limit'])
  bots['Desk']!.told.length = 0
  expect((await call('Desk', '/hub/hello', 'POST', { features: ['plan-account', 'own-limit'] })).status).toBe(200)
  await expect.poll(() => bots['Desk']!.told).toEqual([{ 'claude:desk-new': 40 }])
  const kept = (await t.hub.store.db.execute('SELECT limits FROM own_limits')).rows
  expect(kept.map((r) => JSON.parse(String(r['limits'])))).toEqual([{ on: { desk: 40 } }])
})

test('used by hand over it: the answer names the login it went on with, by its line', async () => {
  const id = String((await line())['id']), other = String((await line('harbour'))['id'])
  const act = async () => ((await (await owner.fetch(`/client/usage/plans/${encodeURIComponent(id)}/activate`, { method: 'POST', json: { machines: ['Desk'] } })).json()) as { results: unknown }).results
  bots['Desk']!.says = { moved_to: 'claude:spare' }
  expect(await act()).toEqual([{ machine: 'Desk', ok: true, moved_to: other }])
  // One the hub does not know is not said, and what is no id is refused.
  bots['Desk']!.says = { moved_to: 'claude:nobody' }
  expect(await act()).toEqual([{ machine: 'Desk', ok: true }])
  bots['Desk']!.says = undefined
  expect(await act()).toEqual([{ machine: 'Desk', ok: true }])
})

test('wrong numbers, unknown machines and anyone but the owner are refused, and change nothing', async () => {
  const id = String((await line())['id']), was = (await line())['own_limit']
  for (const week of [{ all: 0 }, { all: 101 }, { all: 70.5 }, { all: '70' }, { on: { laptop: -1 } }, { on: { nowhere: 50 } }, { on: [50] }, 70, undefined]) expect((await put(id, week)).status, JSON.stringify(week)).toBe(400)
  expect((await put('claude:nobody@example.com', { all: 70 })).status).toBe(404)
  expect((await fetch(`${t.hub.localUrl}/client/usage/plans/${encodeURIComponent(id)}/limit`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"week":null}' })).status).toBeGreaterThanOrEqual(400)
  expect((await line())['own_limit']).toEqual(was)
  expect(await (await put(id, null)).json()).toEqual({ own_limit: null })
  await expect.poll(() => bots['Desk']!.told.at(-1)).toEqual({})
  expect(await line()).not.toHaveProperty('own_limit')
})

test('a computer that is removed takes its report and its own number with it: one added by its name starts with neither', async () => {
  expect((await put(String((await line())['id']), { all: 70, on: { Desk: 90, laptop: 50 } })).status).toBe(200)
  await bots['laptop']!.client.destroy()
  await t.hub.store.revokeBot('laptop'); await t.hub.reload()
  await expect.poll(async () => (await t.hub.store.db.execute('SELECT machine FROM plan_usage ORDER BY machine')).rows.map((r) => r['machine'])).toEqual(['desk', 'older'])
  expect(await line()).toMatchObject({ own_limit: { all: 70, on: { Desk: 90 } } })
  const b = await t.hub.store.addBot('laptop'); bots['laptop'] = { credential: `${b.clientId}:${b.secret}`, client: null!, told: [] }
  await t.hub.reload(); await connect('laptop', ['plan-account', 'own-limit'])
  expect(bots['laptop'].told).toEqual([{}])
  expect((await line())['machines']).toEqual(['Desk', 'older'])
  await report('laptop', [login('claude:lap', 'sam', 60)])
  await expect.poll(() => bots['laptop']!.told.at(-1)).toEqual({ 'claude:lap': 70 })
})

test('the week is the longest window over every model', () => {
  const at = (id: string, window?: number) => ({ id, ...(window && { window }) })
  expect(theWeek([at('five_hour', 5), at('seven_day', 168), at('seven_day_big', 168)])?.id).toBe('seven_day')
  expect(theWeek([at('720_hour', 720), at('five_hour', 5)])?.id).toBe('720_hour')
  expect(theWeek([at('overage', 999), at('seven_day_big', 168)])).toBeUndefined()
  expect(ownLimitOn({ all: 70, on: { desk: 50 } }, 'Desk')).toBe(50)
  expect(ownLimitOn({ on: { desk: 50 } }, 'laptop')).toBeUndefined()
})

test('a machine that is away is still at it, as agents there will find it', async () => {
  await put(String((await line())['id']), { all: 30 })
  await report('laptop', [login('claude:lap', 'sam', 71), login('claude:lap2', 'harbour', 20)])
  const before = await line()
  expect(before['at_own_limit']).toContain('laptop')
  await bots['laptop']!.client.destroy()
  await expect.poll(() => t.hub.queues.connected('laptop')).toBe(false)
  expect(await line()).toMatchObject({ own_limit_on: before['own_limit_on'], at_own_limit: before['at_own_limit'] })
})
