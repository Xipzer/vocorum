import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { ChannelType } from 'discord-api-types/v10'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { initHub } from '../src/config.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

const machine = 'desk'
const route = `/client/machines/${machine}/projects`
const listing = { root: { path: '/work', how: 'chosen' }, projects: [], candidates: [] }
let testHub: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
const clients: Client[] = []

beforeEach(async () => {
  testHub = await startTestHub({ extensions: [] })
  owner = await pairedDevice(testHub.hub)
  testHub.hub.machineProjects.waitMs = 2500
})
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(clients.splice(0).map(bot => bot.destroy()))
  await testHub.cleanup()
})

async function summary() {
  const overview = await owner.json('/client/overview')
  return overview.machines.find((m: { name: string }) => m.name === machine) as { registration_id?: string; features?: string[] }
}

async function register() {
  const { hub } = testHub
  const row = await hub.store.addBot(machine)
  await hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api` } })
  clients.push(bot)
  const credential = `${row.clientId}:${row.secret}`
  const request = (pathname: string, method: string, data: unknown) => fetch(hub.localUrl + pathname, {
    method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(data),
  })
  const reply = (id: string, body: unknown) => request(`/hub/projects/answers/${id}`, 'PUT', { status: 200, body })
  const asked: Array<{ request: string; op: string }> = []
  const responder = { paused: false }
  bot.on('raw', frame => {
    if (frame.t !== 'PROJECTS') return
    asked.push(frame.d)
    if (responder.paused) return
    const value = frame.d.op === 'list' ? listing : { channel_id: '17', directory: '/work/site' }
    void reply(frame.d.request, { ...value, registration_id: 'untrusted' })
  })
  const ready = once(bot, 'clientReady')
  await bot.login(credential)
  await ready
  expect((await request('/hub/hello', 'POST', { features: ['projects'] })).status).toBe(200)
  const id = (await summary()).registration_id
  expect(Boolean(id && id !== row.clientId && id !== row.secretHash && !id.includes(row.secret))).toBe(true)
  return { id: id!, responder, asked, reply, bot }
}

test('owner preview, create, connect and lookup share the registration, independent of bot output', async () => {
  const { hub } = testHub
  const { device: member } = await memberDevice(hub, 'river')
  const { id, asked } = await register()
  const { guildId } = testHub.config
  const group = await hub.twin.simulateChannelCreate({ guildId, name: machine, type: ChannelType.GuildCategory })
  const channel = await hub.twin.simulateChannelCreate({ guildId, name: 'site', type: ChannelType.GuildText, parentId: group.id })
  const thread = await hub.twin.simulateChannelCreate({ guildId, name: 'Preview', type: ChannelType.PublicThread, parentId: channel.id })
  await hub.sessions.recompute(thread.id)
  const state = await owner.json('/client/state')
  expect(state.features).toContain('project-registration')
  expect((await member.json('/client/state')).features).not.toContain('project-registration')
  const visible = (await member.json('/client/overview')).machines.find((m: { name: string }) => m.name === machine)
  expect(visible).toBeDefined()
  expect(visible).not.toHaveProperty('registration_id')
  expect((await member.fetch(`${route}?expected_registration=${id}`)).status).toBe(403)
  expect((await member.fetch(route, { method: 'POST', json: { name: 'site', expected_registration: id } })).status).toBe(403)
  await hub.reload()
  expect((await summary()).registration_id).toBe(id)
  expect(await owner.json(`${route}?expected_registration=${id}`)).toEqual({ ...listing, registration_id: id })
  for (const [url, json] of [[route, { name: 'site' }], [route + '/connect', { path: '/work/site', move: false }]] as const) {
    expect(await owner.json(url, { method: 'POST', json: { ...json, expected_registration: id } }))
      .toEqual({ channel_id: '17', directory: '/work/site', registration_id: id })
  }
  expect(await owner.json(route)).toEqual(listing)
  expect(asked.map(q => q.op)).toEqual(['list', 'create', 'connect', 'list'])
  expect(asked.every(q => !('expected_registration' in q) && !('registration_id' in q))).toBe(true)
}, 20_000)

test('malformed and stale expectations never dispatch, including after a same-name replacement', async () => {
  const { hub } = testHub
  const a = await register()
  for (const query of ['expected_registration=', `expected_registration=${a.id}&expected_registration=${a.id}`]) {
    expect((await owner.fetch(`${route}?${query}`)).status).toBe(400)
  }
  for (const expected_registration of [null, false, [], 3, '', ' ']) {
    expect((await owner.fetch(route, { method: 'POST', json: { name: 'site', expected_registration } })).status).toBe(400)
  }
  await a.bot.destroy()
  await hub.store.revokeBot(machine)
  await hub.reload()
  expect((await owner.fetch(`${route}?expected_registration=${a.id}`)).status).toBe(409)
  const b = await register()
  expect(a.id).not.toBe(b.id)
  expect(await hub.machineProjects.list(machine, a.id)).toBeNull()
  for (const reply of [
    await owner.fetch(`${route}?expected_registration=${a.id}`),
    await owner.fetch(route, { method: 'POST', json: { name: 'site', expected_registration: a.id } }),
    await owner.fetch(route + '/connect', { method: 'POST', json: { path: '/work/site', expected_registration: a.id } }),
  ]) {
    expect(reply.status).toBe(409)
    expect(await reply.json()).toMatchObject({ reason: 'registration-changed' })
  }
  expect(a.asked.length + b.asked.length).toBe(0)
  expect(await owner.json(`${route}?expected_registration=${b.id}`)).toEqual({ ...listing, registration_id: b.id })
}, 20_000)

test('a replacement cannot complete a dispatched request and a late lookup cannot cross a replacement', async () => {
  const { hub } = testHub
  const a = await register()
  a.responder.paused = true
  const create = owner.fetch(route, { method: 'POST', json: { name: 'site', expected_registration: a.id } })
  await waitFor(() => a.asked.length === 1)
  const first = a.asked[0]!.request
  await a.bot.destroy()
  await hub.store.revokeBot(machine)
  const b = await register()
  expect((await b.reply(first, { channel_id: '18', directory: '/work/site' })).status).toBe(404)
  const refused = await create
  expect(refused.status).toBe(409)
  expect(await refused.json()).toMatchObject({ reason: 'registration-changed' })
  b.responder.paused = true
  const read = owner.fetch(`${route}?expected_registration=${b.id}`)
  await waitFor(() => b.asked.length === 1)
  // The persistent row changed, but the running gateway has not reloaded yet.
  await hub.store.revokeBot(machine)
  await hub.store.addBot(machine)
  await b.reply(b.asked[0]!.request, listing)
  expect((await read).status).toBe(409)
  expect((await owner.fetch(`${route}?expected_registration=${b.id}`)).status).toBe(409)
  expect(b.asked).toHaveLength(1)
}, 20_000)

test('an intervening registration cannot supply the preview, even if both overview reads show the original', async () => {
  const { hub } = testHub
  const a = await register()
  const original = await hub.store.listBots()
  await a.bot.destroy()
  await hub.store.revokeBot(machine)
  const b = await register()
  const held = await owner.fetch(`${route}?expected_registration=${a.id}`)
  expect(held.status).toBe(409)
  expect(b.asked).toHaveLength(0)
  b.responder.paused = true
  const lookup = owner.fetch(`${route}?expected_registration=${b.id}`)
  await waitFor(() => b.asked.length === 1)
  // Restore the same row in the disposable reader. Do not rewrite any history.
  const restore = vi.spyOn(hub.store, 'listBots').mockResolvedValue(original)
  try {
    await b.bot.destroy()
    await hub.reload()
    expect((await summary()).registration_id).toBe(a.id)
    expect((await lookup).status).toBe(409)
    expect((await b.reply(b.asked[0]!.request, listing)).ok).toBe(false)
  } finally { restore.mockRestore() }
}, 20_000)

test('a matching registration still distinguishes no dispatch from an unanswered dispatch', async () => {
  const { hub } = testHub
  const a = await register()
  a.responder.paused = true
  hub.machineProjects.waitMs = 300
  const create = () => owner.fetch(route, { method: 'POST', json: { name: 'site', expected_registration: a.id } })
  expect((await create()).status).toBe(504)
  expect(a.asked).toHaveLength(1)
  expect((await a.reply(a.asked[0]!.request, listing)).status).toBe(404)
  await a.bot.destroy()
  await waitFor(() => !hub.machineProjects.available(machine))
  expect((await summary()).registration_id).toBe(a.id)
  expect((await create()).status).toBe(503)
  expect(a.asked).toHaveLength(1)
}, 20_000)

test.skipIf(process.platform === 'win32')('a local provider must still belong to the selected registration', async () => {
  const { hub, paths } = testHub
  const root = path.join(paths.root, 'fixture')
  initHub(paths, { projectsRoot: root })
  hub.machineProjects.scan = [root]
  const local = await hub.store.addBot(machine)
  fs.writeFileSync(path.join(paths.root, `${machine}.env`), `# kimaki: false\nKIMAKI_BOT_TOKEN=${local.clientId}:${local.secret}\n`, { mode: 0o600 })
  await hub.reload()
  const before = await summary()
  expect(before.features).toContain('projects')
  expect(before.registration_id).toBeTruthy()
  const preview = await owner.json(`${route}?expected_registration=${before.registration_id}`)
  expect(preview.registration_id).toBe(before.registration_id)
  await hub.store.revokeBot(machine)
  await hub.store.addBot(machine)
  await hub.reload()
  const after = await summary()
  expect(after.registration_id).not.toBe(before.registration_id)
  expect(after.features ?? []).not.toContain('projects')
  for (const id of [before.registration_id, after.registration_id]) {
    const response = await owner.fetch(route, { method: 'POST', json: { name: 'site', expected_registration: id } })
    expect(response.status).toBe(409)
  }
  expect(fs.existsSync(path.join(root, 'site'))).toBe(false)
})
