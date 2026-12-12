import { expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

type Snapshot = Record<string, unknown> & { checkpoint?: { id: string; base?: string; reuse?: string[] } }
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
  return state
}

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
    t.hub.events.importedHistory(id)
    const mine = await read(owner, 'v1')
    const before = await read(member, mine.checkpoint!.id)
    expect(before.checkpoint?.base).toBeUndefined()
    expect(before.channels).toContainEqual(expect.objectContaining({ id }))
    await owner.json(`/client/channels/${id}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
    const after = await read(member, before.checkpoint!.id)
    expect(after.checkpoint?.reuse).not.toContain('channels')
    expect(after.channels).not.toContainEqual(expect.objectContaining({ id }))
    expect(restore(before, after)).toEqual(await read(member))
    expect((await read(owner)).channels).toContainEqual(expect.objectContaining({ id }))
  } finally { await t.cleanup() }
})
