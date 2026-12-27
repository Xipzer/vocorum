// A login of a computer made from the app (src/sign-ins.ts): the hub passes a step on to the computer it was begun on, and the
// answer in it is nowhere else.
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { TestDevice, memberDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
const keys: Record<string, string> = {}, bots: Client[] = [], events: Array<Record<string, unknown>> = [], printed: string[] = []
const ANSWER = 'http://localhost:53692/callback?code=made-up-code-0123456789&state=made-up-state'
const URL_OF = 'https://claude.ai/oauth/authorize?state=made-up-state'
const LINE = 'claude:sam@example.com'
const login = (id: string, account: string) => ({ id, provider: 'Claude', kind: 'plan', name: 'Max', account, hint: account, status: 'ok', limits: [], read_at: 5000 })

const call = (machine: string, method: string, route: string, body?: unknown) =>
  fetch(`${t.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${keys[machine]}`, 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) })
const step = async (machine: string, ref: string) => (await call(machine, 'GET', `/hub/usage/sign-ins/${ref}`)).json() as Promise<Record<string, unknown>>
const say = (machine: string, ref: string, body: unknown) => call(machine, 'PUT', `/hub/usage/sign-ins/${ref}`, body)
const post = (route: string, json: object) => owner.fetch(route, { method: 'POST', json })
const read = async (response: Response) => (await response.json()) as Record<string, any>
const nextRef = async (n: number) => { await expect.poll(() => events.length).toBeGreaterThanOrEqual(n); return String(events[n - 1]!['ref']) }

/** Begun on the desk, whose bot has said the page. `after`: events that come before its own. */
async function begun(after = 0) {
  const n = events.length + 1 + after, answer = post('/client/usage/sign-ins', { account: LINE, machine: 'Desk' })
  const ref = await nextRef(n)
  expect(await step('desk', ref)).toEqual({ step: 'begin', provider: 'Claude', account: 'sam@example.com' })
  expect((await say('desk', ref, { url: URL_OF, paste: true })).status).toBe(200)
  return { ref, ...(await read(await answer)) } as { ref: string; id: string; url: string; paste: boolean; until: number }
}

beforeAll(async () => {
  for (const kind of ['log', 'warn', 'error'] as const) vi.spyOn(console, kind).mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(' ')))
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  for (const machine of ['desk', 'laptop', 'old', 'away']) keys[machine] = await t.hub.store.addBot(machine).then((m) => `${m.clientId}:${m.secret}`)
  await t.hub.reload()
  for (const machine of ['desk', 'laptop', 'old']) {
    const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } })
    bot.on('raw', (p: { t: string; d: Record<string, unknown> }) => { if (p.t === 'SIGN_IN') events.push({ machine, ...p.d }) })
    const ready = once(bot, 'clientReady')
    await bot.login(keys[machine])
    await ready
    bots.push(bot)
    await call(machine, 'POST', '/hub/hello', { features: machine === 'old' ? ['plan-account'] : ['plan-account', 'sign-in'] })
  }
  await call('laptop', 'PUT', '/hub/usage/plans', { accounts: [login(LINE, 'sam@example.com')] })
}, 60_000)

afterAll(async () => {
  vi.restoreAllMocks()
  await Promise.all(bots.map((bot) => bot.destroy()))
  await t?.cleanup()
})

test('begun, answered, done: each step goes once to that computer, and the event has nothing of it', async () => {
  expect((await owner.json('/client/state')).features).toContain('sign-in')
  const it = await begun()
  expect(it).toMatchObject({ url: URL_OF, paste: true, until: expect.any(Number) })
  expect(it.id).not.toBe(it.ref)
  expect(it.id.length).toBeGreaterThanOrEqual(32)
  expect(await owner.json(`/client/usage/sign-ins/${it.id}`)).toEqual({ state: 'waiting' })
  const n = events.length + 1, answered = post(`/client/usage/sign-ins/${it.id}/answer`, { answer: ANSWER })
  await nextRef(n)
  expect(events.at(-1)).toEqual({ machine: 'desk', ref: it.ref })
  // A second answer is refused; another computer gets neither the step nor a say in how it ends.
  expect((await post(`/client/usage/sign-ins/${it.id}/answer`, { answer: ANSWER })).status).toBe(409)
  expect((await call('laptop', 'GET', `/hub/usage/sign-ins/${it.ref}`)).status).toBe(404)
  expect((await say('laptop', it.ref, { state: 'done' })).status).toBe(404)
  expect(await step('desk', it.ref)).toEqual({ step: 'finish', answer: ANSWER })
  expect(await step('desk', it.ref)).toEqual({})
  // It is reported before it is done; the line has the id of the computer that read it last.
  await call('desk', 'PUT', '/hub/usage/plans', { accounts: [{ ...login('claude:desk-own', 'sam@example.com'), read_at: 4000 }] })
  expect((await say('desk', it.ref, { state: 'done', account: 'claude:desk-own' })).status).toBe(200)
  expect(await read(await answered)).toEqual({ state: 'done', account: LINE })
  expect(await owner.json(`/client/usage/sign-ins/${it.id}`)).toEqual({ state: 'done', account: LINE })
  expect((await say('desk', it.ref, { state: 'failed' })).status).toBe(409)
})

test('an answer whose bot is gone is not kept for it, and one nobody came for goes', async () => {
  const it = await begun()
  await bots[0]!.destroy()
  await expect.poll(async () => (await read(await post(`/client/usage/sign-ins/${it.id}/answer`, { answer: ANSWER }))).error, { timeout: 5000 }).toBe('offline')
  const before = events.length
  const back = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } }), raw: unknown[] = []
  back.on('raw', (p: unknown) => raw.push(p))
  back.on('raw', (p: { t: string; d: Record<string, unknown> }) => { if (p.t === 'SIGN_IN') events.push({ machine: 'desk', ...p.d }) })
  const ready = once(back, 'clientReady')
  await back.login(keys['desk'])
  await ready
  bots[0] = back
  await call('desk', 'POST', '/hub/hello', { features: ['plan-account', 'sign-in'] })
  expect(await step('desk', it.ref)).toEqual({})
  expect(JSON.stringify(raw)).not.toContain('made-up')
  expect(events.length).toBe(before)
  // Its computer is back: he sends it again.
  const answered = post(`/client/usage/sign-ins/${it.id}/answer`, { answer: ANSWER })
  await nextRef(before + 1)
  expect((await step('desk', it.ref))['answer']).toBe(ANSWER)
  await say('desk', it.ref, { state: 'failed', error: 'Not accepted' })
  expect(await read(await answered)).toEqual({ state: 'failed', error: 'Not accepted' })
})

test('a page of nobody else than the maker is handed on', async () => {
  for (const url of ['https://claude.ai.example.com/oauth', 'http://claude.ai/oauth', 'https://sam@claude.ai/oauth', 'https://auth.openai.com/authorize', 'javascript:alert(1)', 7]) {
    const n = events.length + 1, answer = post('/client/usage/sign-ins', { account: LINE, machine: 'desk' })
    const ref = await nextRef(n)
    await step('desk', ref)
    expect((await say('desk', ref, { url, paste: true })).status).toBe(400)
    const said = await read(await answer)
    expect([said['error'], said['url']]).toEqual([expect.stringContaining('maker'), undefined])
    // The stop that goes to the computer after it.
    await nextRef(n + 1)
  }
})

test('computers that cannot, strangers and nonsense', async () => {
  const begin = async (body: object) => { const r = await post('/client/usage/sign-ins', body); return [r.status, (await read(r)).error] }
  expect(await begin({ account: LINE, machine: 'old' })).toEqual([200, 'unsupported'])
  expect(await begin({ account: LINE, machine: 'away' })).toEqual([200, 'offline'])
  expect((await begin({ account: LINE, machine: 'nobody' }))[0]).toBe(400)
  expect((await begin({ account: 'claude:nobody@example.com', machine: 'desk' }))[0]).toBe(404)
  expect((await begin({ account: LINE }))[0]).toBe(400)
  const it = await begun()
  for (const answer of ['', 7, 'x'.repeat(5000)]) expect((await post(`/client/usage/sign-ins/${it.id}/answer`, { answer })).status).toBe(400)
  expect((await owner.fetch(`/client/usage/sign-ins/${it.ref}`)).status).toBe(404)
  const { device: member } = await memberDevice(t.hub, 'alex')
  expect((await member.fetch('/client/usage/sign-ins', { method: 'POST', json: { account: LINE, machine: 'desk' } })).status).toBe(403)
  expect((await member.fetch(`/client/usage/sign-ins/${it.id}`)).status).toBe(403)
  expect((await member.fetch(`/client/usage/sign-ins/${it.id}/answer`, { method: 'POST', json: { answer: ANSWER } })).status).toBe(403)
  expect(((await member.json('/client/state')) as { features: string[] }).features).not.toContain('sign-in')
  expect(await owner.json(`/client/usage/sign-ins/${it.id}`)).toEqual({ state: 'waiting' })
  await owner.fetch(`/client/usage/sign-ins/${it.id}`, { method: 'DELETE' })
  expect(await owner.json(`/client/usage/sign-ins/${it.id}`)).toEqual({ state: 'failed', error: 'stopped' })
})

test('begun again, and ended by itself: the devices hear it, and a stopped one takes no answer', async () => {
  const heard: unknown[] = [], real = t.hub.events.send.bind(t.hub.events)
  const send = vi.spyOn(t.hub.events, 'send').mockImplementation(((event: string, data: object, audience: object) => {
    if (event === 'SIGN_IN') heard.push([data, audience])
    return real(event as never, data as never, audience as never)
  }) as never)
  try {
    const first = await begun(), n = events.length
    // Its computer hears a stop before the new page is asked for.
    const second = await begun(1)
    expect(events[n]).toEqual({ machine: 'desk', ref: first.ref })
    expect(await read(await post(`/client/usage/sign-ins/${first.id}/answer`, { answer: ANSWER }))).toEqual({ state: 'failed', error: 'stopped' })
    // Approved in a browser on that computer: nothing was pasted.
    await say('desk', second.ref, { state: 'other' })
    expect(heard).toEqual([[{ id: first.id, state: 'failed' }, { hubOwner: true }], [{ id: second.id, state: 'other' }, { hubOwner: true }]])
  } finally { send.mockRestore() }
})

test('nothing of an answer or a page is in the log or on the disk', async () => {
  expect(printed.some((line) => line.includes('began a sign-in'))).toBe(true)
  expect(printed.filter((line) => /made-up/.test(line))).toEqual([])
  const files = fs.readdirSync(t.paths.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
  expect(files.length).toBeGreaterThan(3)
  for (const f of files) expect(fs.readFileSync(path.join(f.parentPath, f.name)).includes('made-up'), f.name).toBe(false)
})
