// Who may do a Dock act and with whose press (dock-protocol.md 6e, Reviewer 22 Dec 15:50): the store's key at the hub,
// the mark "may confirm for others", and a confirm given on another device.
import crypto from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { DockStore } from '../src/dock.ts'
import { markConfirmer } from '../src/dock-confirm.ts'
import { makeLink } from '../src/dock-listener.ts'
import { openSqlite } from '../src/sqlite.ts'
import { outsideWriters } from '../src/switch-fence.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let phone: TestDevice
let phoneId: string
beforeAll(() => void (process.env['VOCORUM_DOCK'] = '1'))
afterAll(() => void delete process.env['VOCORUM_DOCK'])
beforeEach(async () => {
  t = await startTestHub()
  ;({ device: phone, id: phoneId } = await paired('phone'))
  await markConfirmer(t.hub.dock!, phoneId, null)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await t.cleanup()
})

const random = () => crypto.randomBytes(16).toString('base64url')
const crateId = () => crypto.randomBytes(32).toString('base64url')
async function paired(name: string) {
  const device = await pairedDevice(t.hub, name)
  return { device, id: (await t.hub.store.listDevices()).find((d) => d.name === name)!.id }
}
const post = (d: { fetch: TestDevice['fetch'] }, url: string, json: unknown = {}) => d.fetch(url, { method: 'POST', json })
const read = async (r: Response | Promise<Response>): Promise<Record<string, any>> => { const x = await r; return { ...((await x.json()) as object), status: x.status } }
async function press(device: TestDevice, json: Record<string, unknown>) {
  const { challengeId, options } = await device.json('/client/docks/passkey', { method: 'POST', json })
  return { challengeId, response: device.authenticator.authenticate(options, device.origin) }
}

// An app with no key behind a user check, as on Linux; with `approval`, one whose key lies in a file.
async function app(name: string, approval = false) {
  const key = crypto.generateKeyPairSync('ed25519')
  const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = ec.publicKey.export({ format: 'jwk' })
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url')
  const call = (url: string, init: { method?: string; json?: unknown; token?: string } = {}) =>
    fetch(`${t.hub.localUrl}${url}`, { method: init.method ?? 'POST', headers: { 'content-type': 'application/json', 'tailscale-user-login': phone.tailscaleLogin, ...(init.token && { authorization: `Bearer ${init.token}` }) }, body: init.json === undefined ? undefined : JSON.stringify(init.json) })
  const { keyId, device } = await read(call('/client/auth/app/register', { json: { code: await t.hub.store.createPairing(name), publicKey: key.publicKey.export({ format: 'jwk' }).x, ...(approval && { approvalKey: point }) } }))
  const { challengeId, challenge } = await read(call('/client/auth/app/challenge', { json: {} }))
  const { APP_LOGIN_PREFIX, APP_APPROVE_PREFIX } = await import('../src/auth.ts')
  const { token } = await read(call('/client/auth/app/login', { json: { challengeId, keyId, signature: crypto.sign(null, Buffer.from(`${APP_LOGIN_PREFIX}\n${challenge}\n${keyId}`), key.privateKey).toString('base64url') } }))
  const fetchAs = (url: string, init: RequestInit & { json?: unknown } = {}) => call(url, { method: init.method ?? 'GET', json: init.json, token })
  const sign = (o: { challengeId: string; challenge: string; purpose: string }) => ({ challengeId: o.challengeId, keyId, signature: crypto.sign('sha256', Buffer.from(`${APP_APPROVE_PREFIX}\n${o.challenge}\n${o.purpose}\n${keyId}`), ec.privateKey).toString('base64url') })
  return { id: device.id as string, fetch: fetchAs as TestDevice['fetch'], sign }
}
type App = Awaited<ReturnType<typeof app>>

// The person takes the request on the phone: types the digits, presses.
async function confirm(device: TestDevice, id: string, digits: string) {
  const options = await read(post(device, `/client/docks/asks/${id}/passkey`, { digits }))
  if (options.status !== 200) return options.status
  return (await post(device, `/client/docks/asks/${id}`, { challengeId: options['challengeId'], response: device.authenticator.authenticate(options['options'], device.origin) })).status
}
const asked = async (from: App, what: Record<string, unknown>) => {
  const a = await read(post(from, '/client/docks/ask', what))
  expect(a.status).toBe(200)
  return a as unknown as { id: string; digits: string }
}

test('a request nobody can answer is refused, and each begin and end is told to the owner, empty', async () => {
  const told: unknown[] = []
  const send = t.hub.events.send.bind(t.hub.events)
  t.hub.events.send = ((event: string, data: unknown, audience: unknown) => {
    if (event === 'DOCK_ASK') told.push([data, audience])
    return send(event as never, data as never, audience as never)
  }) as never
  const linux = await app('linux')
  const begin = () => asked(linux, { for: 'key' })
  const ends: Array<(a: { id: string; digits: string }) => Promise<unknown>> = [
    (a) => confirm(phone, a.id, a.digits),
    (a) => confirm(phone, a.id, a.digits === '10' ? '11' : '10'),
    (a) => phone.fetch(`/client/docks/asks/${a.id}`, { method: 'DELETE' }),
    () => linux.fetch('/client/docks/ask', { method: 'DELETE' }),
  ]
  for (const end of ends) {
    told.length = 0
    const a = await begin()
    expect(told).toEqual([[{}, { hubOwner: true }]])
    await end(a)
    expect(told).toEqual([[{}, { hubOwner: true }], [{}, { hubOwner: true }]])
    expect((await phone.json('/client/docks/asks')).asks).toEqual([])
  }
  // The only one that may is signed out.
  await t.hub.store.revokeDevice(phoneId)
  expect((await post(linux, '/client/docks/ask', { for: 'unlock' })).status).toBe(424)
})

test('the key of a store is made once and opened only with a press of its own each time', async () => {
  const { device: pc } = await paired('pc')
  expect(await pc.json('/client/docks/key')).toEqual({ made: false })
  expect((await post(pc, '/client/docks/key')).status).toBe(400)
  const { key } = await pc.json('/client/docks/key', { method: 'POST', json: await press(pc, { for: 'key' }) })
  expect(Buffer.from(key, 'base64')).toHaveLength(32)
  expect((await post(pc, '/client/docks/key', await press(pc, { for: 'key' }))).status).toBe(409)
  const once = await press(pc, { for: 'unlock' })
  expect(await pc.json('/client/docks/unlock', { method: 'POST', json: once })).toEqual({ key })
  // Within five minutes, without a press, with the same one, or with a press for something else.
  for (const body of [{}, once, await press(pc, { for: 'key' }), await press(pc, { for: 'invite' })]) expect((await post(pc, '/client/docks/unlock', body)).status).toBe(400)
  // Another device of mine has none of it.
  expect(await phone.json('/client/docks/unlock', { method: 'POST', json: await press(phone, { for: 'unlock' }) })).toEqual({ key: null })
})

test('a restored hub has no key, says so, and opening does not make one', async () => {
  const { device: pc } = await paired('pc')
  await pc.json('/client/docks/key', { method: 'POST', json: await press(pc, { for: 'key' }) })
  const rows = JSON.stringify(await t.hub.dock!.backupRows())
  expect(rows).not.toContain('key":"')
  await t.hub.dock!.db.execute('DELETE FROM dock_keys')
  await t.hub.dock!.restoreDocks(JSON.parse(rows))
  expect(await pc.json('/client/docks/unlock', { method: 'POST', json: await press(pc, { for: 'unlock' }) })).toEqual({ key: null })
  expect(await pc.json('/client/docks/key')).toEqual({ made: false })
})

test('signing out a device wipes its key from the file and the WAL, also when a key is all it has', async () => {
  const holds = (raw: Buffer) => ['dock.db', 'dock.db-wal'].map((f) => path.join(t.paths.root, f)).some((f) => fs.existsSync(f) && fs.readFileSync(f).includes(raw))
  for (const way of ['signed out', 'swept'] as const) {
    const { device: pc, id } = await paired(way)
    const { key } = await pc.json('/client/docks/key', { method: 'POST', json: await press(pc, { for: 'key' }) })
    expect(holds(Buffer.from(key, 'base64'))).toBe(true)
    if (way === 'signed out') expect((await phone.fetch(`/client/devices/${id}`, { method: 'DELETE' })).status).toBe(200)
    else await t.hub.dock!.sweepDevices(new Set([phoneId]))
    expect((await t.hub.dock!.db.execute({ sql: 'SELECT 1 FROM dock_keys WHERE device = ?', args: [id] })).rows).toEqual([])
    expect(holds(Buffer.from(key, 'base64'))).toBe(false)
  }
})

test('while something reads the file, a sign-out answers at once and the key leaves the WAL after the reader', async () => {
  const { device: pc, id } = await paired('pc')
  const { key } = await pc.json('/client/docks/key', { method: 'POST', json: await press(pc, { for: 'key' }) })
  const wal = () => fs.readFileSync(path.join(t.paths.root, 'dock.db-wal')).includes(Buffer.from(key, 'base64'))
  const reader = new DatabaseSync(path.join(t.paths.root, 'dock.db'), { readOnly: true })
  reader.exec('BEGIN')
  reader.prepare('SELECT count(*) FROM dock_keys').get()
  const began = performance.now()
  await t.hub.dock!.removeDevice(id)
  expect(performance.now() - began).toBeLessThan(1000)
  expect(wal()).toBe(true)
  // The wait for a lock is as it was.
  expect((await t.hub.dock!.db.execute('PRAGMA busy_timeout')).rows[0]!['timeout']).toBe(5000)
  await new Promise((done) => setTimeout(done, 2500))
  expect(wal()).toBe(true)
  reader.close()
  await waitFor(() => !wal(), { timeout: 5000 })
})

test('after the disk refused a log, nothing is moved from it into the database', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const file = path.join(t.paths.root, 'refused.db')
  const db = openSqlite(file)
  await db.execute('PRAGMA journal_mode = WAL')
  db.flushTogether()
  await db.execute('CREATE TABLE a (n)')
  await db.emptyLog()
  const real = fs.fdatasync
  let left = 1
  const disk = vi.spyOn(fs, 'fdatasync').mockImplementation(((fd: number, done: (error: Error | null) => void) => (left-- > 0 ? void setImmediate(() => done(Object.assign(new Error('EIO'), { code: 'EIO' }))) : real(fd, done))) as typeof fs.fdatasync)
  await db.execute('INSERT INTO a VALUES (1)')
  const [before, log] = [fs.readFileSync(file), fs.readFileSync(`${file}-wal`)]
  expect(log.length).toBeGreaterThan(0)
  // The first flush is refused; later ones succeed and prove nothing.
  for (let i = 0; i < 2; i++) await expect(db.emptyLog()).rejects.toThrow('nothing is saved')
  expect(fs.readFileSync(file).equals(before)).toBe(true)
  expect(fs.readFileSync(`${file}-wal`).equals(log)).toBe(true)
  disk.mockRestore()
  db.close()
})

test('a device paired a moment ago, with its key in a file, confirms for nobody and cannot give itself the mark', async () => {
  const linux = await app('linux')
  const planted = await app('planted', true)
  const a = await asked(linux, { for: 'unlock' })
  expect((await planted.fetch('/client/docks/asks')).status).toBe(403)
  expect((await post(planted, `/client/docks/asks/${a.id}/passkey`, { digits: a.digits })).status).toBe(403)
  expect((await post(planted, `/client/docks/asks/${a.id}`, {})).status).toBe(403)
  const own = await read(post(planted, '/client/docks/passkey', { for: 'confirmer', device: planted.id }))
  expect((await post(planted, '/client/docks/confirmers', { device: planted.id, ...planted.sign(own as never) })).status).toBe(403)
  // Nor by asking a device that may.
  expect((await post(linux, '/client/docks/ask', { for: 'confirmer', device: planted.id })).status).toBe(400)
  expect((await phone.json('/client/docks/confirmers')).confirmers.map((c: { device: string }) => c.device)).toEqual([phoneId])
})

test('the mark is given by a press on a device that has it, to one that can confirm, and ends when it is signed out', async () => {
  const { device: tablet, id: tabletId } = await paired('tablet')
  const linux = await app('linux')
  expect((await post(tablet, '/client/docks/confirmers', { device: tabletId, ...(await press(tablet, { for: 'confirmer', device: tabletId })) })).status).toBe(403)
  expect((await post(phone, '/client/docks/confirmers', { device: tabletId })).status).toBe(400)
  expect((await post(phone, '/client/docks/confirmers', { device: tabletId, ...(await press(phone, { for: 'confirmer', device: linux.id })) })).status).toBe(400)
  expect((await post(phone, '/client/docks/confirmers', { device: linux.id, ...(await press(phone, { for: 'confirmer', device: linux.id })) })).status).toBe(409)
  expect((await post(phone, '/client/docks/confirmers', { device: tabletId, ...(await press(phone, { for: 'confirmer', device: tabletId })) })).status).toBe(200)
  // It confirms, and what it confirmed no longer counts once it is signed out.
  const a = await asked(linux, { for: 'unlock' })
  expect(await confirm(tablet, a.id, a.digits)).toBe(200)
  expect((await phone.fetch(`/client/devices/${tabletId}`, { method: 'DELETE' })).status).toBe(200)
  expect((await post(linux, '/client/docks/unlock', { asked: a.id })).status).toBe(403)
  expect((await phone.json('/client/docks/confirmers')).confirmers).toHaveLength(1)
})

test('a Linux computer opens its store with a press on the phone: the digits typed once, the confirm used once', async () => {
  const linux = await app('linux')
  const make = await asked(linux, { for: 'key' })
  expect((await phone.json('/client/docks/asks')).asks).toMatchObject([{ id: make.id, from: { id: linux.id, name: 'linux' }, page: { act: 'key' } }])
  expect(JSON.stringify(await phone.json('/client/docks/asks'))).not.toContain(`"${make.digits}"`)
  // Without the digits there is nothing to press.
  expect((await post(phone, `/client/docks/asks/${make.id}`, {})).status).toBe(409)
  expect((await post(linux, '/client/docks/key', { asked: make.id })).status).toBe(403)
  expect(await confirm(phone, make.id, make.digits)).toBe(200)
  expect(await read(linux.fetch(`/client/docks/ask/${make.id}`))).toMatchObject({ state: 'confirmed' })
  const { key } = await read(post(linux, '/client/docks/key', { asked: make.id }))
  expect((await post(linux, '/client/docks/key', { asked: make.id })).status).toBe(403)
  const unlock = await asked(linux, { for: 'unlock' })
  expect(await confirm(phone, unlock.id, unlock.digits)).toBe(200)
  // Confirmed for the unlock of this computer: nothing else, and no other device.
  expect((await post(await app('other'), '/client/docks/unlock', { asked: unlock.id })).status).toBe(403)
  expect((await post(linux, '/client/docks/own', { dock: `self-${random()}`, asked: unlock.id })).status).toBe(403)
  expect(await read(post(linux, '/client/docks/unlock', { asked: unlock.id }))).toMatchObject({ status: 200, key })
})

test('wrong digits, "that was not me", a new request or two minutes end a request', async () => {
  const linux = await app('linux')
  let a = await asked(linux, { for: 'unlock' })
  expect(await confirm(phone, a.id, a.digits === '10' ? '11' : '10')).toBe(403)
  expect(await confirm(phone, a.id, a.digits)).toBe(404)
  a = await asked(linux, { for: 'unlock' })
  expect((await phone.fetch(`/client/docks/asks/${a.id}`, { method: 'DELETE' })).status).toBe(200)
  expect(await read(linux.fetch(`/client/docks/ask/${a.id}`))).toMatchObject({ state: 'refused' })
  expect(await confirm(phone, a.id, a.digits)).toBe(404)
  const first = await asked(linux, { for: 'unlock' })
  a = await asked(linux, { for: 'unlock' })
  expect(await confirm(phone, first.id, first.digits)).toBe(404)
  expect(await confirm(phone, a.id, a.digits)).toBe(200)
  const now = performance.now()
  vi.spyOn(performance, 'now').mockReturnValue(now + 2 * 60_000 + 1)
  expect((await post(linux, '/client/docks/unlock', { asked: a.id })).status).toBe(403)
  // A device never confirms its own request.
  vi.restoreAllMocks()
  expect((await post(phone, '/client/docks/ask', { for: 'unlock' })).status).toBe(424)
  await markConfirmer(t.hub.dock!, (await paired('tablet')).id, null)
  const own = await phone.json('/client/docks/ask', { method: 'POST', json: { for: 'unlock' } })
  expect((await phone.json('/client/docks/asks')).asks).toEqual([])
  expect(await confirm(phone, own.id, own.digits)).toBe(404)
})

test('adding and repairing: the page names each device as the hub knows it, and a confirm holds for that statement only', async () => {
  const linux = await app('linux')
  const { device: fresh, id: freshId } = await paired('fresh')
  const { device: away, id: awayId } = await paired('away')
  const own = `self-${random()}`
  const group = await asked(linux, { for: 'own' })
  expect(await confirm(phone, group.id, group.digits)).toBe(200)
  expect((await post(linux, '/client/docks/own', { dock: own, asked: group.id })).status).toBe(200)
  await t.hub.dock!.addDevice(own, awayId)
  const [l, f, w] = [crateId(), crateId(), crateId()]
  // Not known yet: nothing to show, so nothing to ask.
  expect((await post(linux, '/client/docks/ask', { for: 'act', docks: [own], action: 'add', devices: [f] })).status).toBe(409)
  // Told once each: his other devices show one that was just set up.
  let news = 0
  const tell = t.hub.dock!.onNews
  t.hub.dock!.onNews = () => (news++, tell())
  for (const [d, id] of [[linux, l], [fresh, f], [away, w]] as const) expect((await post(d, '/client/docks/me', { id })).status).toBe(200)
  for (const [d, id] of [[linux, l], [fresh, f], [away, w]] as const) expect((await post(d, '/client/docks/me', { id })).status).toBe(200)
  expect(news).toBe(3)
  // It cannot take another one's id, and does not add itself under an id of its choice.
  expect((await post(linux, '/client/docks/me', { id: f })).status).toBe(409)
  expect((await post(linux, '/client/docks/ask', { for: 'act', docks: [own], action: 'add', devices: [f] })).status).toBe(409)
  expect((await post(linux, '/client/docks/me', { id: l })).status).toBe(200)
  expect((await post(linux, '/client/docks/ask', { for: 'act', docks: [own], action: 'add', devices: [l] })).status).toBe(409)
  await markConfirmer(t.hub.dock!, freshId, null)
  const add = await asked(linux, { for: 'act', docks: [own], action: 'add', devices: [f] })
  const { asks } = await phone.json('/client/docks/asks')
  expect(asks[0].page).toMatchObject({ act: 'add', docks: [{ own: true }], unknown: 0, devices: [{ id: freshId, name: 'fresh', kind: 'browser', in_dock: false }] })
  expect(Date.now() - asks[0].page.devices[0].signed_in).toBeLessThan(60_000)
  // The new device does not confirm its own adding, mark or not.
  expect((await fresh.json('/client/docks/asks')).asks).toEqual([])
  expect(await confirm(fresh, add.id, add.digits)).toBe(404)
  expect(await confirm(phone, add.id, add.digits)).toBe(200)
  // For another device, another act or another dock it does not count; for this one it does, once.
  for (const other of [{ action: 'add', devices: [w] }, { action: 'remove', devices: [f] }]) expect((await post(linux, '/client/docks/act', { docks: [own], ...other, asked: add.id })).status).toBe(403)
  expect((await post(linux, '/client/docks/act', { docks: [own], action: 'add', devices: [f], asked: add.id })).status).toBe(200)
  expect((await post(linux, '/client/docks/act', { docks: [own], action: 'add', devices: [f], asked: add.id })).status).toBe(403)
  await asked(linux, { for: 'act', docks: [own], action: 'repair', devices: [l, crateId()] })
  const page = (await phone.json('/client/docks/asks')).asks[0].page
  expect(page).toMatchObject({ act: 'repair', unknown: 1, devices: [{ name: 'linux', in_dock: true }], left_out: [{ id: awayId, name: 'away' }] })
})

test('an id two devices claim names neither: the page never shows one device for another', async () => {
  const linux = await app('linux')
  const { device: planted, id: plantedId } = await paired('planted')
  const own = `self-${random()}`
  await t.hub.dock!.createOwn(own, linux.id, async () => true)
  await t.hub.dock!.addDevice(own, phoneId)
  const [l, p] = [crateId(), crateId()]
  expect((await post(linux, '/client/docks/me', { id: l })).status).toBe(200)
  // It says the phone's id before the phone does.
  expect((await post(planted, '/client/docks/me', { id: p })).status).toBe(200)
  expect((await post(phone, '/client/docks/me', { id: p })).status).toBe(409)
  const remove = async () => {
    await asked(linux, { for: 'act', docks: [own], action: 'remove', devices: [p] })
    return (await phone.json('/client/docks/asks')).asks[0].page
  }
  expect(await remove()).toMatchObject({ act: 'remove', devices: [], unknown: 1 })
  expect((await post(linux, '/client/docks/ask', { for: 'act', docks: [own], action: 'add', devices: [p] })).status).toBe(409)
  // Saying it again does not settle it; signing the other one out does.
  expect((await post(planted, '/client/docks/me', { id: p })).status).toBe(409)
  expect((await phone.fetch(`/client/devices/${plantedId}`, { method: 'DELETE' })).status).toBe(200)
  expect(await remove()).toMatchObject({ devices: [{ id: phoneId, name: 'phone', in_dock: true }], unknown: 0 })
})

test('opening a restored group names the devices that have not told, and only a device in it asks', async () => {
  const linux = await app('linux'), other = await app('other')
  const { id: awayId } = await paired('away')
  const own = `self-${random()}`
  await t.hub.dock!.createOwn(own, linux.id, async () => true)
  await t.hub.dock!.addDevice(own, awayId)
  await t.hub.dock!.db.execute("UPDATE docks SET state = 'restored'")
  await t.hub.dock!.db.execute({ sql: 'UPDATE dock_devices SET reported = (device = ?)', args: [linux.id] })
  expect((await post(other, '/client/docks/ask', { for: 'open', dock: own })).status).toBe(404)
  await asked(linux, { for: 'open', dock: own })
  expect((await phone.json('/client/docks/asks')).asks[0].page).toMatchObject({ act: 'open', docks: [{ own: true }], devices: [{ id: awayId, name: 'away', in_dock: true }] })
})

test('the page says which docks an act is for, and when a link also makes the group of my own devices', async () => {
  const linux = await app('linux')
  const [own, friend] = [`self-${random()}`, `d-${random()}`]
  await t.hub.dock!.createOwn(own, linux.id, async () => true)
  await t.hub.dock!.createDock({ id: friend, peerAddress: 'friend.example:4711', peerDockKey: 'k', peerCa: 'ca', role: 'sequencer', firstEpoch: 1 })
  await t.hub.dock!.addDevice(friend, linux.id)
  const page = async (what: Record<string, unknown>) => {
    await asked(linux, what)
    return (await phone.json('/client/docks/asks')).asks[0].page
  }
  // A device this hub does not know is counted beside them.
  const removed = await page({ for: 'act', docks: [own, friend], action: 'remove', devices: [crateId()] })
  expect(removed).toMatchObject({ act: 'remove', unknown: 1, devices: [] })
  expect(removed.docks).toHaveLength(2)
  expect(removed.docks).toEqual(expect.arrayContaining([{ own: true }, { hub: 'friend.example:4711' }]))
  const link = makeLink('new.example:4712', random(), Array(32).fill('AB').join(':'), crypto.randomBytes(32).toString('base64url'))
  expect(await page({ for: 'accept', link })).toEqual({ act: 'accept', hub: 'new.example:4712' })
  expect(await page({ for: 'accept', link, own })).toEqual({ act: 'accept', hub: 'new.example:4712', makes_own: true })
  expect(await page({ for: 'invite' })).toEqual({ act: 'invite' })
  expect(await page({ for: 'invite', own })).toEqual({ act: 'invite', makes_own: true })
})

test('a device in one of two docks is not shown as in them', async () => {
  const linux = await app('linux')
  const { device: tablet, id: tabletId } = await paired('tablet')
  const [one, two] = [`self-${random()}`, `d-${random()}`]
  await t.hub.dock!.createOwn(one, linux.id, async () => true)
  await t.hub.dock!.addDevice(one, tabletId)
  const columns = (await t.hub.dock!.db.execute('PRAGMA table_info(docks)')).rows.map((r) => String(r['name'])).filter((c) => c !== 'id')
  await t.hub.dock!.db.execute({ sql: `INSERT INTO docks (id, ${columns.join(', ')}) SELECT ?, ${columns.join(', ')} FROM docks WHERE id = ?`, args: [two, one] })
  await t.hub.dock!.addDevice(two, linux.id)
  const [l, w] = [crateId(), crateId()]
  await post(linux, '/client/docks/me', { id: l })
  await post(tablet, '/client/docks/me', { id: w })
  await asked(linux, { for: 'act', docks: [one, two], action: 'repair', devices: [l, w] })
  expect((await phone.json('/client/docks/asks')).asks[0].page.devices).toMatchObject([{ name: 'linux', in_dock: true }, { name: 'tablet', in_dock: false }].sort((a, b) => ((a.name === 'linux' ? l : w) < (b.name === 'linux' ? l : w) ? -1 : 1)))
})

test('the command on the hub\'s computer marks a device by its id, and only one that can confirm', async () => {
  const { id } = await paired('ipad')
  const linux = await app('linux')
  const run = (...args: string[]) => execFileSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'dock', ...args], { env: { ...process.env, VOCORUM_DIR: t.paths.root }, encoding: 'utf8', stdio: 'pipe' })
  expect(() => run('confirmer', 'ipad')).toThrow('usage')
  expect(() => run('confirmer', linux.id)).toThrow('to confirm with')
  expect(run('confirmer', id)).toContain('ipad')
  expect((await phone.json('/client/docks/confirmers')).confirmers).toMatchObject([{ device: phoneId }, { device: id, by: null }])
  // Kept over a restart of the store.
  const again = await DockStore.open(path.join(t.paths.root, 'dock.db'))
  expect((await again.db.execute('SELECT device FROM dock_confirmers')).rows).toHaveLength(2)
  again.close()
})

test.runIf(process.platform === 'linux')('the command holds off an update\'s switch for as long as it has dock.db open', async () => {
  const { id } = await paired('ipad')
  const other = new DatabaseSync(path.join(t.paths.root, 'dock.db'))
  // The command waits for this lock with dock.db open and the hub's own database closed again.
  other.exec('BEGIN IMMEDIATE')
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'dock', 'confirmer', id], { env: { ...process.env, VOCORUM_DIR: t.paths.root }, stdio: 'ignore' })
  const ended = new Promise<number | null>((done) => child.on('exit', done))
  const holds = () => fs.readdirSync('/proc/' + child.pid + '/fd').some((fd) => { try { return fs.readlinkSync(`/proc/${child.pid}/fd/${fd}`).endsWith('/dock.db') } catch { return false } })
  await waitFor(() => holds())
  await new Promise((done) => setTimeout(done, 300))
  const during = outsideWriters(t.paths)
  other.exec('ROLLBACK')
  other.close()
  expect(during).toEqual([child.pid])
  expect(await ended).toBe(0)
  expect(outsideWriters(t.paths)).toEqual([])
})
