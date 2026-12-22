// Human typing uses the authenticated window, never the bot gateway.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { P } from '../src/access.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, peer: TestDevice, other: TestDevice
let dm: string, peerId: string, otherId: string
const sockets: WebSocket[] = []

beforeEach(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  ;({ device: peer, userId: peerId } = await memberDevice(t.hub, 'robin'))
  ;({ device: other, userId: otherId } = await memberDevice(t.hub, 'drew'))
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: peerId } })).id
  await t.hub.events.flush()
})
afterEach(async () => {
  vi.restoreAllMocks()
  for (const socket of sockets.splice(0)) socket.terminate()
  await t.cleanup()
})

type Notice = { t: string; d: { channel_id: string; user_id: string; expires_in_ms?: number; scope?: string } }
async function windowFor(device: TestDevice, channel: string | null = dm, initial?: string) {
  const socket = new WebSocket(t.hub.localUrl.replace('http:', 'ws:') + '/client/events', {
    headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin },
  })
  sockets.push(socket)
  const frames: Notice[] = []
  socket.on('message', raw => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some(m => m.t === 'HELLO'))
  const focus = (id: string | null, pulse?: number, visible = true) => {
    const scope = frames.findLast(m => m.t === 'WRITING_READY')?.d.scope
    const value = JSON.stringify({ op: 'focus', d: { channel_id: id, visible, typing: id ? [id] : [], takes: ['writing'], writing: pulse === undefined ? undefined : { scope, pulse } } })
    socket.send(value)
    return value
  }
  // A pong follows all earlier inputs on this socket.
  const flushed = () => new Promise<void>(resolve => {
    socket.once('pong', () => resolve())
    socket.ping()
  })
  if (initial) socket.send(initial)
  else focus(channel)
  await flushed()
  return {
    socket, focus, flushed, frames,
    // The hub gives a scope where somebody else may read the chat.
    ready: () => waitFor(() => frames.findLast(m => m.t === 'WRITING_READY')),
    starts: () => frames.filter(m => m.t === 'TYPING_START'),
    stops: () => frames.filter(m => m.t === 'TYPING_STOP'),
    heard: (kind: string) => frames.some(m => m.t === kind),
  }
}

test('only the other person watching the DM sees a bounded notice, no text or history change', async () => {
  const [writer, reader, outsider, later] = await Promise.all([windowFor(peer), windowFor(owner), windowFor(other), windowFor(owner, null)])
  await writer.ready()
  const history = () => t.hub.events.history(id => id === dm)
  const before = history()
  const gateway: string[] = []
  const off = t.hub.twin.observeDispatches(event => gateway.push(event))
  try {
    for (let i = 1; i <= 30; i++) writer.focus(dm, i)
    const seen = await waitFor(() => reader.starts()[0], { timeout: 2500 })
    expect(seen.d).toEqual({ channel_id: dm, user_id: peerId, expires_in_ms: expect.any(Number) })
    expect(seen.d.expires_in_ms).toBeGreaterThan(0)
    expect(seen.d.expires_in_ms).toBeLessThanOrEqual(10_000)
    expect(later.starts()).toHaveLength(0)
    later.focus(dm)
    const replay = await waitFor(() => later.starts()[0])
    expect(replay.d.expires_in_ms!).toBeLessThanOrEqual(seen.d.expires_in_ms!)
    writer.focus(dm)
    await waitFor(() => reader.stops().length && later.stops().length)
    expect(reader.starts()).toHaveLength(1)
    expect(reader.stops()[0]!.d).toEqual({ channel_id: dm, user_id: peerId })
    expect([...outsider.starts(), ...outsider.stops(), ...writer.starts(), ...writer.stops()]).toEqual([])
    expect(history()).toEqual(before)
    expect(gateway).not.toContain('TYPING_START')
  } finally { off() }
})

test('clear and access loss each allow a fresh line immediately, while old input stays retired', async () => {
  const reader = await windowFor(owner), writer = await windowFor(peer)
  await writer.ready()
  const first = writer.focus(dm, 1)
  await waitFor(() => reader.starts().length === 1)
  writer.focus(dm, -2)
  writer.socket.send(first)
  writer.focus(dm, 3)
  await waitFor(() => reader.starts().length === 2, { timeout: 1500 })
  expect(reader.stops()).toHaveLength(1)
  await t.hub.twin.removeGuildMember({ guildId: t.config.guildId, userId: peerId })
  await t.hub.events.flush()
  await waitFor(() => reader.stops().length === 2)
  await t.hub.twin.addGuildMember({ guildId: t.config.guildId, userId: peerId })
  await t.hub.events.flush()
  writer.socket.send(first)
  writer.focus(dm, 4)
  await waitFor(() => reader.starts().length === 3, { timeout: 1500 })
  expect(reader.stops()).toHaveLength(2)
})

test('replaying the exact last focus does not renew the ten-second deadline, even after expiry', async () => {
  const writer = await windowFor(peer), reader = await windowFor(owner)
  await writer.ready()
  const frame = writer.focus(dm, 1)
  await waitFor(() => reader.starts().length === 1)
  const start = performance.now()
  await new Promise(resolve => setTimeout(resolve, 3000))
  writer.socket.send(frame)
  await writer.flushed()
  const late = await windowFor(owner)
  expect(late.starts()[0]?.d.expires_in_ms).toBeLessThan(7500)
  await waitFor(() => reader.stops().length && late.stops().length, { timeout: 9000 })
  expect(performance.now() - start).toBeGreaterThan(8500)
  writer.socket.send(frame)
  await writer.flushed()
  const again = await windowFor(owner)
  expect(again.starts()).toHaveLength(0)
  expect(reader.starts()).toHaveLength(1)
}, 20_000)

test('an old focus cannot cross into a different participant on the same DM', async () => {
  const a = await windowFor(owner), b = await windowFor(peer)
  await b.ready()
  const retained = b.focus(dm, 1)
  await waitFor(() => a.starts().length === 1)
  b.focus(null)
  await waitFor(() => a.stops().length === 1)
  b.socket.send(retained)
  await b.flushed()
  b.socket.send(retained)
  const changed = await windowFor(owner, dm, retained)
  changed.socket.send(retained)
  await changed.flushed()
  b.focus(dm)
  await changed.ready()
  changed.focus(dm, 1)
  await waitFor(() => b.starts().length === 1)
  expect(a.starts()).toHaveLength(1)
  expect(b.starts()[0]?.d.user_id).not.toBe(peerId)
  expect(changed.frames.filter(m => m.t === 'WRITING_READY')).toHaveLength(1)
})

test('a repeated native focus cannot revive typing after reconnect, hiding or leaving the DM', async () => {
  const reader = await windowFor(owner)
  const writer = await windowFor(peer)
  await writer.ready()
  const old = writer.focus(dm, 1)
  await waitFor(() => reader.starts().length, { timeout: 2500 })
  writer.focus(dm, -2)
  await waitFor(() => reader.stops().length)
  writer.socket.send(old)
  writer.focus(dm, 1, false)
  writer.socket.send(old)
  await writer.flushed()
  writer.socket.send(old)
  writer.focus(null)
  await writer.flushed()
  const again = await windowFor(peer, dm, old)
  again.socket.send(old)
  await again.flushed()
  await again.ready()
  again.focus(dm, 1)
  await waitFor(() => reader.starts().length === 2)
  again.focus(dm, 1, false)
  await waitFor(() => reader.stops().length === 2)
  const last = await windowFor(peer)
  await last.ready()
  last.focus(dm, 1)
  await waitFor(() => reader.starts().length === 3)
  last.socket.close()
  await waitFor(() => reader.stops().length === 3)
  expect(reader.starts()).toHaveLength(3)
})

test('sending stops the author across windows; an unrelated send or one window closing does not', async () => {
  const reader = await windowFor(owner)
  const a = await windowFor(peer), b = await windowFor(peer)
  await Promise.all([a.ready(), b.ready()])
  a.focus(dm, 1)
  await waitFor(() => reader.starts().length === 1, { timeout: 2500 })
  b.focus(dm, 1)
  await waitFor(() => reader.starts().length === 2)
  a.socket.close()
  const send = (d: TestDevice) => d.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'Reply' } })
  await send(owner)
  await waitFor(() => reader.heard('MESSAGE_CREATE'))
  expect(reader.stops()).toHaveLength(0)
  await send(peer)
  await waitFor(() => reader.stops().length === 1)
  const late = await windowFor(owner)
  t.hub.events.send('TYPING_BARRIER', {})
  await waitFor(() => late.heard('TYPING_BARRIER'))
  expect(late.starts()).toEqual([])
})

test('shared history alone cannot produce or replay a notice, even to an owner', async () => {
  const reader = await windowFor(owner), writer = await windowFor(peer)
  await writer.ready()
  writer.focus(dm, 1)
  await waitFor(() => reader.starts().length, { timeout: 2500 })
  await t.hub.twin.removeGuildMember({ guildId: t.config.guildId, userId: peerId })
  await t.hub.events.flush()
  await waitFor(() => reader.stops().length)
  const fresh = await windowFor(owner), removed = await windowFor(peer)
  removed.focus(dm, 1)
  await removed.flushed()
  await t.hub.events.flush()
  t.hub.events.send('TYPING_BARRIER', {})
  await waitFor(() => fresh.heard('TYPING_BARRIER'))
  expect(fresh.starts()).toEqual([])
  expect(reader.starts()).toHaveLength(1)
})

const makeChannel = async (name: string, deny = 0n) => (await owner.json(`/client/guilds/${t.config.guildId}/channels`, {
  method: 'POST', json: { type: 0, name, permission_overwrites: deny ? [{ type: 1, id: peerId, allow: '0', deny: String(deny) }] : undefined },
})).id as string
const rule = (id: string, deny: bigint) => owner.json(`/client/channels/${id}/permissions/${peerId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(deny) } })
async function makeThread(parent: string) {
  const { id } = await owner.json(`/client/channels/${parent}/messages`, { method: 'POST', json: { content: 'Starter' } })
  return (await owner.json(`/client/channels/${parent}/messages/${id}/threads`, { method: 'POST', json: { name: 'Work' } })).id as string
}
const settled = async () => {
  await t.hub.events.flush()
  await new Promise(resolve => setTimeout(resolve, 150))
}

test('in a channel and a thread each person sees who else types, two at once, and never themselves', async () => {
  const channel = await makeChannel('together')
  for (const chat of [channel, await makeThread(channel)]) {
    const [a, second, b, c] = await Promise.all([windowFor(owner, chat), windowFor(owner, chat), windowFor(peer, chat), windowFor(other, chat)])
    await Promise.all([a.ready(), b.ready()])
    a.focus(chat, 1)
    b.focus(chat, 1)
    await waitFor(() => c.starts().length === 2)
    await waitFor(() => a.starts().length && second.starts().length && b.starts().length)
    expect(new Set(c.starts().map(m => m.d.user_id))).toEqual(new Set([t.config.ownerUserId, peerId]))
    for (const w of [a, second]) expect(w.starts().map(m => m.d)).toEqual([{ channel_id: chat, user_id: peerId, expires_in_ms: expect.any(Number) }])
    expect(b.starts().map(m => m.d.user_id)).toEqual([t.config.ownerUserId])
    // One ends, the other goes on.
    b.focus(chat, -2)
    await waitFor(() => c.stops().length)
    await settled()
    expect(c.stops().map(m => m.d)).toEqual([{ channel_id: chat, user_id: peerId }])
    for (const w of [a, second, b, c]) w.socket.close()
  }
})

test('a window is given something to type with where another person may read, whether or not anybody looks', async () => {
  const channel = await makeChannel('together')
  const hidden = await makeChannel('hidden', P.VIEW_CHANNEL)
  await owner.json(`/client/channels/${hidden}/permissions/${otherId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  await t.hub.store.addBot('station')
  await t.hub.reload()
  const machine = (await owner.json('/client/dms', { method: 'POST', json: { machine: 'station' } })).id as string
  const unrelated = (await peer.json('/client/dms', { method: 'POST', json: { user_id: otherId } })).id as string
  await windowFor(owner, channel).then(w => w.ready())
  // Where only he and agents are, and in a chat he may not open, nothing; others who name his chat change nothing.
  for (const chat of [hidden, machine]) await windowFor(peer, chat)
  const windows = await Promise.all([hidden, machine, unrelated].map(chat => windowFor(owner, chat)))
  await settled()
  for (const w of windows) expect(w.heard('WRITING_READY')).toBe(false)
  // Read again when the rules change: now one of them may.
  await rule(hidden, 0n)
  await windows[0]!.ready()
})

test('nobody is told that an Invisible person opens a chat', async () => {
  await owner.json('/client/me', { method: 'PATCH', json: { status: 'invisible' } })
  const friend = await windowFor(peer)
  await friend.ready()
  await settled()
  const before = friend.frames.length
  const mine = await windowFor(owner)
  await mine.ready()
  await settled()
  // The link counts of the chats made above come once, when they come: they are not about him.
  expect(friend.frames.slice(before).map(m => m.t).filter(kind => kind !== 'SESSION_LINKS')).toEqual([])
})

test('who may not write there tells nobody, and who may not read there is told nothing more', async () => {
  const readOnly = await makeChannel('news', P.SEND_MESSAGES)
  const thread = await makeThread(await makeChannel('talk'))
  await owner.json(`/client/channels/${thread}`, { method: 'PATCH', json: { locked: true } })
  for (const chat of [readOnly, thread]) {
    const a = await windowFor(owner, chat), b = await windowFor(peer, chat)
    await a.ready()
    await settled()
    expect(b.heard('WRITING_READY')).toBe(false)
  }
  const open = await makeChannel('open')
  const a = await windowFor(owner, open), b = await windowFor(peer, open)
  await Promise.all([a.ready(), b.ready()])
  a.focus(open, 1)
  b.focus(open, 1)
  await waitFor(() => a.starts().length && b.starts().length)
  await rule(open, P.SEND_MESSAGES)
  await waitFor(() => a.stops().length)
  b.focus(open, 2)
  b.focus(open, -3)
  b.focus(open, 4)
  await settled()
  expect(a.starts()).toHaveLength(1)
  expect(b.stops()).toHaveLength(0)
  await rule(open, P.VIEW_CHANNEL)
  await waitFor(() => b.stops().length)
  a.focus(open, -2)
  a.focus(open, 3)
  await settled()
  expect(b.starts()).toHaveLength(1)
})

test('a person typing is no agent at work: the thread\'s state stays, no bot, count or alert hears of it', async () => {
  const thread = await makeThread(await makeChannel('quiet'))
  const reader = await windowFor(owner, thread), writer = await windowFor(peer, thread)
  await writer.ready()
  await settled()
  const state = async () => ({ sessions: (await owner.json('/client/state')).sessions, history: t.hub.events.history(() => true) })
  const before = await state()
  const dispatched: string[] = []
  const off = t.hub.twin.observeDispatches(event => dispatched.push(event))
  const recompute = vi.spyOn(t.hub.sessions, 'recompute')
  try {
    writer.focus(thread, 1)
    await waitFor(() => reader.starts().length)
    await settled()
    expect(dispatched).toEqual([])
    expect(recompute).not.toHaveBeenCalled()
    expect(await state()).toEqual(before)
  } finally { off() }
})

test('leaving during an access read cancels the pending signal', async () => {
  const reader = await windowFor(owner), writer = await windowFor(peer)
  await writer.ready()
  const held = Promise.withResolvers<void>(), began = Promise.withResolvers<void>()
  const view = t.hub.access.view.bind(t.hub.access)
  const spy = vi.spyOn(t.hub.access, 'view').mockImplementation(async (who) => {
    if (who === peerId) { began.resolve(); await held.promise }
    return view(who)
  })
  try {
    writer.focus(dm, 1)
    await began.promise
    writer.focus(null)
    await writer.flushed()
    held.resolve()
    await Promise.all(spy.mock.results.map(r => r.value))
    await new Promise<void>(resolve => setImmediate(resolve))
    t.hub.events.send('TYPING_BARRIER', {})
    await waitFor(() => reader.heard('TYPING_BARRIER'))
    expect(reader.starts()).toEqual([])
  } finally { held.resolve() }
}, 6000)
