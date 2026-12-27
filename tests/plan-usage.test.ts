// Plans and keys (src/plan-usage.ts): machines' hub bots report the logins and API keys their
// agents run on, with how much of each limit is used; the hub's owner reads one list. No token
// ever reaches the hub, and one sent by mistake is never shown.
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { PlanUsage } from '../src/plan-usage.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor, wallClockForward } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, one: string, two: string, bot: Client<true>, socket: WebSocket
const frames: Array<{ t: string }> = []
const report = (accounts: unknown, credential = one) =>
  fetch(`${t.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts }) })
const plans = async () => ((await owner.json('/client/usage/plans')) as { accounts: Array<Record<string, any>> }).accounts

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const a = await t.hub.store.addBot('desk'), b = await t.hub.store.addBot('laptop')
  one = `${a.clientId}:${a.secret}`
  two = `${b.clientId}:${b.secret}`
  await t.hub.reload()
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(one)
  await ready
})

afterAll(async () => {
  socket?.close()
  await bot?.destroy()
  if (t) await t.cleanup()
})

test('two machines report; the owner reads one list, an account on both as one line with the newest numbers', async () => {
  expect((await owner.json('/client/state')).features).toContain('plan-usage')
  // No account yet, and it says of whom that is not known.
  const silent = async () => ((await owner.json('/client/usage/plans')) as { silent?: string[] }).silent
  expect(await plans()).toEqual([])
  expect(await silent()).toEqual(['desk', 'laptop'])
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const channel = (await guild.channels.create({ name: 'project', type: ChannelType.GuildText })) as TextChannel
  const thread = await channel.threads.create({ name: 'Deploy Fixer' })
  const max = { id: 'claude:someone@example.com', provider: 'Claude', kind: 'plan', name: 'Max', hint: 'someone@example.com', status: 'ok', limits: [{ id: '5h', label: '5-hour limit', used: 42, window: 18_000_000, resets_at: 1_800_000_000_000 }, { id: 'week', label: 'Weekly limit', used: 12 }], threads: [{ id: thread.id, working: true }, { id: '999' }], read_at: 1000 }
  const key = { id: 'anthropic:key:4f2a', provider: 'Claude', kind: 'key', name: 'Agents key', hint: 'sk-…4f2a', status: 'credit', since: 500, until: null, limits: [{ label: 'Requests per minute', used: 30, limit: 50, unit: 'requests' }], last_limited: { at: 400, ms: 60_000 }, spend: { today: 1.5, month: 20 } }
  expect(await (await report([max, key])).json()).toEqual({ accounts: 2 })
  await waitFor(() => frames.some((f) => f.t === 'USAGE_PLANS'))
  expect(await silent()).toEqual(['laptop'])
  // The other machine runs the same login, read later.
  expect((await report([{ ...max, limits: [{ id: '5h', label: '5-hour limit', used: 55 }], threads: [], read_at: 2000 }], two)).status).toBe(200)
  expect(await silent()).toBeUndefined()
  const list = await plans()
  expect(list).toHaveLength(2)
  const login = list.find((a) => a['id'] === max.id)!
  expect(login).toMatchObject({ provider: 'Claude', kind: 'plan', name: 'Max', hint: 'someone@example.com', status: 'ok', machines: ['desk', 'laptop'], read_at: 2000, limits: [{ id: '5h', label: '5-hour limit', used: 55 }] })
  // Threads by name and where each runs, only those the hub has.
  expect(login['threads']).toEqual([{ id: thread.id, name: 'Deploy Fixer', machine: 'desk', working: true }])
  expect(list.find((a) => a['id'] === key.id)).toMatchObject({ kind: 'key', status: 'credit', since: 500, until: null, machines: ['desk'], limits: [{ id: '0', label: 'Requests per minute', used: 30, limit: 50, unit: 'requests' }], last_limited: { at: 400, ms: 60_000 }, spend: { today: 1.5, month: 20 } })
  // A machine's new report replaces its last: the key is gone from it.
  await report([max])
  expect((await plans()).map((a) => a['id'])).toEqual([max.id])
  // Kept over a restart of the hub's memory.
  await t.hub.planUsage.init()
  expect(await plans()).toHaveLength(1)
})

test('a limit its computer tells by its length alone is given words and that length', async () => {
  const month = 720 * 3_600_000
  await report([{ id: 'k9', provider: 'ChatGPT', kind: 'plan', name: 'Free', account: 'free@example.com', status: 'ok', limits: [{ id: '720_hour', label: '720 hour', used: 0, resets_at: null }, { id: 'seven_day', label: 'Weekly limit', used: 3, window: 604_800_000, resets_at: null }] }])
  expect((await plans()).find((a) => a['account'] === 'free@example.com')!['limits']).toEqual([{ id: '720_hour', label: '30-day limit', used: 0, window: month, resets_at: null }, { id: 'seven_day', label: 'Weekly limit', used: 3, window: 604_800_000, resets_at: null }])
  await report([])
})

test('a secret never shows, and bad reports are refused', async () => {
  const leaked = 'sk-ant-api03-' + 'a'.repeat(80)
  await report([{ id: 'k1', provider: 'Claude', kind: 'key', name: 'Agents key', hint: leaked, status: 'ok', limits: [] }])
  const shown = JSON.stringify(await plans())
  expect(shown).not.toContain(leaked)
  expect((await report([{ id: leaked, provider: 'Claude', kind: 'key', name: 'x', status: 'ok' }])).status).toBe(400)
  for (const wrong of [{ id: 'a b', provider: 'P', kind: 'key', name: 'n', status: 'ok' }, { id: 'a', provider: 'P', kind: 'card', name: 'n', status: 'ok' }, { id: 'a', provider: 'P', kind: 'key', name: 'n', status: 'fine' }, { id: 'a', provider: 'P', kind: 'key', name: 'n', status: 'ok', limits: [{ label: 'x', used: 250 }] }, { id: 'a', provider: '', kind: 'key', name: 'n', status: 'ok' }]) expect((await report([wrong])).status, JSON.stringify(wrong)).toBe(400)
  expect((await report([{ id: 'a', provider: 'P', kind: 'key', name: 'n', status: 'ok' }, { id: 'a', provider: 'P', kind: 'key', name: 'n', status: 'ok' }])).status).toBe(400)
  expect((await fetch(`${t.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: 'Bot nope', 'content-type': 'application/json' }, body: '{}' })).status).toBe(401)
})

test('one login on two machines is one line by its account; a refusal one machine met stands for the account', async () => {
  const base = { provider: 'ChatGPT', kind: 'plan', name: 'Pro', account: 'Someone@Example.com', limits: [{ id: 'week', label: 'Weekly limit', used: 97, resets_at: null }] }
  const soon = Date.now() + 3_600_000
  // The desk tracks refusals; the laptop only reads the plan, later.
  await report([{ ...base, id: 'cred_desk', status: 'limited', since: 10, until: soon, limited_by: { limit: 'seven_day', model: 'gpt-5' }, active: true, balance: { amount: 12.5, unit: 'credits' }, read_at: 5000 }])
  await report([{ ...base, id: 'cred_laptop', account: 'someone@example.com', status: 'ok', active: false, extra: { enabled: true, used: 3, limit: 50 }, read_at: 6000 }], two)
  const line = (await plans()).filter((a) => a['provider'] === 'ChatGPT')
  expect(line).toHaveLength(1)
  expect(line[0]).toMatchObject({ account: 'someone@example.com', machines: ['desk', 'laptop'], status: 'limited', since: 10, until: soon, limited_by: { limit: 'seven_day', model: 'gpt-5' }, active: true, extra: { enabled: true, used: 3, limit: 50 }, read_at: 6000 })
  // Its time passed, or the machine says ok again: usable.
  await report([{ ...base, id: 'cred_desk', status: 'limited', until: Date.now() - 1000, read_at: 7000 }])
  expect((await plans()).find((a) => a['provider'] === 'ChatGPT')).toMatchObject({ status: 'ok' })
  // Its own token service not answering is that machine's alone.
  await report([{ ...base, id: 'cred_desk', status: 'unreachable', read_at: 8000 }])
  expect((await plans()).find((a) => a['provider'] === 'ChatGPT')).toMatchObject({ status: 'ok', out: [{ machine: 'desk', status: 'unreachable' }] })
  // Threads as ids alone, and the last refusal by its end.
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const thread = await ((await guild.channels.create({ name: 'ids', type: ChannelType.GuildText })) as TextChannel).threads.create({ name: 'By id' })
  await report([{ ...base, id: 'cred_desk', status: 'ok', threads: [thread.id], last_limited: { at: 1000, until: 61_000, limit: 'seven_day', model: 'gpt-5' }, read_at: 9000 }])
  expect((await plans()).find((a) => a['provider'] === 'ChatGPT')).toMatchObject({ threads: [{ id: thread.id, name: 'By id' }], last_limited: { at: 1000, ms: 60_000, limit: 'seven_day', model: 'gpt-5' } })
  for (const wrong of [{ active: 'yes' }, { balance: { amount: -1 } }, { extra: { used: 1 } }, { limited_by: 'x' }]) expect((await report([{ ...base, id: 'x', status: 'ok', ...wrong }])).status, JSON.stringify(wrong)).toBe(400)
})

test("a key's spend is every machine's runs on it, and only of this day and this month", async () => {
  const key = (today: number, month: number, read_at = Date.now()) => ({ id: 'openai:key:77aa', provider: 'OpenAI', kind: 'key', name: 'Shared key', status: 'ok', limits: [], spend: { today, month }, threads: [], read_at })
  // Read at the hub: forty days on, this device is no longer signed in.
  const spend = async () => (await t.hub.planUsage.read()).accounts.find((a) => a.id === 'openai:key:77aa')?.spend
  await report([key(12.1, 210.2)], one)
  await report([key(0.2, 3.1)], two)
  expect(await spend()).toEqual({ today: 12.3, month: 213.3 })
  // The machine that reads last does not decide it, and its next report replaces only its own part.
  await report([key(13.1, 211.2)], one)
  expect(await spend()).toEqual({ today: 13.3, month: 214.3 })
  // Forty days on, one machine has been off since: its old total is not this month's.
  const back = wallClockForward(40 * 86_400_000)
  try {
    expect(await spend()).toEqual({ today: 0, month: 0 })
    await report([key(1, 5)], two)
    expect(await spend()).toEqual({ today: 1, month: 5 })
  } finally { back() }
  // An account that counts no spend claims none.
  await report([{ ...key(0, 0), spend: undefined }], one)
  await report([], two)
  expect(await spend()).toBeUndefined()
})

test("a key's monthly limit: the owner's word alone, one for the key on every machine, kept over a restart", async () => {
  const key = { id: 'openai:key:99cc', provider: 'OpenAI', kind: 'key', name: 'Limited key', status: 'ok', limits: [], spend: { today: 1, month: 6 } }
  const put = (id: string, month: unknown) => owner.fetch(`/client/usage/plans/${encodeURIComponent(id)}/limit`, { method: 'PUT', body: JSON.stringify({ month }) })
  const limit = async () => (await plans()).find((a) => a['id'] === key.id)?.['spend_limit']
  const login = { id: 'claude:sam', provider: 'Claude', kind: 'plan', name: 'Max', status: 'ok', limits: [] }
  await report([key, login], one)
  await report([key], two)
  expect((await owner.json('/client/state')).features).toContain('key-limit')
  expect(await limit()).toBeUndefined()
  const seen = frames.length
  expect(await (await put(key.id, 25.004)).json()).toEqual({ spend_limit: { month: 25 } })
  await waitFor(() => frames.slice(seen).some((x) => x.t === 'USAGE_PLANS'))
  expect(await limit()).toEqual({ month: 25 })
  // Only shown: the key is as usable as before. A machine's report says nothing about it, and one that tries is not heard.
  await report([{ ...key, spend: { today: 90, month: 90 }, spend_limit: { month: 1 } }, login], one)
  expect((await plans()).find((a) => a['id'] === key.id)).toMatchObject({ status: 'ok', spend_limit: { month: 25 }, spend: { month: 96 } })
  for (const wrong of [0, -1, '25', undefined, 2_000_000, { a: 1 }]) expect((await put(key.id, wrong)).status, String(wrong)).toBe(400)
  expect((await put('claude:sam', 5)).status).toBe(400)
  expect((await put('nobody', 5)).status).toBe(404)
  const again = new PlanUsage(t.hub)
  await again.init()
  expect((await again.read()).accounts.find((a) => a.id === key.id)?.spend_limit).toEqual({ month: 25 })
  // The key goes and comes back: it is the same key.
  await report([], one); await report([], two)
  await report([key], one)
  expect(await limit()).toEqual({ month: 25 })
  expect(await (await put(key.id, null)).json()).toEqual({ spend_limit: null })
  expect(await limit()).toBeUndefined()
  const stranger = t.hub.access.isHubOwner
  t.hub.access.isHubOwner = () => false
  try { expect((await put(key.id, 5)).status).toBe(403) } finally { t.hub.access.isHubOwner = stranger }
})

test('a refusal ends with a newer reading of that same limit that shows room, whichever machine read it', async () => {
  const at = Date.now() - 6 * 3_600_000, friday = Date.now() + 80 * 3_600_000
  const limits = (week: number, opus = 20) => [{ id: 'five_hour', label: '5-hour limit', used: 0 }, { id: 'seven_day', label: 'Weekly limit', used: week }, { id: 'seven_day_opus', label: 'Weekly limit, Opus', used: opus }]
  const login = { id: 'claude:reset@example.com', provider: 'Claude', kind: 'plan', name: 'Ultra', account: 'reset@example.com', active: true }
  const refused = (limited_by: object | undefined, json: object = {}) => ({ ...login, status: 'limited', since: at, until: friday, ...(limited_by && { limited_by }), limits: limits(0), read_at: at + 1000, ...json })
  const ok = (json: object = {}) => ({ ...login, status: 'ok', limits: limits(0), read_at: at + 2000, ...json })
  const state = async (desk: object, laptop?: object) => {
    await report([desk], one)
    await report(laptop ? [laptop] : [], two)
    const line = (await plans()).find((a) => a['id'] === login.id)!
    return [line['status'], line['until'], line['since'], line['limited_by']]
  }
  const stands = (by?: object) => ['limited', friday, at, by], free = ['ok', undefined, undefined, undefined]
  const week = { limit: 'seven_day' }, opus = { limit: 'seven_day_opus', model: 'claude-opus-5-6' }
  // As one machine reported it: refused until Friday, and its own newer reading says 0%.
  expect(await state(refused(week))).toEqual(free)
  expect(await state(refused(week, { read_at: at - 1000 }), ok())).toEqual(free)
  // Still full, read before the refusal, or not read at all: it stands.
  expect(await state(refused(week, { limits: limits(100) }))).toEqual(stands(week))
  expect(await state(refused(week), ok({ limits: limits(100) }))).toEqual(stands(week))
  expect(await state(refused(week, { read_at: at - 1000 }), ok({ read_at: at - 500 }))).toEqual(stands(week))
  expect(await state(refused(week, { limits: [] }))).toEqual(stands(week))
  // Just under full is a reading that runs behind, not a reset.
  for (const used of [99, 95]) expect(await state(refused(week, { limits: limits(used) }))).toEqual(stands(week))
  expect(await state(refused(week, { limits: limits(94) }))).toEqual(free)
  const counted = (used: number) => ({ limits: [{ id: 'seven_day', label: 'Weekly limit', used, limit: 1000, unit: 'requests' }] })
  expect(await state(refused(week, counted(960)))).toEqual(stands(week))
  expect(await state(refused(week, counted(90)))).toEqual(free)
  // Another limit's room says nothing about this one.
  expect(await state(refused(week, { limits: [{ id: 'five_hour', label: '5-hour limit', used: 0 }] }))).toEqual(stands(week))
  // One model: only by its own limit.
  expect(await state(refused(opus, { limits: limits(0, 100) }))).toEqual(stands(opus))
  expect(await state(refused(opus))).toEqual(free)
  for (const by of [{ model: 'claude-opus-5-6' }, { limit: 'seven_day', model: 'claude-opus-5-6' }]) expect(await state(refused(by))).toEqual(stands(by))
  // No limit named (ChatGPT): every one must have room.
  expect(await state(refused(undefined))).toEqual(free)
  expect(await state(refused(undefined, { limits: limits(100) }))).toEqual(stands())
  // One refusal is over, another machine's is not.
  expect(await state(refused(week), refused({ limit: 'five_hour' }, { limits: [{ id: 'five_hour', label: '5-hour limit', used: 100 }], read_at: at + 500 }))).toEqual(free)
  expect(await state(refused(week), refused({ limit: 'overage' }, { read_at: at + 500 }))).toEqual(stands({ limit: 'overage' }))
  // Out of credit and signed out keep their own rules.
  for (const status of ['credit', 'login', 'unreachable']) expect((await state(refused(undefined, { status })))[0]).toBe(status)
})

// An account signed in for the first time on one computer read "Sign in again", because another still kept an old sign-in of it.
test('a sign-in belongs to its machine, a limit to the account: an expired one is said for that machine, and for the account only when none works', async () => {
  const now = Date.now(), later = now + 50 * 3_600_000
  const week = (used: number) => [{ id: 'seven_day', label: 'Weekly limit', used, window: 604_800_000, resets_at: later }]
  const sam = { id: 'claude:sam@example.com', provider: 'Claude', kind: 'plan', name: 'Claude Max', hint: 'sam@example.com', account: 'sam@example.com', status: 'ok', active: true, limits: week(90), threads: [], read_at: now - 1000 }
  // As a machine reports one that has expired: nothing read, and the time of the report.
  const expired = { ...sam, status: 'login', until: null, limits: [], read_at: now }
  const state = async (desk: object, laptop: object) => {
    await report([desk], one)
    await report([laptop], two)
    const all = await plans()
    expect(all).toHaveLength(1)
    return all[0]!
  }
  // Fine on the desk, expired on the laptop, whichever reported last: the account's state and numbers are the desk's.
  const fine = await state(sam, expired)
  expect(fine).toMatchObject({ status: 'ok', machines: ['desk', 'laptop'], active_on: ['desk', 'laptop'], limits: week(90), read_at: now - 1000 })
  expect(fine['out']).toEqual([{ machine: 'laptop', status: 'login' }])
  expect(fine).not.toHaveProperty('until')
  expect((await state({ ...expired, since: 500 }, sam))['out']).toEqual([{ machine: 'desk', status: 'login', since: 500 }])
  // The account's id is the working one's, so an open menu does not lose it as the other machine reports again.
  expect((await state(sam, { ...expired, id: 'claude:login:0a1b2c' }))['id']).toBe(sam.id)
  // At its limit on the desk, expired on the laptop: each said where it belongs.
  const limited = { ...sam, status: 'limited', since: 700, until: later, limited_by: { limit: 'seven_day' }, limits: week(100) }
  expect(await state(limited, expired)).toMatchObject({ status: 'limited', since: 700, until: later, limited_by: { limit: 'seven_day' }, limits: week(100), out: [{ machine: 'laptop', status: 'login' }] })
  expect((await state({ ...sam, status: 'credit' }, expired))).toMatchObject({ status: 'credit', out: [{ machine: 'laptop', status: 'login' }] })
  // Expired on both: now it is the account's state, with the numbers of the one that still has some.
  const gone = await state({ ...expired, since: 500, limits: week(61), read_at: now - 9000 }, { ...expired, since: 600 })
  expect(gone).toMatchObject({ status: 'login', since: 600, limits: week(61), read_at: now - 9000, out: [{ machine: 'desk', status: 'login', since: 500 }, { machine: 'laptop', status: 'login', since: 600 }] })
  // One that may come back by itself speaks for the account before one that needs him.
  expect(await state(expired, { ...expired, status: 'unreachable' })).toMatchObject({ status: 'unreachable', out: [{ machine: 'desk', status: 'login' }, { machine: 'laptop', status: 'unreachable' }] })
  // Its time has passed, or it works again: nothing is out, and it still has read nothing.
  const passed = await state(sam, { ...expired, until: now - 1000 })
  expect(passed).toMatchObject({ status: 'ok', limits: week(90) })
  expect(passed).not.toHaveProperty('out')
  expect(await state(sam, sam)).not.toHaveProperty('out')
  // A key is the same one everywhere: refused on one machine, it is refused.
  const key = { id: 'anthropic:key:4f2a', provider: 'Anthropic', kind: 'key', name: 'Agents key', status: 'ok', limits: [], threads: [], read_at: now }
  const refused = await state(key, { ...key, status: 'login' })
  expect(refused).toMatchObject({ status: 'login' })
  expect(refused).not.toHaveProperty('out')
})

test('a sign-in reported without its account is told by the address it is saved under, also beside the new one on the same machine', async () => {
  const now = Date.now()
  const week = [{ id: 'seven_day', label: 'Weekly limit', used: 90 }]
  const sam = { id: 'claude:sam@example.com', provider: 'Claude', kind: 'plan', name: 'Claude Max', hint: 'sam@example.com', account: 'sam@example.com', status: 'ok', active: true, limits: week, threads: [], read_at: now - 1000 }
  const expired = (id: string, saved: string, json: object = {}) => ({ id, provider: 'Claude', kind: 'plan', name: saved, hint: saved, status: 'login', until: null, active: false, limits: [], threads: [], read_at: now, ...json })
  const lines = async (desk: object[], laptop: object[]) => {
    expect((await report(desk, one)).status).toBe(200)
    expect((await report(laptop, two)).status).toBe(200)
    return (await plans()).map((a) => [a['id'], a['status'], a['machines'].join(), (a['out'] ?? []).map((o: { machine: string; status: string }) => `${o.machine} ${o.status}`).join()])
  }
  const whole = [[sam.id, 'ok', 'desk,laptop', 'laptop login']]
  for (const saved of ['sam@example.com', 'Sam@Example.com', 'sam@example.com (2)']) expect(await lines([sam], [expired('claude:login:0a1b', saved)]), saved).toEqual(whole)
  // Nothing but that one: the address is its account, and the store's number is not part of it.
  await lines([], [expired('claude:login:0a1b', 'sam@example.com (2)')])
  expect((await plans())[0]).toMatchObject({ id: 'claude:login:0a1b', name: 'sam@example.com', hint: 'sam@example.com', account: 'sam@example.com', status: 'login' })
  // A label, a masked address, another provider or a key says nothing about this account.
  for (const other of [expired('x', 'Work'), expired('x', 's…m@example.com'), expired('x', 's***@example.com'), { ...expired('x', 'sam@example.com'), provider: 'ChatGPT' }, { ...expired('x', 'sam@example.com'), kind: 'key' }]) expect(await lines([sam], [other]), JSON.stringify(other)).toHaveLength(2)
  // Signed in again on the desk: the old one stays saved beside it. The desk is out only while neither works.
  const old = expired('claude:login:0a1b', 'sam@example.com', { active: true }), copy = expired('claude:login:2c3d', 'sam@example.com (2)')
  expect(await lines([old, { ...sam, active: false }], [])).toEqual([[sam.id, 'ok', 'desk', '']])
  expect((await plans())[0]).toMatchObject({ active: true, active_on: ['desk'], limits: week })
  expect(await lines([old, copy], [sam])).toEqual([[sam.id, 'ok', 'desk,laptop', 'desk login']])
  expect(await lines([old, { ...copy, status: 'unreachable' }], [])).toEqual([['claude:login:0a1b', 'unreachable', 'desk', 'desk unreachable']])
  // Reported again, it is the same line.
  expect(await lines([old], [copy])).toEqual([['claude:login:0a1b', 'login', 'desk,laptop', 'desk login,laptop login']])
  expect(await lines([old], [{ ...copy, read_at: now + 5000 }])).toEqual([['claude:login:0a1b', 'login', 'desk,laptop', 'desk login,laptop login']])
})

test('a machine set up again under another name is counted once, and a removed one not at all', async () => {
  const key = (today: number, month: number, counter?: string) => ({ id: 'openai:key:88bb', provider: 'OpenAI', kind: 'key', name: 'Moved key', status: 'ok', limits: [], spend: { today, month, ...(counter && { counter }) }, threads: [], read_at: Date.now() })
  const spend = async () => (await plans()).find((a) => a['id'] === 'openai:key:88bb')?.['spend']
  // The same count under its old name and, later, its new one.
  await report([key(2, 20, 'count-1')], one)
  await new Promise((resolve) => setTimeout(resolve, 5))
  await report([key(3, 21, 'count-1')], two)
  expect(await spend()).toEqual({ today: 3, month: 21 })
  // Two machines with a count each are added up.
  await report([key(2, 20, 'count-2')], one)
  expect(await spend()).toEqual({ today: 5, month: 41 })
  expect(await t.hub.store.revokeBot('laptop')).toBe(true)
  await t.hub.reload()
  expect(await spend()).toEqual({ today: 2, month: 20 })
})
