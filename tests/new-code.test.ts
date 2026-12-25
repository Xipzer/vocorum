// A code for someone's next device. Every one the hub hands out for another device carries the ways in that Add a
// device shows (the app's camera, any browser, the hub's name for the app). And it can be had again for whoever is
// signed in nowhere, or has lost what he was signed in on: a friend who was ended or whose phone is gone was stuck
// behind "That username is taken".
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { initHub, readSecret } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { memberDevice, pairedDevice, startTestHub, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub, owner: TestDevice, G: string

beforeAll(async () => {
  t = await startTestHub()
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web` })
  await hub.start()
  owner = await pairedDevice(hub, 'desk')
  G = config.guildId
}, 60_000)
afterAll(async () => {
  await hub.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const post = (device: TestDevice, path: string, json: unknown = {}) => device.fetch(path, { method: 'POST', json })
const invite = (json: unknown) => owner.json(`/client/guilds/${G}/invites`, { method: 'POST', json })
const ways = (code: string) => ({ hub: { name: 'hub.home.arpa', short: hub.privateListener!.shortName }, link: hub.privateListener!.pairingLinks(code).setup })
const signsIn = async (login: string, code: string) => {
  const device = new TestDevice(hub, { 'tailscale-user-login': login })
  await device.pair(code)
  return (await device.json('/client/state')).me.id
}

test('an invite and a welcome carry the ways in of Add a device', async () => {
  const sam = await invite({ username: 'sam' })
  expect(sam.ways).toEqual(ways(sam.code))
  expect(new URL(sam.ways.link).searchParams.get('code')).toBe(sam.code)
  const again = await owner.json(`/client/users/${sam.user.id}/welcome`, { method: 'POST', json: {} })
  expect(again.ways).toEqual(ways(again.code))
})

test('an ended friend is taken back with a code at once, and his old device stays out', async () => {
  const rob = await memberDevice(hub, 'rob')
  await owner.json(`/client/people/${rob.userId}/end`, { method: 'POST', json: {} })
  // His name typed for someone new: the hub knows him, and says so to the owner alone.
  const typed = await post(owner, `/client/guilds/${G}/invites`, { username: 'rob' })
  expect([typed.status, await typed.json()]).toEqual([409, expect.objectContaining({ reason: 'known', user: { id: rob.userId, name: 'rob' } })])
  const kay = await memberDevice(hub, 'kay')
  const role = await hub.twin.createRole({ guildId: G, name: 'hosts', permissions: String(P.MANAGE_GUILD) })
  await owner.json(`/client/guilds/${G}/members/${kay.userId}/roles`, { method: 'PUT', json: { roles: [role.id] } })
  const asked = await post(kay.device, `/client/guilds/${G}/invites`, { username: 'rob' })
  expect([asked.status, await asked.json()]).toEqual([409, { error: 'That username is taken' }])
  expect((await post(kay.device, `/client/guilds/${G}/invites`, { user_id: rob.userId })).status).toBe(404)
  // In no server a code would open an empty hub.
  expect((await post(owner, `/client/users/${rob.userId}/welcome`)).status).toBe(409)
  const back = await invite({ user_id: rob.userId })
  expect(back).toMatchObject({ user: { id: rob.userId }, code: expect.stringMatching(/^[A-Z0-9]{10}$/), ways: ways(back.code) })
  expect((await rob.device.fetch('/client/state')).status).not.toBe(200)
  await hub.store.setProfile(rob.userId, { tailscaleLogin: 'rob@example.test' })
  await hub.refreshLogins()
  expect(await signsIn('rob@example.test', back.code)).toBe(rob.userId)
})

for (const how of ['ended', 'removed'] as const) test(`whoever is ${how} and invited again comes back with nothing of before`, async () => {
  const name = `lee.${how}`, { userId, device } = await memberDevice(hub, name)
  const role = await hub.twin.createRole({ guildId: G, name: `crew ${how}`, permissions: String(P.MANAGE_CHANNELS) })
  const roles = async () => (await owner.json('/client/state')).members[G].find((m: any) => m.user_id === userId)?.roles
  await owner.json(`/client/guilds/${G}/members/${userId}/roles`, { method: 'PUT', json: { roles: [role.id] } })
  const channel = (await owner.json(`/client/guilds/${G}/channels`, { method: 'POST', json: { name: `closed-${how}`, type: 0 } })).id
  await hub.store.setOverwrite(channel, { id: G, type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) })
  await hub.store.setOverwrite(channel, { id: userId, type: 1, allow: String(P.VIEW_CHANNEL), deny: '0' })
  hub.access.invalidate()
  const kept = (await owner.json(`/client/guilds/${G}/channels`, { method: 'POST', json: { name: `not-for-them-${how}`, type: 0 } })).id
  await hub.store.setOverwrite(kept, { id: userId, type: 1, allow: String(P.MANAGE_CHANNELS), deny: String(P.VIEW_CHANNEL) })
  hub.access.invalidate()
  const sees = async (d: TestDevice) => (await d.json('/client/state')).channels.filter((c: any) => [channel, kept].includes(c.id)).map((c: any) => c.id)
  expect([await roles(), await sees(device)]).toEqual([[role.id], [channel]])
  if (how === 'ended') {
    await owner.json(`/client/people/${userId}/end`, { method: 'POST', json: {} })
    expect((await owner.json(`/client/people/${userId}/end`, { method: 'POST', json: {} })).already).toBe(true)
  }
  else await owner.json(`/client/guilds/${G}/members/${userId}`, { method: 'DELETE' })
  const typed = await (await post(owner, `/client/guilds/${G}/invites`, { username: name })).json() as any
  expect(typed).toMatchObject({ reason: 'known', user: { id: userId } })
  const { code } = await invite({ user_id: userId })
  // The device of before: neither its session nor its passkey.
  expect((await device.fetch('/client/state')).status).not.toBe(200)
  await hub.store.setProfile(userId, { tailscaleLogin: `${name}@example.test` })
  await hub.refreshLogins()
  await expect(device.login()).rejects.toThrow()
  const next = new TestDevice(hub, { 'tailscale-user-login': `${name}@example.test` })
  await next.pair(code)
  expect([(await next.json('/client/state')).me.id, await roles(), await sees(next)]).toEqual([userId, [], []])
})

test('a code that ran out: the name typed again finds the person; not while the code is open, nor a bot or the owner', async () => {
  const taken = async (username: string) => (await (await post(owner, `/client/guilds/${G}/invites`, { username })).json() as any).reason ?? 'taken'
  const alex = await invite({ username: 'alex' })
  expect(await taken('alex')).toBe('taken')
  await hub.store.db.execute({ sql: 'UPDATE pairings SET expires_at = 1 WHERE user_id = ?', args: [alex.user.id] })
  expect(await taken('alex')).toBe('known')
  const again = await invite({ user_id: alex.user.id })
  expect([again.user.id, again.code === alex.code]).toEqual([alex.user.id, false])
  const { ownerUserId, botUserId } = hub.options.config
  for (const [id, username] of [[ownerUserId, 'the.owner'], [botUserId, 'the.bot']] as const) {
    await hub.twin.prisma.user.update({ where: { id }, data: { username } })
    expect(await taken(username)).toBe('taken')
  }
})

test('someone still signed in: the hub says on how many devices, and a new code takes their place', async () => {
  const una = await memberDevice(hub, 'una')
  const refused = await post(owner, `/client/users/${una.userId}/welcome`)
  expect([refused.status, await refused.json()]).toEqual([409, expect.objectContaining({ reason: 'signed-in', devices: 1 })])
  expect((await una.device.fetch('/client/state')).status).toBe(200)
  const { code } = await owner.json(`/client/users/${una.userId}/welcome`, { method: 'POST', json: { again: true } })
  expect((await una.device.fetch('/client/state')).status).not.toBe(200)
  expect(await signsIn('una@example.test', code)).toBe(una.userId)
  // Added to a further server while signed in: nothing to send, and his device stays.
  const kit = await memberDevice(hub, 'kit')
  const other = (await owner.json('/client/guilds', { method: 'POST', json: { name: 'Studio' } })).id
  expect(await owner.json(`/client/guilds/${other}/invites`, { method: 'POST', json: { user_id: kit.userId } })).toMatchObject({ code: null })
  expect((await kit.device.fetch('/client/state')).status).toBe(200)
})

test('only the owner gets one for somebody else, and never for himself', async () => {
  const kim = await memberDevice(hub, 'kim')
  const lou = await invite({ username: 'lou' })
  for (const again of [false, true]) expect((await post(kim.device, `/client/users/${lou.user.id}/welcome`, { again })).status).toBe(403)
  expect((await post(owner, `/client/users/${owner && hub.options.config.ownerUserId}/welcome`, { again: true })).status).toBe(409)
  expect((await owner.fetch('/client/state')).status).toBe(200)
})

test('an invite asked for by an agent shows neither its code nor the link with it to the agent', async () => {
  const token = readSecret(t.paths.adminToken)
  const admin = async (method: string, route: string, body?: unknown) => (await fetch(`http://127.0.0.1:${hub.port}${route}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) })).json() as any
  const { id } = await admin('POST', '/admin/requests', { method: 'POST', route: `/client/guilds/${G}/invites`, body: { username: 'max' }, reason: 'sample', origin: 'fixture' })
  const { challengeId, options } = await owner.json(`/client/requests/${id}/approve/options`, { method: 'POST', json: {} })
  await owner.json(`/client/requests/${id}/approve`, { method: 'POST', json: { challengeId, response: owner.authenticator.authenticate(options, owner.origin) } })
  const mine = (await owner.json('/client/requests')).requests?.find((r: any) => r.id === id) ?? (await owner.json('/client/requests')).find((r: any) => r.id === id)
  expect(mine.result.ways).toEqual(ways(mine.result.code))
  const all = JSON.stringify(await admin('GET', '/admin/requests'))
  expect(all).toContain(id)
  expect(all).not.toContain(mine.result.code)
})

test('a guest: his code carries the ways in too, he gets a new one while he has a share, and no invite makes him a member', async () => {
  hub.options.config.guests = true
  const channel = (await owner.json('/client/state')).channels.find((c: any) => c.type === 0).id
  const { shares: [share], person } = await owner.json('/client/shares', { method: 'POST', json: { new_name: 'Ada', kind: 'channel', ids: [channel], from: 'now', files: false } })
  expect(person.ways).toEqual(ways(person.code))
  await hub.store.setProfile(person.id, { tailscaleLogin: 'ada@example.test' })
  await hub.refreshLogins()
  const phone = new TestDevice(hub, { 'tailscale-user-login': 'ada@example.test' })
  await phone.pair(person.code)
  const reads = async (d: TestDevice) => { const s = await d.json('/client/state'); return [s.me.id, s.guest, s.channels.filter((c: any) => c.type === 0).map((c: any) => c.id)] }
  expect(await reads(phone)).toEqual([person.id, true, [channel]])
  expect((await post(owner, `/client/users/${person.id}/welcome`)).status).toBe(409)
  const again = await owner.json(`/client/users/${person.id}/welcome`, { method: 'POST', json: { again: true } })
  expect(again.ways).toEqual(ways(again.code))
  // The phone he lost is out, with its passkey; the next one reads what he read, and nothing had to be shared again.
  expect((await phone.fetch('/client/state')).status).not.toBe(200)
  await expect(phone.login()).rejects.toThrow()
  const next = new TestDevice(hub, { 'tailscale-user-login': 'ada@example.test' })
  await next.pair(again.code)
  expect(await reads(next)).toEqual([person.id, true, [channel]])
  expect((await post(owner, `/client/guilds/${G}/invites`, { user_id: person.id })).status).toBe(404)
  const typed = await post(owner, `/client/guilds/${G}/invites`, { username: 'ada' })
  expect([typed.status, await typed.json()]).toEqual([409, { error: 'That username is taken' }])
  expect(await hub.twin.prisma.guildMember.count({ where: { userId: person.id } })).toBe(0)
  expect(share).toBeTruthy()
  // Ended: no code brings him back, only a share does.
  await owner.json(`/client/people/${person.id}/end`, { method: 'POST', json: {} })
  expect((await post(owner, `/client/users/${person.id}/welcome`, { again: true })).status).toBe(404)
})

test('Log Out leaves the device its passkey: it signs in again without a code', async () => {
  const pat = await memberDevice(hub, 'pat')
  await post(pat.device, '/client/auth/logout')
  expect((await pat.device.fetch('/client/state')).status).not.toBe(200)
  await pat.device.login()
  expect((await pat.device.json('/client/state')).me.id).toBe(pat.userId)
})

test('a device that is signed out: its codes for his own devices end, and who was invited on it is named and may still come', async () => {
  const phone = await pairedDevice(hub, 'phone'), of = async () => (await owner.json('/client/devices')).devices.find((d: any) => d.name === 'phone')
  const by = (username: string) => phone.json(`/client/guilds/${G}/invites`, { method: 'POST', json: { username, global_name: username.toUpperCase() } })
  const comes = async (who: { user: { id: string }; code: string }, login: string) => { await hub.store.setProfile(who.user.id, { tailscaleLogin: login }); await hub.refreshLogins(); return signsIn(login, who.code) }
  const mine = await phone.json('/client/devices/pair', { method: 'POST', json: { name: 'other' } })
  expect((await of()).invited).toBeUndefined()
  const [ann, bea, cid, dan] = [await by('ann'), await by('bea'), await by('cid'), await by('dan')]
  await comes(bea, 'bea@example.test')
  // Too late, and one who came and was removed again.
  await hub.store.db.execute({ sql: 'UPDATE pairings SET expires_at = 1 WHERE user_id = ?', args: [cid.user.id] })
  await comes(dan, 'dan@example.test')
  await owner.json(`/client/people/${dan.user.id}/end`, { method: 'POST', json: {} })
  expect((await of()).invited).toEqual(['ANN', 'BEA'])
  // She is still in, on another device than the one she came with.
  const [first] = (await hub.store.listDevices()).filter((d) => d.userId === bea.user.id)
  await hub.store.createDevice('second', bea.user.id)
  await hub.store.revokeDevice(first!.id)
  expect((await of()).invited).toEqual(['ANN', 'BEA'])
  // Only on the one it was, and for nobody else to read.
  expect((await owner.json('/client/devices')).devices.filter((d: any) => d.invited && d.name !== 'phone' && d.invited.some((n: string) => /ANN|BEA/.test(n)))).toEqual([])
  const id = (await of()).id
  expect((await owner.fetch(`/client/devices/${id}`, { method: 'DELETE' })).status).toBe(200)
  await expect(new TestDevice(hub).pair(mine.code)).rejects.toThrow()
  expect(await comes(ann, 'ann@example.test')).toBe(ann.user.id)
  // The browser on the hub's own computer is a device that bears the owner's number; his codes bear none.
  const local = await hub.store.createDevice('This computer', hub.options.config.ownerUserId)
  const { code } = await hub.store.createDevicePairing('', { madeBy: local.id })
  await hub.store.revokeDevice(local.id)
  await expect(new TestDevice(hub).pair(code)).rejects.toThrow()
})
