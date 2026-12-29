// Code by ~Xipzer
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, reader: TestDevice, peer: string

const messages = (id: string) => `/client/channels/${id}/messages`
const permission = (id: string) => `/client/channels/${id}/permissions/${peer}`
const deny = (id: string) => owner.json(permission(id), { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
const reset = (id: string) => owner.json(permission(id), { method: 'DELETE' })
const post = (id: string, content: string) => owner.json<{ id: string }>(messages(id), { method: 'POST', json: { content } })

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
})
afterAll(async () => {
  await t?.cleanup()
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

    await t.hub.store.setOverwrite(child, { id: peer, type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) })
    access.invalidate()
    release.resolve()
    expect.soft(await pending).toBe(false)
    expect.soft(await access.can(peer, child, 0n)).toBe(false)
    expect.soft((await reader.fetch(messages(thread))).status).toBe(404)
  } finally { release.resolve(); gate.mockRestore(); await reset(child) }
})

test('invalidation during every view load has a finite fail-closed bound and the next stable read succeeds', async () => {
  const { child: source } = await branch('stable')
  const user = peer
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
