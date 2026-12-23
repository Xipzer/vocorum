import { expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { StateCheckpoints } from '../src/state-checkpoints.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

// No Kimaki or OpenCode of this computer is found, so none is started to ask its version: on a busy machine that takes
// longer than a state waits for (localMachineAtOnce), which then says nothing of this computer.
vi.stubEnv('PATH', '')

type Snapshot = Record<string, unknown> & { checkpoint?: { id: string; base?: string; reuse?: string[]; rows?: Record<string, ([number, number] | { id: string })[]> } }
const read = (device: TestDevice, since?: string) => device.json<Snapshot>('/client/state', since ? { headers: { 'x-vocorum-state': since } } : {})

// Independent reader: a change response authorises reuse of named fields
// only. Anything no longer present in the response must disappear.
function restore(before: Snapshot, reply: Snapshot) {
  const { checkpoint, ...state } = reply
  expect(checkpoint?.base).toBe(before.checkpoint?.id)
  for (const field of checkpoint?.reuse ?? []) {
    expect(Object.hasOwn(before, field)).toBe(true)
    expect(Object.hasOwn(state, field)).toBe(false)
    state[field] = before[field]
  }
  for (const [field, parts] of Object.entries(checkpoint?.rows ?? {})) {
    expect(Object.hasOwn(state, field)).toBe(false)
    const old = before[field] as unknown[]
    state[field] = parts.flatMap(p => Array.isArray(p) ? old.slice(p[0], p[0] + p[1]) : [p])
  }
  return state
}

test('one edited thread among 500 transfers one row; insertion, moves and removals use the last authorised order', async () => {
  const hub = new StateCheckpoints()
  const ids = { me: { id: 'me' }, bot: { id: 'bot' }, device: { id: 'phone', name: 'Phone' } }
  const threads = Array.from({ length: 500 }, (_, i) => ({ id: String(i), type: 11, name: `Thread ${i}`, parent_id: 'one', permissions: '1024' }))
  const fetch = (since: string): Snapshot => JSON.parse(hub.reply({ ...ids, threads }, {}, 'me', 'phone', since))
  const first = fetch('v2')
  const full = JSON.stringify(first).length
  const old = fetch('v1')
  threads[12]!.name = 'Renamed'
  const wire = fetch(first.checkpoint!.id)
  const after = restore(first, wire)
  expect(after.threads).toEqual(threads)
  expect(JSON.stringify(wire).length).toBeLessThan(full / 20)
  expect(JSON.stringify(wire)).not.toContain('Thread 11')
  expect(JSON.stringify(wire)).toContain('Renamed')
  expect(fetch(old.checkpoint!.id).threads).toEqual(threads)
  threads.splice(3, 2)
  threads.unshift(threads.pop()!, { ...threads[0]!, id: 'new' })
  const moved = fetch(wire.checkpoint!.id)
  expect(restore({ ...after, checkpoint: wire.checkpoint }, moved).threads).toEqual(threads)
  expect(JSON.stringify(moved).length).toBeLessThan(full / 20)
  threads.length = 0
  expect(fetch(moved.checkpoint!.id).threads).toEqual([])
})

test('reconnecting transfers only changed sections and reconstructs a fresh state, including removals', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const owner = await pairedDevice(t.hub)
    const plain = await read(owner)
    expect(plain.checkpoint).toBeUndefined()
    const initial = await read(owner, 'v1')
    expect(initial.checkpoint?.id).toBeTruthy()
    const same = await read(owner, initial.checkpoint!.id)
    expect(same.checkpoint?.reuse).toContain('channels')
    expect(JSON.stringify(same).length).toBeLessThan(JSON.stringify(plain).length)
    expect(restore(initial, same)).toEqual(await read(owner))
    const other = await pairedDevice(t.hub, 'other')
    const foreign = await read(other, initial.checkpoint!.id)
    expect(foreign.checkpoint?.base).toBeUndefined()
    expect(foreign.channels).toEqual(plain.channels)
    const lost = await read(owner, 'v1-unknown')
    expect(lost.channels).toEqual(plain.channels)
    const id = (plain.channels as { id: string }[])[0]!.id
    await t.hub.store.setOutputView(t.config.ownerUserId, id, true)
    const changed = await read(owner, initial.checkpoint!.id)
    expect(restore(initial, changed)).toEqual(await read(owner))
    expect(changed.output).toEqual({ [id]: true })
    await t.hub.store.setOutputView(t.config.ownerUserId, id, null)
    const removed = await read(owner, initial.checkpoint!.id)
    expect(restore(initial, removed)).toEqual(await read(owner))
  } finally { await t.cleanup() }
})

test('a member cannot reuse owner state; after access is revoked the reconstructed state matches only the member', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const owner = await pairedDevice(t.hub)
    const guild = `/client/guilds/${t.config.guildId}`
    const invite = await owner.json(`${guild}/invites`, { method: 'POST', json: { username: 'robin' } })
    const memberId = invite.user.id as string, login = 'robin@example.test'
    await t.hub.store.setProfile(memberId, { tailscaleLogin: login })
    await t.hub.refreshLogins()
    const member = new TestDevice(t.hub, { 'tailscale-user-login': login })
    await member.pair(invite.code)
    const { id } = await owner.json(`${guild}/channels`, { method: 'POST', json: { name: 'project' } })
    for (const name of ['first', 'second', 'shared']) {
      const channel = name === 'shared' ? (await owner.json(`${guild}/channels`, { method: 'POST', json: { name } })).id : id
      const m = await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: name } })
      await owner.json(`/client/channels/${channel}/messages/${m.id}/threads`, { method: 'POST', json: { name } })
    }
    t.hub.events.importedHistory(id)
    const mine = await read(owner, 'v2')
    const before = await read(member, mine.checkpoint!.id)
    expect(before.checkpoint?.base).toBeUndefined()
    expect(before.channels).toContainEqual(expect.objectContaining({ id }))
    expect(before.threads).toContainEqual(expect.objectContaining({ parent_id: id }))
    await owner.json(`/client/channels/${id}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
    const after = await read(member, before.checkpoint!.id)
    expect(after.checkpoint?.reuse).not.toContain('channels')
    expect(after.checkpoint?.rows?.threads).toBeDefined()
    const restored = restore(before, after)
    expect(restored.channels).not.toContainEqual(expect.objectContaining({ id }))
    expect(restored.threads).not.toContainEqual(expect.objectContaining({ parent_id: id }))
    expect(restored).toEqual(await read(member))
    expect((await read(owner)).channels).toContainEqual(expect.objectContaining({ id }))
  } finally { await t.cleanup() }
})
