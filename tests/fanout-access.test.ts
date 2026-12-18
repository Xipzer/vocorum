import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { P } from '../src/access.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, peer: TestDevice
let user: string, source: string, unrelated: string
const frames: { t: string; d: { id?: string; message?: { id: string } } }[][] = [[], []]
const sockets: WebSocket[] = []
const path = () => `/client/channels/${source}/messages`
const change = (id: string, reset = false) => owner.json(`/client/channels/${id}/permissions/${user}`, reset
  ? { method: 'DELETE' } : { method: 'PUT', json: { type: 1, deny: String(P.VIEW_CHANNEL), allow: '0' } })
const post = (content: string) => owner.json<{ id: string }>(path(), { method: 'POST', json: { content } })
const counts = (event: string, id: string) => frames.map(list => list.filter(f => f.t === event && (f.d.id === id || f.d.message?.id === id)).length)

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const guild = `/client/guilds/${t.config.guildId}`
  const invite = await owner.json(`${guild}/invites`, { method: 'POST', json: { username: 'reader' } })
  user = invite.user.id
  const login = 'fanout@example.test'
  await t.hub.store.setProfile(user, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  peer = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await peer.pair(invite.code)
  source = (await owner.json(`${guild}/channels`, { method: 'POST', json: { name: 'visible' } })).id
  unrelated = (await owner.json(`${guild}/channels`, { method: 'POST', json: { name: 'other' } })).id
  await t.hub.events.flush()
  await peer.json(path())
  for (const list of frames) {
    const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: peer.origin, cookie: peer.cookie!, 'tailscale-user-login': login } })
    sockets.push(ws)
    ws.on('message', raw => list.push(JSON.parse(String(raw))))
    await waitFor(() => list.some(f => f.t === 'HELLO'))
  }
})

afterAll(async () => {
  sockets.forEach(ws => ws.terminate())
  await t?.cleanup()
})

for (const event of ['MESSAGE_CREATE', 'SAVED_MESSAGE_CREATE']) for (const mode of ['unrelated', 'revoked', 'regranted']) {
  test(`${event} while ${mode}: both windows distinguish live delivery from a fresh read`, async () => {
    const saved = event === 'SAVED_MESSAGE_CREATE'
    const original = saved ? await post('Bookmark target') : undefined
    await t.hub.events.flush()
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const fixture = t.hub.access.fixture.bind(t.hub.access)
    let calls = 0
    const hold = vi.spyOn(t.hub.access, 'fixture').mockImplementation(async (reader, channel) => {
      const result = await fixture(reader, channel)
      if (reader === user && channel === source && ++calls === 1) { entered.resolve(); await release.promise }
      return result
    })
    const target = mode === 'unrelated' ? unrelated : source
    try {
      const note = original ?? await post('Held arrival')
      if (saved) await peer.json(`/client/bookmarks/${source}/${note.id}`, { method: 'PUT' })
      await entered.promise
      await change(target)
      if (mode === 'regranted') await change(source, true)
      release.resolve()
      await t.hub.events.flush()
      await new Promise<void>(resolve => setImmediate(resolve))
      if (mode === 'revoked') {
        expect((await peer.fetch(path())).status).toBe(404)
        await change(source, true)
      }
      const barrier = await post('After permission check')
      await waitFor(() => counts('MESSAGE_CREATE', barrier.id).every(n => n === 1))
      const history = saved ? (await peer.json('/client/bookmarks')).bookmarks.map((b: { message: { id: string } }) => b.message) : (await peer.json(path())).messages
      expect(history.filter((m: { id: string }) => m.id === note.id)).toHaveLength(1)
      expect(counts(event, note.id)).toEqual(mode === 'unrelated' ? [1,1] : [0,0])
    } finally { release.resolve(); hold.mockRestore(); if (mode === 'unrelated') await change(unrelated, true) }
  })
}

test('invalidation during every view load has a finite fail-closed bound and the next stable read succeeds', async () => {
  const access = t.hub.access
  const read = t.hub.store.overwrites.bind(t.hub.store)
  access.invalidate()
  let loads = 0
  const invalidate = vi.spyOn(t.hub.store, 'overwrites').mockImplementation(async () => {
    const rules = await read()
    if (++loads <= 8) access.invalidate()
    return rules
  })
  try {
    await expect(access.view(user)).rejects.toMatchObject({ status: 409 })
    expect(loads).toBe(3)
  } finally { invalidate.mockRestore() }
  expect(await access.can(user, source, P.READ_MESSAGE_HISTORY)).toBe(true)
})
