import { once } from 'node:events'
import type { IncomingMessage } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { ChannelType, Client, GatewayIntentBits, type ButtonInteraction, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

const machine = 'recovery-runner'
const items = ['one', 'two', 'three'].map((id, i) => ({ id, text: id, queuedAt: 1710000000000 + i }))
let t: Awaited<ReturnType<typeof startTestHub>>, token: string, bot: Client<true>, parent: string
let left: TestDevice, right: TestDevice
const clicks: string[] = []
const buttons = new Map<string, ButtonInteraction>()
const silent = new Set<string>()
type DeliveryFrame = { id: string; content: string; delivery?: string; nonce: string; obligation: { id: string; revision: number }; attachments: { id: string }[] }
const arrivals: DeliveryFrame[] = []
const read = (id: string, reader: TestDevice) => reader.json(`/client/threads/${id}/queue`)
const act = (id: string, reader: TestDevice, json: object, revision?: string) => reader.fetch(`/client/threads/${id}/queue/actions`, {
  method: 'POST', json, headers: revision ? { 'x-queue-revision': revision } : {},
})
const put = (route: string, body: object) => fetch(t.hub.localUrl + route, {
  method: route === '/hub/hello' ? 'POST' : 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const report = (thread: string, seq: number, list: object[] = items) => put(`/hub/queues/${thread}`, { seq, items: list })
const receipts = async () => (await t.hub.store.db.execute('SELECT custom_id, result FROM agent_queue_edits ORDER BY custom_id')).rows
  .map(row => [row['custom_id'], row['result']])

async function connect(features = ['delivery']) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api` } })
  const ready = once(client, 'clientReady')
  await client.login(token)
  await ready
  bot = client as Client<true>
  bot.on('raw', frame => {
    if (frame.t === 'MESSAGE_CREATE' && frame.d.obligation) arrivals.push(frame.d as DeliveryFrame)
  })
  bot.on('interactionCreate', i => {
    if (!i.isButton()) return
    clicks.push(i.customId)
    buttons.set(i.channelId, i)
    if (!silent.has(i.channelId)) void i.deferUpdate()
  })
  const response = await put('/hub/hello', { features })
  expect(response.status).toBe(200)
  return await response.json() as { queueEpoch?: string; features: string[] }
}

async function thread(name: string, seed = true) {
  const project = await bot.channels.fetch(parent) as TextChannel
  const th = await project.threads.create({ name })
  await th.send('Synthetic queue')
  await waitFor(() => t.hub.sessions.summaryOf(th.id)?.machine === machine)
  if (seed) expect((await report(th.id, 1)).status).toBe(200)
  return th.id
}

async function restart(features?: string[]) {
  await bot.destroy()
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web'), extensions: [] })
  await t.hub.start()
  // Keep the same two synthetic readers and their sessions across a fresh hub instance.
  left = Object.assign(new TestDevice(t.hub), { cookie: left.cookie })
  right = Object.assign(new TestDevice(t.hub), { cookie: right.cookie })
  return connect(features)
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  t = await startTestHub({ extensions: [] })
  left = await pairedDevice(t.hub, 'first reader')
  right = await pairedDevice(t.hub, 'second reader')
  const runner = await t.hub.store.addBot(machine)
  token = `${runner.clientId}:${runner.secret}`
  await t.hub.reload()
  await connect()
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })
  parent = (await guild.channels.create({ name: 'example', type: ChannelType.GuildText, parent: category.id })).id
})

afterAll(async () => {
  await bot?.destroy()
  await t?.cleanup()
  vi.unstubAllEnvs()
})

test('a sweep arriving before a new edit cannot empty its result while the body is read', async () => {
  const id = await thread('late report')
  const req = Object.assign(new PassThrough(), { method: 'PUT', headers: {} })
  const sweep = t.hub.queues.handleBot(req as unknown as IncomingMessage, '/hub/queues', machine)
  req.write('{"threads":[')
  expect((await report(id, 2, items.slice(1))).status).toBe(200)
  req.end(']}')
  expect(await sweep).toMatchObject({ emptied: 0 })
  for (const reader of [left, right]) expect((await read(id, reader)).items).toEqual(items.slice(1))
})

test('an acknowledgement lost across restart never sends a second merge, front move or removal', async () => {
  const merge = await thread('merge'), first = await thread('front'), remove = await thread('remove')
  const edits = [
    { id: merge, action: 'merge', item: 'all', after: [{ id: 'combined', queuedAt: 1710000000010, parts: items }] },
    { id: first, action: 'first', item: 'three', after: [items[2]!, ...items.slice(0, 2)] },
    { id: remove, action: 'remove', item: 'one', after: items.slice(1) },
  ]
  const expected = edits.map(e => `queue:${e.action}:${e.item}`)
  const start = t.hub.twin.simulateButtonClick.bind(t.hub.twin)
  // The gateway has accepted the click and the twin has the callback, but the
  // hub hasn't finished the HTTP action. Cut only that hand-off.
  const cut = vi.spyOn(t.hub.twin, 'simulateButtonClick').mockImplementationOnce(async request => {
    const issued = await start(request)
    await waitFor(async () => (await t.hub.twin.prisma.interactionResponse.findUnique({ where: { interactionId: issued.id } }))?.acknowledged)
    throw new Error('synthetic cut after acknowledgement')
  })
  try {
    expect((await act(merge, left, { action: 'merge', item: 'all' })).status).toBe(500)
  } finally { cut.mockRestore() }
  for (const { id, action, item } of edits.slice(1)) expect((await act(id, left, { action, item })).status).toBe(200)
  expect(clicks).toEqual(expected)
  expect(await receipts()).toEqual([[expected[1], 'done'], [expected[0], null], [expected[2], 'done']])
  await restart()
  await waitFor(() => edits.every(e => t.hub.sessions.summaryOf(e.id)?.machine === machine))
  for (const e of edits) expect((await read(e.id, right)).vouched).toBe(false)
  const same = items.map(item => ({ ...item, queuedAt: new Date(item.queuedAt).toISOString() }))
  const sweep = await put('/hub/queues', { threads: edits.map(e => ({ thread: e.id, seq: 2, items: same })) })
  expect(await sweep.json()).toMatchObject({ threads: 3, refused: [] })
  expect(await receipts()).toEqual([...expected].sort().map(id => [id, 'done']))
  for (const { id, action, item, after } of edits) {
    const source = await read(id, right)
    expect(await (await act(id, right, { action, item }, source.revision)).json()).toEqual({ custom_id: `queue:${action}:${item}`, result: 'done' })
    expect((await report(id, 3, after)).status).toBe(200)
    for (const reader of [left, right]) expect((await read(id, reader)).items).toEqual(after)
    expect.soft((await act(id, right, { action, item }, source.revision)).status).toBe(409)
  }
  expect(clicks).toEqual(expected)
  expect(await receipts()).toEqual([])
  await restart()
  await waitFor(() => edits.every(e => t.hub.sessions.summaryOf(e.id)?.machine === machine))
  for (const e of edits) {
    expect((await report(e.id, 2)).status).toBe(409)
    for (const reader of [left, right]) expect((await read(e.id, reader)).items).toEqual(e.after)
  }
  expect(clicks).toEqual(expected)
  expect(await receipts()).toEqual([])
})

test('a pending click expires before re-entry; only a fresh attempt after a new report can replace it', async () => {
  const id = await thread('before callback')
  const action = { action: 'remove', item: 'one' }
  const keep = { action: 'remove', item: 'three' }
  const count = clicks.length
  expect((await act(id, left, keep)).status).toBe(200)
  silent.add(id)
  const start = t.hub.twin.simulateButtonClick.bind(t.hub.twin)
  const cut = vi.spyOn(t.hub.twin, 'simulateButtonClick').mockImplementationOnce(async request => {
    const issued = await start(request)
    await waitFor(() => buttons.get(id)?.id === issued.id)
    throw new Error('synthetic cut before acknowledgement')
  })
  try {
    expect((await act(id, left, action)).status).toBe(500)
  } finally { cut.mockRestore(); silent.delete(id) }
  const previous = buttons.get(id)!
  expect(await receipts()).toEqual([['queue:remove:one', null], ['queue:remove:three', 'done']])
  await restart()
  await waitFor(() => t.hub.sessions.summaryOf(id)?.machine === machine)
  expect(await receipts()).toEqual([['queue:remove:one', 'unanswered'], ['queue:remove:three', 'done']])
  const late = await fetch(`${t.hub.localUrl}/api/v10/interactions/${previous.id}/${previous.token}/callback`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 6 }),
  })
  expect(late.status).toBe(404)
  const refused = await put('/hub/queues', { threads: [{ thread: id, seq: 1, items: [] }] })
  expect(await refused.json()).toMatchObject({ threads: 0, refused: [{ thread: id, status: 409 }] })
  expect((await act(id, right, action)).status).toBe(409)
  expect(await receipts()).toHaveLength(2)
  const duplicate = { thread: id, seq: 2, items: [] }
  expect((await put('/hub/queues', { threads: [duplicate, duplicate] })).status).toBe(400)
  expect(await receipts()).toHaveLength(2)
  expect((await report(id, 2)).status).toBe(200)
  expect(await receipts()).toEqual([['queue:remove:three', 'done']])
  expect(clicks).toHaveLength(count + 2)
  const { revision } = await read(id, right)
  expect(await (await act(id, right, action, revision)).json()).toMatchObject({ result: 'done' })
  await t.hub.queues.answerEdit(previous.id, 'gone')
  expect(await receipts()).toEqual([['queue:remove:one', 'done'], ['queue:remove:three', 'done']])
  expect((await report(id, 3, items.slice(1))).status).toBe(200)
  expect(await receipts()).toEqual([['queue:remove:three', 'done']])
  expect(await (await act(id, left, keep)).json()).toMatchObject({ result: 'done' })
  expect(clicks.slice(count)).toEqual(['queue:remove:three', 'queue:remove:one', 'queue:remove:one'])
  expect((await report(id, 4, [items[1]!])).status).toBe(200)
  expect(await receipts()).toEqual([])
  for (const reader of [left, right]) expect((await read(id, reader)).items).toEqual([items[1]])
})

test('a receipt stays with its item when a long list temporarily hides it', async () => {
  const id = await thread('long list')
  const count = clicks.length
  const action = { action: 'remove', item: 'one' }
  expect((await act(id, left, action)).status).toBe(200)
  const head = Array.from({ length: 50 }, (_, index) => ({ id: `other-${index}`, queuedAt: items[0]!.queuedAt + index }))
  expect((await report(id, 2, [...head, ...items])).status).toBe(200)
  expect((await read(id, right)).total).toBe(53)
  expect((await report(id, 3)).status).toBe(200)
  expect((await act(id, right, action)).status).toBe(200)
  expect(clicks).toHaveLength(count + 1)
  expect((await report(id, 4, [{ ...items[0]!, queuedAt: items[0]!.queuedAt + 10 }])).status).toBe(200)
  expect((await act(id, right, action)).status).toBe(200)
  expect(clicks).toHaveLength(count + 2)
})

test('queue, interrupt and fork survive missing replies, a cold hub and delayed acceptance with their original files', async () => {
  const id = await thread('delivery after restart')
  const features = ['delivery', 'delivery-v1']
  expect((await put('/hub/hello', { features })).status).toBe(200)
  await waitFor(() => t.hub.sessions.summaryOf(id)?.sendChoice)
  const route = `/client/channels/${id}/messages`
  const cases = []
  for (const choice of ['queue', 'interrupt', 'fork']) {
    const bytes = Buffer.from(`${choice}:attachment\n`.repeat(1024))
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: 'text/plain' }), `${choice}.txt`)
    const file = await left.json<{ id: string; url: string }>('/client/uploads', { method: 'POST', body: form })
    // Interrupt uses the ordinary wire form, without a queue or fork modifier.
    const delivery = choice === 'interrupt' ? undefined : choice
    const json = { delivery, content: `${choice}:start\n${'recovery λ '.repeat(8192)}end`, nonce: `test-${choice}`, enforce_nonce: true, attachmentIds: [file.id] }
    const lost = await left.fetch(route, { method: 'POST', json })
    expect(lost.status).toBe(200)
    await lost.body?.cancel()
    const frame = await waitFor(() => arrivals.find(f => f.nonce === json.nonce))
    expect(frame.delivery).toBe(delivery)
    expect(frame.content === json.content).toBe(true)
    expect(frame.attachments[0]?.id).toBe(file.id)
    cases.push({ frame, json, bytes, file })
  }
  arrivals.length = 0
  await restart(features)
  await waitFor(() => arrivals.length >= 3)
  const fresh = await pairedDevice(t.hub, 'new reader')
  const invite = await fresh.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'peer' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'peer@example.test' })
  await t.hub.reload()
  const peer = new TestDevice(t.hub, { 'tailscale-user-login': 'peer@example.test' })
  await peer.pair(invite.code)
  for (const { frame, json, bytes, file } of cases) {
    const owed = arrivals.filter(f => f.id === frame.id)
    expect(owed).toHaveLength(1)
    expect(owed[0]?.delivery).toBe(json.delivery)
    expect(owed[0]?.content === json.content).toBe(true)
    expect(owed[0]?.obligation).toEqual(frame.obligation)
    expect(owed[0]?.attachments[0]?.id).toBe(file.id)
    const retry = (device: TestDevice) => device.json(route, { method: 'POST', json })
    for (const answer of await Promise.all([retry(fresh), retry(right)])) {
      expect(answer.id).toBe(frame.id)
      expect(answer.delivery).toBe(json.delivery)
      expect(answer.inbox.state).toBe('committed')
      expect(answer.content === json.content).toBe(true)
    }
    const served = await fresh.fetch(file.url.split('?')[0]!)
    expect(Buffer.from(await served.arrayBuffer()).equals(bytes)).toBe(true)
    const ack = () => fetch(`${t.hub.localUrl}/hub/delivery/${frame.obligation.id}/ack`, {
      method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: frame.id, threadId: id, revision: frame.obligation.revision, outcome: 'accepted' }),
    })
    expect((await ack()).status).toBe(200)
    expect((await ack()).status).toBe(200)
    expect((await retry(fresh)).inbox.state).toBe('accepted')
    const other = (await peer.json(route)).messages.filter((row: { id: string }) => row.id === frame.id)
    expect(other).toHaveLength(1)
    expect(other[0]).not.toHaveProperty('inbox')
    expect((await peer.fetch(file.url.split('?')[0]!)).status).toBe(200)
    // A different author cannot reuse the sender's upload to recover a receipt.
    expect((await peer.fetch(route, { method: 'POST', json })).ok).toBe(false)
    const original = t.hub.access.can.bind(t.hub.access)
    const denied = vi.spyOn(t.hub.access, 'can').mockImplementation((user, channel, permission) => channel === id ? Promise.resolve(false) : original(user, channel, permission))
    try {
      expect((await fresh.fetch(route, { method: 'POST', json })).status).toBe(404)
      expect((await peer.fetch(route)).status).toBe(404)
      expect((await peer.fetch(`/client/threads/${id}/queue`)).status).toBe(404)
      expect((await peer.fetch(file.url.split('?')[0]!)).ok).toBe(false)
    } finally { denied.mockRestore() }
  }
  expect(arrivals).toHaveLength(3)
  arrivals.length = 0
  await restart(features)
  const barrier = await left.json(route, { method: 'POST', json: { content: 'after all acknowledgements' } })
  await waitFor(() => arrivals.some(f => f.id === barrier.id))
  expect(arrivals.map(f => f.id)).toEqual([barrier.id])
})

test('a delayed report and empty sweep from a previous hub cannot retire a newer edit', async () => {
  const id = await thread('obsolete sender')
  const features = ['delivery', 'queue-epoch-v1']
  const earlier = await (await put('/hub/hello', { features })).json() as { queueEpoch?: string }
  const previous = earlier.queueEpoch ?? 'obsolete'
  const { queueEpoch } = await restart(features)
  await waitFor(() => t.hub.sessions.summaryOf(id)?.machine === machine)
  const route = `/hub/queues/${id}`
  expect((await (await put('/hub/hello', { features })).json() as { queueEpoch?: string }).queueEpoch).toBe(queueEpoch)
  expect((await put(route, { seq: 2, items, queueEpoch })).status).toBe(200)
  const edit = { action: 'remove', item: 'two' }
  const count = clicks.length
  expect((await act(id, left, edit)).status).toBe(200)
  await bot.destroy()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
  expect((await put('/hub/queues', { threads: [] })).status).toBe(409)
  const current = await connect(features)
  expect(current.queueEpoch).not.toBe(queueEpoch)
  expect((await put(route, { seq: 3, items, queueEpoch: current.queueEpoch })).status).toBe(200)
  expect.soft((await put(route, { seq: 99, items: [], queueEpoch: previous })).status).toBe(409)
  expect.soft((await put('/hub/queues', { threads: [], queueEpoch: previous })).status).toBe(409)
  expect.soft((await put('/hub/queues', { threads: [] })).status).toBe(409)
  expect.soft((await read(id, right)).items).toEqual(items)
  expect.soft(await receipts()).toContainEqual(['queue:remove:two', 'done'])
  expect(earlier.queueEpoch).toBeTruthy()
  expect(queueEpoch).not.toBe(previous)
  expect((await act(id, right, edit)).status).toBe(200)
  expect(clicks).toHaveLength(count + 1)
  expect((await put('/hub/queues', { queueEpoch: current.queueEpoch, threads: [{ thread: id, seq: 4, items: items.filter(i => i.id !== 'two') }] })).status).toBe(200)
  expect(await receipts()).not.toContainEqual(['queue:remove:two', 'done'])
})

const ordered = ['delivery', 'queue-epoch-v1', 'queue-order-v1']
const negotiate = async () => (await put('/hub/hello', { features: ordered })).json() as Promise<{ features: string[]; queueEpoch: string }>

test('same epoch: a timed-out empty sweep arriving after its retry and newer queue cannot clear the edit', async () => {
  const id = await thread('delayed empty sweep', false)
  const { queueEpoch } = await negotiate()
  const empty = { queueEpoch, queueOrder: 1, threads: [] }
  // Retry reaches the receiver first. The original bytes are still in flight.
  expect((await put('/hub/queues', empty)).status).toBe(200)
  expect((await negotiate()).queueEpoch).toBe(queueEpoch)
  const next = { queueEpoch, queueOrder: 2, seq: 1, items }
  expect((await put(`/hub/queues/${id}`, next)).status).toBe(200)
  const edit = { action: 'remove', item: 'one' }
  const n = clicks.length
  expect((await act(id, left, edit)).status).toBe(200)
  const saved = await read(id, left)
  expect.soft((await put('/hub/queues', empty)).status).toBe(409)
  expect.soft(await read(id, right)).toEqual(saved)
  expect.soft(await receipts()).toContainEqual(['queue:remove:one', 'done'])
  expect((await act(id, right, edit)).status).toBe(200)
  expect(clicks).toHaveLength(n + 1)
})

test('one publication order covers all threads, duplicates, partial answers and stale listed and omitted items', async () => {
  const a = await thread('listed item', false), b = await thread('omitted item', false)
  const { queueEpoch, features } = await restart(ordered)
  await waitFor(() => [a,b].every(id => t.hub.sessions.summaryOf(id)?.machine === machine))
  expect(features).toContain('queue-order-v1')
  expect((await put('/hub/hello', { features: ['delivery', 'queue-epoch-v1'] })).status).toBe(409)
  const all = '/hub/queues', single = `${all}/${b}`
  const sweep = { queueEpoch, queueOrder: 3, threads: [a,b].map(thread => ({ thread, seq: 1, items })) }
  const answer = await (await put(all, sweep)).json()
  expect(answer).toMatchObject({ threads: 2, refused: [] })
  const aBefore = await read(a, left)
  expect(await (await put(all, sweep)).json()).toEqual(answer)
  expect(await read(a, right)).toEqual(aBefore)
  const current = { queueEpoch, queueOrder: 5, seq: 2, items: items.slice(1) }
  const [one, two] = await Promise.all([put(single, current), put(single, current)])
  expect([one.status, two.status]).toEqual([200, 200])
  expect(await one.json()).toEqual(await two.json())
  const bBefore = await read(b, right)
  expect((await put(all, { queueEpoch, queueOrder: 4, threads: [{ thread: a, seq: 999, items: [] }] })).status).toBe(409)
  expect((await put(single, { ...current, seq: 3, items: [] })).status).toBe(409)
  expect((await put(`${all}/${a}`, current)).status).toBe(409)
  for (const queueOrder of [undefined, 0, -1, 2.5, '6', Number.MAX_SAFE_INTEGER + 1]) {
    expect((await put(all, { queueEpoch, queueOrder, threads: [] })).status).toBe(400)
  }
  expect(await read(a, left)).toEqual(aBefore)
  expect(await read(b, right)).toEqual(bBefore)
  const partial = { queueEpoch, queueOrder: 6, threads: [{ thread: a, seq: 2, items }, { thread: b, seq: 1, items: [] }] }
  const result = await (await put(all, partial)).json()
  expect(result).toMatchObject({ threads: 1, refused: [{ thread: b, status: 409 }] })
  expect(await (await put(all, partial)).json()).toEqual(result)
  expect(await read(b, left)).toEqual(bBefore)
  expect((await put(all, { queueEpoch, queueOrder: 7, threads: [] })).status).toBe(200)
  expect((await put(single, { ...current, queueOrder: 6, seq: 999 })).status).toBe(409)
  for (const id of [a,b]) expect((await read(id, right)).items).toEqual([])
})

test('an ordered sweep accounts for a single already admitted but still writing', async () => {
  const id = await thread('writing', false)
  const { queueEpoch } = await restart(ordered)
  await waitFor(() => t.hub.sessions.summaryOf(id)?.machine === machine)
  const queues = t.hub.queues as unknown as { thread: (machine: string, id: string) => Promise<string> }
  const original = queues.thread.bind(queues)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const lookup = vi.spyOn(queues, 'thread').mockImplementationOnce(async (...args) => { await held; return original(...args) })
  try {
    const single = put(`/hub/queues/${id}`, { queueEpoch, queueOrder: 1, seq: 1, items })
    await waitFor(() => lookup.mock.calls.length)
    const req = Object.assign(new PassThrough(), { method: 'PUT', headers: {} })
    const sweep = t.hub.queues.handleBot(req as unknown as IncomingMessage, '/hub/queues', machine)
    req.end(JSON.stringify({ queueEpoch, queueOrder: 2, threads: [] }))
    await once(req, 'end')
    release()
    expect((await single).status).toBe(200)
    expect(await sweep).toMatchObject({ refused: [] })
    expect((await read(id, right)).items).toEqual([])
  } finally { release(); lookup.mockRestore() }
})

test('new epoch resets publication order only; legacy and epoch-only writers need no order', async () => {
  const id = await thread('re-entry', false)
  const path = `/hub/queues/${id}`
  const old = await negotiate()
  expect((await put(path, { queueEpoch: old.queueEpoch, queueOrder: 50, seq: 10, items })).status).toBe(200)
  const { queueEpoch } = await restart(ordered)
  expect(queueEpoch).not.toBe(old.queueEpoch)
  expect((await put('/hub/queues', { queueEpoch: old.queueEpoch, queueOrder: 99, threads: [] })).status).toBe(409)
  expect((await put(path, { queueEpoch, queueOrder: 1, seq: 10, items: [] })).status).toBe(409)
  expect((await put(path, { queueEpoch, queueOrder: 2, seq: 11, items })).status).toBe(200)
  await bot.destroy()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
  const legacy = await connect()
  expect(legacy.queueEpoch).toBeUndefined()
  expect((await report(id, 12)).status).toBe(200)
  expect((await put('/hub/queues', { threads: [] })).status).toBe(200)
  const epochOnly = await (await put('/hub/hello', { features: ['delivery','queue-epoch-v1'] })).json() as { queueEpoch: string }
  expect((await put(path, { queueEpoch: epochOnly.queueEpoch, seq: 13, items })).status).toBe(200)
  expect((await put('/hub/queues', { queueEpoch: epochOnly.queueEpoch, threads: [] })).status).toBe(200)
})
