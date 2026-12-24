// Someone else with full access: the owner is always told, and ends it with one press (full-access.ts).
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type Interaction, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { readSecret } from '../src/config.ts'
import { doctor } from '../src/doctor.ts'
import { FullAccess, drivers, type Ended } from '../src/full-access.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Frame = { t: string; d: any }
type Person = { id: string; name: string; device: TestDevice; ws: WebSocket; closed: () => boolean }
const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, bot: Client<true>, token: string, home: string
let project: TextChannel
const frames: Frame[] = [], alerts: Array<{ title: string; to: unknown }> = []
const pressed: string[] = []

const admin = async (method: string, route: string, body?: unknown) => (await fetch(`http://127.0.0.1:${t.hub.port}${route}`, { method, headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).json() as Promise<any>
const listen = async (device: TestDevice, login: string, into: Frame[] = []) => {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
  ws.on('message', (raw) => into.push(JSON.parse(String(raw))))
  await once(ws, 'open')
  return ws
}
const role = async (name: string, permissions = 0n) => (await owner.json(`/client/guilds/${home}/roles`, { method: 'POST', json: { name, permissions: String(permissions) } })).id as string
const give = (user: string, roles: string[]) => owner.json(`/client/guilds/${home}/members/${user}/roles`, { method: 'PUT', json: { roles } })
const line = async (device = owner) => (await device.json('/client/state')).full_access
const end = (id: string, more = '', json: object = {}, device = owner) => device.fetch(`/client/people/${id}/end${more}`, { method: 'POST', json })
const ended = async (id: string) => (await end(id)).json() as Promise<Ended>
const told = () => waitFor(() => new Promise((r) => setTimeout(() => r(true), 400)))
async function person(username: string): Promise<Person> {
  const login = `${username}@example.org`
  const { user, code } = await admin('POST', '/admin/people', { username, guilds: [home], tailscale_login: login })
  const device = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await device.pair(code)
  const ws = await listen(device, login)
  return { id: user.id, name: username, device, ws, closed: () => ws.readyState === WebSocket.CLOSED }
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  home = t.config.guildId
  owner = await pairedDevice(t.hub, 'my-laptop')
  await listen(owner, LOGIN, frames)
  const push = t.hub.notifications.pushAll.bind(t.hub.notifications)
  vi.spyOn(t.hub.notifications, 'pushAll').mockImplementation((payload, only) => { if (payload.kind === 'security') alerts.push({ title: payload.title, to: only }); return push(payload, only) })
  const minted = await t.hub.store.addBot(machine)
  token = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } })
  const ready = once(client, 'clientReady')
  await client.login(token)
  await ready
  bot = client as Client<true>
  bot.on('interactionCreate', (i: Interaction) => {
    if (i.isChatInputCommand()) { pressed.push(`${i.commandName} ${i.channelId}`); void i.reply('Stopped') }
    if (i.isButton()) { pressed.push(i.customId); void i.deferUpdate() }
  })
  const guild = bot.guilds.cache.get(home)!
  await guild.commands.set([{ name: 'abort', description: 'Stop the run' }])
  const category = await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })
  project = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
}, 60_000)
afterAll(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await bot?.destroy(); await t?.cleanup() })

test('who may give orders is Kimaki\'s own rule', () => {
  const can = (o: { owner?: boolean; perms?: bigint; everyone?: bigint; roles?: string[] }) => drivers({
    guilds: [{ id: 'g', ownerId: o.owner ? 'u' : 'x' }],
    roles: [{ id: 'g', guildId: 'g', name: '@everyone', permissions: String(o.everyone ?? 0n) }, { id: 'p', guildId: 'g', name: 'rights', permissions: String(o.perms ?? 0n) }, ...(o.roles ?? []).map((name, i) => ({ id: `r${i}`, guildId: 'g', name, permissions: '0' }))],
    members: [{ guildId: 'g', userId: 'u', roles: JSON.stringify(['p', ...(o.roles ?? []).map((_, i) => `r${i}`)]) }],
  }).has('u')
  expect([{}, { perms: P.MANAGE_ROLES }, { roles: ['kimaki helper'] }, { owner: true, roles: ['no-kimaki'] }, { perms: P.ADMINISTRATOR, roles: ['No-Kimaki', 'Kimaki'] }].map(can)).toEqual([false, false, false, false, false])
  expect([{ owner: true }, { perms: P.ADMINISTRATOR }, { perms: P.MANAGE_GUILD }, { everyone: P.MANAGE_GUILD }, { roles: ['KIMAKI'] }].map(can)).toEqual([true, true, true, true, true])
})

test('the line comes and goes with the rights, for the owner alone, with one alert; doctor and access say the same', async () => {
  const sam = await person('sam'), alex = await person('alex')
  expect(await line()).toEqual([])
  frames.length = 0
  const kimaki = await role('Kimaki')
  await give(sam.id, [kimaki])
  await waitFor(() => frames.some((f) => f.t === 'FULL_ACCESS'))
  expect(frames.findLast((f) => f.t === 'FULL_ACCESS')!.d).toEqual({ full_access: [{ id: sam.id, name: 'sam', devices: 1 }] })
  await waitFor(() => alerts.length)
  expect(alerts.map((a) => a.title)).toEqual(['sam has full access to this computer'])
  expect(await line()).toEqual([{ id: sam.id, name: 'sam', devices: 1 }])
  expect([await line(sam.device), await line(alex.device)]).toEqual([undefined, undefined])
  for (const d of [sam.device, alex.device]) expect((await end(alex.id, '', {}, d)).status).toBe(403)
  expect((await admin('GET', '/admin/people/sam/access')).servers[0].drives_agents).toBe(true)
  expect((await doctor(t.paths)).find((c) => c.id === 'agent-access')?.detail).toMatch(/: sam$/)
  // The hub starts again: nothing new to tell.
  alerts.length = 0
  const again = new FullAccess(t.hub)
  await again.start()
  await told()
  again.stop()
  t.hub.store.deviceListeners.add(() => (t.hub.fullAccess as unknown as { changed(): void }).changed())
  expect(alerts).toEqual([])
  // Kimaki listens to him no more, whatever else he has.
  await give(sam.id, [kimaki, await role('no-kimaki')])
  await waitFor(async () => !(await line()).length)
  await waitFor(() => frames.findLast((f) => f.t === 'FULL_ACCESS')!.d.full_access.length === 0)
  // Invited with such a role and not there yet.
  const { user } = await admin('POST', '/admin/people', { username: 'later', guilds: [home] })
  await give(user.id, [kimaki])
  expect(await line()).toEqual([{ id: user.id, name: 'later', devices: 0 }])
  await waitFor(() => alerts.some((a) => a.title === 'later will have full access once signed in'.replace('access', 'access to this computer')))
  expect((await ended(user.id)).already).toBe(false)
  expect(await line()).toEqual([])
})

test('one press: devices, codes, servers, rights on channels, private threads and the account; Undo gives the places back', async () => {
  const kim = await person('kim')
  const kimaki = (await role('Kimaki'))
  await give(kim.id, [kimaki])
  const secret = (await owner.json(`/client/guilds/${home}/channels`, { method: 'POST', json: { name: 'secret', permission_overwrites: [{ id: home, type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) }] } })).id
  await owner.json(`/client/channels/${secret}/permissions/${kim.id}`, { method: 'PUT', json: { type: 1, allow: String(P.VIEW_CHANNEL), deny: '0' } })
  await t.hub.twin.prisma.channel.create({ data: { id: '1400000000000000001', guildId: home, type: 12, name: 'private', parentId: project.id } })
  await t.hub.twin.prisma.threadMember.create({ data: { channelId: '1400000000000000001', userId: kim.id } })
  const { code } = await kim.device.json('/client/devices/pair', { method: 'POST', json: { name: 'tablet' } })
  await waitFor(async () => (await line()).length && (await t.hub.store.db.execute({ sql: 'SELECT 1 FROM full_access_since WHERE user_id = ?', args: [kim.id] })).rows.length)
  // Made at the last moment, by the device that is being signed out.
  const revoke = t.hub.store.revokeDevice.bind(t.hub.store)
  let late = ''
  vi.spyOn(t.hub.store, 'revokeDevice').mockImplementationOnce(async (id) => { late = await t.hub.store.createPairing('late', { userId: kim.id }); return revoke(id) })
  const answer = await ended(kim.id)
  expect(late).not.toBe('')
  expect(answer).toMatchObject({ id: kim.id, name: 'kim', already: false, from_discord: false, missing: ['routine'], steps: [{ step: 'sign-out', ok: true, count: 1 }, { step: 'servers', ok: true, count: 1 }, { step: 'account', ok: true, count: 1 }, { step: 'runs', ok: true, count: 0 }] })
  await waitFor(kim.closed)
  expect((await kim.device.fetch('/client/state')).status).toBeGreaterThanOrEqual(401)
  for (const c of [code, late]) expect(await t.hub.store.findPairing(c)).toBeNull()
  const places = async () => [await t.hub.twin.prisma.guildMember.count({ where: { userId: kim.id } }), [...(await t.hub.store.overwrites()).values()].flat().filter((o) => o.id === kim.id).length, await t.hub.twin.prisma.threadMember.count({ where: { userId: kim.id } })]
  expect(await places()).toEqual([0, 0, 0])
  expect(await line()).toEqual([])
  expect(await ended(kim.id)).toMatchObject({ already: true, since: answer.since })
  expect(answer.undo_ms).toBeGreaterThan(9_900)
  expect((await end(kim.id, '/undo')).status).toBe(204)
  expect(await places()).toEqual([1, 1, 1])
  expect(JSON.parse((await t.hub.twin.prisma.guildMember.findFirstOrThrow({ where: { userId: kim.id } })).roles)).toEqual([kimaki])
  expect((await t.hub.store.listDevices()).filter((d) => d.userId === kim.id && !d.revokedAt)).toEqual([])
  expect((await end(kim.id, '/undo')).status).toBe(410)
  // The command does the same.
  expect((await admin('DELETE', '/admin/people/kim')).removed).toBe('kim')
  expect(await places()).toEqual([0, 0, 0])
  expect((await end(t.config.ownerUserId)).status).toBe(400)
})

test('what was added in that time, the owner\'s own devices first, and each taken away', async () => {
  await pairedDevice(t.hub, 'from-before')
  const rob = await person('rob')
  await give(rob.id, [await role('Kimaki')])
  await waitFor(async () => (await t.hub.store.db.execute({ sql: 'SELECT 1 FROM full_access_since WHERE user_id = ?', args: [rob.id] })).rows.length)
  const strange = await pairedDevice(t.hub, 'strange-phone')
  await t.hub.store.createPairing('open-code')
  const guest = await person('robsguest')
  const made = await role('made-meanwhile')
  await t.hub.store.addBot('other-pc')
  const answer = await ended(rob.id)
  const names = answer.added.map((a) => `${a.kind} ${a.name}`)
  expect(names).toEqual(['device strange-phone', 'code open-code', 'person robsguest', 'role made-meanwhile', 'bot other-pc'])
  expect((await end(rob.id, '/remove', { kind: 'device', id: 'not-there' })).status).toBe(404)
  for (const { kind, id } of answer.added) expect([kind, (await end(rob.id, '/remove', { kind, id })).status]).toEqual([kind, 204])
  expect((await strange.fetch('/client/state')).status).toBeGreaterThanOrEqual(401)
  await waitFor(guest.closed)
  expect(await t.hub.store.openPairings(t.config.ownerUserId)).toEqual([])
  expect(await t.hub.twin.prisma.role.count({ where: { id: made } })).toBe(0)
  expect((await t.hub.store.listBots()).filter((b) => !b.revokedAt).map((b) => b.machine)).toEqual([machine])
  expect((await owner.fetch('/client/state')).status).toBe(200)
})

test('a run on their word stops, their waiting and planned messages go, the owner\'s go on', async () => {
  const pat = await person('pat')
  await give(pat.id, [await role('Kimaki')])
  const thread = async (name: string) => { const th = (await project.threads.create({ name })) as ThreadChannel; await th.send('Working on it'); await waitFor(() => t.hub.sessions.summaryOf(th.id)?.machine === machine); return th.id }
  const [his, mine] = [await thread('his'), await thread('mine')]
  const say = async (d: TestDevice, channel: string, content: string) => (await d.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })).id as string
  await say(owner, his, 'first, from me')
  await say(pat.device, his, 'do that')
  await say(pat.device, mine, 'and this')
  await say(owner, mine, 'no, this')
  const waits = await say(owner, his, 'mine, waiting'), his2 = await say(pat.device, mine, 'his, waiting')
  const bots = (route: string, method: string, body: unknown) => fetch(`${t.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await bots('/hub/hello', 'POST', { features: ['delivery'] })
  const now = Date.now(), item = (id: string, messageId: string, userId: string) => ({ id, messageId, queuedAt: now, text: 'x', from: { kind: 'person', name: 'n', userId } })
  expect((await bots(`/hub/queues/${his}`, 'PUT', { seq: 1, items: [item('q-mine', waits, t.config.ownerUserId)] })).status).toBe(200)
  expect((await bots(`/hub/queues/${mine}`, 'PUT', { seq: 1, items: [item('q-his', his2, pat.id)] })).status).toBe(200)
  await pat.device.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: project.id, content: 'later', at: Date.now() + 86_400_000 } })
  const list = t.hub.sessions.list.bind(t.hub.sessions)
  const busy = vi.spyOn(t.hub.sessions, 'list').mockImplementation(() => list().map((s) => ({ ...s, state: 'busy' as const })).filter((s) => [his, mine].includes(s.id)))
  pressed.length = 0
  expect((await ended(pat.id)).steps[3]).toEqual({ step: 'runs', ok: true, count: 3 })
  busy.mockRestore()
  expect(pressed.sort()).toEqual([`abort ${his}`, 'queue:remove:q-his'].sort())
  expect((await t.hub.store.db.execute({ sql: "SELECT status FROM schedules WHERE user_id = ?", args: [pat.id] })).rows.map((r) => r['status'])).toEqual(['cancelled'])
})

test('a step that fails is said, the others are done, and asking again finishes it', async () => {
  const lee = await person('lee')
  await give(lee.id, [await role('Kimaki')])
  vi.spyOn(t.hub.twin, 'removeGuildMember').mockRejectedValueOnce(new Error('disk full'))
  const first = await ended(lee.id)
  expect(first.steps.map((s) => s.ok)).toEqual([true, false, true, true])
  await waitFor(lee.closed)
  const second = await ended(lee.id)
  expect(second.steps.map((s) => [s.ok, s.count])).toEqual([[true, 0], [true, 1], [true, 0], [true, 0]])
  expect(second.already).toBe(false)
  expect((await ended(lee.id)).already).toBe(true)
})

test('while the runs are stopped: Undo keeps its seconds, and a device from a code used at that moment is signed out too', async () => {
  const kai = await person('kai')
  await give(kai.id, [await role('Kimaki')])
  const all = t.hub.fullAccess as unknown as { stopRuns(id: string): Promise<number>; left: Map<string, { until: number }> }
  let until = 0
  vi.spyOn(all, 'stopRuns').mockImplementationOnce(async () => {
    until = all.left.get(kai.id)!.until
    await t.hub.store.createDevice('late', kai.id)
    return 0
  })
  const answer = await ended(kai.id)
  expect(until).toBe(Infinity)
  expect(answer.undo_ms).toBeGreaterThan(9_900)
  expect(answer.steps[0]).toEqual({ step: 'sign-out', ok: true, count: 2 })
  expect((await t.hub.store.listDevices()).filter((d) => d.userId === kai.id && !d.revokedAt)).toEqual([])
})

test('a waiting message that began as it was taken back is an order: that run stops', async () => {
  const max = await person('max')
  await give(max.id, [await role('Kimaki')])
  const th = (await project.threads.create({ name: 'began' })) as ThreadChannel
  await th.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(th.id)?.machine === machine)
  const say = async (d: TestDevice, content: string) => (await d.json(`/client/channels/${th.id}/messages`, { method: 'POST', json: { content } })).id as string
  await say(owner, 'mine runs')
  const messageId = await say(max.device, 'his, waiting')
  const list = (seq: number, items: unknown[]) => fetch(`${t.hub.localUrl}/hub/queues/${th.id}`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ seq, items }) })
  expect((await list(1, [{ id: 'q-max', messageId, queuedAt: Date.now() }])).status).toBe(200)
  const sessions = t.hub.sessions.list.bind(t.hub.sessions)
  const busy = vi.spyOn(t.hub.sessions, 'list').mockImplementation(() => sessions().map((s) => ({ ...s, state: 'busy' as const })).filter((s) => s.id === th.id))
  vi.spyOn(t.hub.api, 'queueAction').mockImplementationOnce(async () => { await list(2, []); return { custom_id: '', result: 'started' } })
  pressed.length = 0
  expect((await ended(max.id)).steps[3]).toEqual({ step: 'runs', ok: true, count: 1 })
  busy.mockRestore()
  expect(pressed).toEqual([`abort ${th.id}`])
})

test('somebody added in that time who could not be taken out is not said to be', async () => {
  const una = await person('una')
  await give(una.id, [await role('Kimaki')])
  await waitFor(async () => (await t.hub.store.db.execute({ sql: 'SELECT 1 FROM full_access_since WHERE user_id = ?', args: [una.id] })).rows.length)
  const guest = await person('unasguest')
  await ended(una.id)
  vi.spyOn(t.hub.twin, 'removeGuildMember').mockRejectedValueOnce(new Error('disk full'))
  expect((await end(una.id, '/remove', { kind: 'person', id: guest.id })).status).toBe(500)
  expect((await end(una.id, '/remove', { kind: 'person', id: guest.id })).status).toBe(204)
})

test('an import run again after the End does not bring them back', async () => {
  const members = [{ user: { id: '1300000000000000077', username: 'dora' }, roles: [] as string[] }]
  const structure = () => t.hub.community.structure(home, { members } as never)
  await structure()
  const inside = () => t.hub.twin.prisma.guildMember.count({ where: { userId: members[0]!.user.id } })
  expect(await inside()).toBe(1)
  expect(await ended(members[0]!.user.id)).toMatchObject({ from_discord: true, already: false })
  await structure()
  expect(await inside()).toBe(0)
})

test('who is kept from the agents stays so when he leaves and is let in again, until the owner takes the role away', async () => {
  const kept = await role('No-Kimaki'), other = await role('Painter'), zoe = await person('zoe'), toni = await person('toni')
  await give(toni.id, [await role('Doorkeeper', P.MANAGE_GUILD)])
  await give(zoe.id, [other, kept])
  const named = async (ids: string[]) => (await t.hub.twin.prisma.role.findMany({ where: { id: { in: ids } } })).map((r) => r.name.toLowerCase())
  const roles = async (id = zoe.id) => named(JSON.parse((await t.hub.twin.prisma.guildMember.findUniqueOrThrow({ where: { guildId_userId: { guildId: home, userId: id } } })).roles))
  const back = () => toni.device.json(`/client/guilds/${home}/invites`, { method: 'POST', json: { user_id: zoe.id } })
  const seen: string[][] = []
  bot.on('guildMemberAdd', (m) => { if (m.id === zoe.id) seen.push(m.roles.cache.map((r) => r.id).filter((id) => id !== home)) })
  const leave = () => zoe.device.json(`/client/guilds/${home}/members/${zoe.id}`, { method: 'DELETE' })
  // Known to the one who lets her in from another server they share.
  const { id: second } = await owner.json('/client/guilds', { method: 'POST', json: { name: 'Second' } })
  for (const { id } of [zoe, toni]) await t.hub.community.letIn(second, id)
  await leave()
  await back()
  expect(await roles()).toEqual(['no-kimaki'])
  // The agents' own way in hears it in the same moment as the coming back.
  await waitFor(() => seen.length === 1)
  expect(await named(seen[0]!)).toEqual(['no-kimaki'])
  await give(zoe.id, [])
  await leave()
  await back()
  expect(await roles()).toEqual([])
  // Also where Discord takes a member away and has him again.
  const nora = { user: { id: '1300000000000000088', username: 'nora' }, roles: [] as string[] }
  const listed = () => t.hub.community.structure(home, { roles: [], members: [nora], channels: [] })
  await listed()
  await give(nora.user.id, [kept])
  await t.hub.community.gone(home, [nora.user.id])
  await listed()
  expect(await roles(nora.user.id)).toEqual(['no-kimaki'])
})

test('who was let in here and kept from the agents stays so as the first copy of his place on Discord comes', async () => {
  const kept = await role('no-kimaki'), id = '1300000000000000099'
  await t.hub.twin.mirrorUser({ id, username: 'iris', globalName: null, avatar: null, bot: false })
  await t.hub.community.letIn(home, id)
  await give(id, [kept])
  await t.hub.community.structure(home, { roles: [], members: [{ user: { id, username: 'iris' }, roles: [] }], channels: [] })
  const { roles } = await t.hub.twin.prisma.guildMember.findUniqueOrThrow({ where: { guildId_userId: { guildId: home, userId: id } } })
  expect(JSON.parse(roles)).toEqual([kept])
})
