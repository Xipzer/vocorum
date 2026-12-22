// Two dock mailboxes, each with its own listener on loopback, passing mail to each other (src/dock-listener.ts).
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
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

const own = { device: 'bob-laptop' }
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
  expect(await b.store.submit('d1', change, own)).toEqual({ forwarded: true })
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

// Hub's third read (22 Dec): neither the other hub nor strangers can hold this hub up, nor a late change the line.
async function peerThat(answer: (res: http.ServerResponse) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-peer-'))
  const tls = await ensureDockTls(dir)
  const server = https.createServer({ key: tls.key, cert: tls.cert, requestCert: true, rejectUnauthorized: false }, (req, res) => {
    req.resume()
    req.on('end', () => answer(res))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }), () => {
    server.closeAllConnections()
    server.close()
  })
  return { address: `127.0.0.1:${(server.address() as net.AddressInfo).port}`, tls }
}
const timed = async (p: Promise<unknown>) => {
  const t = performance.now()
  await p
  return performance.now() - t
}

test('an answer cut short or dripping holds neither the line nor a stop', async () => {
  for (const answer of [
    (res: http.ServerResponse) => {
      res.writeHead(200, { 'content-length': 100 })
      res.write('x')
      setTimeout(() => res.destroy(), 100)
    },
    (res: http.ServerResponse) => {
      res.writeHead(200)
      const t = setInterval(() => res.write('x'), 200)
      res.on('close', () => clearInterval(t))
    },
  ]) {
    const a = await hub('a')
    const p = await peerThat(answer)
    await a.store.createDock({ id: 'd1', peerAddress: p.address, peerDockKey: 'k', peerCa: p.tls.fingerprint, role: 'sequencer', firstEpoch: 1 })
    await a.store.queueForPeer('d1', mail())
    a.listener.kick()
    await new Promise((r) => setTimeout(r, 500))
    expect(await timed(a.listener.close())).toBeLessThan(200)
  }
})

test('the dripping answer is cut at the deadline and the item waits for another try', async () => {
  const a = await hub('a')
  const p = await peerThat((res) => {
    res.writeHead(200)
    const t = setInterval(() => res.write('x'), 500)
    res.on('close', () => clearInterval(t))
  })
  await a.store.createDock({ id: 'd1', peerAddress: p.address, peerDockKey: 'k', peerCa: p.tls.fingerprint, role: 'sequencer', firstEpoch: 1 })
  await a.store.queueForPeer('d1', mail())
  a.listener.kick()
  expect(await settle(async () => Number((await a.store.db.execute('SELECT out_tries FROM docks')).rows[0]!['out_tries']) > 0, [])).toBe(false)
  await new Promise((r) => setTimeout(r, 6000))
  expect(Number((await a.store.db.execute('SELECT out_tries FROM docks')).rows[0]!['out_tries'])).toBe(1)
}, 30_000)

test('strangers that never finish a handshake neither shut the other hub out nor hold a stop', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  await pair(a, b)
  const held = Array.from({ length: 8 }, () => net.connect(b.listener.port, '127.0.0.1').on('error', () => {}))
  cleanup.push(() => held.forEach((s) => s.destroy()))
  await new Promise((r) => setTimeout(r, 300))
  const m = mail()
  await a.store.fromDevice('d1', 'alice-laptop', m)
  let came = false
  for (let i = 0; i < 300 && !came; i++) {
    await a.store.db.execute('UPDATE docks SET out_next = 0')
    a.listener.kick()
    came = (await nonces(b, 'bob-laptop')).includes(m.nonce)
    if (!came) await new Promise((r) => setTimeout(r, 100))
  }
  expect(came).toBe(true)
  const more = Array.from({ length: 8 }, () => net.connect(b.listener.port, '127.0.0.1').on('error', () => {}))
  cleanup.push(() => more.forEach((s) => s.destroy()))
  await new Promise((r) => setTimeout(r, 300))
  expect(await timed(b.listener.close())).toBeLessThan(200)
}, 60_000)

test('a change that came too late is refused for good, told to the devices, and the line goes on', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  await pair(a, b)
  await a.store.submit('d1', mail({ kind: 'welcome', repair: 1, epoch: -1, alert: false, body: framed('alice repairs') }), { device: 'alice-laptop' })
  const late = mail({ kind: 'commit', epoch: 1, alert: false, body: framed('bob refresh') })
  await b.store.submit('d1', late, own)
  const words = mail()
  await b.store.fromDevice('d1', 'bob-laptop', words)
  expect(await settle(async () => (await nonces(a, 'alice-laptop')).includes(words.nonce), [a, b])).toBe(true)
  expect((await b.store.mail('d1', 'bob-laptop')).refused).toEqual([expect.objectContaining({ nonce: late.nonce, status: 422 })])
})

test('the head of a line of 5,000 is found at once', async () => {
  const a = await hub('a')
  await a.store.createDock({ id: 'd1', peerAddress: '127.0.0.1:1', peerDockKey: 'k', peerCa: 'x', role: 'sequencer', firstEpoch: 1 })
  for (let i = 0; i < 5000; i++) await a.store.queueForPeer('d1', mail())
  await a.listener.close()
  await a.store.db.execute('UPDATE docks SET out_next = 0')
  expect(await timed(a.store.dueForPeer())).toBeLessThan(20)
}, 120_000)

test('a device signed in but outside the dock cannot use up an epoch', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  await pair(a, b)
  await a.store.removeDevice('alice-laptop')
  await expect(a.store.submit('d1', mail({ kind: 'commit', epoch: 1, alert: false, body: framed('from outside') }), { device: 'alice-laptop' })).rejects.toMatchObject({ status: 404 })
})

test('an unknown dock or a wrong certificate is answered before the body is read', async () => {
  const [a, b, stranger] = [await hub('a'), await hub('b'), await hub('x')]
  await pair(a, b)
  for (const id of ['d1', 'nope']) {
    const status = await new Promise<number>((resolve, reject) => {
      // Says a body of 90 KB is coming and sends none: only an answer before the body can come back.
      const req = https.request({ host: '127.0.0.1', port: b.listener.port, method: 'POST', path: `/dock/v1/${id}/mail`, key: stranger.tls.key, cert: stranger.tls.cert, rejectUnauthorized: false, headers: { 'content-type': 'application/json', 'content-length': 90 * 1024 } }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', reject)
      req.flushHeaders()
      setTimeout(() => reject(new Error('no answer before the body')), 3000)
    })
    expect(status).toBe(404)
  }
})

test('the envelope must name the dock of the path', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  await pair(a, b)
  await a.store.createDock({ id: 'd2', peerAddress: b.address, peerDockKey: 'k', peerCa: b.tls.fingerprint, role: 'sequencer', firstEpoch: 1 })
  await b.store.createDock({ id: 'd2', peerAddress: a.address, peerDockKey: 'k', peerCa: a.tls.fingerprint, role: 'follower', firstEpoch: 1 })
  // a's line for d2 holds an envelope that names d1: b refuses it for good, and d1 gets nothing.
  const m = mail({ dock: 'd1' })
  await a.store.db.execute({ sql: 'INSERT INTO dock_outbox (dock, nonce, control, size, envelope) VALUES (?, ?, 0, 256, ?)', args: ['d2', m.nonce, Buffer.from(JSON.stringify(m))] })
  expect(await settle(async () => (await a.store.refused('d2')).length === 1, [a])).toBe(true)
  expect(await nonces(b, 'bob-laptop')).toEqual([])
})
