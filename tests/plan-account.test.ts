// Account actions (src/plan-usage.ts): the hub's owner makes an account the one in use, or removes it,
// on the machines that have it. The hub asks each machine's bot by that machine's own id for the
// account (PLAN_ACCOUNT) and answers one result per machine: a bot that does not do this yet,
// a machine that is offline, and one that does not answer in time are each said apart.
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, desk: string, laptop: string, mac: string, bot: Client<true>, older: Client<true>
const asked: Array<Record<string, unknown>> = []
// What the desk's bot answers per account id; none: it never answers.
const answers = new Map<string, { ok: boolean; error?: string } | null>()
const botCall = (credential: string, path: string, method: string, body: unknown) =>
  fetch(`${t.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const act = (id: string, action: 'activate' | 'remove', body?: object) =>
  owner.fetch(`/client/usage/plans/${encodeURIComponent(id)}${action === 'activate' ? '/activate' : ''}`, { method: action === 'activate' ? 'POST' : 'DELETE', ...(body && { json: body }) })

const login = { provider: 'Claude', kind: 'plan', name: 'Max', account: 'someone@example.com', hint: 'someone@example.com', status: 'ok', limits: [] }

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const [a, b, c] = [await t.hub.store.addBot('desk'), await t.hub.store.addBot('laptop'), await t.hub.store.addBot('mac')]
  ;[desk, laptop, mac] = [a, b, c].map((m) => `${m.clientId}:${m.secret}`) as [string, string, string]
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  bot.on('raw', (p: { t: string; d: Record<string, unknown> }) => {
    if (p.t !== 'PLAN_ACCOUNT') return
    asked.push(p.d)
    const answer = answers.get(String(p.d['account']))
    if (answer !== null) void botCall(desk, `/hub/usage/plans/actions/${p.d['request']}`, 'PUT', answer ?? { ok: true })
  })
  older = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const ready = [once(bot, 'clientReady'), once(older, 'clientReady')]
  await Promise.all([bot.login(desk), older.login(laptop)])
  await Promise.all(ready)
  expect(((await (await botCall(desk, '/hub/hello', 'POST', { features: ['machine-log', 'plan-account'] })).json()) as { features: string[] }).features).toContain('plan-account')
  // The laptop's bot is connected but older; the mac's has not said hello.
  await botCall(laptop, '/hub/hello', 'POST', { features: ['machine-log'] })
  // One login on all three, each with its own id; the laptop read it last, so its id names the line.
  // Sessions run on it on the desk and the mac; the laptop has it saved but uses another.
  for (const [credential, id, read_at, active] of [[desk, 'claude:desk-own', 5000, true], [mac, 'claude:mac-own', 5500, true], [laptop, 'claude:someone@example.com', 6000, false]] as const) {
    expect((await botCall(credential, '/hub/usage/plans', 'PUT', { accounts: [{ ...login, id, read_at, active }] })).status).toBe(200)
  }
}, 60_000)

afterAll(async () => {
  await bot?.destroy()
  await older?.destroy()
  if (t) await t.cleanup()
})

test('the owner acts on a line: each machine is asked by its own id and answered apart', async () => {
  expect((await owner.json('/client/state')).features).toContain('plan-account')
  const line = ((await owner.json('/client/usage/plans')) as { accounts: Array<{ id: string; machines: string[] }> }).accounts
  // Which machine runs on it, not only that one does (which login belongs to which device).
  expect(line).toMatchObject([{ id: 'claude:someone@example.com', machines: ['desk', 'laptop', 'mac'], active: true, active_on: ['desk', 'mac'] }])
  const done = await act('claude:someone@example.com', 'activate')
  expect(done.status).toBe(200)
  expect(((await done.json()) as { results: unknown[] }).results).toEqual([
    { machine: 'desk', ok: true },
    { machine: 'laptop', ok: false, error: 'unsupported' },
    { machine: 'mac', ok: false, error: 'offline' },
  ])
  expect(asked).toEqual([{ request: expect.any(String), account: 'claude:desk-own', action: 'activate' }])
  // Only the machines named; the bot's refusal comes back as it said it.
  answers.set('claude:desk-own', { ok: false, error: 'gone' })
  expect(await (await act('claude:someone@example.com', 'remove', { machines: ['Desk'] })).json()).toEqual({ results: [{ machine: 'desk', ok: false, error: 'gone' }] })
  expect(asked.at(-1)).toMatchObject({ account: 'claude:desk-own', action: 'remove' })
  answers.delete('claude:desk-own')
})

test('unknown lines, machines without the account and answers for someone else are refused', async () => {
  expect((await act('claude:nobody@example.com', 'activate')).status).toBe(404)
  // A machine's own id is not a line's id.
  expect((await act('claude:desk-own', 'remove')).status).toBe(404)
  expect((await act('claude:someone@example.com', 'remove', { machines: ['studio'] })).status).toBe(400)
  expect((await act('claude:someone@example.com', 'remove', { machines: [] })).status).toBe(400)
  // Only the machine that was asked answers, and only once.
  answers.set('claude:desk-own', null)
  const before = asked.length
  const pending = act('claude:someone@example.com', 'activate', { machines: ['desk'] })
  await expect.poll(() => asked.length).toBe(before + 1)
  const request = String(asked.at(-1)!['request'])
  expect((await botCall(laptop, `/hub/usage/plans/actions/${request}`, 'PUT', { ok: true })).status).toBe(404)
  expect((await botCall(desk, `/hub/usage/plans/actions/${request}`, 'PUT', { ok: 'yes' })).status).toBe(400)
  expect((await botCall(desk, `/hub/usage/plans/actions/${request}`, 'PUT', { ok: false, error: 'export KEY=sk-ant-api03-' + 'a'.repeat(60) })).status).toBe(200)
  const results = ((await (await pending).json()) as { results: unknown[] }).results
  expect(results).toMatchObject([{ machine: 'desk', ok: false }])
  expect(JSON.stringify(results)).not.toContain('a'.repeat(60))
  expect((await botCall(desk, `/hub/usage/plans/actions/${request}`, 'PUT', { ok: true })).status).toBe(404)
  answers.delete('claude:desk-own')
})

// batch530 U2 (money): a key is billed by use, so the app asks before it makes one active. The hub
// must hold that line too: a page from before the app asked first still has its one-tap switch.
test('a pay-per-use key is made active only when the request says the person confirmed it', async () => {
  const key = { provider: 'Anthropic', kind: 'key', name: 'Agents key', hint: 'sk-…4f2a', status: 'ok', limits: [] }
  expect((await botCall(desk, '/hub/usage/plans', 'PUT', { accounts: [{ ...login, id: 'claude:desk-own', read_at: 5000, active: true }, { ...key, id: 'anthropic:key:4f2a', read_at: 7000, active: false }] })).status).toBe(200)
  const before = asked.length
  // As a page from before the confirm sends it, and with anything that is not the plain yes.
  for (const body of [undefined, { machines: ['desk'] }, { machines: ['desk'], confirmed_paid: 'true' }, { machines: ['desk'], confirmed_paid: 1 }, { machines: ['desk'], confirmed_paid: false }]) {
    const refused = await act('anthropic:key:4f2a', 'activate', body)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: 'Reload or reopen the app to switch to an API key' })
  }
  // No machine was asked anything.
  expect(asked.length).toBe(before)
  // The confirm of the app as it is now.
  expect(await (await act('anthropic:key:4f2a', 'activate', { machines: ['desk'], confirmed_paid: true })).json()).toEqual({ results: [{ machine: 'desk', ok: true }] })
  expect(asked.slice(before)).toEqual([{ request: expect.any(String), account: 'anthropic:key:4f2a', action: 'activate' }])
  // A login costs nothing more: as before, with or without the word. Removing a key asks nothing new.
  expect(await (await act('claude:someone@example.com', 'activate', { machines: ['desk'] })).json()).toEqual({ results: [{ machine: 'desk', ok: true }] })
  expect(await (await act('claude:someone@example.com', 'activate', { machines: ['desk'], confirmed_paid: true })).json()).toEqual({ results: [{ machine: 'desk', ok: true }] })
  expect(await (await act('anthropic:key:4f2a', 'remove', { machines: ['desk'] })).json()).toEqual({ results: [{ machine: 'desk', ok: true }] })
  expect((await botCall(desk, '/hub/usage/plans', 'PUT', { accounts: [{ ...login, id: 'claude:desk-own', read_at: 5000, active: true }] })).status).toBe(200)
})

test('an account is not made active where its sign-in has expired, and that machine is not asked', async () => {
  const saved = { ...login, id: 'claude:login:0a1b', account: undefined, name: login.hint, status: 'login', active: false }
  const put = async (accounts: unknown[]) => expect((await botCall(desk, '/hub/usage/plans', 'PUT', { accounts })).status).toBe(200)
  const results = async (action: 'activate' | 'remove', body?: object) => ((await (await act('claude:someone@example.com', action, body)).json()) as { results: unknown[] }).results
  const said = (from: number) => asked.slice(from).map((d) => `${d['action']} ${d['account']}`)
  await put([saved])
  let before = asked.length
  // Also for a page that does not know it: the hub holds the line.
  expect(await results('activate', { machines: ['desk'] })).toEqual([{ machine: 'desk', ok: false, error: 'signed-out' }])
  // The others are asked as before.
  expect(await results('activate')).toEqual([{ machine: 'desk', ok: false, error: 'signed-out' }, { machine: 'laptop', ok: false, error: 'unsupported' }, { machine: 'mac', ok: false, error: 'offline' }])
  expect(said(before)).toEqual([])
  // One whose token service does not answer may work again by the time it is needed.
  await put([{ ...saved, status: 'unreachable' }])
  expect(await results('activate', { machines: ['desk'] })).toEqual([{ machine: 'desk', ok: true }])
  expect(said(before)).toEqual(['activate claude:login:0a1b'])
  // Signed in again beside the old one: the one that works is made active, and removing the account takes both, as one result.
  await put([saved, { ...login, id: 'claude:desk-own', read_at: 100, active: false }])
  before = asked.length
  expect(await results('activate', { machines: ['desk'] })).toEqual([{ machine: 'desk', ok: true }])
  expect(said(before)).toEqual(['activate claude:desk-own'])
  before = asked.length
  expect(await results('remove', { machines: ['desk'] })).toEqual([{ machine: 'desk', ok: true }])
  expect(said(before).sort()).toEqual(['remove claude:desk-own', 'remove claude:login:0a1b'])
  // One of the two stayed: the account is not gone from there.
  answers.set('claude:login:0a1b', { ok: false, error: 'busy' })
  expect(await results('remove', { machines: ['desk'] })).toEqual([{ machine: 'desk', ok: false, error: 'busy' }])
  answers.delete('claude:login:0a1b')
  await put([{ ...login, id: 'claude:desk-own', read_at: 5000, active: true }])
})

test('a bot that never answers is "timeout" after the one deadline', async () => {
  answers.set('claude:desk-own', null)
  const started = Date.now()
  expect(await (await act('claude:someone@example.com', 'activate', { machines: ['desk'] })).json()).toEqual({ results: [{ machine: 'desk', ok: false, error: 'timeout' }] })
  expect(Date.now() - started).toBeGreaterThanOrEqual(14_000)
  answers.delete('claude:desk-own')
}, 30_000)
