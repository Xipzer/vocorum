import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { P } from '../src/access.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

test('a channel import refreshes access once, keeping every permitted frame and title in order', async () => {
  const t = await startTestHub({ extensions: [] })
  const sockets: WebSocket[] = []
  try {
    const { hub, config: { guildId } } = t
    const owner = await pairedDevice(hub)
    const { device, userId } = await memberDevice(hub, 'reader')
    const parent = (await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId, type: 0 } })).id
    const hidden = (await owner.json(`/client/guilds/${guildId}/channels`, { method: 'POST', json: { name: 'restricted' } })).id
    const deny = (id: string) => owner.json(`/client/channels/${id}/permissions/${userId}`, { method: 'PUT', json: { type: 1, deny: String(P.VIEW_CHANNEL), allow: '0' } })
    await deny(hidden)
    await hub.events.flush()
    const listen = async (d: TestDevice) => {
      const ws = new WebSocket(hub.localUrl.replace('http:', 'ws:') + '/client/events', {
        headers: { origin: d.origin, cookie: d.cookie!, 'tailscale-user-login': d.tailscaleLogin },
      })
      sockets.push(ws)
      let ready = false, barrier = false
      const frames: { id: string; title_history: { name: string }[]; permissions: string }[] = []
      ws.on('message', raw => {
        const { t, d } = JSON.parse(String(raw))
        if (t === 'HELLO') ready = true
        if (t === 'BARRIER') barrier = true
        if (t === 'THREAD_CREATE' || t === 'THREAD_UPDATE') frames.push(d)
      })
      await waitFor(() => ready)
      return { frames, flushed: () => barrier }
    }
    const [all, one, two] = await Promise.all([listen(owner), listen(device), listen(device)])
    const batch = Array.from({ length: 100 }, (_, i) => ({
      guildId, id: String(300000 + i), type: 11, name: `Room ${i}`, parentId: i % 3 ? parent : hidden, archived: true,
    }))
    const loads = vi.spyOn(hub.store, 'overwrites')
    const before = hub.access.generation
    await hub.twin.mirrorChannels(batch)
    await hub.events.flush()
    const cost = { generations: hub.access.generation - before, reads: loads.mock.calls.length }
    const changed = batch.map(row => ({ ...row, name: 'New ' + row.name, parentId: row.parentId === parent ? hidden : parent }))
    await hub.twin.mirrorChannels(changed)
    await hub.events.flush()
    // Named again as it stands, as the nightly import does: nobody is told.
    await hub.twin.mirrorChannels(changed)
    await deny(parent)
    await hub.twin.mirrorChannels(changed.map(row => ({ ...row, locked: true })))
    await hub.events.flush()
    hub.events.send('BARRIER', {})
    await waitFor(() => [all, one, two].every(reader => reader.flushed()))
    const ids = batch.map(row => row.id)
    expect(all.frames.map(f => f.id)).toEqual([...ids, ...ids, ...ids])
    const permitted = [...batch, ...changed].filter(row => row.parentId === parent)
    for (const { frames } of [one, two]) {
      expect(frames.map(f => f.id)).toEqual(permitted.map(row => row.id))
      expect(frames.every(f => BigInt(f.permissions) & P.VIEW_CHANNEL)).toBe(true)
    }
    expect(all.frames.slice(-100).map(f => f.title_history.map(h => h.name))).toEqual(batch.map(row => [row.name, 'New ' + row.name]))
    expect(cost).toEqual({ generations: 1, reads: 1 })
  } finally {
    vi.restoreAllMocks()
    for (const socket of sockets) socket.terminate()
    await t.cleanup()
  }
})

test('separate commits preserve a return to an earlier title after restart', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const { hub, config: { guildId } } = t
    const parentId = (await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId, type: 0 } })).id
    const rows = ['400001', '400002'].map(id => ({ guildId, id, type: 11, name: 'First', parentId, archived: true }))
    await hub.events.flush()
    const initial = hub.access.generation
    await hub.twin.mirrorChannels(rows)
    await hub.twin.mirrorChannels(rows.map(row => ({ ...row, name: 'Second' })))
    await hub.twin.mirrorChannels(rows)
    await hub.events.flush()
    await hub.threadNames.start()
    for (const row of rows) expect(hub.threadNames.fields(row.id, true).title_history.map(title => title.name)).toEqual(['First', 'Second', 'First'])
    expect(hub.access.generation - initial).toBe(3)
  } finally { await t.cleanup() }
})

test('a revoked reader cannot see the rest of a batch while title history is being written', async () => {
  const t = await startTestHub({ extensions: [] })
  const held = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
  let socket: WebSocket | undefined
  try {
    const { hub, config: { guildId } } = t
    const owner = await pairedDevice(hub)
    const { device, userId } = await memberDevice(hub, 'guest')
    const parentId = (await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId, type: 0 } })).id
    await hub.events.flush()
    socket = new WebSocket(hub.localUrl.replace('http:', 'ws:') + '/client/events', {
      headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin },
    })
    const seen: string[] = []
    socket.on('message', raw => seen.push(JSON.parse(String(raw)).t))
    await waitFor(() => seen.includes('HELLO'))
    const write = hub.threadNames.seen.bind(hub.threadNames)
    const saving = vi.spyOn(hub.threadNames, 'seen').mockImplementationOnce(async rows => {
      entered.resolve()
      await held.promise
      await write(rows)
    })
    const rows = ['500001', '500002'].map(id => ({ guildId, id, type: 11, name: 'Hidden', parentId, archived: true }))
    await hub.twin.mirrorChannels(rows)
    await entered.promise
    expect(await hub.access.can(userId, parentId, P.VIEW_CHANNEL)).toBe(true)
    await owner.json(`/client/channels/${parentId}/permissions/${userId}`, { method: 'PUT', json: { type: 1, deny: String(P.VIEW_CHANNEL), allow: '0' } })
    held.resolve()
    await hub.events.flush()
    hub.events.send('BARRIER', {})
    await waitFor(() => seen.includes('BARRIER'))
    expect(saving).toHaveBeenCalledTimes(1)
    expect(seen).not.toContain('THREAD_CREATE')
  } finally {
    held.resolve()
    vi.restoreAllMocks()
    socket?.terminate()
    await t.cleanup()
  }
})

test('a failed title commit leaves the cache retryable without dropping channel events', async () => {
  const t = await startTestHub({ extensions: [] })
  let socket: WebSocket | undefined
  try {
    const { hub, config: { guildId } } = t
    const viewer = await pairedDevice(hub)
    const parentId = (await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId, type: 0 } })).id
    await hub.events.flush()
    socket = new WebSocket(hub.localUrl.replace('http:', 'ws:') + '/client/events', {
      headers: { origin: viewer.origin, cookie: viewer.cookie!, 'tailscale-user-login': viewer.tailscaleLogin },
    })
    const seen: string[] = []
    socket.on('message', raw => seen.push(JSON.parse(String(raw)).t))
    await waitFor(() => seen.includes('HELLO'))
    const error = new Error('fixture unavailable')
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const save = hub.store.db.batch.bind(hub.store.db)
    const batch = vi.spyOn(hub.store.db, 'batch').mockImplementation((statements, mode) => {
      if (statements.some(stmt => typeof stmt === 'object' && stmt.sql.includes('INTO thread_titles'))) throw error
      return save(statements, mode)
    })
    const rows = ['600001', '600002'].map(id => ({ guildId, id, type: 11, name: 'New', parentId, archived: true }))
    await hub.twin.mirrorChannels(rows)
    await hub.events.flush()
    await waitFor(() => seen.filter(event => event === 'THREAD_CREATE').length === 2)
    expect(report).toHaveBeenCalledWith('[thread titles]', error)
    for (const row of rows) expect(hub.threadNames.fields(row.id, true).title_history).toEqual([])
    batch.mockRestore()
    const again = await fetch(hub.localUrl + '/admin/mirror/channels', { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify(rows.map(row => ({ id: row.id, guild_id: guildId, type: 11, name: row.name, parent_id: parentId, thread_metadata: { archived: true } }))) })
    expect(again.status).toBe(200)
    await hub.events.flush()
    for (const row of rows) expect(hub.threadNames.fields(row.id, true).title_history.map(title => title.name)).toEqual(['New'])
  } finally {
    vi.restoreAllMocks()
    socket?.terminate()
    await t.cleanup()
  }
})

test('an import tells each new title once, and of a thread named twice in one list what stands in the end', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const { hub, config: { guildId } } = t
    const parentId = (await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId, type: 0 } })).id
    const row = (id: string, name: string, archived = true) => ({ id, guild_id: guildId, type: 11, name, parent_id: parentId, thread_metadata: { archived } })
    const send = async (rows: ReturnType<typeof row>[]) => {
      const answer = await fetch(hub.localUrl + '/admin/mirror/channels', { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify(rows) })
      expect(answer.status).toBe(200)
      await hub.events.flush()
    }
    const ids = Array.from({ length: 100 }, (_, i) => String(700000 + i))
    for (const name of ['One', 'Two', 'Two']) await send(ids.map(id => row(id, name)))
    for (const id of ids) expect(hub.threadNames.fields(id, true).title_history.map(title => title.name)).toEqual(['One', 'Two'])

    const told: boolean[] = []
    const stop = hub.twin.observeDispatches((event, data) => { if (event === 'THREAD_UPDATE') told.push((data as { thread_metadata: { archived: boolean } }).thread_metadata.archived) })
    await send([row(ids[0]!, 'Two', false), row(ids[0]!, 'Two')])
    stop()
    expect(told.at(-1)).toBe(true)
  } finally {
    await t.cleanup()
  }
})

test('a thread that comes from Discord while he is away is not taken for one he has read nothing of', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const { hub, config: { guildId, ownerUserId } } = t, id = '800001'
    const parentId = (await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId, type: 0 } })).id
    await hub.store.markRead(ownerUserId, [[parentId, parentId]])
    vi.spyOn(hub.daysThere, 'away').mockReturnValue(true)
    const begun = vi.spyOn(hub.api, 'begunAway')
    const answer = await fetch(hub.localUrl + '/admin/mirror/channels', { method: 'POST', headers: { authorization: `Bearer ${readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify([{ id, guild_id: guildId, type: 11, name: 'Read there', parent_id: parentId }]) })
    expect(answer.status).toBe(200)
    await hub.events.flush()
    expect(begun).toHaveBeenCalledWith(id)
    expect(await hub.store.readIn(ownerUserId, id)).toBeUndefined()
  } finally {
    vi.restoreAllMocks()
    await t.cleanup()
  }
})
