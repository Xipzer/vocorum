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
  // Which machine runs on it, not only that one does (Xipz 16 and 19 Dec: which login belongs to which device).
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

test('a bot that never answers is "timeout" after the one deadline', async () => {
  answers.set('claude:desk-own', null)
  const started = Date.now()
  expect(await (await act('claude:someone@example.com', 'activate', { machines: ['desk'] })).json()).toEqual({ results: [{ machine: 'desk', ok: false, error: 'timeout' }] })
  expect(Date.now() - started).toBeGreaterThanOrEqual(14_000)
  answers.delete('claude:desk-own')
}, 30_000)
