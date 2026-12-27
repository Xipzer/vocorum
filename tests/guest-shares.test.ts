// Share with…, a guest's page, Stop sharing, "later" and End access (src/shares.ts, src/full-access.ts).

import { idsAfter } from 'discord-digital-twin/src/snowflake'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { snowflakeAt } from '../src/discord/rest.ts'
import { TestDevice, memberDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, kim: Awaited<ReturnType<typeof memberDevice>>
let home = '', area = '', plans = '', notes = '', voice = ''
const told: any[] = []
let ws: WebSocket
const c = (path: string, method = 'POST', json: unknown = {}) => owner.json(path, method === 'GET' ? {} : { method, json })
const post = (where: string, content: string, more: object = {}) => c(`/client/channels/${where}/messages`, 'POST', { content, ...more })
const make = async (name: string, type: number, parent_id?: string) => (await c(`/client/guilds/${home}/channels`, 'POST', { name, type, ...(parent_id && { parent_id }) })).id as string
const thread = async (channel: string, name: string) => (await c(`/client/channels/${channel}/messages/${(await post(channel, `starts ${name}`)).id}/threads`, 'POST', { name })).id as string
const open = (d: TestDevice, login: string, into: any[]) => new Promise<WebSocket>((resolve) => {
  const s = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: d.origin, cookie: d.cookie!, 'tailscale-user-login': login } })
  s.on('message', (data) => into.push(JSON.parse(String(data))))
  s.once('open', () => resolve(s))
})
async function signIn(person: { id: string; code: string }, login: string) {
  await t.hub.store.setProfile(person.id, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  const d = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await d.pair(person.code)
  return d
}
const reads = async (d: TestDevice) => { const s = await d.json('/client/state'); return [...s.channels, ...s.threads].map((x: any) => x.name).sort() }

beforeAll(async () => {
  t = await startTestHub()
  t.config.guests = true
  owner = await pairedDevice(t.hub)
  kim = await memberDevice(t.hub, 'kim')
  home = t.config.guildId
  area = await make('Work', 4)
  plans = await make('plans', 0, area)
  notes = await make('notes', 0, area)
  voice = await make('Lounge', 2, area)
  // Somebody who only wrote on Discord, brought over with a server: he is a row among the members and was never here.
  const only = await t.hub.twin.createUser({ username: 'discordonly' })
  await t.hub.twin.addGuildMember({ userId: only, guildId: home })
  ws = await open(owner, owner.tailscaleLogin, told)
}, 60_000)

afterAll(async () => {
  ws?.terminate()
  await t?.cleanup()
})

test('the look: who may be chosen, what is in it, and a private thread refused', async () => {
  const a = await thread(plans, 'one')
  await post(a, 'more')
  await t.hub.twin.prisma.channel.create({ data: { id: '9001', guildId: home, type: 12, name: 'secret', parentId: plans } })
  const theirs = await make('theirs', 0)
  await c(`/client/channels/${theirs}/permissions/${home}`, 'PUT', { type: 0, allow: '0', deny: '1024' })
  const look = await c('/client/shares/look', 'POST', { kind: 'category', ids: [area] })
  expect(look.items).toEqual([{ id: plans, name: 'plans', threads: 1, messages: 2, files: 0 }, { id: notes, name: 'notes', threads: 0, messages: 0, files: 0 }])
  // A member who reads all of it already is named so; whoever does not, and whoever only wrote on Discord, is not named.
  expect(look.people).toEqual([{ id: kim.userId, name: 'kim', guest: false, sees: true }])
  expect((await c('/client/shares/look', 'POST', { kind: 'channel', ids: [theirs] })).people).toEqual([])
  expect(await c('/client/shares/look', 'POST', { kind: 'thread', ids: ['9001', a] })).toMatchObject({ items: [{ id: a }], refused: [{ id: '9001', why: 'private' }] })
  expect((await owner.fetch('/client/shares', { method: 'POST', json: { new_name: 'Toni', kind: 'thread', ids: ['9001'], from: 'now', files: false } })).status).toBe(400)
  expect(t.hub.guests.all()).toEqual([])
})

test('what is in it: counted for each, never repeated', async () => {
  await post(notes, 'write to anna@example.org or +44 20 7946 0958, 12 Baker Street, NW1 6XE')
  await t.hub.twin.simulateUserMessage({ channelId: notes, userId: t.config.ownerUserId, content: 'DB_PASSWORD=hunter22long and Kim said so, kim again' })
  const r = await owner.fetch('/client/shares/found', { method: 'POST', json: { kind: 'category', ids: [area] } }), text = await r.text()
  expect(JSON.parse(text).items).toEqual([{ id: plans, keys: 0, places: 0, friends: 0, names: [] }, { id: notes, keys: 1, places: 4, friends: 2, names: ['kim'] }])
  expect(text).not.toMatch(/hunter22|anna|Baker/)
})

let toni = { id: '', name: '', code: '' }, his: TestDevice
const heard: any[] = []
test('Someone new and the share are one act: made together, or nobody is left behind', async () => {
  for (const bad of [{ ids: ['404'] }, { ids: [plans], from: 'then' }, { ids: [plans], files: 'yes' }, { ids: [] }, { new_name: ' ' }]) expect((await owner.fetch('/client/shares', { method: 'POST', json: { new_name: 'Toni', kind: 'channel', ids: [plans], from: 'now', files: false, ...bad } })).status).toBeGreaterThanOrEqual(400)
  expect(t.hub.guests.all()).toEqual([])
  const made = await c('/client/shares', 'POST', { new_name: 'Toni', kind: 'category', ids: [plans], category_id: area, from: 'start', files: false })
  // Named when the device he was invited on is signed out.
  expect((await c('/client/devices', 'GET')).devices.find((d: any) => d.current).invited).toContain('Toni')
  toni = made.person
  expect(made).toMatchObject({ shares: [expect.any(String)], person: { name: 'Toni', code: expect.stringMatching(/^\w{10}$/) } })
  expect(made.person.expires_at - Date.now()).toBeGreaterThan(23 * 3600_000)
  expect(await c(`/client/people/${toni.id}/shares`, 'GET')).toMatchObject({ devices: [], last_seen: null, code: { expires_at: expect.any(Number) } })
  told.length = 0
  his = await signIn(toni, 'toni@example.org')
  await waitFor(() => told.some((e) => e.t === 'PERSON_SHARES' && e.d.user_id === toni.id))
  await open(his, 'toni@example.org', heard)
  expect(await reads(his)).toEqual(['one', 'plans'])
  const page = await c(`/client/people/${toni.id}/shares`, 'GET')
  expect(page.devices).toHaveLength(1)
  expect(page).not.toHaveProperty('code')
  expect(page.shares).toEqual([{ id: made.shares[0], kind: 'category', guild_id: home, files: false, from: null, name: 'Work', in: null, count: 1, of: 2 }])
  // He stands among the owner's people with his mark, and in nobody else's.
  expect((await c('/client/state', 'GET')).users.find((u: any) => u.id === toni.id)).toMatchObject({ guest: true })
  expect(JSON.stringify(await kim.device.json('/client/state'))).not.toContain(toni.id)
})

test('what is made later stays shut and is asked about once; what he left out is not asked about', async () => {
  told.length = 0
  const two = await thread(plans, 'two'), three = await thread(plans, 'three'), more = await make('more', 0, area)
  await thread(notes, 'beside')
  await waitFor(() => told.filter((e) => e.t === 'PERSON_SHARES').length >= 3)
  expect(await reads(his)).toEqual(['one', 'plans'])
  expect((await his.fetch(`/client/channels/${two}/messages`)).status).toBe(404)
  const later = async () => (await c(`/client/people/${toni.id}/shares`, 'GET')).later.map((x: any) => x.name).sort()
  expect(await later()).toEqual(['more', 'three', 'two'])
  heard.length = 0
  expect(await c(`/client/people/${toni.id}/later`, 'POST', { yes: [two, more, notes, '9001'], no: [three] })).toEqual({ yes: expect.arrayContaining([two, more]), no: [three] })
  await waitFor(() => heard.some((e) => e.t === 'ACCESS_CHANGED'))
  expect(await reads(his)).toEqual(['more', 'one', 'plans', 'two'])
  expect(await later()).toEqual([])
  expect(await c(`/client/people/${toni.id}/later`, 'POST', { yes: [three], no: [] })).toEqual({ yes: [], no: [] })
  expect(await reads(his)).not.toContain('three')
})

test('a thread shared by itself follows the new choice, and stopping it gives nothing back by another way', async () => {
  const one = (await his.json('/client/state')).threads.find((x: any) => x.name === 'one').id
  const { shares: [id] } = await c('/client/shares', 'POST', { user_id: toni.id, kind: 'thread', ids: [one], from: 'now', files: true })
  expect((await his.json(`/client/channels/${one}/messages`)).messages).toEqual([])
  expect((await c('/client/shares/readers', 'GET'))[one]).toEqual([{ user_id: toni.id, name: 'Toni', share: id }])
  const { undo, undo_ms } = await c(`/client/shares/${id}`, 'DELETE')
  expect(undo_ms).toBe(10_000)
  expect(await reads(his)).toEqual(['more', 'plans', 'two'])
  expect((await his.fetch(`/client/channels/${one}/messages`)).status).toBe(404)
  await c(`/client/shares/undo/${undo}`)
  expect((await his.json(`/client/channels/${one}/messages`)).messages).toEqual([])
  expect((await owner.fetch(`/client/shares/undo/${undo}`, { method: 'POST' })).status).toBe(410)
})

test('"from now on" shows nothing from before, also after a clock that was hours ahead', async () => {
  idsAfter(snowflakeAt(Date.now() + 5 * 3600_000))
  try {
    const one = await thread(notes, 'ahead')
    await post(one, 'before he came')
    await c('/client/shares', 'POST', { user_id: toni.id, kind: 'thread', ids: [one], from: 'now', files: false })
    await post(one, 'since he is here')
    expect((await his.json(`/client/channels/${one}/messages`)).messages.map((m: any) => m.content)).toEqual(['since he is here'])
  } finally { idsAfter(null) }
})

test('one of several goes alone, its Undo brings it back as it was, and after ten seconds it is too late', async () => {
  const [a, b] = [await thread(notes, 'a'), await thread(notes, 'b')]
  const { shares: [id] } = await c('/client/shares', 'POST', { user_id: toni.id, kind: 'thread', ids: [a, b], from: 'start', files: false })
  expect((await c(`/client/people/${toni.id}/shares`, 'GET')).shares.find((s: any) => s.id === id)).toMatchObject({ kind: 'thread', name: '2 threads', in: 'notes', items: [{ id: a, name: 'a' }, { id: b, name: 'b' }] })
  expect((await owner.fetch(`/client/shares/${id}?only=${plans}`, { method: 'DELETE' })).status).toBe(404)
  const { undo } = await c(`/client/shares/${id}?only=${a}`, 'DELETE')
  expect(await reads(his)).toEqual(expect.arrayContaining(['b']))
  expect(await reads(his)).not.toContain('a')
  await c(`/client/shares/undo/${undo}`)
  expect(await reads(his)).toEqual(expect.arrayContaining(['a', 'b']))
  const again = await c(`/client/shares/${id}`, 'DELETE')
  const real = Date.now
  vi.spyOn(Date, 'now').mockImplementation(() => real() + 10_001)
  expect((await owner.fetch(`/client/shares/undo/${again.undo}`, { method: 'POST' })).status).toBe(410)
  vi.restoreAllMocks()
  expect(await reads(his)).not.toContain('b')
})

test('Undo opens what that one press closed, not what he stopped beside it, and the line stands where it stood', async () => {
  // Undo holds for ten seconds: here they do not run out on a busy computer.
  const real = Date.now, at = real()
  vi.spyOn(Date, 'now').mockImplementation(() => at + Math.floor((real() - at) / 100))
  const ids = [await thread(notes, 'u1'), await thread(notes, 'u2'), await thread(notes, 'u3')]
  const { shares: [id] } = await c('/client/shares', 'POST', { user_id: toni.id, kind: 'thread', ids, from: 'start', files: false })
  const mine = async () => (await reads(his)).filter((name: string) => /^u\d$/.test(name)).sort()
  const lines = async () => (await c(`/client/people/${toni.id}/shares`, 'GET')).shares.map((s: any) => s.id)
  const before = await lines()
  const first = await c(`/client/shares/${id}?only=${ids[0]}`, 'DELETE'), second = await c(`/client/shares/${id}?only=${ids[1]}`, 'DELETE')
  // One thread is left: the page still has the line it stands in, for the Undo of the others.
  expect((await c(`/client/people/${toni.id}/shares`, 'GET')).shares.find((s: any) => s.id === id)).toMatchObject({ items: [{ id: ids[2], name: 'u3' }] })
  await c(`/client/shares/undo/${first.undo}`)
  expect(await mine()).toEqual(['u1', 'u3'])
  const all = await c(`/client/shares/${id}`, 'DELETE')
  expect(await mine()).toEqual([])
  await c(`/client/shares/undo/${second.undo}`)
  expect(await mine()).toEqual(['u2'])
  await c(`/client/shares/undo/${all.undo}`)
  expect(await mine()).toEqual(['u1', 'u2', 'u3'])
  expect(await lines()).toEqual(before)
  vi.restoreAllMocks()
  await c(`/client/shares/${id}`, 'DELETE')
})

test('two guests are apart: one learns nothing of the other, not even that there is one', async () => {
  const { person } = await c('/client/shares', 'POST', { new_name: 'Sam Smith', kind: 'channel', ids: [notes], from: 'start', files: false })
  const sam = await signIn(person, 'sam@example.org')
  const said = JSON.stringify(await his.json('/client/state'))
  expect(said).not.toContain(person.id)
  expect(JSON.stringify(await sam.json('/client/state'))).not.toContain(toni.id)
  expect((await c('/client/shares/look', 'POST', { kind: 'channel', ids: [notes] })).people.map((p: any) => [p.name, p.sees])).toEqual([['Sam Smith', true], ['Toni', false], ['kim', true]])
})

test('all of it is the owner\'s alone, and does not exist while the switch is off', async () => {
  const asks: Array<[string, string]> = [['POST', '/client/shares/look'], ['POST', '/client/shares/found'], ['POST', '/client/shares'], ['GET', '/client/shares/readers'], ['DELETE', '/client/shares/x'], ['POST', '/client/shares/undo/x'], ['GET', `/client/people/${toni.id}/shares`], ['POST', `/client/people/${toni.id}/later`]]
  for (const [method, path] of asks) for (const d of [kim.device, his]) expect([path, (await d.fetch(path, { method, ...(method !== 'GET' && { json: { kind: 'channel', ids: [plans] } }) })).status]).toEqual([path, 404])
  expect((await kim.device.json('/client/state')).features).not.toContain('guests-v1')
  expect((await c('/client/state', 'GET')).features).toContain('guests-v1')
  t.config.guests = undefined
  for (const [method, path] of asks) expect([path, (await owner.fetch(path, { method, ...(method !== 'GET' && { json: { kind: 'channel', ids: [plans] } }) })).status]).toEqual([path, 404])
  expect((await c('/client/state', 'GET')).features).not.toContain('guests-v1')
  t.config.guests = true
})

test('a member\'s rights are the same with a guest beside him', async () => {
  const before = await reads(kim.device)
  const { person, shares: [id] } = await c('/client/shares', 'POST', { new_name: 'Robin', kind: 'category', ids: [plans, notes], category_id: area, from: 'start', files: true })
  expect(await reads(kim.device)).toEqual(before)
  await c(`/client/shares/${id}`, 'DELETE')
  await c(`/client/people/${person.id}/end`)
  expect(await reads(kim.device)).toEqual(before)
  expect((await kim.device.fetch(`/client/channels/${plans}/messages`)).status).toBe(200)
})

test('End access: signed out everywhere, also a window that is open and a code not used; Undo gives the shares back', async () => {
  const window = await open(his, 'toni@example.org', [])
  const closed = new Promise((r) => window.once('close', r))
  const had = (await c(`/client/people/${toni.id}/shares`, 'GET')).shares
  const code = await t.hub.store.createPairing('second', { userId: toni.id })
  const ended = await c(`/client/people/${toni.id}/end`)
  expect(ended).toMatchObject({ guest: true, tailscale: true, already: false, undo_ms: expect.any(Number) })
  expect(ended.steps.map((s: any) => [s.step, s.ok, s.count])).toEqual([['servers', true, had.length], ['sign-out', true, 1], ['account', true, 1]])
  await closed
  expect((await his.fetch('/client/state')).status).toBeGreaterThanOrEqual(401)
  expect(await t.hub.store.findPairing(code)).toBeNull()
  expect((await owner.fetch(`/client/people/${toni.id}/shares`)).status).toBe(404)
  expect((await owner.fetch('/client/shares', { method: 'POST', json: { user_id: toni.id, kind: 'channel', ids: [plans], from: 'now', files: false } })).status).toBe(404)
  // Whatever comes, he is no member: his mark stays, read from the disk as well.
  await t.hub.guests.load()
  expect(t.hub.guests.is(toni.id)).toBe(true)
  await c(`/client/people/${toni.id}/end/undo`)
  expect((await c(`/client/people/${toni.id}/shares`, 'GET')).shares).toEqual(had)
  // His devices are signed out; a new code lets him in again, for a day.
  expect(await c(`/client/users/${toni.id}/welcome`)).toMatchObject({ code: expect.any(String), expires_at: expect.any(Number) })
})

test('his app was off when it was taken away: at its next connection it is told to read anew', async () => {
  const { person, shares: [id] } = await c('/client/shares', 'POST', { new_name: 'Alex', kind: 'channel', ids: [notes], from: 'start', files: false })
  const alex = await signIn(person, 'alex@example.org')
  const first = (await alex.json('/client/state')).history.instance
  await c(`/client/shares/${id}`, 'DELETE')
  const frames: any[] = []
  const s = await open(alex, 'alex@example.org', frames)
  await waitFor(() => frames.some((e) => e.t === 'ACCESS_CHANGED'))
  const state = await alex.json('/client/state')
  expect([state.channels, state.threads, state.frames, state.guilds]).toEqual([[], [], [], []])
  expect(state.history.instance).not.toBe(first)
  s.terminate()
})

test('the names of others are found in every script, and not inside other words', async () => {
  const abroad = await make('abroad', 0)
  for (const [username, globalName] of [['lin', '小林'], ['minsu', '민수'], ['zoe', 'Zoë'], ['ali', 'علي'], ['li', 'Li'], ['anya', 'Аня']] as const) await t.hub.twin.prisma.user.update({ where: { id: (await memberDevice(t.hub, username)).userId }, data: { globalName } })
  await post(abroad, '请问小林明天来吗？민수님도 와요. Zoe, zoë and علي too, Аня!')
  await post(abroad, 'تعليم, Таня, the lineup, a zoetrope and a list')
  const { items: [found] } = await c('/client/shares/found', 'POST', { kind: 'channel', ids: [abroad] })
  expect(found).toMatchObject({ friends: 6, names: expect.arrayContaining(['小林', '민수', 'Zoë', 'علي', 'Аня']) })
  expect(found.names).toHaveLength(5)
})
