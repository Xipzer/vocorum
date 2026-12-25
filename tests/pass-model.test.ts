// The owner's model lent to a friend by a pass (src/pass-model.ts): whole hubs, a made-up relay and a made-up model server.
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { asked } from '../src/pass-model.ts'
import { fakeEngine, fakeRelay, passFolders } from './pass-kit.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

type Side = { t: Awaited<ReturnType<typeof startTestHub>>; owner: TestDevice; bot: string; chat: string }
const folders = passFolders(), relay = await fakeRelay(), engine = await fakeEngine('the-owner’s-key'.replace('’', '')), usual = engine.say
let sam: Side, mia: Side, lee: Side, count = 0
const alerts: string[] = [], wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function side(name: string, more: object = {}): Promise<Side> {
  const t = await startTestHub({ extensions: [] }), owner = await pairedDevice(t.hub), minted = await t.hub.store.addBot('desk')
  await t.hub.twin.prisma.user.update({ where: { id: t.config.ownerUserId }, data: { globalName: name } })
  await t.hub.store.setBotGuilds('desk', [t.config.guildId])
  await t.hub.reload()
  const bot = `${minted.clientId}:${minted.secret}`, made = await fetch(`${t.hub.localUrl}/api/v10/guilds/${t.config.guildId}/channels`, { method: 'POST', headers: { authorization: `Bot ${bot}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'shop', type: 0 }) })
  t.config.passes = { relays: [relay.url], ...more }
  t.hub.passes.door = folders.dir
  await t.hub.passes.start()
  expect(t.hub.passes.on).toBe(true)
  return { t, owner, bot, chat: ((await made.json()) as { id: string }).id }
}
const lent = () => (sam.t.hub.passes as any).lent
const quiet = async () => { await waitFor(async () => { await lent().card.look(); return lent().card.free }, { timeout: 10_000 }) }
const list = async (s: Side) => (await s.owner.json('/client/passes')) as { lends: any; passes: any[]; friends: any[] }
const paste = async (s: Side, words: string) => { const r = await s.owner.fetch(`/client/channels/${s.chat}/messages`, { method: 'POST', json: { content: words, nonce: `n${++count}`, enforce_nonce: true } }); return { status: r.status, body: (await r.json()) as any } }
async function lend(to: Side) {
  const { pass, link, text } = (await sam.owner.json('/client/passes/model', { method: 'POST', json: {} })) as any
  const sent = await paste(to, text)
  expect(sent.status).toBe(200)
  const { models } = (await (await fetch(`${to.t.hub.localUrl}/hub/lent`, { headers: { authorization: `Bot ${to.bot}` } })).json()) as any
  const m = models.at(-1)
  return { pass, link, sent: sent.body.content as string, m, url: `${to.t.hub.localUrl}${m.path}/chat/completions`, key: m.key as string }
}
const HI = [{ role: 'system', content: 'You help.' }, { role: 'user', content: 'hello there' }]
const ask = (l: { url: string; key: string }, more: object = {}, signal?: AbortSignal) => fetch(l.url, { method: 'POST', signal, headers: { authorization: `Bearer ${l.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'model', messages: HI, ...more }) })
const said = async (r: Response) => ({ status: r.status, body: (await r.json()) as any })

beforeAll(async () => {
  const keyFile = path.join(folders.keep, 'key')
  fs.writeFileSync(keyFile, 'the-owners-key\n')
  ;[sam, mia, lee] = await Promise.all([side('Sam', { model: { url: engine.url, model: 'made-up', name: 'big model', keyFile, quiet: 0.5, minutes: 1, tokens: 40_000 } }), side('Mia'), side('Lee')])
  const { notifications } = sam.t.hub, all = notifications.pushAll.bind(notifications)
  notifications.pushAll = (async (payload, only) => { alerts.push(payload.title); return all(payload, only) }) as typeof notifications.pushAll
}, 60_000)
afterAll(async () => { await Promise.all([sam, mia, lee].map((s) => s?.t.cleanup())); await relay.stop(); await engine.stop(); folders.clean() })
afterEach(async () => { Object.assign(engine, { say: usual, others: 0, waiting: 0 }); for (const p of (await list(sam)).passes) if (!p.ended_at) await sam.owner.fetch(`/client/passes/${p.id}`, { method: 'DELETE' }); await waitFor(() => engine.running === 0) })

test('pasted once, a friend’s agent uses the model at an address of his own hub', { timeout: 40_000 }, async () => {
  expect((await list(sam)).lends).toEqual({ name: 'big model', minutes: 1 })
  const l = await lend(mia)
  expect(l.sent).toBe('**Sam’s big model** (lent by a friend, choose it with /model). Nothing to do here.')
  expect(l.m).toMatchObject({ name: 'Sam’s big model', tokens: 40_000, path: expect.stringMatching(/^\/hub\/lent\/\d+\/v1$/) })
  expect(alerts).toContain('A Vocorum that calls itself Mia took your pass for big model')
  await quiet()
  expect(await said(await ask(l))).toMatchObject({ status: 200, body: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Hello' } }], usage: { prompt_tokens: 11, completion_tokens: 3 } } })
  // In pieces, as agents ask for it.
  await quiet()
  engine.say = async function* () { yield { reasoning_content: 'hm' }; yield { content: 'One' }; await wait(300); yield { content: ' two' }; yield { tool_calls: [{ index: 0, id: 'c1', function: { name: 'shell', arguments: '{"a"' } }] }; yield { tool_calls: [{ index: 0, function: { arguments: ':1}' } }] } }
  const r = await ask(l, { stream: true, tools: [{ type: 'function', function: { name: 'shell', description: 'runs', parameters: { type: 'object', properties: { a: { type: 'number', pattern: '(x+)+$' } }, $defs: {} } } }] }), all = await r.text()
  expect(r.headers.get('content-type')).toBe('text/event-stream')
  const events = all.split('\n\n').filter((x) => x.startsWith('data: {')).map((x) => JSON.parse(x.slice(6))), d = events.flatMap((e) => e.choices).map((c: any) => c.delta)
  expect(d.map((x) => x.content ?? '').join('')).toBe('One two')
  expect(d.map((x) => x.reasoning_content ?? '').join('')).toBe('hm')
  expect(d.flatMap((x) => x.tool_calls ?? []).map((t: any) => t.function.arguments).join('')).toBe('{"a":1}')
  expect(events.flatMap((e) => e.choices).at(-1).finish_reason).toBe('tool_calls')
  expect(all.trimEnd().endsWith('data: [DONE]')).toBe(true)
  // An agent goes on at once after its last answer, and need not wait for quiet again.
  engine.say = usual
  for (let i = 0; i < 3; i++) expect((await ask(l)).status).toBe(200)
  // The rules for a text's form stay out.
  expect(engine.asked.at(-4)!['tools'][0].function.parameters).toEqual({ type: 'object', properties: { a: { type: 'number' } } })
})

test('only named fields go on, behind a line of this pass; two friends never begin alike', () => {
  const from = { url: 'http://127.0.0.1:1/v1', model: 'made-up' }
  const q = asked(from, 'one', {
    model: 'other', n: 5, id_slot: 0, cache_prompt: true, response_format: { type: 'json_object' }, grammar: 'root ::= "x"', logit_bias: { 1: 100 }, stream: false, max_tokens: 1e9, temperature: 9, stop: ['x'],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'http://192.0.2.1/x.png' } }], name: 'x' }, { role: 'root', content: 'no' }],
  })
  expect(q).toEqual({ model: 'made-up', stream: true, stream_options: { include_usage: true }, max_tokens: 8_000, temperature: 2, messages: [{ role: 'system', content: 'Guest one.' }, { role: 'user', content: 'look' }] })
  expect((asked(from, 'two', { messages: HI })!['messages'] as any)[0].content).toBe('Guest two.\nYou help.')
  for (const none of [null, 'x', {}, { messages: 'x' }, { messages: [{ role: 'root', content: 'x' }] }]) expect(asked(from, 'one', none)).toBeNull()
})

test('his own work first: busy while he uses it and for a while after, and what runs for a friend is ended', { timeout: 60_000 }, async () => {
  const l = await lend(mia)
  engine.others = 1
  await lent().card.look()
  const asks = engine.asked.length, no = await ask(l)
  expect([no.status, no.headers.get('retry-after')]).toEqual([503, '60'])
  expect(((await no.json()) as any).error).toEqual({ message: 'Sam’s big model is needed by its owner right now. Try again in a few minutes.', type: 'busy' })
  // One that began and ended between two looks is seen by the count.
  engine.others = 0
  await quiet()
  engine.total++
  expect([await lent().card.look(), lent().card.free]).toEqual([true, false])
  expect((await ask(l)).status).toBe(503)
  expect(engine.asked.length).toBe(asks)
  await quiet()
  engine.say = async function* () { for (let i = 0; i < 200; i++) { yield { content: `${i} ` }; await wait(50) } }
  const cuts = engine.cut, r = await ask(l, { stream: true })
  engine.waiting = 1
  const at = Date.now(), all = await r.text()
  expect(Date.now() - at).toBeLessThan(5_000)
  expect(all).toMatch(/"content":"0 /)
  expect(all).toContain('is needed by its owner right now')
  expect(all).not.toContain('[DONE]')
  await waitFor(() => engine.cut === cuts + 1)
  // Nobody can say: then it is not free.
  engine.waiting = 0
  await quiet()
  const { url } = lent().from
  lent().from.url = 'http://127.0.0.1:9/v1'
  await lent().card.look()
  expect(lent().card.free).toBe(false)
  lent().from.url = url
})

test('another model under the same name is not lent', { timeout: 30_000 }, async () => {
  const { from, card } = lent()
  from.is = '"size":5'
  try {
    await quiet()
    engine.size = 9
    expect([await card.look(), card.free]).toEqual([true, false])
  } finally { delete from.is; engine.size = 5; engine.paths = engine.paths.filter((p) => p !== '/v1/models') }
})

test('some minutes a day for each, counted without a word of what was asked', { timeout: 60_000 }, async () => {
  const l = await lend(mia), log: string[] = [], { log: was, warn, error } = console
  for (const k of ['log', 'warn', 'error'] as const) console[k] = (...a: unknown[]) => { log.push(a.join(' ')) }
  try {
    await quiet()
    engine.say = async function* () { yield { content: 'a violet answer' }; await wait(300) }
    expect((await ask(l, { messages: [{ role: 'user', content: 'the plum question' }] })).status).toBe(200)
  } finally { Object.assign(console, { log: was, warn, error }) }
  const p = await waitFor(async () => (await list(sam)).passes.find((x) => x.id === l.pass.id && x.used_ms > 0))
  expect(p).toMatchObject({ kind: 'model', name: 'big model', calls: 'Mia', minutes: 1, days: { [Object.keys(p.days)[0]!]: { asked: 1, in: 11, out: 3 } } })
  expect(p.used_ms).toBeGreaterThanOrEqual(300)
  const kept = [sam, mia].flatMap(({ t }) => fs.readdirSync(t.paths.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.readFileSync(path.join(f.parentPath, f.name), 'latin1')))
  for (const word of ['plum question', 'violet answer']) { expect(kept.some((k) => k.includes(word)), word).toBe(false); expect(log.join('\n')).not.toContain(word); expect(relay.carried().includes(word)).toBe(false) }
  // Nearly used up: what runs is ended at the minute, and the next one hears it before it begins.
  const passes = (sam.t.hub.passes as any).passes, now = passes.get(l.pass.id), [day] = Object.keys(now.days)
  passes.set(l.pass.id, { ...now, days: { [day!]: { ...now.days[day!], ms: 59_000 } } })
  await quiet()
  engine.say = async function* () { for (let i = 0; i < 200; i++) { yield { content: `${i} ` }; await wait(50) } }
  expect(await (await ask(l, { stream: true })).text()).toContain('was used for as long as it is lent today')
  await waitFor(() => (passes.get(l.pass.id).days[day!].ms as number) >= 60_000)
  await quiet()
  expect(await said(await ask(l))).toMatchObject({ status: 400, body: { error: { type: 'day' } } })
})

test('one at a time over all friends, and none learns of another', { timeout: 60_000 }, async () => {
  const [a, b] = [await lend(mia), await lend(lee)]
  await quiet()
  engine.say = async function* () { yield { content: 'slow' }; await wait(1_500) }
  const first = ask(a)
  await waitFor(() => engine.running === 1)
  const second = await said(await ask(b))
  expect(second).toMatchObject({ status: 503, body: { error: { message: 'Sam’s big model is needed by its owner right now. Try again in a few minutes.' } } })
  expect(await said(await first)).toMatchObject({ status: 200, body: { choices: [{ message: { content: 'slow' } }] } })
  expect(JSON.stringify([await list(lee), await list(mia)])).not.toMatch(/used_ms|days/)
})

test('half an answer is not given as a whole one', { timeout: 60_000 }, async () => {
  const l = await lend(mia)
  for (const last of [{ error: { message: 'out of memory' } }, { ends: true }]) {
    await quiet()
    engine.say = async function* () { yield { content: 'half' }; yield last }
    expect(await said(await ask(l))).toMatchObject({ status: 503, body: { error: { type: 'away' } } })
    await quiet()
    const all = await (await ask(l, { stream: true })).text()
    expect(all).toContain('can’t be reached right now')
    expect(all).not.toMatch(/DONE|out of memory/)
  }
})

test('what one agent asks at once goes one after the other, and nothing of it is lost', { timeout: 60_000 }, async () => {
  const l = await lend(mia)
  await quiet()
  engine.say = async function* (q) { yield { content: 'to ' }; await wait(300); yield { content: q['messages'].at(-1).content } }
  const all = await Promise.all(['one', 'two', 'three'].map((content) => ask(l, { messages: [{ role: 'user', content }] }).then(said)))
  expect(all.map((a) => [a.status, a.body.choices?.[0].message.content])).toEqual([[200, 'to one'], [200, 'to two'], [200, 'to three']])
  // One that is given up while it waits is never asked.
  const asks = engine.asked.length, stop = new AbortController(), first = ask(l), second = ask(l, {}, stop.signal).catch(() => null), third = ask(l)
  await waitFor(() => engine.running === 1)
  stop.abort()
  await second
  expect([(await first).status, (await third).status]).toEqual([200, 200])
  expect(engine.asked.length).toBe(asks + 2)
})

test('a model with too little room for an agent is not lent: he hears it before he sends a pass', async () => {
  const { from } = lent(), before = (await list(sam)).passes.length
  from.tokens = 20_000
  try {
    expect(await said(await sam.owner.fetch('/client/passes/model', { method: 'POST' }))).toMatchObject({ status: 409, body: { error: 'big model takes 20,000 tokens at a time. A friend’s agent needs at least 40,000.' } })
  } finally { from.tokens = 40_000 }
  expect((await list(sam)).passes.length).toBe(before)
})

test('a long text arrives whole, one too long is refused, one broken off is ended', { timeout: 60_000 }, async () => {
  const l = await lend(mia)
  await quiet()
  const long = 'žluťoučký "kůň"\n\u0001'.repeat(2_500)
  expect((await ask(l, { messages: [{ role: 'user', content: long }] })).status).toBe(200)
  expect(engine.asked.at(-1)!['messages'].at(-1).content).toBe(long)
  await quiet()
  expect(await said(await ask(l, { messages: [{ role: 'user', content: 'x'.repeat(210_000) }] }))).toMatchObject({ status: 413, body: { error: { type: 'long' } } })
  engine.say = async function* () { for (let i = 0; i < 400; i++) { yield { content: `${i} ` }; await wait(50) } }
  await quiet()
  const cuts = engine.cut, stop = new AbortController(), r = await ask(l, { stream: true }, stop.signal)
  expect(r.status).toBe(200)
  stop.abort()
  await waitFor(() => engine.cut === cuts + 1, { timeout: 10_000 })
})

test('End ends what runs, and the key opens nothing then, nor anything else ever', { timeout: 60_000 }, async () => {
  const l = await lend(mia), base = mia.t.hub.localUrl
  for (const [url, init] of [['/hub/lent', {}], ['/client/passes', {}], ['/client/state', {}], ['/api/v10/users/@me', {}], [l.m.path.replace(/\d+/, '1') + '/models', {}], [`${l.m.path}/embeddings`, { method: 'POST' }]] as const) expect((await fetch(`${base}${url}`, { ...init, headers: { authorization: `Bearer ${l.key}` } })).status, url).toBeGreaterThanOrEqual(400)
  expect((await ask({ ...l, key: 'x' })).status).toBe(401)
  expect((await (await fetch(`${base}${l.m.path}/models`, { headers: { authorization: `Bearer ${l.key}` } })).json()) as any).toMatchObject({ data: [{ id: 'model', name: 'Sam’s big model' }] })
  engine.say = async function* () { for (let i = 0; i < 400; i++) { yield { content: `${i} ` }; await wait(50) } }
  await quiet()
  const cuts = engine.cut, r = await ask(l, { stream: true })
  expect((await sam.owner.fetch(`/client/passes/${l.pass.id}`, { method: 'DELETE' })).status).toBe(204)
  expect(await r.text()).toContain('is not lent any more')
  await waitFor(() => engine.cut === cuts + 1)
  await waitFor(async () => (await list(mia)).friends.find((f) => f.id === l.m.id)?.state === 'ended')
  expect((await ask(l)).status).toBe(401)
  // Of the model's server nothing was ever asked but these two.
  expect(new Set(engine.paths)).toEqual(new Set(['/metrics', '/v1/chat/completions']))
})

test('the friend’s bot hears that the list changed, and nothing of what stands in it', { timeout: 40_000 }, async () => {
  const heard: unknown[] = [], bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${lee.t.hub.localUrl}/api` } }), ready = once(bot, 'clientReady')
  bot.on('raw', (p: { t: string; d: unknown }) => { if (p.t === 'LENT_CHANGED') heard.push(p.d) })
  await bot.login(lee.bot)
  await ready
  try {
    const models = async () => ((await (await fetch(`${lee.t.hub.localUrl}/hub/lent`, { headers: { authorization: `Bot ${lee.bot}` } })).json()) as { models: unknown[] }).models.length
    const hello = await fetch(`${lee.t.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${lee.bot}`, 'content-type': 'application/json' }, body: JSON.stringify({ features: ['lent-models'] }) })
    expect(((await hello.json()) as { features: string[] }).features).toContain('lent-models')
    const before = await models(), l = await lend(lee)
    await waitFor(() => heard.length === 1)
    expect(await models()).toBe(before + 1)
    await sam.owner.fetch(`/client/passes/${l.pass.id}`, { method: 'DELETE' })
    // His hub asks once an hour whether it is still lent, and hears it at the next use.
    expect(await said(await ask(l))).toMatchObject({ status: 400, body: { error: { type: 'gone' } } })
    await waitFor(() => heard.length === 2)
    // A Kimaki that lacks the part would never offer it: said at the paste, and the pass is not used up.
    const older = await fetch(`${lee.t.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${lee.bot}`, 'content-type': 'application/json' }, body: JSON.stringify({ features: ['questions-v1'] }) })
    expect(older.status).toBe(200)
    const make = async (body: object) => ((await (await fetch(`${lee.t.hub.localUrl}/api/v10/guilds/${lee.t.config.guildId}/channels`, { method: 'POST', headers: { authorization: `Bot ${lee.bot}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as { id: string }).id
    const project = await make({ name: 'shop two', type: 0, parent_id: await make({ name: 'Kimaki desk', type: 4 }) })
    const next = (await sam.owner.json('/client/passes/model', { method: 'POST', json: {} })) as any, sent = await paste({ ...lee, chat: project }, next.text)
    expect(sent).toMatchObject({ status: 409, body: { error: 'The Kimaki on desk cannot use a lent model yet. A later update brings it. Nothing was sent.' } })
    expect((await list(sam)).passes.find((p) => p.id === next.pass.id)).toMatchObject({ used_at: null })
    await sam.owner.fetch(`/client/passes/${next.pass.id}`, { method: 'DELETE' })
    expect(await models()).toBe(before)
    expect(heard).toEqual([{}, {}])
  } finally { await bot.destroy() }
})

test('ended while nobody asked, it leaves the friend’s list by itself, also after a restart of both', { timeout: 90_000 }, async () => {
  const l = await lend(mia), [his, hers] = [sam.t.hub.passes as any, mia.t.hub.passes as any], row = () => his.passes.get(l.pass.id)
  await hers.shut(l.m.id)
  expect((await sam.owner.fetch(`/client/passes/${l.pass.id}`, { method: 'DELETE' })).status).toBe(204)
  await his.stop(); await his.start()
  // Ended is ended for everybody else: they hear nothing, and he hears only that.
  expect(row()).toMatchObject({ why: 'you', secret: null, key: expect.any(String) })
  for (const op of ['look', 'open', 'give']) expect(await his.hear(l.pass.id, 'f'.repeat(64), { op })).toEqual({ ok: false })
  const offered = () => hers.lentHere().models.some((m: { id: string }) => m.id === l.m.id)
  expect(offered()).toBe(true)
  await hers.stop(); hers.tried.clear(); await hers.start()
  await waitFor(() => !offered(), { timeout: 30_000 })
  expect(hers.carried.get(l.m.id)).toMatchObject({ state: 'ended', why: 'ended', key: null })
  await waitFor(() => row().key === null && !his.roads.has(l.pass.id), { timeout: 20_000 })
})

test('a friend who never asks again: the key is gone after a day', { timeout: 60_000 }, async () => {
  const l = await lend(mia), his = sam.t.hub.passes as any
  await (mia.t.hub.passes as any).shut(l.m.id)
  await sam.owner.fetch(`/client/passes/${l.pass.id}`, { method: 'DELETE' })
  await his.sweep()
  expect(his.passes.get(l.pass.id).key).not.toBeNull()
  his.passes.set(l.pass.id, { ...his.passes.get(l.pass.id), endedAt: Date.now() - 25 * 60 * 60_000 })
  await his.sweep()
  expect(his.passes.get(l.pass.id).key).toBeNull()
  expect(his.roads.has(l.pass.id)).toBe(false)
})

test('a model whose hub answers nothing for two weeks is over, one missed look is not', { timeout: 60_000 }, async () => {
  const l = await lend(mia), hers = mia.t.hub.passes as any, look = hers.to, now = () => hers.carried.get(l.m.id)
  hers.to = async () => null
  try {
    await hers.glance(l.m.id)
    expect(now()).toMatchObject({ state: 'open', missed: 1 })
    hers.carried.set(l.m.id, { ...now(), missed: 14 * 24 - 2 })
    hers.to = look
    await hers.glance(l.m.id)
    expect(now()).toMatchObject({ state: 'open', missed: 0 })
    hers.to = async () => null
    hers.carried.set(l.m.id, { ...now(), missed: 14 * 24 - 1 })
    await hers.glance(l.m.id)
    expect(now()).toMatchObject({ state: 'ended', why: 'away' })
  } finally { hers.to = look }
})

test('a model’s pass opens no thread, and a thread’s pass no model', { timeout: 40_000 }, async () => {
  const l = await lend(mia), passes = mia.t.hub.passes as any
  for (const q of [{ op: 'read' }, { op: 'ask', id: 'question-1', text: 'hello' }, { op: 'news', id: 'question-1' }]) expect(await passes.to(l.m.id, q)).toMatchObject({ ok: false })
  expect(((await (await mia.owner.fetch('/client/state')).json()) as any).passes ?? {}).not.toHaveProperty(l.m.id)
  expect((await fetch(`${mia.t.hub.localUrl}/hub/threads/${l.m.id}/chat?from=${mia.chat}`, { headers: { authorization: `Bot ${mia.bot}` } })).status).toBeGreaterThanOrEqual(400)
  // Where no model is set, none is lent.
  expect((await mia.owner.fetch('/client/passes/model', { method: 'POST', json: {} })).status).toBe(409)
})
