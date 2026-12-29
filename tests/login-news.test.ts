// When a login ends (src/login-news.ts): what its machines go on with is on its line, and its owner is told once, only
// where nothing is left to go on with.
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { endOn, needed, type Login } from '../src/login-news.ts'
import type { PushPayload } from '../src/notifications.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const web = vi.hoisted(() => vi.fn(async (_t: { deviceId: string }, _p: PushPayload) => 'sent'))
vi.mock('../src/push.ts', () => ({ loadVapidKeys: () => ({}), sendPush: web, isPushEndpoint: () => true }))

const H = 3_600_000, DAY = 24 * H
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
const bots: Record<string, { credential: string; client: Client }> = {}
const call = (m: string, path: string, method: string, body: unknown) =>
  fetch(`${t.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${bots[m]!.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const plan = (who: string, more: object = {}) => ({ id: `claude:${who}`, provider: 'Claude', kind: 'plan', name: 'Max', account: `${who}@example.com`, status: 'ok', active: false, limits: [], ...more })
const report = async (m: string, accounts: unknown[]) => { expect((await call(m, '/hub/usage/plans', 'PUT', { accounts })).status).toBe(200); await t.hub.planUsage.logins.check() }
const news = async () => ((await owner.json('/client/state')).login_news ?? []) as Array<Record<string, unknown>>
const line = async (who: string) => ((await owner.json('/client/usage/plans')) as { accounts: Array<Record<string, unknown>> }).accounts.find((a) => a['account'] === `${who}@example.com`)!
const said = () => web.mock.calls.map(([, p]) => p.body)

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const browser = await t.hub.store.createDevice('synthetic-web', null, 'web')
  await t.hub.store.setPushSubscription(browser.id, { endpoint: 'https://synthetic.invalid/first', p256dh: 'unused', auth: 'unused' })
  for (const m of ['Desk', 'laptop']) {
    const b = await t.hub.store.addBot(m); await t.hub.reload()
    const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } }), ready = once(client, 'clientReady')
    await client.login(`${b.clientId}:${b.secret}`); await ready
    bots[m] = { credential: `${b.clientId}:${b.secret}`, client }
    expect((await call(m, '/hub/hello', 'POST', { features: ['plan-account'] })).status).toBe(200)
  }
}, 60_000)
afterAll(async () => { for (const b of Object.values(bots)) await b.client.destroy(); if (t) await t.cleanup() })
beforeEach(() => { web.mockClear() })

test('what a machine goes on with stands on the line, three days before; nobody is told while there is one', async () => {
  const soon = Date.now() + 2 * DAY
  await report('Desk', [plan('sam', { active: true, ends_at: soon }), plan('harbour', { ends_at: Date.now() + 20 * DAY })])
  await report('laptop', [plan('sam', { active: true, ends_at: Date.now() + 9 * DAY })])
  expect((await line('sam'))['ends']).toEqual([{ machine: 'Desk', at: soon, then: 'claude:harbour' }])
  expect(await line('harbour')).not.toHaveProperty('ends')
  expect(await line('sam')).not.toHaveProperty('ends_at')
  // Ended there, and the other took over by itself.
  await report('Desk', [plan('sam', { status: 'login' }), plan('harbour', { active: true })])
  expect([await news(), said()]).toEqual([[], []])
})

test('the last one ends within a day: told once for the account, however many machines, and gone once it is settled', async () => {
  const at = Date.now() + 20 * H
  await report('Desk', [plan('sam', { active: true, ends_at: at, ends_about: true })])
  await report('laptop', [plan('sam', { active: true, ends_at: at, ends_about: true })])
  expect(await news()).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{16}$/), provider: 'Claude', name: 'sam@example.com', machines: ['Desk', 'laptop'], at: expect.any(Number), ends_at: at, ends_about: true }])
  expect(said()).toEqual(['sam@example.com ends within a day. Desk has no other Claude login.'])
  expect(web.mock.calls[0]![1]).toMatchObject({ kind: 'needs_you', title: 'Sign in to Claude again', url: '/#/x/usage' })
  // Its age is up and it works still: not said to have ended.
  await t.hub.planUsage.logins.check(at + H)
  expect((await news()).map((n) => n['ends_at'])).toEqual([at])
  // Then it ends: the same news, told already.
  const [{ id, at: since }] = await news() as [{ id: string; at: number }]
  await report('Desk', [plan('sam', { active: true, status: 'login' })]); await report('laptop', [plan('sam', { active: true, status: 'login' })])
  expect(await news()).toEqual([{ id, at: since, provider: 'Claude', name: 'sam@example.com', machines: ['Desk', 'laptop'] }])
  // Signed in again on one: it is about the other alone. On both: gone, and nothing is said of it.
  await report('Desk', [plan('sam', { active: true, ends_at: Date.now() + 27 * DAY })])
  expect((await news()).map((n) => n['machines'])).toEqual([['laptop']])
  // A report without it for a moment is no news when it is back.
  await report('laptop', []); expect(await news()).toEqual([])
  await report('laptop', [plan('sam', { active: true, status: 'login' })])
  expect((await news()).map((n) => n['at'])).toEqual([since])
  await report('laptop', [plan('sam', { active: true })])
  expect([await news(), said().length]).toEqual([[], 1])
})

test('a machine set to stay with its login is not said to go on with another, and its owner is told what to do', async () => {
  const at = Date.now() + 20 * H, two = (stays: object) => [plan('willow', { active: true, ends_at: at, ...stays }), plan('harbour', stays)]
  await report('Desk', two({ stays: true }))
  expect((await line('willow'))['ends']).toEqual([{ machine: 'Desk', at, stays: true }])
  expect(await line('willow')).not.toHaveProperty('stays')
  expect(await news()).toEqual([expect.objectContaining({ name: 'willow@example.com', machines: ['Desk'], stays: true })])
  expect(said()).toEqual(['willow@example.com ends within a day. Sign in, or choose another login, on Desk.'])
  // It may change again: the other one takes over, and nothing waits for him.
  await report('Desk', two({}))
  expect([(await line('willow'))['ends'], await news()]).toEqual([[{ machine: 'Desk', at, then: 'claude:harbour' }], []])
})

test('his Do Not Disturb and his level hold it, as any other; the Inbox has it all the same, and nobody else hears of it', async () => {
  const user = t.config.ownerUserId, { device: guest } = await memberDevice(t.hub, 'robin')
  await t.hub.presence.choose(user, { status: 'dnd' })
  await report('Desk', [plan('robin', { active: true, status: 'login' })])
  expect([(await news()).length, said()]).toEqual([1, []])
  await t.hub.presence.choose(user, { status: 'online' })
  await t.hub.store.setNotificationSetting(user, t.config.guildId, { level: 'nothing', muted_until: null })
  await report('Desk', [plan('garden', { active: true, status: 'login' })])
  expect([(await news()).map((n) => n['name']), said()]).toEqual([['garden@example.com'], []])
  await t.hub.store.setNotificationSetting(user, t.config.guildId, { level: null, muted_until: null })
  expect(await guest.json('/client/state')).not.toHaveProperty('login_news')
  await report('Desk', [plan('sam', { active: true })])
})

test('which logins need him, and what is gone on with', () => {
  const now = 1e12, l = (line: string, more: Partial<Login> = {}): Login => ({ line, provider: 'Claude', name: line, ended: false, active: false, used: false, ...more })
  const used = { active: true, used: true }, names = (all: Login[]) => needed(all, now).map((x) => x.line)
  expect(names([l('a', { ...used, ended: true })])).toEqual(['a'])
  // One nothing runs on, another maker's, one that lasts, a new sign-in to the same account.
  expect(names([l('a', { ended: true })])).toEqual([])
  expect(names([l('a', { ...used, ended: true }), l('b', { provider: 'ChatGPT' })])).toEqual(['a'])
  expect(names([l('a', { ...used, ended: true }), l('b')])).toEqual([])
  expect(names([l('a', { ...used, ended: true }), l('a', { ends_at: now + 20 * DAY })])).toEqual([])
  // Both within the day: the one that lasts longest. Its time has come, whatever its machine said last.
  expect(names([l('a', { ...used, ends_at: now + 2 * H }), l('b', { ends_at: now + 5 * H })])).toEqual(['b'])
  expect(names([l('a', { ...used, ends_at: now - 1 })])).toEqual(['a'])
  // Reckoned by its age, and still working: it needs him, and is not said to have ended.
  const old = l('a', { ...used, ends_at: now - 1, ends_about: true })
  expect(needed([old], now)).toEqual([old])
  expect(endOn('a', [old], now)).toBeUndefined()
  // The one in use is gone on with before the one that lasts longest.
  const a = l('a', { ends_at: now + DAY }), all = [a, l('b', { active: true, ends_at: now + 9 * DAY }), l('c', { ends_at: now + 20 * DAY })]
  expect(endOn('a', all, now)).toEqual({ at: now + DAY, then: 'b' })
  expect(endOn('a', [a], now)).toEqual({ at: now + DAY })
  expect(endOn('b', all, now)).toBeUndefined()
  // Set to stay with the one in use: the others do not take over, so that one alone decides.
  const set = (more: Partial<Login>) => [l('a', { ...used, stays: true, ...more }), l('b', { stays: true })]
  expect(endOn('a', set({ ends_at: now + DAY }), now)).toEqual({ at: now + DAY, stays: true })
  expect(needed(set({ ends_at: now + 2 * H }), now)).toEqual([set({ ends_at: now + 2 * H })[0]])
  expect(names(set({ ended: true }))).toEqual(['a'])
  expect(names(set({ ends_at: now + 2 * DAY }))).toEqual([])
  // A new sign-in to the same account beside it is one to choose too, and not in use before he does.
  const again = (more: Partial<Login>) => [...set(more).slice(0, 1), l('a', { stays: true, ends_at: now + 20 * DAY })]
  expect(needed(again({ ended: true }), now)).toEqual([set({ ended: true })[0]])
  expect(endOn('a', again({ ends_at: now + DAY }), now)).toEqual({ at: now + DAY, stays: true })
  // With no other one there is nothing to choose.
  expect(endOn('a', set({ ends_at: now + DAY }).slice(0, 1), now)).toEqual({ at: now + DAY })
  expect(needed(set({ ended: true }).slice(0, 1), now)[0]!.stays).toBe(false)
})

test('a sign-in whose end has passed is out before its machine finds that out; by its age alone it goes on', async () => {
  const past = Date.now() - 60_000
  await report('Desk', [plan('sam', { active: true, ends_at: past }), plan('harbour', { ends_at: past, ends_about: true })])
  await report('laptop', [])
  expect(await line('sam')).toMatchObject({ status: 'login', since: past })
  expect(await line('harbour')).toMatchObject({ status: 'ok' })
})

test('a refusal that has ended since the last reading left nothing known of the room there is', async () => {
  const until = Date.now() - 60_000
  await report('Desk', [plan('sam', { active: true, status: 'limited', since: until - 60_000, until })])
  expect(await line('sam')).toMatchObject({ status: 'ok', reset_since: true })
  await report('Desk', [plan('sam', { active: true })])
  expect(await line('sam')).not.toHaveProperty('reset_since')
})
