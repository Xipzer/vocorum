// Create Channel with an agent (R165, src/channel-agent.ts): the computer's Kimaki opens the folder for the channel
// before the channel is there, and a refusal or a lost answer leaves neither.

import { ChannelType } from 'discord-api-types/v10'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import { folderKimaki } from './folder-kimaki.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

const MACHINE = 'desk'
const ROOT = '/srv/work'
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let guild: string
let home: string
let elsewhere: string
let kimaki: Awaited<ReturnType<typeof folderKimaki>>

beforeAll(async () => {
  t = await startTestHub()
  guild = t.config.guildId
  home = (await t.hub.twin.simulateChannelCreate({ guildId: guild, name: `Kimaki ${MACHINE}`, type: ChannelType.GuildCategory })).id
  elsewhere = (await t.hub.twin.simulateChannelCreate({ guildId: guild, name: 'Other', type: ChannelType.GuildCategory })).id
  kimaki = await folderKimaki(t.hub, MACHINE, ROOT)
  owner = await pairedDevice(t.hub)
}, 60_000)

beforeEach(() => {
  kimaki.folders.clear(); kimaki.rows.clear(); kimaki.asked.length = 0; kimaki.wasThere.length = 0; kimaki.silent = 0
  t.hub.machineProjects.waitMs = 20_000
})

afterAll(async () => {
  await kimaki?.stop()
  await t?.cleanup()
})

let n = 0
// What the app does: it looks, shows it, and sends back what it showed.
const seen = async (json: Record<string, unknown>, device = owner) => {
  const before = kimaki.asked.length
  const res = await device.fetch(`/client/machines/${MACHINE}/projects/check`, { method: 'POST', json: { guild_id: guild, ...json } })
  const { people = [], readers = [], channels = [], holds = [], copied } = (res.ok ? await res.json() : {}) as { people?: string[]; readers?: string[]; channels?: Array<{ channel_id: string }>; holds?: Array<{ channel_id: string }>; copied?: { readers: string[] } | null }
  kimaki.asked.length = before
  return { people, readers, channels: channels.map((c) => c.channel_id), holds: holds.map((c) => c.channel_id), copied: copied?.readers ?? [] }
}
const agent = (folder: unknown) => ({ machine: MACHINE, folder })
const create = async (json: Record<string, unknown>, device = owner) => {
  const given = json['agent'] as { folder: unknown; seen?: unknown } | undefined
  const looked = given && !given.seen ? await seen({ ...json, folder: given.folder }) : null
  const res = await device.fetch(`/client/guilds/${guild}/channels`, { method: 'POST', json: { attempt: `attempt-${String(++n).padStart(8, '0')}`, ...json, ...(looked && { agent: { ...given, seen: looked } }) } })
  return { status: res.status, body: (await res.json()) as { id: string; name: string; parent_id: string | null; error?: string; reason?: string } }
}
const named = async (name: string) => (await t.hub.twin.prisma.channel.findMany({ where: { name } })).length

test('the folder is open for the channel before the channel is there', async () => {
  const made = await create({ name: 'tide-timetable', parent_id: elsewhere, agent: agent({ new: 'tide-timetable' }) })
  expect(made.status).toBe(200)
  expect(kimaki.rows.get(made.body.id)).toEqual({ directory: `${ROOT}/tide-timetable`, guild_id: guild, made: true })
  expect(kimaki.wasThere).toEqual([false])
  expect(made.body).toMatchObject({ name: 'tide-timetable', parent_id: elsewhere })
  expect(await named('tide-timetable')).toBe(1)
})

test('asked again after a lost answer it is the same channel and one folder', async () => {
  const ask = { attempt: 'attempt-same-one', name: 'twice', parent_id: home, agent: agent({ new: 'twice' }) }
  const [first, again] = [await create(ask), await create(ask)]
  expect([first.status, again.status, again.body.id]).toEqual([200, 200, first.body.id])
  expect(kimaki.ops().filter((op) => op === 'bind')).toHaveLength(1)
  expect([kimaki.rows.size, await named('twice')]).toEqual([1, 1])
})

test('a new folder never takes one that is there, and one that is there is never made', async () => {
  kimaki.folders.add(`${ROOT}/old`)
  expect(await create({ name: 'old', agent: agent({ new: 'old' }) })).toMatchObject({ status: 409, body: { reason: 'folder-taken' } })
  expect(await create({ name: 'gone', agent: agent({ path: '/srv/gone' }) })).toMatchObject({ status: 409, body: { reason: 'folder-gone' } })
  expect(kimaki.ops()).toEqual(['check', 'check'])
  expect([kimaki.rows.size, await named('old'), await named('gone')]).toEqual([0, 0, 0])

  expect((await create({ name: 'old', agent: agent({ path: `${ROOT}/old` }) })).status).toBe(200)
  expect([...kimaki.rows.values()]).toEqual([{ directory: `${ROOT}/old`, guild_id: guild, made: false }])
  for (const folder of [undefined, {}, { new: '../x' }, { new: 'Not A Slug' }, { path: 'relative' }, { new: 'a', path: '/b' }]) expect((await create({ name: 'bad', agent: agent(folder) })).status).toBe(400)
  expect((await create({ name: 'bad', type: 2, agent: agent({ new: 'bad' }) })).status).toBe(400)
})

test('one lost answer is kimaki.asked for again; none at all takes all of it back', async () => {
  t.hub.machineProjects.waitMs = 200
  kimaki.silent = 1
  expect((await create({ name: 'slow', agent: agent({ new: 'slow' }) })).status).toBe(200)
  expect(kimaki.ops()).toEqual(['check', 'bind', 'bind'])

  kimaki.asked.length = 0
  kimaki.silent = 2
  expect(await create({ name: 'never', agent: agent({ new: 'never' }) })).toMatchObject({ status: 409, body: { reason: 'no-answer' } })
  expect(kimaki.ops()).toEqual(['check', 'bind', 'bind', 'unbind'])
  expect([kimaki.folders.has(`${ROOT}/never`), await named('never')]).toEqual([false, 0])

  kimaki.silent = 3
  const left = await create({ name: 'lost', agent: agent({ new: 'lost' }) })
  expect(left).toMatchObject({ status: 409, body: { reason: 'folder-left' } })
  expect([left.body.error, await named('lost')]).toEqual([`The channel was not made. The folder ${ROOT}/lost may be left on ${MACHINE}`, 0])
})

test('a channel the hub cannot make leaves no folder', async () => {
  const twin = t.hub.twin
  const real = twin.simulateChannelCreate
  twin.simulateChannelCreate = async () => { throw new Error('disk full') }
  const failed = await create({ name: 'full', agent: agent({ new: 'full' }) }).finally(() => { twin.simulateChannelCreate = real })
  expect(failed.status).toBe(500)
  expect([kimaki.rows.size, kimaki.folders.size]).toEqual([0, 0])
})

test('a deleted channel is forgotten by the Kimaki that opened its folder', async () => {
  const made = await create({ name: 'short', agent: agent({ new: 'short' }) })
  expect((await owner.fetch(`/client/channels/${made.body.id}`, { method: 'DELETE' })).status).toBe(200)
  await waitFor(async () => kimaki.rows.size === 0)
})

test('only the hub owner, also with every right in the server', async () => {
  const { device, userId } = await memberDevice(t.hub, 'mate')
  const admin = await t.hub.twin.prisma.role.create({ data: { id: '990001', guildId: guild, name: 'all', permissions: '8', position: 5 } as never })
  await t.hub.twin.prisma.guildMember.update({ where: { guildId_userId: { guildId: guild, userId } }, data: { roles: JSON.stringify([admin.id]) } })
  t.hub.access.invalidate()
  expect((await create({ name: 'plain' }, device)).status).toBe(200)
  expect((await create({ name: 'theirs', agent: agent({ new: 'theirs' }) }, device)).status).toBe(403)
  expect((await device.fetch(`/client/machines/${MACHINE}/projects/check`, { method: 'POST', json: { guild_id: guild, folder: { new: 'x' } } })).status).toBe(403)
  expect((await device.fetch(`/client/machines/${MACHINE}/projects/root`, { method: 'PUT', json: { path: '/srv' } })).status).toBe(403)
  expect(kimaki.asked).toEqual([])
})

test('check changes nothing; it names the next free folder, the channels of one, and who gets it', async () => {
  const { userId } = await memberDevice(t.hub, 'pal')
  kimaki.folders.add(`${ROOT}/site`); kimaki.folders.add(`${ROOT}/site-2`)
  kimaki.rows.set('77', { directory: `${ROOT}/site`, guild_id: guild, made: false })
  const check = async (json: Record<string, unknown>) => (await owner.fetch(`/client/machines/${MACHINE}/projects/check`, { method: 'POST', json: { guild_id: guild, ...json } })).json()
  expect(await check({ folder: { new: 'site' } })).toMatchObject({ state: 'there', free: 'site-3', channels: [{ channel_id: '77', guild_id: guild }], readers: expect.arrayContaining([userId]), people: expect.not.arrayContaining([userId]) })
  const hidden = (await check({ folder: { new: 'fresh' }, permission_overwrites: [{ id: guild, type: 0, allow: '0', deny: '1024' }] })) as { readers: string[]; free?: string; state: string }
  expect(hidden).toMatchObject({ state: 'free' })
  expect(hidden.readers).not.toContain(userId)
  expect(hidden.free).toBeUndefined()
  expect([...new Set(kimaki.ops())]).toEqual(['check'])
})

test('one who may look but not see what was said before reads along too', async () => {
  const { userId } = await memberDevice(t.hub, 'glance')
  const at = async (deny: bigint) => (await seen({ folder: { new: 'fresh' }, permission_overwrites: [{ id: guild, type: 0, allow: '0', deny: String(deny) }] })).readers.includes(userId)
  expect([await at(1n << 16n), await at(1n << 10n)]).toEqual([true, false])
})

test('somebody let in, or a channel opened, since he looked: nothing is made', async () => {
  kimaki.folders.add(`${ROOT}/shared`)
  const ask = { name: 'shared', folder: { path: `${ROOT}/shared` } }
  const looked = await seen(ask)
  const { userId } = await memberDevice(t.hub, 'late')
  const add = (s: unknown) => create({ name: 'shared', agent: { machine: MACHINE, folder: ask.folder, seen: s } })
  expect(await add(looked)).toMatchObject({ status: 409, body: { reason: 'seen-less' } })
  const again = await seen(ask)
  expect(again.readers).toContain(userId)
  // One who only read gets the role that gives agents orders.
  const role = await t.hub.twin.prisma.role.create({ data: { id: '990002', guildId: guild, name: 'Kimaki', permissions: '0', position: 4 } as never })
  await t.hub.twin.prisma.guildMember.update({ where: { guildId_userId: { guildId: guild, userId } }, data: { roles: JSON.stringify([role.id]) } })
  t.hub.access.invalidate()
  expect(await add(again)).toMatchObject({ status: 409, body: { reason: 'seen-less' } })
  const now = await seen(ask)
  expect([now.people.includes(userId), now.readers.includes(userId)]).toEqual([true, false])
  kimaki.rows.set('78', { directory: `${ROOT}/shared`, guild_id: guild, made: false })
  expect(await add(now)).toMatchObject({ status: 409, body: { reason: 'seen-less' } })
  expect((await add(await seen(ask))).status).toBe(200)
  expect(await named('shared')).toBe(1)
  expect((await create({ name: 'blind', agent: { machine: MACHINE, folder: { new: 'blind' }, seen: { people: [] } } })).status).toBe(400)
})

test('the same attempt with another folder is no second channel', async () => {
  const attempt = 'attempt-two-folders'
  expect((await create({ attempt, name: 'one', agent: agent({ new: 'one' }) })).status).toBe(200)
  expect((await create({ attempt, name: 'one', agent: agent({ new: 'two' }) })).status).toBe(409)
  expect([kimaki.rows.size, await named('one')]).toEqual([1, 1])
})

test('a private channel has its agent; who reads the copy of it on Discord is said, and a reader more there stops it', async () => {
  const secret = { permission_overwrites: [{ id: guild, type: 0, allow: '0', deny: '1024' }, { id: t.config.ownerUserId, type: 1, allow: '1024', deny: '0' }] }
  const heard: string[] = []
  kimaki.onMessage = (m) => heard.push(m)
  const made = await create({ name: 'secret', ...secret, agent: agent({ new: 'secret' }) })
  expect(made.status).toBe(200)
  await owner.fetch(`/client/channels/${made.body.id}/messages`, { method: 'POST', json: { content: 'hello agent' } })
  await waitFor(() => heard.includes('hello agent'))

  const open = (await t.hub.twin.simulateChannelCreate({ guildId: guild, name: 'plaza', type: 0 })).id
  const { userId } = await memberDevice(t.hub, 'reader')
  kimaki.copiedTo = open
  const look = async () => ((await owner.json(`/client/machines/${MACHINE}/projects/check`, { method: 'POST', json: { guild_id: guild, folder: { new: 'hush' }, ...secret } })) as { copied: { name: string; readers: string[] } | null }).copied
  await t.hub.discordCopy.set('hub', false)
  expect(await look()).toBeNull()
  await t.hub.discordCopy.set('hub', true)
  expect(await look()).toMatchObject({ name: 'plaza', readers: expect.arrayContaining([userId]) })
  const before = await seen({ ...secret, folder: { new: 'hush' } })
  await memberDevice(t.hub, 'reader2')
  expect(await create({ name: 'hush', ...secret, agent: { machine: MACHINE, folder: { new: 'hush' }, seen: before } })).toMatchObject({ status: 409, body: { reason: 'seen-less' } })
  expect((await create({ name: 'hush', ...secret, agent: agent({ new: 'hush' }) })).status).toBe(200)
  // One that everyone reads anyway: nobody more reads the copy.
  expect((await seen({ folder: { new: 'loud' } })).copied).toEqual([])
  // A Discord channel this hub does not have.
  kimaki.copiedTo = '55'
  expect(await look()).toEqual({ channel_id: '55', name: null, readers: [] })
  kimaki.copiedTo = null
})

test('the projects folder of a computer is changed', async () => {
  const res = await owner.fetch(`/client/machines/${MACHINE}/projects/root`, { method: 'PUT', json: { path: '/srv/new' } })
  expect([res.status, await res.json()]).toEqual([200, { root: { path: '/srv/new', how: 'chosen' } }])
  expect(kimaki.asked.at(-1)).toMatchObject({ op: 'root', path: '/srv/new' })
})

test('a Kimaki that cannot open a folder for a channel, or a server it does not work in: nothing is asked of it', async () => {
  await kimaki.hello(['projects'])
  expect(await create({ name: 'aged', parent_id: home, agent: agent({ new: 'aged' }) })).toMatchObject({ status: 409, body: { reason: 'not-here' } })
  await kimaki.hello(['projects', 'projects-bind'])
  const other = await t.hub.store.addGuild('Second')
  await t.hub.store.addBot('laptop')
  await t.hub.store.setBotGuilds('laptop', [other.id])
  await t.hub.reload()
  const res = await owner.fetch(`/client/guilds/${other.id}/channels`, { method: 'POST', json: { name: 'far', agent: { ...agent({ new: 'far' }), seen: { people: [], readers: [], channels: [], holds: [], copied: [] } } } })
  expect([res.status, await res.json()]).toEqual([409, { error: 'desk does not work in this server', reason: 'not-here' }])
  expect(kimaki.ops()).toEqual([])
})

test('a server of his own without an agent: its first channel brings the computer in, or leaves it out as it was', async () => {
  const garden = (await t.hub.store.addGuild('Garden')).id, kept = (await t.hub.store.addGuild('Kept')).id
  // Dedicated to a semi-trusted one, whose bot is gone.
  await t.hub.store.addBot('box')
  await t.hub.store.setBotGuilds('box', [kept])
  initHub(t.hub.options.paths, { semiTrusted: ['box'] })
  await t.hub.store.revokeBot('box')
  await t.hub.reload()
  const at = () => t.hub.guildsOf(MACHINE)
  const offered = async () => ((await owner.json('/client/overview')).machines as Array<{ name: string; agent_joins?: string[] }>).find((m) => m.name === MACHINE)?.agent_joins
  await waitFor(async () => (await offered())?.includes(garden) === true)
  expect(await offered()).not.toContain(kept)
  const there = (name: string, guildId = garden) => owner.fetch(`/client/guilds/${guildId}/channels`, { method: 'POST', json: { name, agent: { ...agent({ new: name }), seen: { people: [], readers: [], channels: [], holds: [], copied: [] } } } })
  expect((await there('beds', kept)).status).toBe(409)

  const look = await owner.fetch(`/client/machines/${MACHINE}/projects/check`, { method: 'POST', json: { guild_id: garden, folder: { new: 'beds' } } })
  expect([look.status, await at()]).toEqual([200, [guild]])

  const twin = t.hub.twin, real = twin.simulateChannelCreate
  twin.simulateChannelCreate = async () => { throw new Error('disk full') }
  const failed = await there('beds').finally(() => { twin.simulateChannelCreate = real })
  expect([failed.status, kimaki.folders.size, await at()]).toEqual([500, 0, [guild]])

  // Two at once: the second waits for the first, which takes it out again as it fails.
  kimaki.wasThere.length = 0
  twin.simulateChannelCreate = async (c) => { if (c.name === 'beds') throw new Error('disk full'); return real.call(twin, c) }
  const [first, second] = await Promise.all([there('beds'), there('pond')]).finally(() => { twin.simulateChannelCreate = real })
  expect([first.status, second.status, kimaki.wasThere]).toEqual([500, 200, [false, false]])
  const made = (await second.json()) as { id: string }
  expect(kimaki.rows.get(made.id)).toMatchObject({ guild_id: garden })
  expect(await at()).toEqual([guild, garden])
  await waitFor(async () => !(await offered())?.includes(garden))

  // Two servers at once: it is in both after.
  const orchard = (await t.hub.store.addGuild('Orchard')).id, meadow = (await t.hub.store.addGuild('Meadow')).id
  await t.hub.reload()
  const store = t.hub.store, write = store.setBotGuilds
  store.setBotGuilds = async (...to) => { await new Promise((done) => setTimeout(done, 200)); return write.apply(store, to) }
  const both = await Promise.all([there('apples', orchard), there('hay', meadow)]).finally(() => { store.setBotGuilds = write })
  expect.soft([both.map((r) => r.status), (await at()).sort()]).toEqual([[200, 200], [guild, garden, orchard, meadow].sort()])

  // Two computers at once: the second finds the first there.
  const pier = (await t.hub.store.addGuild('Pier')).id
  await t.hub.reload()
  const attic = await folderKimaki(t.hub, 'attic')
  store.setBotGuilds = async (...to) => { await new Promise((done) => setTimeout(done, 200)); return write.apply(store, to) }
  const boats = { new: 'boats' }, none = { people: [], readers: [], channels: [], holds: [], copied: [] }
  const rivals = await Promise.all([MACHINE, 'attic'].map((machine) => owner.fetch(`/client/guilds/${pier}/channels`, { method: 'POST', json: { name: `boats-${machine}`, agent: { machine, folder: boats, seen: none } } }))).finally(() => { store.setBotGuilds = write })
  attic.stop()
  expect.soft([rivals.map((r) => r.status).sort(), Number((await at()).includes(pier)) + Number((await t.hub.guildsOf('attic')).includes(pier))]).toEqual([[200, 409], 1])

  // The channel is there and only the answer went wrong: asked again it is given out, and its agent has to be in the server.
  const hedge = (await t.hub.store.addGuild('Hedge')).id
  await t.hub.reload()
  twin.simulateChannelCreate = async (c) => { await real.call(twin, c); throw new Error('disk full') }
  const half = await there('roses', hedge).finally(() => { twin.simulateChannelCreate = real })
  expect.soft([half.status, (await at()).includes(hedge), [...kimaki.rows.values()].some((r) => r.guild_id === hedge)]).toEqual([500, true, true])

  // The hub takes it in, and fails before the folder.
  const shed = (await t.hub.store.addGuild('Shed')).id
  await t.hub.reload()
  const reload = t.hub.reload
  t.hub.reload = async () => { t.hub.reload = reload; throw new Error('disk full') }
  expect((await there('tools', shed)).status).toBe(500)
  expect.soft(await at()).not.toContain(shed)
  // Named otherwise than it is written down: one computer, one list.
  const loud = await owner.fetch(`/client/guilds/${shed}/channels`, { method: 'POST', json: { name: 'loud', agent: { ...agent({ new: 'loud' }), machine: MACHINE.toUpperCase(), seen: { people: [], readers: [], channels: [], holds: [], copied: [] } } } })
  expect.soft([loud.status, (await at()).includes(shed), [...(await t.hub.store.botGuilds()).keys()].filter((m) => m.toLowerCase() === MACHINE)]).toEqual([200, true, [MACHINE]])
  const { device } = await memberDevice(t.hub, 'guest')
  expect(JSON.stringify(await device.json('/client/overview'))).not.toContain('agent_joins')
  await t.hub.store.setBotGuilds(MACHINE, [guild])
  await t.hub.reload()
})

test('a computer that is away stays one that can, to the owner alone', async () => {
  const row = async (device: TestDevice) => ((await device.json('/client/overview')).machines as Array<{ name: string; online: boolean; agent_guilds?: string[] }>).find((m) => m.name === MACHINE)
  expect(await row(owner)).toMatchObject({ online: true, agent_guilds: [guild] })
  const { device } = await memberDevice(t.hub, 'peer')
  expect(JSON.stringify(await device.json('/client/overview'))).not.toContain('agent_guilds')
  await kimaki.stop()
  await waitFor(async () => (await row(owner))?.online === false)
  expect(await row(owner)).toMatchObject({ agent_guilds: [guild] })
  await waitFor(() => !t.hub.queues.connected(MACHINE))
  expect(await create({ name: 'away', agent: agent({ new: 'away' }) })).toMatchObject({ status: 409, body: { reason: 'offline' } })
})
