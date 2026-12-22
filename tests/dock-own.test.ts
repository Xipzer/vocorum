// The group of my own devices at the hub (dock-protocol.md 3.3), and what one stolen device of it can leave behind.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test } from 'vitest'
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
