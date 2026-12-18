import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { MessageFlags } from 'discord-api-types/v10'
import { P } from '../src/access.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, reader: TestDevice
let channel: string, other: string, readerId: string
const login = 'embed_reader@example.test'
const bit = MessageFlags.SuppressEmbeds
const hide = { suppress_embeds: true, edited_timestamp: null }
const card = { type: 'link', title: 'Synthetic preview', url: 'https://news.example/card' }
const path = (c = channel) => `/client/channels/${c}/messages`
const patch = (id: string, json: unknown, actor = owner, c = channel) => actor.fetch(`${path(c)}/${id}`, { method: 'PATCH', json })
const stored = (id: string) => t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })
const reload = async (id: string, actor = owner) => (await actor.json(path())).messages.find((m: { id: string }) => m.id === id)
async function seed(actor = owner) {
  const { id } = await actor.json(path(), { method: 'POST', json: { content: 'Synthetic message' } })
  return t.hub.twin.prisma.message.update({ where: { id }, data: {
    content: '  Left intact\n\nhttps://news.example/card  \n', embeds: JSON.stringify([card]),
    flags: MessageFlags.SuppressNotifications, extra: JSON.stringify({ delivery: 'queue', marker: 'preserve' }),
  } })
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const guild = `/client/guilds/${t.config.guildId}`
  const invite = await owner.json(`${guild}/invites`, { method: 'POST', json: { username: 'embed_reader' } })
  readerId = invite.user.id
  await t.hub.store.setProfile(readerId, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  reader = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await reader.pair(invite.code)
  channel = (await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: t.config.guildId, type: 0 } })).id
  other = (await owner.json(`${guild}/channels`, { method: 'POST', json: { name: 'other' } })).id
})
afterEach(() => { vi.restoreAllMocks() })
afterAll(async () => { await t.cleanup() })

test('only the suppress bit changes, once, on two raced submissions and a lost-response retry', async () => {
  const before = await seed(), { id } = before
  const expected = { ...before, flags: before.flags | bit }
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: reader.origin, cookie: reader.cookie!, 'tailscale-user-login': login } })
  const packets: Array<{ t: string; d: Record<string, unknown> }> = []
  socket.on('message', raw => packets.push(JSON.parse(String(raw))))
  try {
    await waitFor(() => packets.some(p => p.t === 'HELLO'))
    const edit = vi.spyOn(t.hub.twin, 'simulateUserMessageEdit')
    const events = vi.spyOn(t.hub.events, 'send')
    const receipt = { inbox: { state: 'accepted' as const, machine: 'private-fixture', at: 1, revision: 1 } }
    vi.spyOn(t.hub.inbox, 'forAuthor').mockImplementation(async viewer => viewer === before.authorId ? new Map([[id, receipt]]) : new Map())
    const responses = await Promise.all([patch(id, hide), patch(id, hide)])
    responses.push(await patch(id, hide))
    expect(responses.map(r => r.status)).toEqual([200, 200, 200])
    for (const response of responses) expect(await response.json()).toMatchObject({ id, flags: expected.flags, content: before.content, edited_timestamp: null, embeds: [card], marker: 'preserve', ...receipt })
    expect(await stored(id)).toEqual(expected)
    expect(edit).not.toHaveBeenCalled()
    expect(events.mock.calls.filter(([type, body]) => type === 'MESSAGE_UPDATE' && (body as { id: string }).id === id)).toHaveLength(1)
    const frame = await waitFor(() => packets.find(p => p.t === 'MESSAGE_UPDATE' && p.d.id === id))
    expect(frame.d).toMatchObject({ channel_id: channel, flags: expected.flags, content: before.content, edited_timestamp: null })
    expect(frame.d).not.toHaveProperty('inbox')
    const theirs = await reload(id, reader)
    expect(theirs).not.toHaveProperty('inbox')
    expect(theirs.flags).toBe(expected.flags)
    expect(await reload(id)).toMatchObject({ ...receipt, flags: expected.flags })
  } finally { socket.close() }
})

test('suppression cannot smuggle a draft, raw flags, an absent edit stamp or extra fields into an edit', async () => {
  const before = await seed()
  for (const invalid of [
    { suppress_embeds: true }, { ...hide, suppress_embeds: false }, { ...hide, edited_timestamp: 7 },
    { ...hide, content: 'interrupted draft' }, { ...hide, flags: bit }, { ...hide, attachments: [] },
    { flags: bit, content: 'interrupted draft' },
  ]) expect.soft((await patch(before.id, invalid)).status).toBe(400)
  expect(await stored(before.id)).toEqual(before)
  const { id } = await owner.json(path(), { method: 'POST', json: { content: 'Plain text' } })
  expect((await patch(id, hide)).status).toBe(409)
  expect((await patch(id, { content: 'Normal edit' })).status).toBe(200)
  expect((await stored(id)).content).toBe('Normal edit')
})

test('a matching channel and current local author are mandatory even on retry', async () => {
  const { id } = await seed()
  expect((await patch(id, hide, reader)).status).toBe(403)
  expect((await patch(id, hide, owner, other)).status).toBe(404)
  expect((await patch(id, hide)).status).toBe(200)
  expect((await patch(id, hide, reader)).status).toBe(403)
  for (const origin of ['discord', 'echo']) {
    const local = await seed()
    await t.hub.store.db.execute({ sql: 'INSERT INTO message_origins(message_id,origin,echo_of) VALUES(?,?,?)',
      args: origin === 'discord' ? [local.id, origin, null] : ['7182', origin, local.id] })
    expect((await patch(local.id, hide)).status).toBe(403)
    expect(await stored(local.id)).toEqual(local)
  }
})

test('the wire edit timestamp guards against intervening edits, including on an already suppressed retry', async () => {
  const { id } = await seed()
  const edit = async (n: number) => t.hub.twin.prisma.message.update({ where: { id }, data: { editedTimestamp: new Date(1700000000000 + n), content: `Changed ${n}` } })
  const current = await edit(1)
  expect((await patch(id, hide)).status).toBe(409)
  const stamp = (await reload(id)).edited_timestamp
  const request = { ...hide, edited_timestamp: stamp }
  expect((await patch(id, request)).status).toBe(200)
  expect(await stored(id)).toEqual({ ...current, flags: current.flags | bit })
  const later = await edit(2)
  expect((await patch(id, request)).status).toBe(409)
  expect(await stored(id)).toEqual(later)
})

test('a suppressed message with no remaining embeds cannot start another preview fetch', async () => {
  const { id } = await seed()
  const saved = await t.hub.twin.prisma.message.update({ where: { id }, data: { flags: bit, embeds: '[]' } })
  const fetcher = vi.spyOn(t.hub.linkPreviews, 'fetcher').mockRejectedValue(new Error('unexpected fetch'))
  await t.hub.linkPreviews.preview(id)
  expect(fetcher).not.toHaveBeenCalled()
  expect(await stored(id)).toEqual(saved)
})

test('concurrent changes are not overwritten and access invalidation rolls back an unfinished update', async () => {
  const before = await seed(), { id } = before
  const origins = t.hub.mirror.origins.bind(t.hub.mirror)
  const lookups = vi.spyOn(t.hub.mirror, 'origins')
  lookups.mockImplementationOnce(async ids => {
    await t.hub.twin.prisma.message.update({ where: { id }, data: { content: 'Another writer' } })
    return origins(ids)
  })
  expect((await patch(id, hide)).status).toBe(409)
  expect(await stored(id)).toEqual({ ...before, content: 'Another writer' })
  lookups.mockImplementationOnce(origins).mockImplementationOnce(async ids => {
    t.hub.access.invalidate()
    return origins(ids)
  })
  expect((await patch(id, hide)).status).toBe(409)
  expect(await stored(id)).toEqual({ ...before, content: 'Another writer' })
})

test('a slow preview cannot replace the card hidden during its fetch', async () => {
  const { id } = await seed()
  const messages = t.hub.twin.prisma.message
  await messages.update({ where: { id }, data: { embeds: '[]' } })
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  vi.spyOn(t.hub.linkPreviews, 'fetcher').mockImplementation(async url => {
    entered.resolve()
    await resume.promise
    return { url: new URL(url), type: 'text/html', body: Buffer.from('<title>Late result</title>') }
  })
  const pending = t.hub.linkPreviews.preview(id)
  try {
    await entered.promise
    await messages.update({ where: { id }, data: { embeds: JSON.stringify([card]) } })
    expect((await patch(id, hide)).status).toBe(200)
  } finally { resume.resolve(); await pending }
  const final = await stored(id)
  expect(final.embeds).toBe(JSON.stringify([card]))
  expect(final.flags & bit).toBe(bit)
})

test('permission loss mid-request rejects a stale author before any durable update', async () => {
  const before = await seed(reader)
  const origins = t.hub.mirror.origins.bind(t.hub.mirror)
  let changed = false
  vi.spyOn(t.hub.mirror, 'origins').mockImplementation(async ids => {
    const result = await origins(ids)
    if (!changed && ids.includes(before.id)) {
      changed = true
      await owner.json(`/client/channels/${channel}/permissions/${readerId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
    }
    return result
  })
  expect([403, 404, 409]).toContain((await patch(before.id, hide, reader)).status)
  expect(changed).toBe(true)
  expect([403, 404]).toContain((await patch(before.id, hide, reader)).status)
  expect(await stored(before.id)).toEqual(before)
})
