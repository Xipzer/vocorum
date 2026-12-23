// One conversation in the channel itself (R187, src/channel-coordinator.ts): the hub asks the computer whose agent works
// there, and says plainly when that one is away or too old. Who may not give the agent orders may not choose it.
import { ChannelType } from 'discord-api-types/v10'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { COORDINATOR_OFFER } from '../src/channel-coordinator.ts'
import { folderKimaki } from './folder-kimaki.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, guild: string, desk: Awaited<ReturnType<typeof folderKimaki>>, attic: typeof desk
let app: string, old: string, plain: string

beforeAll(async () => {
  t = await startTestHub()
  guild = t.config.guildId
  const make = async (name: string, parentId?: string, type = ChannelType.GuildText) => (await t.hub.twin.simulateChannelCreate({ guildId: guild, name, type, ...(parentId && { parentId }) })).id
  const [work, loft] = [await make('Kimaki desk', undefined, ChannelType.GuildCategory), await make('Kimaki attic', undefined, ChannelType.GuildCategory)]
  ;[app, old, plain] = [await make('app', work), await make('old', loft), await make('plain')]
  desk = await folderKimaki(t.hub, 'desk', '/srv/work', ['projects', 'projects-bind', 'projects-coordinator'])
  attic = await folderKimaki(t.hub, 'attic')
  desk.modes.set(app, false)
  owner = await pairedDevice(t.hub)
}, 60_000)
afterAll(async () => {
  await Promise.all([desk?.stop(), attic?.stop()])
  await t?.cleanup()
})

const at = (id: string) => `/client/channels/${id}/coordinator`
const put = (id: string, on: unknown, device = owner) => device.fetch(at(id), { method: 'PUT', json: { on } })

test('off until it is turned on, and the computer keeps it', async () => {
  expect(await owner.json(at(app))).toEqual({ machine: 'desk', state: 'here', on: false })
  expect(await (await put(app, true)).json()).toEqual({ machine: 'desk', state: 'here', on: true })
  expect(desk.modes.get(app)).toBe(true)
  // Turned off by /toggle-coordinator meanwhile: the hub asks, and does not remember.
  desk.modes.set(app, false)
  expect((await owner.json(at(app))).on).toBe(false)
  expect((await put(app, 'yes')).status).toBe(400)
})

test('a channel without an agent has none, and one of an older Kimaki says so', async () => {
  expect(await owner.json(at(plain))).toEqual({ machine: null })
  expect((await put(plain, true)).status).toBe(409)
  expect(await owner.json(at(old))).toEqual({ machine: 'attic', state: 'old', on: null })
  const refused = await put(old, true)
  expect([refused.status, await refused.json()]).toEqual([409, { error: 'Update the Kimaki on attic first' }])
  expect(attic.ops()).not.toContain('coordinator')
})

test('only who manages the channel and may give its agent orders', async () => {
  const { prisma } = t.hub.twin
  const sam = await memberDevice(t.hub, 'sam')
  expect((await sam.device.fetch(at(app))).status).toBe(403)
  const role = async (name: string, permissions: string) => (await t.hub.twin.createRole({ guildId: guild, name, permissions })).id
  const give = async (...ids: string[]) => {
    await prisma.guildMember.update({ where: { guildId_userId: { guildId: guild, userId: sam.userId } }, data: { roles: JSON.stringify(ids) } })
    t.hub.access.invalidate()
  }
  const [keeper, kimaki] = [await role('Keeper', '16'), await role('Kimaki', '0')]
  await give(keeper)
  expect((await put(app, true, sam.device)).status).toBe(403)
  await give(kimaki)
  expect((await put(app, true, sam.device)).status).toBe(403)
  await give(keeper, kimaki)
  expect((await put(app, true, sam.device)).status).toBe(200)
})

test('the computer is away: it is named, nothing is claimed, and nothing is changed', async () => {
  await desk.stop()
  await waitFor(() => !t.hub.queues.connected('desk'))
  expect(await owner.json(at(app))).toEqual({ machine: 'desk', state: 'away', on: null })
  const refused = await put(app, false)
  expect([refused.status, await refused.json()]).toEqual([409, { error: 'desk is not connected' }])
})

test('no app is told of it before it has been tried in the whole app', async () => {
  expect((await owner.json('/client/state')).features).not.toContain(COORDINATOR_OFFER)
})
