// The Workspace's items (src/workspace-items.ts): a machine's hub bot publishes a page or a document
// by sending the file; the thread's readers get the list with every version, an event on each
// change and a signed link to each file. Text that holds a secret is refused whole.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type ButtonInteraction, type CategoryChannel, type Interaction, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Item = { id: string; kind: string; title: string; v: number; machine: string; versions: Array<{ v: number; size: number; content_type: string; filename: string; url: string }>; seen_v: number | null }
const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
let bot: Client<true>, token: string, peer: string, parent: TextChannel, socket: WebSocket
const frames: Array<{ t: string; d: Record<string, unknown> }> = []

const put = (thread: string, id: string, body: string | Buffer, headers: Record<string, string>, credential = token) =>
  fetch(`${t.hub.localUrl}/hub/workspace/${thread}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${credential}`, ...headers }, body })
const items = async (thread: string) => ((await owner.json(`/client/threads/${thread}/workspace`)) as { items: Item[] }).items

async function session(name: string) {
  const project = (await bot.channels.fetch(parent.id)) as TextChannel
  const thread = (await project.threads.create({ name })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === machine)
  return thread
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const one = await t.hub.store.addBot(machine), two = await t.hub.store.addBot('fixture-peer')
  token = `${one.clientId}:${one.secret}`
  peer = `${two.clientId}:${two.secret}`
  await t.hub.reload()
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
})

afterAll(async () => {
  socket?.close()
  await bot?.destroy()
  if (t) await t.cleanup()
  vi.unstubAllEnvs()
})

test('a page and a document are published, versioned, listed with signed links and announced', async () => {
  const thread = await session('workspace')
  expect(await items(thread.id)).toEqual([])
  const page = '<!doctype html><title>Deploys</title><h1>Deploys</h1>'
  const first = await put(thread.id, 'deploy-dash', page, { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': encodeURIComponent('Deploy dashboard'), 'x-ws-show': '1' })
  expect(first.status).toBe(200)
  expect(await first.json()).toMatchObject({ id: 'deploy-dash', v: 1 })
  await waitFor(() => frames.some((f) => f.t === 'WORKSPACE_ITEM' && f.d['id'] === 'deploy-dash'))
  expect(frames.find((f) => f.t === 'WORKSPACE_ITEM')!.d).toEqual({ thread_id: thread.id, id: 'deploy-dash', kind: 'html', title: 'Deploy dashboard', v: 1, machine, updated_at: expect.any(String), show: true })
  // Asked to look: one card in the chat, from the agent, naming the item and version; it is not
  // part of the run (the thread's state is as it was).
  const cards = async () => ((await owner.json(`/client/channels/${thread.id}/messages`)) as { messages: Array<{ content: string; author: { bot?: boolean }; workspace?: unknown }> }).messages.filter((m) => m.workspace)
  await waitFor(async () => (await cards()).length === 1)
  expect((await cards())[0]).toMatchObject({ content: 'Page: Deploy dashboard', author: { bot: true }, workspace: { item: 'deploy-dash', v: 1, kind: 'html', title: 'Deploy dashboard' } })
  expect(frames.some((f) => f.t === 'MESSAGE_CREATE' && (f.d['workspace'] as { item?: string } | undefined)?.item === 'deploy-dash')).toBe(true)
  const stateBefore = t.hub.sessions.summaryOf(thread.id)?.state
  // A second version keeps its title and kind when they are not sent again.
  expect(await (await put(thread.id, 'deploy-dash', page + '<p>two</p>', { 'content-type': 'text/html' })).json()).toMatchObject({ v: 2 })
  // A large document: no size limit, streamed.
  const big = Buffer.alloc(9 * 1024 * 1024, 0x61)
  expect((await put(thread.id, 'report', big, { 'content-type': 'application/pdf', 'x-ws-kind': 'doc' })).status).toBe(200)
  const list = await items(thread.id)
  expect(list.map((i) => i.id)).toEqual(['report', 'deploy-dash'])
  // Published without asking to look: no card, and the run's state is untouched.
  expect(await cards()).toHaveLength(1)
  // Asked to look at what is already there: no new version, one more card for version 2, and only one however often.
  const look = (id: string, credential = token) => fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/items/${id}/show`, { method: 'POST', headers: { authorization: `Bot ${credential}` } })
  expect(await (await look('deploy-dash')).json()).toEqual({ id: 'deploy-dash', v: 2, card: true })
  expect(await (await look('deploy-dash')).json()).toEqual({ id: 'deploy-dash', v: 2, card: false })
  expect((await cards()).map((c) => (c.workspace as { v: number }).v)).toEqual([1, 2])
  expect(frames.filter((f) => f.t === 'WORKSPACE_ITEM' && f.d['id'] === 'deploy-dash' && f.d['show'] === true)).toHaveLength(3)
  expect((await items(thread.id)).find((i) => i.id === 'deploy-dash')!.v).toBe(2)
  expect((await look('nope')).status).toBe(404)
  expect((await look('deploy-dash', peer)).status).toBe(404)
  await t.hub.sessions.recompute(thread.id)
  expect(t.hub.sessions.summaryOf(thread.id)).toMatchObject({ state: stateBefore, machine })
  const dash = list.find((i) => i.id === 'deploy-dash')!
  expect(dash).toMatchObject({ kind: 'html', title: 'Deploy dashboard', v: 2, machine, seen_v: null })
  expect(dash.versions.map((v) => [v.v, v.filename, v.content_type])).toEqual([[1, 'deploy-dash.html', 'text/html'], [2, 'deploy-dash.html', 'text/html']])
  expect(list[0]!.versions[0]!.size).toBe(big.length)
  // The link alone opens the file (a sandboxed frame has no cookies), and never as a page of the hub's origin.
  const got = await fetch(`${t.hub.localUrl}${dash.versions[0]!.url}`)
  expect(got.status).toBe(200)
  expect(await got.text()).toBe(page)
  expect(got.headers.get('content-security-policy')).toContain('sandbox')
  expect((await fetch(`${t.hub.localUrl}${dash.versions[0]!.url.replace(/hm=[0-9a-f]+/, 'hm=0')}`)).status).toBe(404)
  // Seen moves forward only.
  expect(await owner.json(`/client/threads/${thread.id}/workspace/deploy-dash/seen`, { method: 'POST', json: { v: 2 } })).toEqual({ id: 'deploy-dash', seen_v: 2 })
  await owner.json(`/client/threads/${thread.id}/workspace/deploy-dash/seen`, { method: 'POST', json: { v: 1 } })
  expect((await items(thread.id)).find((i) => i.id === 'deploy-dash')!.seen_v).toBe(2)
  expect((await owner.fetch(`/client/threads/${thread.id}/workspace/deploy-dash/seen`, { method: 'POST', json: { v: 9 } })).status).toBe(400)
})

test('what is refused: a secret in the text, a wrong type or id, another machine, an archived thread', async () => {
  const thread = await session('refusals')
  const html = { 'content-type': 'text/html', 'x-ws-kind': 'html' }
  const secret = await put(thread.id, 'leaky', '<p>token: ghp_abcdefghijklmnopqrstuvwxyz0123456789</p>', html)
  expect(secret.status).toBe(422)
  expect(await secret.text()).not.toContain('ghp_')
  expect(await items(thread.id)).toEqual([])
  expect((await put(thread.id, 'Bad_Id', '<p>x</p>', html)).status).toBe(400)
  expect((await put(thread.id, 'script', 'alert(1)', { 'content-type': 'text/javascript', 'x-ws-kind': 'doc' })).status).toBe(400)
  expect((await put(thread.id, 'page', '# not html', { 'content-type': 'text/markdown', 'x-ws-kind': 'html' })).status).toBe(400)
  expect((await put(thread.id, 'empty', '', html)).status).toBe(400)
  expect((await put(thread.id, 'notes', '# Notes', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc' })).status).toBe(200)
  // An item keeps its kind, and only its own machine writes it.
  expect((await put(thread.id, 'notes', '<p>x</p>', html)).status).toBe(400)
  expect((await put(thread.id, 'notes', '# Mine now', { 'content-type': 'text/markdown' }, peer)).status).toBe(403)
  expect((await put('123', 'notes', '# x', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc' })).status).toBe(404)
  await thread.setArchived(true)
  expect((await put(thread.id, 'notes', '# Later', { 'content-type': 'text/markdown' })).status).toBe(409)
})

test('closing an item removes it and its files; a deleted thread takes its items with it', async () => {
  const thread = await session('closing')
  await put(thread.id, 'one', '# One', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc' })
  await put(thread.id, 'two', '# Two', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc' })
  const [two, one] = await items(thread.id)
  const closed = await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/items/one`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  expect(await closed.json()).toEqual({ id: 'one', closed: true })
  await waitFor(() => frames.some((f) => f.t === 'WORKSPACE_ITEM_CLOSED' && f.d['id'] === 'one' && f.d['thread_id'] === thread.id))
  expect((await items(thread.id)).map((i) => i.id)).toEqual(['two'])
  expect((await fetch(`${t.hub.localUrl}${one!.versions[0]!.url}`)).status).toBe(404)
  await thread.delete()
  await waitFor(async () => (await t.hub.store.db.execute({ sql: 'SELECT COUNT(*) AS n FROM workspace_items WHERE thread = ?', args: [thread.id] })).rows[0]!['n'] === 0)
  await waitFor(async () => (await fetch(`${t.hub.localUrl}${two!.versions[0]!.url}`)).status === 404)
})

test('a page asks its agent: the click goes to the machine of the item alone, which reads what was asked', async () => {
  const thread = await session('asking')
  await put(thread.id, 'deploy-dash', '<button>Approve</button>', { 'content-type': 'text/html', 'x-ws-kind': 'html' })
  await put(thread.id, 'deploy-dash', '<button>Approve now</button>', { 'content-type': 'text/html' })
  const act = (body: unknown, item = 'deploy-dash') => owner.fetch(`/client/threads/${thread.id}/workspace/${item}/actions`, { method: 'POST', json: body })
  const other = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const otherReady = once(other, 'clientReady')
  await other.login(peer)
  await otherReady
  const got: string[] = [], peerGot: string[] = []
  let silent = false
  const onBot = (i: Interaction) => {
    if (!i.isButton() || i.channelId !== thread.id) return
    got.push(i.customId)
    if (!silent) void fetch(`${t.hub.localUrl}/api/v10/interactions/${i.id}/${(i as ButtonInteraction).token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 6 }) })
  }
  const onPeer = (i: Interaction) => void (i.isButton() && i.channelId === thread.id && peerGot.push(i.customId))
  bot.on('interactionCreate', onBot)
  other.on('interactionCreate', onPeer)
  try {
    const data = { environment: 'production', note: 'x'.repeat(5000) }
    const done = await act({ v: 2, name: 'approve', data })
    expect(done.status).toBe(200)
    const { custom_id, result } = (await done.json()) as { custom_id: string; result: string }
    expect(result).toBe('done')
    expect(custom_id).toMatch(/^ws:deploy-dash:2:[A-Za-z0-9_-]+$/)
    expect(got).toEqual([custom_id])
    expect(peerGot).toEqual([])
    // What was asked, for the item's machine only.
    const actionId = custom_id.split(':')[3]!
    const read = (credential: string) => fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/actions/${actionId}`, { headers: { authorization: `Bot ${credential}` } })
    expect(await (await read(token)).json()).toEqual({ item: 'deploy-dash', v: 2, name: 'approve', data, user: { id: t.config.ownerUserId, name: expect.any(String) } })
    expect((await read(peer)).status).toBe(404)
    // An old version, an unknown item or a bad name asks nothing.
    expect((await act({ v: 1, name: 'approve' })).status).toBe(409)
    expect((await act({ v: 2, name: 'approve' }, 'nope')).status).toBe(404)
    expect((await act({ v: 2, name: 'Not A Name' })).status).toBe(400)
    expect(got).toHaveLength(1)
    // The agent does not answer: said so, and the action cannot be read later.
    silent = true
    const unanswered = (await (await act({ v: 2, name: 'approve' })).json()) as { custom_id: string; result: string }
    expect(unanswered.result).toBe('unanswered')
    expect((await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/actions/${unanswered.custom_id.split(':')[3]}`, { headers: { authorization: `Bot ${token}` } })).status).toBe(404)
    await thread.setArchived(true)
    expect((await act({ v: 2, name: 'approve' })).status).toBe(409)
  } finally {
    bot.off('interactionCreate', onBot)
    await other.destroy()
  }
}, 60_000)
