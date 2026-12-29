import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, reader: TestDevice, peer: string
const sockets: WebSocket[] = []
type Frame = { t: string; d: { id?: string; message?: { id: string } } }
const owners: Frame[] = [], readers: Frame[] = []
const messages = (id: string) => `/client/channels/${id}/messages`
const permission = (id: string) => `/client/channels/${id}/permissions/${peer}`
const deny = (id: string) => owner.json(permission(id), { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
const reset = (id: string) => owner.json(permission(id), { method: 'DELETE' })
const post = (id: string, content: string) => owner.json<{ id: string }>(messages(id), { method: 'POST', json: { content } })
const save = (channel: string, id: string) => reader.fetch(`/client/bookmarks/${channel}/${id}`, { method: 'PUT' })
const forward = (from: string, id: string, to: string) => reader.fetch(messages(to), { method: 'POST', json: { message_reference: { type: 1, channel_id: from, message_id: id } } })
const create = async (name: string, type = 0, parent_id?: string, denyBits?: bigint) => {
  const permission_overwrites = denyBits ? [{ type: 1, id: peer, allow: '0', deny: String(denyBits) }] : undefined
  const c = await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { type, name, parent_id, permission_overwrites } })
  return c.id as string
}
async function branch(name: string) {
  const category = await create(name, 4)
  const child = await create(`${name}-child`, 0, category)
  const starter = await post(child, 'Starter')
  const { id: thread } = await owner.json<{ id: string }>(`${messages(child)}/${starter.id}/threads`, { method: 'POST', json: { name: 'Replies' } })
  await t.hub.events.flush()
  await reader.json(messages(thread))
  return { category, child, thread }
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  peer = invite.user.id
  const login = 'reader@example.test'
  await t.hub.store.setProfile(peer, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  reader = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await reader.pair(invite.code)
  for (const [client, frames, user] of [[owner, owners, LOGIN], [reader, readers, login]] as const) {
    const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: client.origin, cookie: client.cookie!, 'tailscale-user-login': user } })
    sockets.push(ws)
    ws.on('message', raw => frames.push(JSON.parse(String(raw))))
    await waitFor(() => frames.some(f => f.t === 'HELLO'))
  }
})
afterAll(async () => {
  for (const ws of sockets) ws.terminate()
  await t?.cleanup()
})

test('category visibility is distinct from explicit child restrictions', async () => {
  const category = await create('matrix', 4, undefined, P.SEND_MESSAGES)
  const equal = await create('same-rules', 0, category, P.SEND_MESSAGES)
  const custom = await create('custom', 0, category, P.VIEW_CHANNEL)
  const implicit = await create('no-overrides', 0, category)
  const matrix = async () => Promise.all([category, equal, custom, implicit].map(id => t.hub.access.can(peer, id, 0n)))
  const before = await matrix()
  await deny(category)
  const hidden = await matrix()
  const created = await create('created-while-hidden', 0, category)
  const visibleAtCreation = await t.hub.access.can(peer, created, 0n)
  await reset(category)
  const after = await matrix()
  console.log({ before, hidden, visibleAtCreation, after })
  expect([before[0], hidden[0], after[0]]).toEqual([true, false, true])
  expect([before[2], hidden[2], after[2]]).toEqual([false, false, false])
})

test('the parent channel gates thread history, saved rows and new forwards, not completed snapshots', async () => {
  const { child, thread } = await branch('parent')
  const dest = await create('destination')
  const source = await post(thread, 'Synthetic source')
  expect((await save(thread, source.id)).status).toBe(200)
  expect((await forward(thread, source.id, dest)).status).toBe(200)
  await deny(child)
  expect((await reader.fetch(messages(thread))).status).toBe(404)
  expect((await reader.json('/client/bookmarks')).bookmarks).toHaveLength(0)
  expect((await forward(thread, source.id, dest)).status).toBe(404)
  expect((await reader.json(messages(dest))).messages[0].message_snapshots[0].message.content).toBe('Synthetic source')
  await reset(child)
  expect((await reader.json('/client/bookmarks')).bookmarks[0].message.id).toBe(source.id)
})

test('a delayed overwrite read cannot repopulate the permission cache after revocation', async () => {
  const { child, thread } = await branch('cache')
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const access = t.hub.access, original = t.hub.store.overwrites.bind(t.hub.store)
  access.invalidate()
  const gate = vi.spyOn(t.hub.store, 'overwrites').mockImplementationOnce(async () => {
    const result = await original()
    entered.resolve()
    await release.promise
    return result
  })
  try {
    const pending = access.can(peer, thread, 0n)
    await entered.promise
    // Past the hub's own door: whoever asks what he may do waits for the same read.
    await t.hub.store.setOverwrite(child, { id: peer, type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) })
    access.invalidate()
    release.resolve()
    expect.soft(await pending).toBe(false)
    expect.soft(await access.can(peer, child, 0n)).toBe(false)
    expect.soft((await reader.fetch(messages(thread))).status).toBe(404)
  } finally { release.resolve(); gate.mockRestore(); await reset(child) }
})

for (const regrant of [false, true]) test(`a thread message cannot cross a revoked grant while fan-out is pending (regrant ${regrant})`, async () => {
  const { child, thread } = await branch(`held-${regrant}`)
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const original = t.hub.access.fixture.bind(t.hub.access)
  const gate = vi.spyOn(t.hub.access, 'fixture').mockImplementation(async (user, id) => {
    const result = await original(user, id)
    if (user === peer && id === thread) { entered.resolve(); await release.promise }
    return result
  })
  try {
    const old = await post(thread, 'Before withdrawal')
    await entered.promise
    await deny(child)
    if (regrant) await reset(child)
    release.resolve()
    await t.hub.events.flush()
    if (!regrant) await reset(child)
    const current = await post(thread, 'Current grant')
    await waitFor(() => readers.some(f => f.t === 'MESSAGE_CREATE' && f.d.id === current.id))
    expect(owners.some(f => f.t === 'MESSAGE_CREATE' && f.d.id === old.id)).toBe(true)
    expect(readers.some(f => f.t === 'MESSAGE_CREATE' && f.d.id === old.id)).toBe(false)
  } finally { release.resolve(); gate.mockRestore() }
})

test('thread and bookmark reads recheck after message projection', async () => {
  const { child, thread } = await branch('reading')
  const note = await post(thread, 'Private test body')
  await save(thread, note.id)
  await t.hub.events.flush()
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const original = t.hub.inbox.forAuthor.bind(t.hub.inbox)
  let requests = 0
  const gate = vi.spyOn(t.hub.inbox, 'forAuthor').mockImplementation(async (user, rows) => {
    const result = await original(user, rows)
    if (user === peer && rows.some(row => row.id === note.id)) {
      if (++requests === 2) entered.resolve()
      await release.promise
    }
    return result
  })
  try {
    const history = reader.fetch(messages(thread)), saved = reader.fetch('/client/bookmarks')
    await entered.promise
    await deny(child)
    release.resolve()
    expect.soft(await (await history).text()).not.toContain(note.id)
    expect.soft(await (await saved).text()).not.toContain(note.id)
    expect((await t.hub.store.bookmarks(peer)).some(b => b.messageId === note.id)).toBe(true)
  } finally { release.resolve(); gate.mockRestore() }
})

test('a revoked source cannot be forwarded after its initial access check', async () => {
  const { child, thread } = await branch('forward')
  const dest = await create('target')
  const note = await post(thread, 'Withdrawn source')
  await t.hub.events.flush()
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const original = t.hub.access.viewable.bind(t.hub.access)
  const gate = vi.spyOn(t.hub.access, 'viewable').mockImplementation(async (...args) => {
    const result = await original(...args)
    if (args[0] === peer && args[1] === thread) { entered.resolve(); await release.promise }
    return result
  })
  try {
    const reply = forward(thread, note.id, dest)
    await entered.promise
    await deny(child)
    release.resolve()
    expect.soft([403,404,409]).toContain((await reply).status)
    expect((await owner.json(messages(dest))).messages).toEqual([])
  } finally { release.resolve(); gate.mockRestore() }
})

test('a private saved event does not outlive its permission check', async () => {
  const { child, thread } = await branch('saved')
  const note = await post(thread, 'Held bookmark')
  await t.hub.events.flush()
  const events = t.hub.events as unknown as { allowed: (user: string, audience: { userId?: string }) => Promise<boolean> }
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const original = events.allowed.bind(events)
  const gate = vi.spyOn(events, 'allowed').mockImplementation(async (user, audience) => {
    const result = await original(user, audience)
    if (user === peer && audience.userId === peer) { entered.resolve(); await release.promise }
    return result
  })
  try {
    expect((await save(thread, note.id)).status).toBe(200)
    await entered.promise
    await deny(child)
    await reset(child)
    release.resolve()
    const marker = await post(thread, 'New grant')
    await waitFor(() => readers.some(f => f.t === 'MESSAGE_CREATE' && f.d.id === marker.id))
    expect(readers.some(f => f.t === 'SAVED_MESSAGE_CREATE' && f.d.message?.id === note.id)).toBe(false)
    expect((await reader.json('/client/bookmarks')).bookmarks.some((b: { message: { id: string } }) => b.message.id === note.id)).toBe(true)
  } finally { release.resolve(); gate.mockRestore() }
})
