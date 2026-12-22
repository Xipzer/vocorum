// Two dock mailboxes, each with its own listener on loopback, passing mail to each other (src/dock-listener.ts).
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { DockStore, type Envelope } from '../src/dock.ts'
import { DockListener, ensureDockTls } from '../src/dock-listener.ts'

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c()
})

async function hub(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vocorum-dock-${name}-`))
  const store = await DockStore.open(path.join(dir, 'dock.db'))
  const tls = await ensureDockTls(dir)
  const listener = new DockListener(store, tls)
  await listener.listen()
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }), () => store.close(), () => listener.close())
  return { dir, store, tls, listener, address: `127.0.0.1:${listener.port}` }
}
type Hub = Awaited<ReturnType<typeof hub>>

async function pair(a: Hub, b: Hub, pins: { a?: string; b?: string } = {}) {
  await a.store.createDock({ id: 'd1', peerAddress: b.address, peerDockKey: 'k', peerCa: pins.b ?? b.tls.fingerprint, role: 'sequencer', firstEpoch: 1 })
  await b.store.createDock({ id: 'd1', peerAddress: a.address, peerDockKey: 'k', peerCa: pins.a ?? a.tls.fingerprint, role: 'follower', firstEpoch: 1 })
  await a.store.addDevice('d1', 'alice-laptop')
  await b.store.addDevice('d1', 'bob-laptop')
}

const nonce = () => crypto.randomBytes(16).toString('base64url')
const mail = (over: Partial<Envelope> = {}): Envelope => ({ v: 1, dock: 'd1', kind: 'app', repair: 0, epoch: 3, to: 'group', nonce: nonce(), alert: true, body: crypto.randomBytes(256).toString('base64'), ...over })
const framed = (label: string) => {
  const out = Buffer.alloc(256)
  out.writeUInt32BE(label.length, 0)
  out.write(label, 4)
  return out.toString('base64')
}
const settle = async (check: () => Promise<boolean>, hubs: Hub[]) => {
  for (let i = 0; i < 100; i++) {
    for (const h of hubs) h.listener.kick()
    if (await check()) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}
const nonces = async (h: Hub, device: string) => (await h.store.mail('d1', device)).items.map((i) => i.nonce)

test('a message from a device on one hub reaches the device on the other, both ways', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  await pair(a, b)
  const there = mail()
  await a.store.fromDevice('d1', 'alice-laptop', there)
  expect(await settle(async () => (await nonces(b, 'bob-laptop')).includes(there.nonce), [a, b])).toBe(true)
  const back = mail()
  await b.store.fromDevice('d1', 'bob-laptop', back)
  expect(await settle(async () => (await nonces(a, 'alice-laptop')).includes(back.nonce), [a, b])).toBe(true)
  expect(await a.store.dueForPeer()).toEqual([])
})

test('a change from the following hub is ordered by the other and comes back to both sides once', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  await pair(a, b)
  await a.store.addDevice('d1', 'alice-desktop')
  const change = mail({ kind: 'commit', epoch: 1, alert: false, body: framed('bob refresh') })
  expect(await b.store.submit('d1', change, 'device')).toEqual({ forwarded: true })
  expect(await settle(async () => (await nonces(b, 'bob-laptop')).includes(change.nonce), [a, b])).toBe(true)
  expect(await nonces(a, 'alice-laptop')).toEqual([change.nonce])
  expect(await nonces(a, 'alice-desktop')).toEqual([change.nonce])
  expect((await a.store.epochList('d1')).map((t) => t.epoch)).toEqual([1])
})

test('nothing passes to or from a hub that shows another certificate', async () => {
  const [a, b, stranger] = [await hub('a'), await hub('b'), await hub('x')]
  // a pins the stranger's certificate for b: a sends nothing to b, and b refuses what a sends as someone else.
  await pair(a, b, { b: stranger.tls.fingerprint })
  const m = mail()
  await a.store.fromDevice('d1', 'alice-laptop', m)
  expect(await settle(async () => (await a.store.backupRows()).length > 0 && (await a.store.dueForPeer()).length === 0, [a])).toBe(true)
  expect(await nonces(b, 'bob-laptop')).toEqual([])
  // b pins a correctly; the stranger sends in a's name with its own certificate and is refused like an unknown dock.
  await stranger.store.createDock({ id: 'd1', peerAddress: b.address, peerDockKey: 'k', peerCa: b.tls.fingerprint, role: 'sequencer', firstEpoch: 1 })
  const forged = mail()
  await stranger.store.queueForPeer('d1', forged)
  expect(await settle(async () => (await stranger.store.dueForPeer()).length === 0, [stranger])).toBe(true)
  expect(await nonces(b, 'bob-laptop')).toEqual([])
})

test('a hub that undocked answers 410, and the other closes the dock too', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  await pair(a, b)
  await b.store.undock('d1')
  await a.store.fromDevice('d1', 'alice-laptop', mail())
  expect(await settle(async () => (await a.store.backupRows())[0]!['state'] === 'undocked', [a, b])).toBe(true)
})
