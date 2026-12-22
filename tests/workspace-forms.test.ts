// The forms that still wait for a person (src/workspace-forms.ts): open from the version that asks something new until
// it is sent, its agent closes it, or he dismisses it for himself.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type ButtonInteraction, type CategoryChannel, type Interaction, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { WorkspaceForms, type ItemForm, type OpenForm } from '../src/workspace-forms.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, bot: Client<true>, token: string, peer: string, parent: TextChannel

const ask = (id: string, more: object = {}) => ({ id, title: `Question ${id}`, choices: [{ label: 'Yes' }, { label: 'No' }], ...more })
const form = (...ids: string[]) => ({ title: 'Where things stand', sections: [...(ids.length ? [{ title: 'Needs you', items: ids.map((id) => ask(id)) }] : []), { title: 'Done', items: [{ id: 'fact', title: 'Nothing to answer' }] }] })
const call = (method: string, thread: string, rest: string, body: string, headers: Record<string, string> = {}, credential = token) =>
  fetch(`${t.hub.localUrl}/hub/workspace/${thread}/items/${rest}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json', ...headers }, body })
const publish = async (thread: string, id: string, briefing: object) => {
  const response = await call('PUT', thread, id, JSON.stringify(briefing), { 'x-ws-kind': 'briefing' })
  expect(response.status).toBe(200)
}
const settle = (thread: string, id: string, body: object, credential = token) => call('POST', thread, `${id}/form`, JSON.stringify(body), {}, credential)
const waiting = async (device = owner) => ((await device.json('/client/state')) as { forms: OpenForm[] }).forms
const formOf = async (thread: string, id: string, device = owner) => ((await device.json(`/client/threads/${thread}/workspace`)) as { items: Array<{ id: string; form?: ItemForm }> }).items.find((i) => i.id === id)?.form
const send = (thread: string, id: string, v: number, picks: object, answers: object[]) => owner.fetch(`/client/threads/${thread}/workspace/${id}/actions`, { method: 'POST', json: { v, name: 'briefing', data: { briefing: 'briefing', picks, answers, text: 'Answers' } } })
const dismiss = (thread: string, id: string, v: number, dismissed: boolean, device = owner) => device.fetch(`/client/threads/${thread}/workspace/${id}/form`, { method: 'POST', json: { v, dismissed } })

async function session(name: string) {
  const thread = (await parent.threads.create({ name })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === machine)
  return thread
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-forms-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const one = await t.hub.store.addBot(machine), two = await t.hub.store.addBot('fixture-peer')
  token = `${one.clientId}:${one.secret}`
  peer = `${two.clientId}:${two.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  bot.on('interactionCreate', (i: Interaction) => { if (i.isButton()) void (i as ButtonInteraction).deferUpdate() })
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
})
afterAll(async () => {
  await bot?.destroy()
  if (t) await t.cleanup()
  vi.unstubAllEnvs()
})

test('a form waits with its number of questions until it is sent; what he answered is not asked again', async () => {
  const thread = await session('forms')
  await publish(thread.id, 'status', form('one', 'two', 'three'))
  expect(await waiting()).toMatchObject([{ thread_id: thread.id, id: 'status', title: 'Where things stand', machine, v: 1, asks: 3, owed: 3 }])
  expect(await formOf(thread.id, 'status')).toEqual({ v: 1, briefing: 'briefing', asks: 3, owed: 3, state: 'open' })
  const state = (id: string, s: string) => ({ id, title: id, state: s, answer: s === 'answered' ? 'Yes' : null })
  const sent = await send(thread.id, 'status', 1, { one: { choice: 'Yes' }, two: { skip: true } }, [state('one', 'answered'), state('two', 'skipped'), state('three', 'open')])
  expect([sent.status, await sent.json()]).toMatchObject([200, { result: 'done' }])
  expect(await waiting()).toEqual([])
  expect(await formOf(thread.id, 'status')).toMatchObject({ v: 1, state: 'sent' })
  // A sent form is not closed or opened by its agent.
  expect((await settle(thread.id, 'status', { state: 'closed', why: 'replaced' })).status).toBe(409)
  // Brought up to date with the question he left open, and one new: two wait.
  await publish(thread.id, 'status', form('one', 'two', 'three', 'four'))
  expect(await waiting()).toMatchObject([{ v: 2, asks: 4, owed: 2 }])
  // Only what he has answered or skipped: it waits for nothing.
  await publish(thread.id, 'status', form('one', 'two'))
  expect(await waiting()).toEqual([])
  expect(await formOf(thread.id, 'status')).toMatchObject({ v: 3, asks: 2, owed: 0, state: 'open' })
  // A version that asks nothing is no form.
  await publish(thread.id, 'status', form())
  expect(await formOf(thread.id, 'status')).toBeUndefined()
})

test("a page of the agent's own with a form in it waits too; a page without one does not", async () => {
  const thread = await session('own pages')
  const page = (inner: string) => `<!doctype html><title>x</title><main>${inner}</main>`
  const json = JSON.stringify(form('one', 'two')).replace(/</g, '\\u003c')
  await call('PUT', thread.id, 'page', page(`<script type="application/json" data-vk-briefing>${json}</script>`), { 'x-ws-kind': 'html', 'content-type': 'text/html' })
  await call('PUT', thread.id, 'plain', page('Only words'), { 'x-ws-kind': 'html', 'content-type': 'text/html' })
  await call('PUT', thread.id, 'broken', page('<script data-vk-briefing>{"title":</script>'), { 'x-ws-kind': 'html', 'content-type': 'text/html' })
  expect((await waiting()).map((f) => [f.id, f.owed])).toEqual([['page', 2]])
  expect((await call('DELETE', thread.id, 'page', '')).status).toBe(200)
  expect(await waiting()).toEqual([])
})

test('the form of a page is found where it is marked, and a page of open tags does not hold the hub', () => {
  const json = JSON.stringify(form('one')), marked = (attributes: string) => WorkspaceForms.in(`<p>data-vk-briefing</p><script>1 > 0</script><script ${attributes}>${json}</script>`)?.sections.length
  expect(['type="application/json" data-vk-briefing', 'data-vk-briefing=""', '\n  data-vk-briefing\n  type="application/json"'].map(marked)).toEqual([2, 2, 2])
  const began = performance.now()
  for (const page of ['<script '.repeat(60_000), '<script data-vk-briefing '.repeat(20_000), 'data-vk-briefing '.repeat(30_000), '<script>data-vk-briefing</script>'.repeat(20_000), `${'<a data-vk-briefing '.repeat(30_000)}>`, `${'<script '.repeat(60_000)}data-vk-briefing `]) expect(WorkspaceForms.in(page)).toBeNull()
  expect(performance.now() - began).toBeLessThan(1_500)
  expect(marked('data-vk-briefing-old')).toBeUndefined()
})

test('its agent closes it, with why, and opens it again; another machine cannot', async () => {
  const thread = await session('settled')
  await publish(thread.id, 'status', form('one'))
  expect((await settle(thread.id, 'status', { state: 'closed', why: 'replaced' }, peer)).status).toBe(404)
  expect((await settle(thread.id, 'none', { state: 'closed' })).status).toBe(404)
  for (const body of [{}, { state: 'sent' }, { state: 'closed', why: 'because' }, { state: 'open', why: 'replaced' }]) expect((await settle(thread.id, 'status', body)).status).toBe(400)
  expect(await waiting()).toHaveLength(1)
  expect((await settle(thread.id, 'status', { state: 'closed', why: 'replaced' })).status).toBe(200)
  expect([await waiting(), await formOf(thread.id, 'status')]).toMatchObject([[], { state: 'closed', why: 'replaced' }])
  expect((await settle(thread.id, 'status', { state: 'open' })).status).toBe(200)
  expect(await waiting()).toHaveLength(1)
  await settle(thread.id, 'status', { state: 'closed', why: 'not needed' })
})

test('he dismisses it for himself, takes it back, and a newer version waits again', async () => {
  const thread = await session('dismissed')
  await publish(thread.id, 'status', form('one'))
  expect((await dismiss(thread.id, 'status', 2, true)).status).toBe(409)
  expect((await dismiss(thread.id, 'status', 1, true)).status).toBe(200)
  expect([await waiting(), await formOf(thread.id, 'status')]).toMatchObject([[], { state: 'open', dismissed: true }])
  expect((await dismiss(thread.id, 'status', 1, false)).status).toBe(200)
  expect(await waiting()).toHaveLength(1)
  await dismiss(thread.id, 'status', 1, true)
  await publish(thread.id, 'status', form('one', 'two'))
  expect(await waiting()).toMatchObject([{ v: 2, owed: 2 }])
  // An archived thread takes no answers, so nothing in it waits.
  await thread.setArchived(true)
  expect(await waiting()).toEqual([])
})

test('pages kept before this: one from 22 Dec on waits, an older one is there and quiet until its agent opens it', async () => {
  const thread = await session('from before')
  await publish(thread.id, 'old', form('one', 'two'))
  await publish(thread.id, 'new', form('one'))
  const db = t.hub.store.db
  const before = Date.parse('2026-12-20T10:00:00Z'), since = Date.parse('2026-12-22T08:00:00Z')
  for (const [id, at] of [['old', before], ['new', since]] as const) await db.execute({ sql: 'UPDATE workspace_versions SET at=? WHERE thread=? AND id=?', args: [at, thread.id, id] })
  await db.execute('DELETE FROM workspace_forms')
  await db.execute('DELETE FROM workspace_forms_read')
  const again = new WorkspaceForms(t.hub)
  await again.init()
  await again.reading
  expect((await waiting()).filter((f) => f.thread_id === thread.id).map((f) => f.id)).toEqual(['new'])
  expect(await formOf(thread.id, 'old')).toMatchObject({ asks: 2, state: 'quiet' })
  await settle(thread.id, 'old', { state: 'open' })
  expect((await waiting()).filter((f) => f.thread_id === thread.id).map((f) => f.id)).toEqual(['old', 'new'])
  await thread.delete()
  await waitFor(async () => !(await waiting()).some((f) => f.thread_id === thread.id))
  await waitFor(async () => (await db.execute({ sql: 'SELECT 1 FROM workspace_forms WHERE thread=?', args: [thread.id] })).rows.length === 0)
})

test('another person: told only where they may read and answer, and one dismissal is not the other’s', async () => {
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } }) as { code: string; user: { id: string } }
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'reader@example.test' })
  await t.hub.reload()
  const reader = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
  await reader.pair(invite.code)
  const frames: Record<string, Array<{ t: string; d: { id: string; form: OpenForm | null } }>> = { owner: [], reader: [] }
  const sockets = [['owner', owner], ['reader', reader]].map(([name, device]) => {
    const d = device as TestDevice
    const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: d.origin, cookie: d.cookie!, 'tailscale-user-login': d.tailscaleLogin } })
    socket.on('message', (raw) => frames[name as string]!.push(JSON.parse(String(raw))))
    return socket
  })
  const told = (name: string) => frames[name]!.filter((f) => f.t === 'WORKSPACE_FORM').map((f) => f.d.form?.owed ?? null)
  try {
    await waitFor(() => Object.values(frames).every((list) => list.some((f) => f.t === 'HELLO')))
    const thread = await session('two people')
    await publish(thread.id, 'status', form('one', 'two'))
    await waitFor(() => told('owner').length && told('reader').length)
    expect([told('owner'), told('reader')]).toEqual([[2], [2]])
    expect((await dismiss(thread.id, 'status', 1, true, reader)).status).toBe(200)
    await waitFor(() => told('reader').length === 2)
    await t.hub.events.flush()
    expect([told('owner'), told('reader')]).toEqual([[2], [2, null]])
    expect([(await waiting()).some((f) => f.thread_id === thread.id), (await waiting(reader)).some((f) => f.thread_id === thread.id)]).toEqual([true, false])
    // Its agent takes the item away: the form goes with it, and whoever it waited for hears so.
    await publish(thread.id, 'other', form('one'))
    await waitFor(() => told('reader').length === 3)
    expect((await call('DELETE', thread.id, 'other', '')).status).toBe(200)
    await waitFor(() => told('owner').length === 3 && told('reader').length === 4)
    expect([told('owner'), told('reader')]).toEqual([[2, 1, null], [2, null, 1, null]])
    expect((await waiting()).some((f) => f.id === 'other')).toBe(false)
    // Their channel is taken from them: nothing of it is told, listed or theirs to dismiss.
    expect((await owner.fetch(`/client/channels/${parent.id}/permissions/${invite.user.id}`, { method: 'PUT', json: { type: 1, allow: '0', deny: '1024' } })).status).toBe(200)
    const before = told('reader').length
    await publish(thread.id, 'status', form('one', 'two', 'three'))
    await waitFor(() => told('owner').length === 4)
    await t.hub.events.flush()
    expect(told('reader')).toHaveLength(before)
    expect((await waiting(reader)).some((f) => f.thread_id === thread.id)).toBe(false)
    expect((await dismiss(thread.id, 'status', 2, true, reader)).status).toBeGreaterThanOrEqual(403)
  } finally { for (const socket of sockets) socket.close() }
})
