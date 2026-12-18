import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, manager: TestDevice
let guild: string, user: string, role: string
const path = (id: string) => `/client/channels/${id}`
const review = (id: string, who = owner) => who.json(`${path(id)}/category-sync`)
const post = async (id: string, revision: string, who = owner) => (await who.fetch(`${path(id)}/category-sync`, { method: 'POST', json: { revision } })).status
const list = async (id: string) => (await t.hub.store.overwrites()).get(id) ?? []
const deny = (id: string, bit: bigint, target = guild) => owner.json(`${path(id)}/permissions/${target}`, {
  method: 'PUT', json: { type: target === user ? 1 : 0, deny: String(bit), allow: '0' },
})
const create = async (name: string, parent_id?: string): Promise<string> => (await owner.json(`/client/guilds/${guild}/channels`, {
  method: 'POST', json: { type: parent_id ? 0 : 4, name, parent_id },
})).id
async function pair(name: string) {
  const category = await create(name), child = await create(name + '-child', category)
  await deny(child, P.SEND_MESSAGES)
  await t.hub.events.flush()
  return { category, child }
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  guild = t.config.guildId
  owner = await pairedDevice(t.hub)
  user = await t.hub.twin.createUser({ username: 'reviewer' })
  await t.hub.twin.addGuildMember({ guildId: guild, userId: user })
  role = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Manager', permissions: String(P.MANAGE_ROLES) } })).id
  await t.hub.twin.setMemberRoles({ guildId: guild, userId: user, roles: [role] })
  const login = 'reviewer@example.test'
  await t.hub.store.setProfile(user, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  manager = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await manager.pair(await t.hub.store.createPairing('synthetic', { userId: user }))
})
afterAll(async () => { await t?.cleanup() })

test('one reviewed child only; category edits do not follow, no replay or device transfer', async () => {
  const { category, child } = await pair('single')
  const sibling = await create('other', category)
  await deny(category, P.READ_MESSAGE_HISTORY, user)
  const second = await pairedDevice(t.hub, 'second')
  await t.hub.events.flush()
  const before = await list(child), source = await list(category)
  expect(await t.hub.access.can(user, child, P.READ_MESSAGE_HISTORY)).toBe(true)
  const r = await review(child)
  expect(r).toMatchObject({ before, source, category_id: category, channel_id: child })
  expect(await post(child, r.revision, second)).toBe(409)
  expect(await post(sibling, r.revision)).toBe(409)
  expect((await owner.fetch(`${path(child)}/category-sync`, { method: 'POST', json: { revision: r.revision, source: [] } })).status).toBe(400)
  expect(await list(child)).toEqual(before)
  expect(await post(child, r.revision)).toBe(200)
  expect(await post(child, r.revision)).toBe(409)
  expect(await t.hub.access.can(user, child, P.READ_MESSAGE_HISTORY)).toBe(false)
  await deny(category, P.ADD_REACTIONS)
  expect(await list(child)).toEqual(source)
  expect(await list(sibling)).toEqual([])
})

test('category change, child change and move invalidate the reviewed replacement', async () => {
  const { category, child } = await pair('revision')
  const other = await create('another')
  await t.hub.events.flush()
  for (const edit of [() => deny(category, P.ADD_REACTIONS), () => deny(child, P.ATTACH_FILES),
    () => owner.json(`${path(child)}/settings`, { method: 'PATCH', json: { parent_id: other } })]) {
    const r = await review(child)
    await edit()
    const now = await list(child)
    expect(await post(child, r.revision)).toBe(409)
    expect(await list(child)).toEqual(now)
  }
  expect((await owner.fetch(`${path(category)}/category-sync`)).status).toBe(404)
})

test('a manager cannot clear a deny they lack, set a missing bit or change a peer role', async () => {
  const { category, child } = await pair('bounds')
  const status = async () => (await manager.fetch(`${path(child)}/category-sync`)).status
  expect(await status()).toBe(403)
  await deny(child, 0n)
  await deny(category, P.MANAGE_CHANNELS)
  expect(await status()).toBe(403)
  await deny(category, P.ADD_REACTIONS)
  await deny(category, P.SEND_MESSAGES, role)
  expect(await status()).toBe(403)
  expect(await list(child)).toMatchObject([{ deny: '0' }])
})

test('current authority on both channels, including loss during commit, fresh review after recovery', async () => {
  const { child, category } = await pair('loss')
  await deny(child, 0n)
  const before = await list(child)
  for (const id of [category, child]) {
    const r = await review(child, manager)
    await deny(id, P.MANAGE_ROLES, user)
    expect(await post(child, r.revision, manager)).toBe(403)
    await owner.json(`${path(id)}/permissions/${user}`, { method: 'DELETE' })
    expect(await post(child, r.revision, manager)).toBe(409)
  }
  const r = await review(child, manager)
  const copy = t.hub.store.copyOverwrites.bind(t.hub.store)
  const late = vi.spyOn(t.hub.store, 'copyOverwrites').mockImplementationOnce(async (...args) => {
    await deny(category, P.MANAGE_ROLES, user)
    return copy(...args)
  })
  try { expect(await post(child, r.revision, manager)).toBe(409) } finally { late.mockRestore() }
  expect(await list(child)).toEqual(before)
  await owner.json(`${path(category)}/permissions/${user}`, { method: 'DELETE' })
  expect(await post(child, (await review(child, manager)).revision, manager)).toBe(200)
  expect(await list(child)).toEqual([])
})

test('a hidden category discloses no review; a restored manager can copy only after reviewing again', async () => {
  const { category, child } = await pair('hidden')
  await deny(child, 0n)
  await deny(category, P.ADD_REACTIONS)
  const r = await review(child, manager)
  await deny(category, P.VIEW_CHANNEL, user)
  expect((await manager.fetch(`${path(child)}/category-sync`)).status).toBe(404)
  expect(await post(child, r.revision, manager)).toBe(404)
  await owner.json(`${path(category)}/permissions/${user}`, { method: 'DELETE' })
  expect(await post(child, r.revision, manager)).toBe(409)
  expect(await post(child, (await review(child, manager)).revision, manager)).toBe(200)
  expect(await list(child)).toEqual(await list(category))
})

test('a revoked device cannot finish an in-flight replacement', async () => {
  const { child } = await pair('device')
  const client = await pairedDevice(t.hub, 'closing')
  const before = await list(child), r = await review(child, client)
  const copy = t.hub.store.copyOverwrites.bind(t.hub.store)
  const late = vi.spyOn(t.hub.store, 'copyOverwrites').mockImplementationOnce(async (...args) => {
    await t.hub.store.revokeDevice(args[4])
    return copy(...args)
  })
  try { expect(await post(child, r.revision, client)).toBe(409) } finally { late.mockRestore() }
  expect(await list(child)).toEqual(before)
})

test('last-moment row changes are compared under lock and an insert failure rolls back the delete', async () => {
  const { child, category } = await pair('commit')
  const before = await list(child), r = await review(child)
  const copy = t.hub.store.copyOverwrites.bind(t.hub.store)
  const late = vi.spyOn(t.hub.store, 'copyOverwrites').mockImplementationOnce(async (...args) => {
    await t.hub.store.setOverwrite(category, { id: guild, type: 0, allow: '0', deny: String(P.ADD_REACTIONS) })
    return copy(...args)
  })
  try { expect(await post(child, r.revision)).toBe(409) } finally { late.mockRestore() }
  expect(await list(child)).toEqual(before)
  t.hub.access.invalidate()
  await t.hub.store.db.execute(`CREATE TEMP TRIGGER stop_copy BEFORE INSERT ON channel_overwrites BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`)
  try { expect(await post(child, (await review(child)).revision)).toBe(500) } finally { await t.hub.store.db.execute('DROP TRIGGER stop_copy') }
  expect(await list(child)).toEqual(before)
})
