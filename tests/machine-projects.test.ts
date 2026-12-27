// Projects from #general ("rails"): the owner's app lists a machine's projects and the folders it
// could add, makes a new project or connects a folder. The hub asks the machine's Kimaki (a
// PROJECTS dispatch) and passes its answer on; a machine that is away or has no such Kimaki is 503,
// one that does not answer in time 504.

import { once } from 'node:events'
import { ChannelType } from 'discord-api-types/v10'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { projectFolder } from '../src/project-slug.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

const MACHINE = 'desk'
let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client<true>
let botToken: string
let owner: TestDevice
const asked: Array<Record<string, unknown>> = []
// What the machine answers next: [status, body], or null to stay silent.
let answer: [number, unknown] | null = [200, {}]

const botCall = (path: string, method: string, body: unknown) => fetch(`${t.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeAll(async () => {
  t = await startTestHub()
  await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: `Kimaki ${MACHINE}`, type: ChannelType.GuildCategory })
  const minted = await t.hub.store.addBot(MACHINE)
  botToken = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  bot.on('raw', (p: { t: string; d: Record<string, unknown> }) => {
    if (p.t !== 'PROJECTS') return
    asked.push(p.d)
    if (answer) void botCall(`/hub/projects/answers/${p.d['request']}`, 'PUT', { status: answer[0], body: answer[1] })
  })
  const ready = once(bot, 'clientReady')
  await bot.login(botToken)
  await ready
  owner = await pairedDevice(t.hub)
}, 60_000)

afterAll(async () => {
  await bot?.destroy()
  await t?.cleanup()
})

const call = (device: TestDevice, path: string, init: { method?: string; json?: unknown } = {}) => device.fetch(path, init)
const machine = async () => ((await owner.json('/client/overview')).machines as Array<{ name: string; features?: string[] }>).find((m) => m.name === MACHINE)

test('a machine shows "projects" once its Kimaki says it can, and is asked for its list', async () => {
  expect((await machine())?.features ?? []).not.toContain('projects')
  // Connected, but not a Kimaki that does projects: the app is told it is not there.
  expect((await call(owner, `/client/machines/${MACHINE}/projects`)).status).toBe(503)
  expect(await t.hub.machineProjects.list(MACHINE)).toBeNull()

  expect((await botCall('/hub/hello', 'POST', { features: ['projects'] })).status).toBe(200)
  await waitFor(async () => (await machine())?.features?.includes('projects'))
  const listed = { root: { path: '/srv/work', how: 'chosen' }, projects: [{ channel_id: '123', name: 'site', directory: '/srv/work/site' }], candidates: [{ path: '/srv/old/tool', name: 'tool', kind: 'git', under_root: false }] }
  answer = [200, listed]
  const got = await call(owner, `/client/machines/${MACHINE}/projects`)
  expect([got.status, await got.json()]).toEqual([200, listed])
  expect(asked.at(-1)).toMatchObject({ op: 'list' })
  expect(await t.hub.machineProjects.list(MACHINE)).toEqual(listed)
})

test('a machine shows "reads-threads" while its Kimaki says it, and never one that is trusted by half', async () => {
  const said = (features: string[]) => botCall('/hub/hello', 'POST', { features })
  await said(['projects'])
  await waitFor(async () => JSON.stringify((await machine())?.features) === '["projects"]')
  await said(['projects', 'reads-threads'])
  await waitFor(async () => (await machine())?.features?.includes('reads-threads'))
  expect((await machine())?.features).toEqual(['projects', 'reads-threads'])
  t.config.semiTrusted = [MACHINE]
  expect((await t.hub.sessions.machines()).find((m) => m.name === MACHINE)?.features).toEqual(['projects'])
  t.config.semiTrusted = []
  await said(['projects'])
  await waitFor(async () => !(await machine())?.features?.includes('reads-threads'))
})

test('a new project: its folder name is made from what he typed; a taken one is 409, nothing to make of it 400', async () => {
  answer = [200, { channel_id: '456', directory: '/srv/work/my-big-app' }]
  const made = await call(owner, `/client/machines/${MACHINE}/projects`, { method: 'POST', json: { name: '  My Big  App! ' } })
  expect([made.status, await made.json()]).toEqual([200, { channel_id: '456', directory: '/srv/work/my-big-app' }])
  expect(asked.at(-1)).toMatchObject({ op: 'create', name: 'My Big  App!', slug: 'my-big-app' })
  expect(asked.at(-1)!['slug']).toBe('my-big-app')
  const accents = await call(owner, `/client/machines/${MACHINE}/projects`, { method: 'POST', json: { name: 'Café Ünïcode__x' } })
  expect(accents.status).toBe(200)
  expect(asked.at(-1)!['slug']).toBe('cafe-unicode__x')

  const before = asked.length
  for (const name of ['!!!', '', 42]) expect((await call(owner, `/client/machines/${MACHINE}/projects`, { method: 'POST', json: { name } })).status).toBe(400)
  expect(asked.length).toBe(before)

  answer = [409, { error: 'A project named my-big-app is there already' }]
  const taken = await call(owner, `/client/machines/${MACHINE}/projects`, { method: 'POST', json: { name: 'my big app' } })
  expect([taken.status, ((await taken.json()) as { error?: string }).error]).toEqual([409, 'A project named my-big-app is there already'])
})

test('a name in another script: its folder has a number every machine takes, its channel the name as he typed it', async () => {
  const create = async (name: string) => {
    const slug = projectFolder(name)
    const { id } = await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: slug, type: ChannelType.GuildText })
    answer = [200, { channel_id: id, directory: `/srv/work/${slug}` }]
    expect((await call(owner, `/client/machines/${MACHINE}/projects`, { method: 'POST', json: { name } })).status).toBe(200)
    expect(asked.at(-1)!['slug']).toBe(slug)
    return [slug, (await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id } })).name]
  }
  expect(await create('تقرير المرفأ')).toEqual([expect.stringMatching(/^project-[a-z0-9]{1,7}$/), 'تقرير-المرفأ'])
  expect(await create('港口报告')).toEqual([expect.stringMatching(/^project-[a-z0-9]{1,7}$/), '港口报告'])
  expect(await create('Отчёт v2')).toEqual(['v2', 'отчёт-v2'])
  expect(await create('Łódź, große Straße')).toEqual(['lodz-grosse-strasse', 'lodz-grosse-strasse'])
  expect(projectFolder(' 港口报告 ')).toBe(projectFolder('港口报告'))
  expect(projectFolder('港口报告')).not.toBe(projectFolder('港口报表'))
  expect(projectFolder('🚢')).toBe('')
  // A channel that the machine did not make for it keeps its name.
  const other = await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'general-talk', type: ChannelType.GuildText })
  answer = [200, { channel_id: other.id, directory: '/srv/work/x' }]
  await call(owner, `/client/machines/${MACHINE}/projects`, { method: 'POST', json: { name: '报告' } })
  expect((await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: other.id } })).name).toBe('general-talk')
})

test('connecting a folder passes the path and move; the machine may refuse it', async () => {
  answer = [200, { channel_id: '789', directory: '/srv/old/tool' }]
  const done = await call(owner, `/client/machines/${MACHINE}/projects/connect`, { method: 'POST', json: { path: '/srv/old/tool', move: false } })
  expect([done.status, await done.json()]).toEqual([200, { channel_id: '789', directory: '/srv/old/tool' }])
  expect(asked.at(-1)).toMatchObject({ op: 'connect', path: '/srv/old/tool', move: false })
  for (const json of [{ path: '' }, { path: 'relative/dir', move: false }, { path: '/srv/x', move: 'yes' }]) {
    expect((await call(owner, `/client/machines/${MACHINE}/projects/connect`, { method: 'POST', json })).status).toBe(400)
  }
  answer = [409, { error: 'It is inside another git repository' }]
  expect((await call(owner, `/client/machines/${MACHINE}/projects/connect`, { method: 'POST', json: { path: '/srv/repo/sub', move: true } })).status).toBe(409)
})

test('only the owner; a machine that is away is 503, one that does not answer 504', async () => {
  const { device: member } = await memberDevice(t.hub, 'guest')
  expect((await call(member, `/client/machines/${MACHINE}/projects`)).status).toBe(403)
  expect((await call(owner, '/client/machines/elsewhere/projects')).status).toBe(503)
  answer = null
  t.hub.machineProjects.waitMs = 300
  expect((await call(owner, `/client/machines/${MACHINE}/projects`)).status).toBe(504)
  expect(await t.hub.machineProjects.list(MACHINE)).toBeNull()
})

test('a machine whose Kimaki answers in #general (no category of its own) is still listed', async () => {
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.store.addBot('talk')
  await t.hub.reload()
  const names = ((await owner.json('/client/overview')).machines as Array<{ name: string; online: boolean | null }>).map((m) => m.name)
  expect(names).toContain('laptop')
  expect(names).not.toContain('talk')
  expect(names.filter((n) => n.toLowerCase() === MACHINE)).toHaveLength(1)
  expect(minted.clientId).toBeTruthy()
})
