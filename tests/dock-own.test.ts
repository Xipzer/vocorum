// The group of my own devices at the hub (dock-protocol.md 3.3), and what one stolen device of it can leave behind.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { DockError, DockStore, bodyHash, type Envelope } from '../src/dock.ts'
import { confirmStatement } from '../src/dock-listener.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const cleanup: Array<() => unknown> = []
afterEach(async () => { for (const c of cleanup.splice(0).reverse()) await c() })

const random = () => crypto.randomBytes(16).toString('base64url')
const ownId = () => `self-${random()}`
const folder = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-own-'))
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function opened(dir = folder()) {
  const store = await DockStore.open(path.join(dir, 'dock.db'))
  cleanup.push(() => store.close())
  return store
}
async function docked(...devices: string[]) {
  const store = await opened()
  await store.createDock({ id: 'd1', peerAddress: 'peer.example:1', peerDockKey: 'k', peerCa: 'ca', role: 'sequencer', firstEpoch: 1 })
  for (const d of devices) await store.addDevice('d1', d)
  return store
}
const change = (dock: string, repair: number, epoch: number, label: string, confirm?: string) => {
  const body = Buffer.alloc(256)
  body.writeUInt32BE(Buffer.byteLength(label), 0)
  body.write(label, 4)
  const envelope: Envelope = { v: 1, dock, kind: epoch === -1 ? 'welcome' : 'commit', repair, epoch, to: 'group', nonce: random(), alert: false, body: body.toString('base64'), ...(confirm && { confirm }) }
  return { envelope, taken: { repair, epoch, hash: bodyHash(body) } }
}
const never = 'x'.repeat(43)
const status = (p: Promise<unknown>) => p.then(() => 200, (e: unknown) => (e instanceof DockError ? e.status : -1))

test('what a stolen device told of changes that never were goes with it: its removal and a repair are taken', async () => {
  for (const next of [change('d1', 0, 2, 'removal'), change('d1', 1, -1, 'repair')]) {
    const store = await docked('laptop', 'stolen')
    await store.submit('d1', change('d1', 0, 1, 'a').envelope, { device: 'laptop' })
    await store.reportPosition('d1', 'stolen', { repair: 3000, epoch: 9, hash: never })
    await store.learn('d1', [{ repair: 0, epoch: 2, hash: never }], 'device', 'stolen')
    await store.learn('d1', [1000, 2000, 3000].map((repair) => ({ repair, epoch: -1, hash: never })), 'device', 'stolen')
    // Built upon by itself, it is still its own word only.
    await store.learn('d1', [{ repair: 3000, epoch: 1, hash: never }], 'device', 'stolen')
    await store.removeDevice('stolen')
    expect(await store.submit('d1', next.envelope, { device: 'laptop' })).toEqual({ accepted: true, hash: next.taken.hash })
  }
})

test("a friend's dock restored: the phone tells first, then the other hub, whose list begins with the first Welcome", async () => {
  const all = [1, 2, 3, 4].map((epoch) => change('d1', 0, epoch, `c${epoch}`).taken)
  const [a, b] = [await docked('phone'), await opened()]
  await b.restoreDocks(await a.backupRows())
  await b.learn('d1', all.slice(2), 'device', 'phone')
  await b.learn('d1', [{ repair: 0, epoch: -1, hash: never }, ...all], 'peer')
  expect((await b.list())[0]).toMatchObject({ state: 'open', fault: null })
})

test('restored, a stolen device that tells first does not keep the group shut once it is signed out', async () => {
  const [a, b, own] = [await opened(), await opened(), ownId()]
  await a.createOwn(own, 'laptop', async () => true)
  await a.addDevice(own, 'stolen')
  await b.restoreDocks(await a.backupRows())
  const real = [change(own, 0, 0, 'real').taken]
  await b.learn(own, [{ repair: 0, epoch: 0, hash: never }], 'device', 'stolen')
  expect(await status(b.learn(own, real, 'device', 'laptop'))).toBe(409)
  await b.removeDevice('stolen')
  await b.learn(own, real, 'device', 'laptop')
  expect((await b.list())[0]).toMatchObject({ state: 'open', fault: null })
})

test('what an honest device told stays when it is signed out, once another device or a change of one agrees', async () => {
  const [one, two, three] = [change('d1', 0, 1, 'one'), change('d1', 0, 2, 'two'), change('d1', 0, 3, 'three')]
  const store = await docked('laptop', 'desktop')
  await store.reportPosition('d1', 'laptop', two.taken)
  await store.learn('d1', [one.taken, two.taken], 'device', 'laptop')
  expect(await store.submit('d1', three.envelope, { device: 'desktop' })).toMatchObject({ accepted: true })
  await store.removeDevice('laptop')
  expect(await store.epochList('d1')).toEqual([one.taken, two.taken, three.taken])
  const other = await docked('laptop', 'desktop')
  await other.reportPosition('d1', 'laptop', two.taken)
  for (const d of ['laptop', 'desktop']) await other.learn('d1', [one.taken, two.taken], 'device', d)
  await other.removeDevice('laptop')
  expect(await other.epochList('d1')).toEqual([one.taken, two.taken])
})

test('a dock.db from before the self role keeps its docks and takes a group of my own devices', async () => {
  const dir = folder()
  const before = await opened(dir)
  await before.createDock({ id: 'd1', peerAddress: 'peer.example:1', peerDockKey: 'k', peerCa: 'ca', role: 'follower', firstEpoch: 1 })
  before.close()
  cleanup.pop()
  const old = new DatabaseSync(path.join(dir, 'dock.db'))
  const sql = String(old.prepare("SELECT sql FROM sqlite_master WHERE name = 'docks'").get()!['sql'])
  old.exec(`ALTER TABLE docks RENAME TO was; ${sql.replace(", 'self'", '')}; INSERT INTO docks SELECT * FROM was; DROP TABLE was`)
  expect(String(old.prepare("SELECT sql FROM sqlite_master WHERE name = 'docks'").get()!['sql'])).not.toContain('self')
  old.close()
  const store = await opened(dir)
  await store.createOwn(ownId(), 'laptop', async () => true)
  expect((await store.list()).map((d) => d.role).sort()).toEqual(['follower', 'self'])
})

test('a stolen device that contradicts the others leaves no fault behind once it is signed out', async () => {
  const one = change('d1', 0, 1, 'one')
  const wrong = { repair: 0, epoch: 1, hash: never }
  const says: Array<(store: DockStore) => Promise<unknown>> = [
    (store) => store.reportPosition('d1', 'stolen', wrong),
    async (store) => {
      await store.reportPosition('d1', 'stolen', { repair: 0, epoch: 9, hash: never })
      expect(await status(store.learn('d1', [wrong], 'device', 'stolen'))).toBe(409)
    },
  ]
  for (const say of says) {
    const store = await docked('laptop', 'stolen')
    await store.submit('d1', one.envelope, { device: 'laptop' })
    await say(store)
    await store.removeDevice('stolen')
    expect((await store.list())[0]!.fault).toBeNull()
    expect(await store.submit('d1', change('d1', 0, 2, 'removal').envelope, { device: 'laptop' })).toMatchObject({ accepted: true })
  }
  // Restored, the others told first.
  const [a, b, own] = [await opened(), await opened(), ownId()]
  await a.createOwn(own, 'laptop', async () => true)
  await a.addDevice(own, 'stolen')
  await b.restoreDocks(await a.backupRows())
  await b.learn(own, [{ repair: 0, epoch: 0, hash: one.taken.hash }], 'device', 'laptop')
  expect(await status(b.learn(own, [{ repair: 0, epoch: 0, hash: never }], 'device', 'stolen'))).toBe(409)
  await b.removeDevice('stolen')
  expect((await b.list())[0]).toMatchObject({ state: 'open', fault: null })
})

test("a fault the other hub's list made is not taken back by signing out a device that disagrees too", async () => {
  const store = await docked('laptop', 'phone')
  await store.submit('d1', change('d1', 0, 1, 'one').envelope, { device: 'laptop' })
  expect(await status(store.learn('d1', [{ repair: 0, epoch: 1, hash: never }], 'peer'))).toBe(409)
  await store.reportPosition('d1', 'phone', { repair: 0, epoch: 1, hash: 'y'.repeat(43) })
  await store.removeDevice('phone')
  expect((await store.list())[0]!.fault).toBe('lists differ')
})

test('a repair takes the passkey at the hub too: without it nobody uses up the numbers', async () => {
  process.env['VOCORUM_DOCK'] = '1'
  cleanup.push(() => { delete process.env['VOCORUM_DOCK'] })
  const t = await startTestHub()
  cleanup.push(() => t.cleanup())
  const laptop: TestDevice = await pairedDevice(t.hub, 'laptop')
  const id = (await t.hub.store.listDevices()).find((d) => d.name === 'laptop')!.id
  await t.hub.dock!.createDock({ id: 'd1', peerAddress: 'peer.example:1', peerDockKey: 'k', peerCa: 'ca', role: 'sequencer', firstEpoch: 1 })
  await t.hub.dock!.addDevice('d1', id)
  let turn = 0
  const give = async (envelope: Envelope) => (await laptop.fetch('/client/docks/d1/mail', { method: 'POST', json: { envelope, turn: ++turn } })).status
  expect(await give(change('d1', 1000, -1, 'rubbish').envelope)).toBe(403)
  const { taken } = change('d1', 1, -1, 'repair')
  const said = { dock: 'd1', repair: 1, epoch: 0, commit_hash: taken.hash, action: 'repair', devices: ['mls-a', 'mls-b'] }
  const signature = t.hub.dockListener!.signConfirmation(confirmStatement('d1', 1, 0, taken.hash, 'repair', said.devices))
  // Signed for this one: not for another number, nor for another body.
  expect(await give(change('d1', 2, -1, 'repair', JSON.stringify({ ...said, signature })).envelope)).toBe(403)
  expect(await give(change('d1', 1, -1, 'other', JSON.stringify({ ...said, signature })).envelope)).toBe(403)
  expect(await give(change('d1', 1, -1, 'repair', JSON.stringify({ ...said, signature })).envelope)).toBe(200)
}, 60_000)

test('a device away after a restore: the group opens by the passkey of one that told, naming exactly who did not', async () => {
  const live = await opened()
  const own = ownId()
  await live.createOwn(own, 'laptop', async (d) => d === 'laptop')
  for (const d of ['phone', 'drawer']) await live.addDevice(own, d)
  const back = await opened()
  await back.restoreDocks(await live.backupRows())
  expect(await back.untold(own)).toEqual(['drawer', 'laptop', 'phone'])
  await expect(back.openOwn(own, 'phone', ['drawer', 'laptop'])).rejects.toMatchObject({ status: 409, message: 'Tell your own list first' })
  await back.learn(own, [], 'device', 'phone')
  await back.learn(own, [], 'device', 'laptop')
  // The press named the drawer and the laptop; the laptop told since: press again.
  await expect(back.openOwn(own, 'phone', ['drawer', 'laptop'])).rejects.toMatchObject({ status: 409, message: 'Who has not told changed: press again' })
  await back.openOwn(own, 'phone', await back.untold(own))
  expect((await back.list()).find((d) => d.id === own)?.state).toBe('open')
  await expect(back.openOwn(own, 'phone', [])).rejects.toMatchObject({ status: 409 })
})

describe('at the routes', () => {
  let t: Awaited<ReturnType<typeof startTestHub>>
  let laptop: TestDevice
  let tablet: TestDevice
  let tabletId: string
  const post = (d: TestDevice, p: string, json: unknown) => d.fetch(p, { method: 'POST', json })
  async function passkey(d: TestDevice, json: Record<string, unknown>) {
    const { challengeId, options } = await d.json('/client/docks/passkey', { method: 'POST', json })
    return { challengeId, response: d.authenticator.authenticate(options, d.origin) }
  }
  beforeAll(async () => {
    process.env['VOCORUM_DOCK'] = '1'
    t = await startTestHub()
    laptop = await pairedDevice(t.hub, 'laptop')
    const before = new Set((await t.hub.store.listDevices()).map((d) => d.id))
    tablet = await pairedDevice(t.hub, 'tablet')
    tabletId = (await t.hub.store.listDevices()).find((d) => !before.has(d.id))!.id
  }, 60_000)
  afterAll(async () => {
    delete process.env['VOCORUM_DOCK']
    await t.cleanup()
  })

  test('the first invite makes the group of my own devices with the same press', async () => {
    const own = ownId()
    const plain = await passkey(laptop, { for: 'invite' })
    expect((await post(laptop, '/client/docks', { attempt: 'a', own, ...plain })).status).toBe(400)
    const made = await post(laptop, '/client/docks', { attempt: 'a', own, ...(await passkey(laptop, { for: 'invite', own })) })
    expect(made.status).toBe(200)
    expect(await t.hub.dock!.ownGroup(async (d) => d !== tabletId)).toMatchObject({ id: own })
    // Later invites take no group along; one named again changes nothing.
    expect((await post(laptop, '/client/docks', { attempt: 'b', own: ownId(), ...(await passkey(laptop, { for: 'invite', own: ownId() })) })).status).toBe(400)
  })

  test('the safety code for a new device of mine runs on a line of its own, and a lost answer loses no step', async () => {
    const laptopId = (await t.hub.store.listDevices()).find((d) => d.name === 'laptop' && d.id !== tabletId)!.id
    const [first, second] = [random(), random()]
    const say = async (d: TestDevice, to: string, run: string, body: string) => (await post(d, '/client/docks/own/sas', { to, run, body })).status
    const heard = async (d: TestDevice) => (await d.json('/client/docks/own/sas')).steps
    // The new device cannot start.
    expect(await say(tablet, laptopId, first, 'start')).toBe(409)
    expect(await say(laptop, tabletId, first, 'start')).toBe(200)
    const start = [{ run: first, n: 0, from: laptopId, body: 'start' }]
    expect(await heard(tablet)).toEqual(start)
    expect(await heard(tablet)).toEqual(start)
    expect(await say(tablet, laptopId, first, 'accept')).toBe(200)
    expect(await say(tablet, laptopId, first, 'accept')).toBe(200)
    expect(await heard(laptop)).toEqual([{ run: first, n: 1, from: tabletId, body: 'accept' }])
    expect(await say(laptop, tabletId, first, 'x'.repeat(4097))).toBe(400)
    for (let i = 2; i < 16; i++) expect(await say(laptop, tabletId, first, `s${i}`)).toBe(200)
    expect(await say(laptop, tabletId, first, 'one more')).toBe(429)
    // It did not match: the device in the group starts anew, and nothing of the old run is left or taken.
    expect(await say(laptop, tabletId, second, 'start')).toBe(200)
    expect(await heard(tablet)).toEqual([{ run: second, n: 0, from: laptopId, body: 'start' }])
    expect(await say(tablet, laptopId, first, 'late')).toBe(409)
    expect(await heard(laptop)).toEqual([])
  })

  test('a history copy goes as plain bytes through memory: eight parts ahead, given again, and the new device says where to go on', async () => {
    const laptopId = (await t.hub.store.listDevices()).find((d) => d.name === 'laptop' && d.id !== tabletId)!.id
    const own = (await t.hub.dock!.ownGroup(async (d) => d === laptopId))!.id
    const [id, next] = [random(), random()]
    const part = (n: number) => Buffer.alloc(60 * 1024 + 16, n + 1)
    const put = (d: TestDevice, to: string, copy: string, n: number, body = part(n)) => d.fetch(`/client/docks/own/copy/${to}/${copy}/${n}`, { method: 'PUT', body: new Uint8Array(body) })
    const get = (d: TestDevice, copy: string, n: number) => d.fetch(`/client/docks/own/copy/${copy}/${n}`)
    const bytes = async (r: Response) => Buffer.from(await r.arrayBuffer())
    // Not before the tablet is in the group.
    expect((await put(laptop, tabletId, id, 0)).status).toBe(403)
    await t.hub.dock!.addDevice(own, tabletId)
    expect((await get(tablet, id, 0)).status).toBe(404)
    // A part goes to no other hub, so none starts a look for waiting mail.
    const kick = vi.spyOn(t.hub.dockListener!, 'kick')
    for (let n = 0; n < 9; n++) expect((await put(laptop, tabletId, id, n)).status).toBe(200)
    expect(kick).not.toHaveBeenCalled()
    kick.mockRestore()
    expect(await laptop.json(`/client/docks/own/copy/${id}`)).toEqual({ want: 0, held: [0, 1, 2, 3, 4, 5, 6, 7] })
    // The same bytes, as often as it asks; the sender itself gets none.
    for (let i = 0; i < 2; i++) expect(await bytes(await get(tablet, id, 0))).toEqual(part(0))
    expect((await get(laptop, id, 0)).status).toBe(404)
    // Asking for the third gives up the first two and makes room.
    expect(await bytes(await get(tablet, id, 2))).toEqual(part(2))
    expect(await (await put(laptop, tabletId, id, 8)).json()).toEqual({ want: 2, held: [2, 3, 4, 5, 6, 7, 8] })
    // The tablet lost its file: it asks from the start, nothing is here, and the sender hears it.
    const none = await get(tablet, id, 0)
    expect([none.status, none.headers.get('content-type'), none.headers.get('content-length')]).toEqual([204, null, null])
    expect(await (await put(laptop, tabletId, id, 30)).json()).toEqual({ want: 0, held: [2, 3, 4, 5, 6, 7] })
    expect((await put(laptop, tabletId, id, 0, Buffer.alloc(60 * 1024 + 17))).status).toBe(413)
    // The next dock's copy takes its place; the other way round it is another copy.
    expect((await put(laptop, tabletId, next, 0)).status).toBe(200)
    expect((await get(tablet, id, 2)).status).toBe(404)
    expect((await put(tablet, laptopId, id, 0)).status).toBe(200)
    // Nothing of it in the hub's database.
    const [db] = (await t.hub.dock!['db'].execute({ sql: 'SELECT count(*) AS n FROM dock_mail WHERE dock = ?', args: [own] })).rows
    expect(Number(db!['n'])).toBe(0)
    // Signed out, the tablet's copies are over.
    await t.hub.dock!.removeDevice(tabletId)
    expect((await laptop.fetch(`/client/docks/own/copy/${next}`)).status).toBe(404)
    expect((await laptop.fetch(`/client/docks/own/copy/${id}`)).status).toBe(404)
  })
})

test('a change one device told and then gave the body of stays when that device is signed out: the hub handed it out', async () => {
  const live = await opened()
  const own = ownId()
  await live.createOwn(own, 'laptop', async (d) => d === 'laptop')
  await live.addDevice(own, 'phone')
  const back = await opened()
  await back.restoreDocks(await live.backupRows())
  const [c0, c1, c2, c3, c4] = [0, 1, 2, 3, 4].map((e) => change(own, 0, e, `change ${e}`))
  await back.learn(own, [c0!.taken, c1!.taken, c2!.taken], 'device', 'laptop')
  await back.learn(own, [c0!.taken, c1!.taken], 'device', 'phone')
  expect((await back.list()).find((d) => d.id === own)?.state).toBe('open')
  // The laptop alone knew (0,2); it gives it again with its body, and makes (0,3). The phone gets both.
  expect(await back.submit(own, c2!.envelope, { device: 'laptop' })).toMatchObject({ accepted: true })
  expect(await back.submit(own, c3!.envelope, { device: 'laptop' })).toMatchObject({ accepted: true })
  await back.removeDevice('laptop')
  expect((await back.epochList(own)).map((t) => t.epoch)).toEqual([0, 1, 2, 3])
  expect(await back.submit(own, c4!.envelope, { device: 'phone' })).toMatchObject({ accepted: true })
})

test('the ordering hub taking two changes for one epoch is the graver fault: it stays when a device that faulted first is signed out', async () => {
  const store = await opened()
  await store.createDock({ id: 'd1', peerAddress: 'peer.example:1', peerDockKey: 'k', peerCa: 'ca', role: 'follower', firstEpoch: 1 })
  for (const d of ['laptop', 'stolen']) await store.addDevice('d1', d)
  const one = change('d1', 0, 1, 'one')
  await store.submit('d1', one.envelope, 'peer')
  await store.reportPosition('d1', 'stolen', { repair: 0, epoch: 1, hash: never })
  expect((await store.list()).find((d) => d.id === 'd1')?.fault).toBe('list differs from a device')
  await store.submit('d1', change('d1', 0, 1, 'other').envelope, 'peer')
  await store.removeDevice('stolen')
  expect((await store.list()).find((d) => d.id === 'd1')?.fault).toBe('the ordering hub took two changes for one epoch')
})
