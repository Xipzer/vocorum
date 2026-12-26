// A person's message to an agent is an obligation the agent's bot acknowledges (docs/delivery.md),
// not a frame written into a socket that may be dead. Raw gateway sockets here, so a socket can
// die right after the hub wrote to it, before the bot read a byte.
import os from 'node:os'
import path from 'node:path'
import { ChannelType } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Hub } from '../src/hub.ts'
import { P } from '../src/access.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Frame = { op: number; t?: string; s?: number; d?: Record<string, any> }
type Inbox = { state: string; machine: string; at: number; revision: number; reason?: string }
type Ack = { messageId?: unknown; threadId?: unknown; sessionId?: unknown; revision?: unknown; outcome?: unknown; reason?: unknown }

const V1 = 'fixture-v1', OLD = 'fixture-old', OTHER = 'fixture-other'
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, reader: TestDevice
let readerId: string
const credentials: Record<string, string> = {}
const channels: Record<string, string> = {}
const sockets: WebSocket[] = []
let ownerFrames: Frame[] = [], readerFrames: Frame[] = []

// A bot connection as discord.js makes one: Identify, READY, then its hello on /hub/.
async function connect(machine: string, features: string[] | null = ['delivery-v1']) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/gateway`)
  sockets.push(ws)
  const frames: Frame[] = []
  // A dead bot reads nothing more, whatever reaches its socket.
  let dead = false
  ws.on('message', (raw) => !dead && frames.push(JSON.parse(String(raw))))
  ws.on('error', () => {})
  await waitFor(() => frames.some((f) => f.op === 10))
  ws.send(JSON.stringify({ op: 2, d: { token: credentials[machine], intents: 1 | 512 | 32768, properties: { os: 'linux', browser: 'test', device: 'test' } } }))
  await waitFor(() => frames.some((f) => f.t === 'READY'))
  if (features) await waitFor(async () => (await hello(machine, features)).status === 200)
  const creates = (id?: string) => frames.filter((f) => f.t === 'MESSAGE_CREATE' && (!id || f.d?.['id'] === id))
  // The copies given with an obligation.
  const owed = (id: string) => creates(id).filter((f) => f.d?.['obligation'])
  const die = () => {
    dead = true
    ;(ws as unknown as { _socket: { pause(): void } })._socket.pause()
  }
  return { ws, frames, creates, owed, die }
}
const hub = (pathname: string, method: string, body: unknown, machine = V1) =>
  fetch(`${t.hub.localUrl}${pathname}`, { method, headers: { authorization: `Bot ${credentials[machine]}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const hello = (machine: string, features: string[]) => hub('/hub/hello', 'POST', { features }, machine)
const ack = (id: string, body: Ack, machine = V1) => hub(`/hub/delivery/${encodeURIComponent(id)}/ack`, 'POST', body, machine)
const send = async (machine: string, content: string, device = owner) => {
  const res = await device.fetch(`/client/channels/${channels[machine]}/messages`, { method: 'POST', json: { content } })
  expect(res.status).toBe(200)
  return (await res.json()) as { id: string; channel_id: string; inbox?: Inbox }
}
const history = async (machine: string, device = owner) => (await device.json(`/client/channels/${channels[machine]}/messages?limit=100`)).messages as Array<{ id: string; inbox?: Inbox }>
const deliveries = (frames: Frame[], id: string) => frames.filter((f) => f.t === 'MESSAGE_DELIVERY' && f.d?.['id'] === id).map((f) => f.d!['inbox'] as Inbox)
const events = (device: TestDevice, login: string) => {
  const frames: Frame[] = []
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
  sockets.push(ws)
  ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  return waitFor(() => frames.some((f) => f.t === 'HELLO')).then(() => frames)
}
const obligationOf = (frame: Frame | undefined) => frame?.d?.['obligation'] as { id: string; revision: number } | undefined
const accepted = (message: { id: string; channel_id: string }, obligation: { revision: number }, extra: Ack = {}): Ack => ({ messageId: message.id, threadId: message.channel_id, sessionId: 'ses-1', revision: obligation.revision, outcome: 'accepted', ...extra })

// A project channel under the machine's category, made by the machine's bot.
async function project(machine: string) {
  const api = (route: string, body: unknown) =>
    fetch(`${t.hub.localUrl}/api/v10${route}`, { method: 'POST', headers: { authorization: `Bot ${credentials[machine]}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<{ id: string }>)
  const category = await api(`/guilds/${t.config.guildId}/channels`, { name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })
  channels[machine] = (await api(`/guilds/${t.config.guildId}/channels`, { name: `${machine}-project`, type: ChannelType.GuildText, parent_id: category.id })).id
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  readerId = invite.user.id
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'reader@example.test' })
  for (const machine of [V1, OLD, OTHER]) {
    const minted = await t.hub.store.addBot(machine)
    credentials[machine] = `${minted.clientId}:${minted.secret}`
  }
  await t.hub.reload()
  reader = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
  await reader.pair(invite.code)
  for (const machine of [V1, OLD, OTHER]) await project(machine)
  ownerFrames = await events(owner, LOGIN)
  readerFrames = await events(reader, 'reader@example.test')
})

afterAll(async () => {
  try {
    for (const ws of sockets) ws.terminate()
    if (t) await t.cleanup()
  } finally {
    vi.unstubAllEnvs()
  }
})

test('the app is told the hub keeps delivery state, and a bot that says delivery-v1 is answered with it', async () => {
  expect((await owner.json('/client/state')).features).toContain('delivery-state')
  const bot = await connect(V1, null)
  const answer = (await (await hello(V1, ['delivery', 'delivery-v1'])).json()) as { features: string[] }
  expect(answer.features).toContain('delivery-v1')
  bot.ws.terminate()
})

test('what he has not heard goes to the bot that owes the answer, also when it is given again, and to nobody else', async () => {
  const mine = await connect(V1), other = await connect(OTHER)
  const [device] = await t.hub.store.listDevices(), said = ['The disk of "Ada" is full']
  const { id } = await t.hub.api.postMessage({ userId: t.config.ownerUserId, device: device! }, channels[V1]!, { content: 'Go on' }, { spoken: true, unheard: said })
  await waitFor(() => mine.owed(id).length === 1 && other.creates(id).length === 1 && ownerFrames.some((f) => f.t === 'MESSAGE_CREATE' && f.d?.['id'] === id))
  expect(mine.owed(id)[0]!.d).toMatchObject({ talk: true, obligation: { with: { unheard: said } } })
  mine.die()
  const again = await connect(V1)
  await waitFor(() => again.owed(id).length === 1)
  expect(again.owed(id)[0]!.d!['obligation'].with).toEqual({ unheard: said })
  for (const heard of [other.frames, ownerFrames, readerFrames, await history(V1)]) expect(JSON.stringify(heard)).not.toContain('The disk of')
  expect(JSON.stringify(await t.hub.twin.prisma.message.findUnique({ where: { id } }))).not.toContain('The disk of')
  const plain = await send(V1, 'And typed')
  await waitFor(() => again.owed(plain.id).length === 1)
  expect(again.owed(plain.id)[0]!.d!['obligation']).not.toHaveProperty('with')
  for (const m of [{ id, channel_id: channels[V1]! }, plain]) await ack(obligationOf(again.owed(m.id)[0])!.id, accepted(m, { revision: 1 }))
  for (const bot of [mine, other, again]) bot.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
})

test('a message written into a socket that died silently is given again at the next hello, with the same id and revision, and accepted once', async () => {
  const first = await connect(V1)
  // The bot stops reading: what the hub writes from now on never reaches it.
  first.die()
  const message = await send(V1, 'lost in a dead socket')
  expect(message.inbox).toMatchObject({ state: 'committed', machine: V1, revision: 1 })
  first.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
  expect(first.creates(message.id)).toHaveLength(0)

  const second = await connect(V1)
  const given = await waitFor(() => second.creates(message.id)[0])
  const obligation = obligationOf(given)!
  expect(obligation).toEqual({ id: expect.any(String), revision: 1 })
  expect(given.d).toMatchObject({ content: 'lost in a dead socket', channel_id: channels[V1] })
  // A hello again on the same live connection gives nothing twice.
  expect((await hello(V1, ['delivery-v1'])).status).toBe(200)
  expect((await ack(obligation.id, accepted(message, obligation))).status).toBe(200)
  expect(second.creates(message.id)).toHaveLength(1)
  // Accepted: a later connection is not given it again.
  second.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
  const third = await connect(V1)
  const marker = await send(V1, 'after the accepted one')
  await waitFor(() => third.creates(marker.id)[0])
  expect(third.creates(message.id)).toHaveLength(0)
  third.ws.terminate()
})

for (const voice of [false, true]) test(`reconnecting with a lost ${voice ? 'voice' : 'file'} send response preserves the original bytes and one acceptance`, async () => {
  const first = await connect(V1)
  const bytes = Buffer.alloc(7000, voice ? 7 : 5)
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: voice ? 'audio/ogg' : 'text/plain' }), voice ? 'voice-message.ogg' : 'notes.txt')
  const file = await owner.json<{ id: string; url: string }>('/client/uploads', { method: 'POST', body: form })
  const path = `/client/channels/${channels[V1]}/messages`
  const json = { content: voice ? '' : 'attached notes', attachmentIds: [file.id], voice, nonce: voice ? 'lost-voice' : 'lost-file', enforce_nonce: true }
  const response = await owner.fetch(path, { method: 'POST', json })
  expect(response.status).toBe(200)
  await response.body?.cancel()
  const original = await waitFor(() => first.creates().find(f => f.d?.['nonce'] === json.nonce))
  const obligation = obligationOf(original)!
  first.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
  const next = await connect(V1)
  const device = await pairedDevice(t.hub, `again-${voice}`)
  const post = () => device.json<{ id: string; channel_id: string; inbox: Inbox }>(path, { method: 'POST', json })
  const [a, b] = await Promise.all([post(), post()])
  expect(a.id).toBe(original.d?.['id'])
  expect(b.id).toBe(a.id)
  expect(obligationOf(await waitFor(() => next.owed(a.id)[0]))).toEqual(obligation)
  const receipt = accepted(a, obligation)
  for (let i = 0; i < 2; i++) expect((await ack(obligation.id, receipt)).status).toBe(200)
  expect((await post()).inbox.state).toBe('accepted')
  expect(next.owed(a.id)).toHaveLength(1)
  const rows = (await history(V1, device)).filter(m => m.id === a.id)
  expect(rows).toMatchObject([{ content: json.content, attachments: [{ id: file.id }], inbox: { state: 'accepted' } }])
  const served = await device.fetch(file.url.split('?')[0]!)
  expect(Buffer.from(await served.arrayBuffer()).equals(bytes)).toBe(true)
  next.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
})

test('a failed delivery stays visible after reconnect and a nonce retry cannot resubmit it', async () => {
  const bot = await connect(V1)
  const path = `/client/channels/${channels[V1]}/messages`
  const json = { content: 'keep for review', nonce: 'failed-retry', enforce_nonce: true }
  const message = await owner.json<{ id: string; channel_id: string }>(path, { method: 'POST', json })
  const obligation = obligationOf(await waitFor(() => bot.owed(message.id)[0]))!
  expect((await ack(obligation.id, accepted(message, obligation, { outcome: 'undelivered', sessionId: null, reason: 'No session' }))).status).toBe(200)
  bot.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
  const next = await connect(V1)
  const device = await pairedDevice(t.hub, 'review')
  const expected = { id: message.id, content: json.content, inbox: { state: 'failed', reason: 'No session' } }
  expect(await device.json(path, { method: 'POST', json })).toMatchObject(expected)
  expect((await history(V1, device)).filter(m => m.id === message.id)).toMatchObject([expected])
  const marker = await send(V1, 'after the refusal')
  await waitFor(() => next.owed(marker.id)[0])
  expect(next.creates(message.id)).toHaveLength(0)
  next.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
})

test('the ack rules: the same ack again is fine, another outcome or a stale revision is refused, an unknown id is not found, a wrong message is a bad request', async () => {
  const bot = await connect(V1)
  const message = await send(V1, 'rules')
  const obligation = obligationOf(await waitFor(() => bot.creates(message.id)[0]))!
  const body = accepted(message, obligation)
  expect((await ack(obligation.id, { ...body, messageId: '1234' })).status).toBe(400)
  expect((await ack(obligation.id, { ...body, threadId: channels[OLD] })).status).toBe(400)
  expect((await ack(obligation.id, { ...body, outcome: 'maybe' })).status).toBe(400)
  expect((await ack(obligation.id, { ...body, revision: 'one' })).status).toBe(400)
  expect((await ack('no-such-obligation', body)).status).toBe(404)
  // Another machine's bot cannot answer for this one.
  expect((await ack(obligation.id, body, OLD)).status).toBe(404)
  expect((await ack(obligation.id, { ...body, revision: obligation.revision + 1 })).status).toBe(409)
  expect((await ack(obligation.id, body)).status).toBe(200)
  // The answer was lost and the bot says it again.
  expect((await ack(obligation.id, body)).status).toBe(200)
  expect((await ack(obligation.id, { ...body, outcome: 'undelivered', reason: 'changed my mind' })).status).toBe(409)
  expect((await history(V1)).find((m) => m.id === message.id)?.inbox).toMatchObject({ state: 'accepted', revision: 1 })
  bot.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
})

test('the author sees committed then accepted, in the reply, the event and history; another reader of the channel sees the message and never its inbox', async () => {
  const bot = await connect(V1)
  const message = await send(V1, 'who sees what')
  expect(message.inbox).toMatchObject({ state: 'committed', machine: V1, revision: 1, at: expect.any(Number) })
  const created = (frames: Frame[], id: string) => waitFor(() => frames.find(f => f.t === 'MESSAGE_CREATE' && f.d?.['id'] === id)?.d)
  expect((await created(ownerFrames, message.id))['inbox']).toEqual(message.inbox)
  expect(await created(readerFrames, message.id)).not.toHaveProperty('inbox')
  await waitFor(() => deliveries(ownerFrames, message.id).length)
  expect(deliveries(ownerFrames, message.id)[0]).toMatchObject({ state: 'committed', revision: 1 })
  const checkpoint = async (device: TestDevice) => (await device.json('/client/state')).history.versions[message.channel_id]
  const [before, other] = await Promise.all([checkpoint(owner), checkpoint(reader)])
  const obligation = obligationOf(await waitFor(() => bot.creates(message.id)[0]))!
  expect((await ack(obligation.id, accepted(message, obligation))).status).toBe(200)
  await waitFor(() => deliveries(ownerFrames, message.id).some((i) => i.state === 'accepted'))
  expect(await checkpoint(owner)).toBe(before + 1)
  expect(await checkpoint(reader)).toBe(other)
  expect(ownerFrames.find((f) => f.t === 'MESSAGE_DELIVERY' && f.d?.['id'] === message.id)?.d).toMatchObject({ channel_id: channels[V1], id: message.id })
  expect((await history(V1)).find((m) => m.id === message.id)?.inbox).toMatchObject({ state: 'accepted', machine: V1, revision: 1 })

  // The other reader has the message, live and in history, with no inbox.
  const read = (await history(V1, reader)).find((m) => m.id === message.id)
  expect(read).toBeDefined()
  expect(read).not.toHaveProperty('inbox')
  expect(deliveries(readerFrames, message.id)).toHaveLength(0)
  for (const f of [...readerFrames, ...ownerFrames]) if (f.t === 'MESSAGE_CREATE') expect(f.d).not.toHaveProperty('obligation')
  // The reader's own message to the agent is the reader's: the owner never sees its inbox.
  const theirs = await send(V1, 'from the reader', reader)
  expect(theirs.inbox).toMatchObject({ state: 'committed' })
  expect((await created(readerFrames, theirs.id))['inbox']).toEqual(theirs.inbox)
  expect(await created(ownerFrames, theirs.id)).not.toHaveProperty('inbox')
  await waitFor(() => deliveries(readerFrames, theirs.id).length)
  expect((await history(V1)).find((m) => m.id === theirs.id)).not.toHaveProperty('inbox')
  expect(deliveries(ownerFrames, theirs.id)).toHaveLength(0)
  bot.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
})

test('a lost ack and a hello again leave one durable state for the author: accepted once', async () => {
  const bot = await connect(V1)
  const message = await send(V1, 'ack lost on the way back')
  const obligation = obligationOf(await waitFor(() => bot.creates(message.id)[0]))!
  expect((await ack(obligation.id, accepted(message, obligation))).status).toBe(200)
  // The bot never saw that 200: it reconnects, says hello and sends its saved receipt again.
  bot.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
  const again = await connect(V1)
  expect((await ack(obligation.id, accepted(message, obligation))).status).toBe(200)
  await waitFor(() => deliveries(ownerFrames, message.id).some((i) => i.state === 'accepted'))
  expect(again.creates(message.id)).toHaveLength(0)
  expect(deliveries(ownerFrames, message.id).map((i) => i.state)).toEqual(['committed', 'accepted'])
  const rows = (await history(V1)).filter((m) => m.id === message.id)
  expect(rows).toHaveLength(1)
  expect(rows[0]!.inbox).toMatchObject({ state: 'accepted', revision: 1 })
  again.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
})

test('an explicit refusal is failed, with its reason cleaned and any secret in it masked', async () => {
  const bot = await connect(V1)
  const message = await send(V1, 'refused please')
  const obligation = obligationOf(await waitFor(() => bot.creates(message.id)[0]))!
  const secret = `sk-${'q1w2e3r4'.repeat(4)}`
  const reason = `No session.\n\u0007Key ${secret} rejected ${'x'.repeat(400)}`
  expect((await ack(obligation.id, { ...accepted(message, obligation), sessionId: null, outcome: 'undelivered', reason })).status).toBe(200)
  const failed = await waitFor(() => deliveries(ownerFrames, message.id).find((i) => i.state === 'failed'))
  for (const inbox of [failed, (await history(V1)).find((m) => m.id === message.id)!.inbox!]) {
    expect(inbox.state).toBe('failed')
    expect(inbox.reason).toMatch(/^No session\. Key /)
    expect(inbox.reason).not.toContain(secret)
    expect(inbox.reason).not.toMatch(/[\x00-\x1f]/)
    expect([...inbox.reason!].length).toBeLessThanOrEqual(200)
  }
  bot.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
})

test('a fenced replacement is a new revision of the same obligation: the old revision is refused and changes nothing; a retry keeps both', async () => {
  const bot = await connect(V1)
  const other = await connect(OTHER)
  const message = await send(V1, 'moved to another machine')
  const first = obligationOf(await waitFor(() => bot.creates(message.id)[0]))!
  await t.hub.inbox.reassign(message.id, OTHER)
  // The other machine's bot had the message as everyone in the server does, without an obligation.
  expect(other.owed(message.id)).toHaveLength(0)
  const moved = obligationOf(await waitFor(() => other.owed(message.id)[0]))!
  expect(moved).toEqual({ id: first.id, revision: first.revision + 1 })
  await waitFor(() => deliveries(ownerFrames, message.id).some((i) => i.revision === 2))
  expect(deliveries(ownerFrames, message.id).at(-1)).toMatchObject({ state: 'committed', machine: OTHER, revision: 2 })
  // The first machine answers late, with the old revision: refused, and nothing moves.
  expect((await ack(first.id, accepted(message, first), V1)).status).toBe(404)
  expect((await ack(first.id, accepted(message, first), OTHER)).status).toBe(409)
  expect((await history(V1)).find((m) => m.id === message.id)?.inbox).toMatchObject({ state: 'committed', machine: OTHER, revision: 2 })
  // A retry of the new revision after a reconnect keeps id and revision.
  other.ws.terminate()
  await waitFor(() => t.hub.twin.connectedGatewayTokens().size === 1)
  const back = await connect(OTHER)
  expect(obligationOf(await waitFor(() => back.owed(message.id)[0]))).toEqual(moved)
  expect((await ack(moved.id, accepted(message, moved), OTHER)).status).toBe(200)
  expect((await ack(first.id, { ...accepted(message, first), outcome: 'undelivered', reason: 'late' }, OTHER)).status).toBe(409)
  expect((await history(V1)).find((m) => m.id === message.id)?.inbox).toMatchObject({ state: 'accepted', machine: OTHER, revision: 2 })
  bot.ws.terminate()
  back.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
})

// Drop both responses, then delay the device's nonce retry after the hub has
// read its delivery state. Only a concurrent edit, delete or grant changes.
test.each(['unchanged', 'edit', 'delete', 'revoke', 'history'] as const)('lost acknowledgement: delayed mention replay after %s', async change => {
  const bot = await connect(V1)
  const channel = channels[V1]!
  const path = `/client/channels/${channel}/messages`
  const permission = `/client/channels/${channel}/permissions/${readerId}`
  const json = { content: `<@${t.config.ownerUserId}> check ${change}`, nonce: `lost-mention-${change}`, enforce_nonce: true }
  const post = () => reader.fetch(path, { method: 'POST', json })
  const first = await post()
  expect(first.status).toBe(200)
  await first.body?.cancel()
  const created = await waitFor(() => bot.creates().find(f => f.d?.['content'] === json.content))
  const message = { id: String(created.d!['id']), channel_id: channel }
  const obligation = obligationOf(created)!
  expect(obligation.revision).toBe(1)
  const answer = () => ack(obligation.id, accepted(message, obligation))
  const settled = await answer()
  expect(settled.status).toBe(200)
  await settled.body?.cancel()
  await waitFor(() => deliveries(readerFrames, message.id).some(i => i.state === 'accepted'))
  const snapshot = async (viewer: TestDevice) => {
    await t.hub.search.flush()
    const state = await viewer.json('/client/state')
    const list = (await viewer.json('/client/inbox')).mentions as Array<{message: {id:string}}>
    return { read: state.read[channel], count: state.mentions[channel] ?? 0, visible: list.some(x => x.message.id === message.id) }
  }
  expect((await snapshot(owner)).visible).toBe(true)
  expect((await snapshot(reader)).visible).toBe(false)
  if (change === 'unchanged') await owner.json('/client/mentions/dismiss', {method:'POST', json:{message_ids:[message.id]}})
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const original = t.hub.inbox.withInbox.bind(t.hub.inbox)
  const gate = vi.spyOn(t.hub.inbox, 'withInbox').mockImplementationOnce(async (user, item) => {
    const result = await original(user, item)
    entered.resolve()
    await resume.promise
    return result
  })
  const pending = post()
  const restricted = change === 'revoke' || change === 'history'
  try {
    await Promise.race([entered.promise, pending.then(() => { throw Error('retry did not reach projection') })])
    if (change === 'edit') await reader.json(`${path}/${message.id}`, { method: 'PATCH', json: { content: 'corrected text' } })
    if (change === 'delete') await reader.json(`${path}/${message.id}`, { method: 'DELETE' })
    if (restricted) await owner.json(permission, {method:'PUT',json:{type:1,allow:'0',deny:String(change === 'history' ? P.READ_MESSAGE_HISTORY : P.VIEW_CHANNEL)}})
    const before = await Promise.all([snapshot(owner),snapshot(reader)])
    expect(before.map(state => state.visible)).toEqual([restricted, false])
    const durable = await t.hub.twin.obligations.byId(obligation.id)
    resume.resolve()
    const retry = await pending
    const repeat = await answer()
    expect(await t.hub.twin.obligations.byId(obligation.id)).toEqual(durable)
    if (durable) {
      expect(durable).toMatchObject({ messageId: message.id, channelId: channel, revision: 1, state:'accepted' })
      expect(repeat.status).toBe(200)
      expect((await ack(obligation.id, accepted(message,obligation,{revision:2}))).status).toBe(409)
      expect((await ack(obligation.id, accepted(message,obligation,{messageId:'123'}))).status).toBe(400)
    } else expect(repeat.status).toBe(404)
    expect(await Promise.all([snapshot(owner),snapshot(reader)])).toEqual(before)
    expect(bot.creates(message.id)).toHaveLength(1)
    expect(deliveries(readerFrames,message.id).map(x=>x.state)).toEqual(['committed','accepted'])
    expect(deliveries(ownerFrames,message.id)).toHaveLength(0)
    const stored = await t.hub.twin.prisma.message.findUnique({where:{id:message.id}})
    if (change === 'delete') expect(stored).toBeNull()
    else expect(stored?.content).toBe(change === 'edit' ? 'corrected text' : json.content)
    const status = change === 'delete' ? 410 : change === 'revoke' ? 404 : change === 'history' ? 403 : 200
    for (const res of [retry,await post()]) {
      expect(res.status).toBe(status)
      if (status === 200) expect(await res.json()).toMatchObject({...message,content:stored!.content,inbox:{state:'accepted',revision:1}})
      else expect(await res.text()).not.toContain(json.content)
    }
    expect(await Promise.all([snapshot(owner),snapshot(reader)])).toEqual(before)
    expect(bot.creates(message.id)).toHaveLength(1)
    expect(await t.hub.twin.prisma.message.count({ where: { channelId: channel, authorId: readerId, content: json.content } })).toBe(change === 'edit' || change === 'delete' ? 0 : 1)
    expect(await t.hub.twin.obligations.byId(obligation.id)).toEqual(durable)
  } finally {
    resume.resolve();gate.mockRestore();bot.ws.terminate()
    if (restricted) await owner.json(permission,{method:'DELETE'})
  }
})

test('a delayed nonce reply carries the current revision, never the answer to the prior one', async () => {
  const bot = await connect(V1)
  const channel = channels[V1]!
  const json = { content: `<@${t.config.ownerUserId}> revision fixture`, nonce: 'delayed-revision', enforce_nonce: true }
  const post = () => reader.json(`/client/channels/${channel}/messages`, {method:'POST',json})
  const message = await post()
  const first = obligationOf(await waitFor(() => bot.owed(message.id)[0]))!
  expect((await ack(first.id,accepted(message,first))).status).toBe(200)
  const original = t.hub.inbox.withInbox.bind(t.hub.inbox)
  const gate = vi.spyOn(t.hub.inbox,'withInbox').mockImplementationOnce(async (user,item) => {
    const result = await original(user,item)
    const next = await t.hub.inbox.reassign(message.id,OTHER)
    expect(next?.revision).toBe(first.revision+1)
    return result
  })
  try {
    const replay = await post()
    expect(replay).toMatchObject({id:message.id,inbox:{machine:OTHER,revision:2,state:'committed'}})
    expect((await ack(first.id,accepted(message,first),OTHER)).status).toBe(409)
    expect(bot.owed(message.id)).toHaveLength(1)
  } finally { gate.mockRestore();bot.ws.terminate() }
})

test('two callers sharing a pending send still get separate views of a later edit', async () => {
  const bot = await connect(V1)
  const channel = channels[V1]!
  const path = `/client/channels/${channel}/messages`
  const json = { content: `<@${t.config.ownerUserId}> pending`, nonce: 'joined-edit', enforce_nonce: true }
  const post = () => reader.fetch(path, { method: 'POST', json })
  const durable = Promise.withResolvers<string>()
  const release = Promise.withResolvers<void>()
  const save = t.hub.store.saveNonce.bind(t.hub.store)
  const pause = vi.spyOn(t.hub.store, 'saveNonce').mockImplementationOnce(async (...args) => {
    await save(...args)
    durable.resolve(args[3])
    await release.promise
  })
  const joined = vi.spyOn(t.hub.twin, 'joinedSend')
  const first = post()
  try {
    const id = await durable.promise
    const obligation = obligationOf(await waitFor(() => bot.owed(id)[0]))!
    const acceptedOnce = await ack(obligation.id, accepted({ id, channel_id: channel }, obligation))
    expect(acceptedOnce.status).toBe(200)
    await acceptedOnce.body?.cancel()
    const retry = post()
    await waitFor(() => joined.mock.calls.length === 2)
    await reader.json(`${path}/${id}`, { method: 'PATCH', json: { content: 'new text' } })
    release.resolve()
    await (await first).body?.cancel()
    const response = await retry
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ id, content: 'new text', inbox: { revision: 1, state: 'accepted' } })
    expect(bot.creates(id)).toHaveLength(1)
    expect(pause).toHaveBeenCalledOnce()
  } finally {
    release.resolve()
    pause.mockRestore()
    joined.mockRestore()
    bot.ws.terminate()
  }
})

test('a bot without delivery-v1 works as before: no obligation, no inbox anywhere', async () => {
  const bot = await connect(OLD, ['delivery'])
  const message = await send(OLD, 'to an older bot')
  expect(message).not.toHaveProperty('inbox')
  const given = await waitFor(() => bot.creates(message.id)[0])
  expect(given.d).not.toHaveProperty('obligation')
  expect((await history(OLD)).find((m) => m.id === message.id)).not.toHaveProperty('inbox')
  await waitFor(() => ownerFrames.some((f) => f.t === 'MESSAGE_CREATE' && f.d?.['id'] === message.id))
  expect(deliveries(ownerFrames, message.id)).toHaveLength(0)
  bot.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
})

test('the hub restarts between the commit and the ack: the obligation survives and is given again', async () => {
  // Written while the bot is away; the hub stops before anyone acknowledged it.
  const message = await send(V1, 'across a restart')
  const before = (await history(V1)).find((m) => m.id === message.id)!.inbox!
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web'), extensions: [] })
  await t.hub.start()
  owner = Object.assign(new TestDevice(t.hub), { cookie: owner.cookie })
  const bot = await connect(V1)
  const given = await waitFor(() => bot.creates(message.id)[0])
  const obligation = obligationOf(given)!
  expect(obligation.revision).toBe(before.revision)
  expect(bot.creates(message.id)).toHaveLength(1)
  expect((await ack(obligation.id, accepted(message, obligation))).status).toBe(200)
  expect((await history(V1)).find((m) => m.id === message.id)?.inbox).toMatchObject({ state: 'accepted', revision: before.revision })
  bot.ws.terminate()
})

test('a question in a channel under no category waits for the machine with a project there, over a restart of the hub', async () => {
  const say = (projects?: unknown, machine = V1) => hub('/hub/hello', 'POST', { features: ['delivery-v1'], projects }, machine)
  const made = await fetch(`${t.hub.localUrl}/api/v10/guilds/${t.config.guildId}/channels`, { method: 'POST', headers: { authorization: `Bot ${credentials[V1]}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'lobby', type: ChannelType.GuildText }) })
  const general = (await made.json()) as { id: string }
  channels['lobby'] = general.id
  const again = async () => {
    await t.hub.stop()
    t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web'), extensions: [] })
    await t.hub.start()
    owner = Object.assign(new TestDevice(t.hub), { cookie: owner.cookie })
    reader = Object.assign(new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' }), { cookie: reader.cookie })
  }
  // Nobody has a project there: people talk with each other.
  expect((await send('lobby', 'anyone here?')).inbox).toBeUndefined()
  const first = await connect(V1)
  expect((await say([general.id, 'no id', 7])).status).toBe(200)
  first.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
  await again()
  const question = await send('lobby', 'asked while it is off')
  expect(question.inbox).toMatchObject({ state: 'committed', machine: V1 })
  await again()
  const bot = await connect(V1, null)
  await waitFor(async () => (await say([general.id])).status === 200)
  const obligation = obligationOf(await waitFor(() => bot.owed(question.id)[0]))!
  expect((await ack(obligation.id, accepted(question, obligation))).status).toBe(200)
  expect((await history('lobby')).find((m) => m.id === question.id)?.inbox).toMatchObject({ state: 'accepted' })
  // One who may not see the computer talks with the people there: no line about it under his words.
  await t.hub.twin.prisma.channel.updateMany({ where: { type: 4, name: `Kimaki ${V1}` }, data: { name: 'Elsewhere' } })
  t.hub.access.invalidate()
  const chat = await send('lobby', 'only to you all', reader)
  expect(chat.inbox).toBeUndefined()
  expect(bot.owed(chat.id)).toEqual([])
  await t.hub.twin.prisma.channel.updateMany({ where: { type: 4, name: 'Elsewhere' }, data: { name: `Kimaki ${V1}` } })
  t.hub.access.invalidate()
  // A second machine with a project there: both take it as it comes, as before.
  const other = await connect(OTHER, null)
  await waitFor(async () => (await say([general.id], OTHER)).status === 200)
  expect((await send('lobby', 'to both')).inbox).toBeUndefined()
  // One that may not work in this server can name the channel all the same: it takes nothing from the one that does.
  t.config.semiTrusted = [OTHER]
  try { expect((await send('lobby', 'to the one that is here')).inbox).toMatchObject({ machine: V1 }) } finally { delete t.config.semiTrusted }
  // Its project is gone from there, or an older bot that says nothing of it.
  expect((await say([], OTHER)).status).toBe(200)
  expect((await send('lobby', 'to the one')).inbox).toMatchObject({ machine: V1 })
  expect((await say(undefined)).status).toBe(200)
  expect((await send('lobby', 'to none')).inbox).toBeUndefined()
  bot.ws.terminate(); other.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
})

// What Kimaki's `send` posts for an agent of another machine (its src/remote-send.ts), by any of the owner's machines.
const relay = async (to: string, content: string, from = OTHER) => {
  const res = await fetch(`${t.hub.localUrl}/api/v10/channels/${channels[to]}/messages`, {
    method: 'POST',
    headers: { authorization: `Bot ${credentials[from]}`, 'content-type': 'application/json' },
    body: JSON.stringify({ content, embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: '0123456789abcdef', options: {} })}` } }] }),
  })
  expect(res.status).toBe(200)
  return (await res.json()) as { id: string; channel_id: string }
}
const stands = async (id: string, from = OTHER) => {
  const res = await fetch(`${t.hub.localUrl}/hub/relays/${id}`, { headers: { authorization: `Bot ${credentials[from]}` } })
  return res.status === 200 ? ((await res.json()) as Record<string, unknown>) : res.status
}
const withdraw = async (id: string, from = OTHER) => (await hub(`/hub/relays/${id}/withdraw`, 'POST', {}, from)).json() as Promise<Record<string, unknown>>
const RELAYS = ['delivery-v1', 'relay-v1']
const off = async (bot: { ws: WebSocket }) => {
  bot.ws.terminate()
  await waitFor(() => !t.hub.twin.connectedGatewayTokens().size)
}

test('a message from another machine waits for one that is off, is given in order when it is back, and the sender can ask where it stands', async () => {
  await off(await connect(V1, RELAYS))
  const [first, second] = [await relay(V1, 'while you were off'), await relay(V1, 'and one more')]
  expect(await stands(first.id)).toEqual({ state: 'committed', machine: V1, online: false, sessionId: null })
  const back = await connect(V1, RELAYS)
  await waitFor(() => back.owed(second.id)[0])
  expect(back.frames.filter((f) => f.d?.['obligation'] && f.d['author'].bot).map((f) => f.d!['id'])).toEqual([first.id, second.id])
  expect(await stands(first.id)).toMatchObject({ state: 'committed', online: true })
  expect((await ack(obligationOf(back.owed(first.id)[0])!.id, accepted(first, { revision: 1 }))).status).toBe(200)
  expect(await stands(first.id)).toMatchObject({ state: 'accepted', sessionId: 'ses-1' })
  // Taken back: its bot, which has it already and asks before it starts it, is told no.
  expect(await withdraw(second.id)).toMatchObject({ state: 'failed', reason: 'withdrawn' })
  expect((await ack(obligationOf(back.owed(second.id)[0])!.id, accepted(second, { revision: 1 }))).status).toBe(409)
  expect(await withdraw(first.id)).toMatchObject({ state: 'accepted' })
  await off(back)
  const again = await connect(V1, RELAYS)
  const marker = await send(V1, 'after both')
  await waitFor(() => again.owed(marker.id)[0])
  expect(again.owed(second.id)).toHaveLength(0)
  expect(again.owed(first.id)).toHaveLength(0)
  await ack(obligationOf(again.owed(marker.id)[0])!.id, accepted(marker, { revision: 1 }))
  await off(again)
})

test('nothing waits for a machine that does not take such messages, for a semi-trusted one, or from a bot of its own', async () => {
  const machine = async (features: string[]) => off(await connect(V1, features))
  // An older Kimaki.
  await machine(['delivery-v1'])
  expect(await stands((await relay(V1, 'older')).id)).toBe(404)
  await machine(RELAYS)
  // An ordinary message of a bot is no message to an agent.
  const plain = await fetch(`${t.hub.localUrl}/api/v10/channels/${channels[V1]}/messages`, { method: 'POST', headers: { authorization: `Bot ${credentials[OTHER]}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'kimaki-send-v2: only a word' }) })
  expect(await stands(((await plain.json()) as { id: string }).id)).toBe(404)
  const kept = await relay(V1, 'kept')
  expect(await stands(kept.id)).toMatchObject({ state: 'committed' })
  t.hub.options.config.semiTrusted = [OTHER]
  try {
    expect(await stands(kept.id)).toBe(404)
    t.hub.options.config.semiTrusted = [V1]
    expect(await stands((await relay(V1, 'to a semi-trusted one')).id, OLD)).toBe(404)
  } finally {
    t.hub.options.config.semiTrusted = []
  }
  expect(await withdraw(kept.id)).toMatchObject({ state: 'failed' })
})

test('a message from another machine is over after a day: no bot is let start it, and its sender is told', async () => {
  const day = 24 * 60 * 60_000
  const before = await connect(V1, RELAYS)
  const held = await relay(V1, 'given, and never answered')
  await waitFor(() => before.owed(held.id)[0])
  await off(before)
  const old = await relay(V1, 'an order of yesterday')
  const person = await send(V1, 'a person wrote this')
  const now = Date.now
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + day + 60_000)
  try {
    const back = await connect(V1, RELAYS)
    await waitFor(() => back.owed(person.id)[0])
    // A connection is also given what it missed a moment ago (the gateway's own buffer): it asks before it starts it.
    for (const [bot, message] of [[before, held], [back, old]] as const) {
      const given = bot.owed(message.id)[0]
      if (given) expect((await ack(obligationOf(given)!.id, accepted(message, { revision: 1 }))).status).toBe(409)
    }
    expect(await stands(old.id)).toMatchObject({ state: 'failed', reason: 'expired' })
    expect(await stands(held.id)).toMatchObject({ state: 'failed', reason: 'expired' })
    expect((await ack(obligationOf(back.owed(person.id)[0])!.id, accepted(person, { revision: 1 }))).status).toBe(200)
    await off(back)
  } finally {
    clock.mockRestore()
  }
})
