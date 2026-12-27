// Docking two hubs with a one-time link (dock-protocol.md section 2 and 8): invite, hello, accept, the dock waiting
// for the code until the first Welcome, and what may pass meanwhile.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { DockError, DockStore, type Envelope } from '../src/dock.ts'
import { DockListener, ensureDockTls, makeLink, readLink } from '../src/dock-listener.ts'

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c()
})

async function hub(name: string, now?: { t: number }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vocorum-dock-${name}-`))
  const store = await DockStore.open(path.join(dir, 'dock.db'), now ? () => now.t : undefined)
  const tls = await ensureDockTls(dir)
  const listener = new DockListener(store, tls)
  await listener.listen()
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }), () => store.close(), () => listener.close())
  return { dir, store, tls, listener }
}
type Hub = Awaited<ReturnType<typeof hub>>

const nonce = () => crypto.randomBytes(16).toString('base64url')
const framed = (label: string) => {
  const out = Buffer.alloc(256)
  out.writeUInt32BE(label.length, 0)
  out.write(label, 4)
  return out.toString('base64')
}
const env = (dock: string, over: Partial<Envelope> = {}): Envelope => ({ v: 1, dock, kind: 'app', repair: 0, epoch: 1, to: 'group', nonce: nonce(), alert: true, body: framed('sealed'), ...over })
const status = async (p: Promise<unknown>) => p.then(() => 200, (e: unknown) => (e instanceof DockError ? e.status : -1))
const settle = async (check: () => Promise<boolean>, hubs: Hub[]) => {
  for (let i = 0; i < 100; i++) {
    for (const h of hubs) h.listener.kick()
    if (await check()) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}
const kinds = async (h: Hub, dock: string, device: string) => (await h.store.mail(dock, device)).items.map((i) => i.kind)

async function docked(a: Hub, b: Hub) {
  const made = await a.store.invite('alice-laptop', 'attempt-1')
  const link = makeLink(a.listener.address(), made.dock, a.listener.fingerprint(), made.token)
  const read = readLink(link)!
  await b.store.join(read.dock, 'bob-laptop', { ca: read.fingerprint, address: read.address })
  const { dockKey } = await b.listener.knock(read)
  await b.store.joined(read.dock, dockKey)
  return { dock: made.dock, link, read, dockKey }
}

test('a link docks two hubs once; the dock waits for the code and lets only safety-code steps through', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  let news = 0
  a.store.onNews = () => void news++
  const { dock, read, dockKey } = await docked(a, b)
  expect(dockKey).toBe(a.tls.dockKey)
  // The app that invited is told that the link was opened: it looks by itself only once a minute.
  expect(news).toBe(1)
  expect(await a.store.list()).toEqual([{ id: dock, role: 'sequencer', state: 'waiting for the code', fault: null }])
  expect(await b.store.list()).toEqual([{ id: dock, role: 'follower', state: 'waiting for the code', fault: null }])
  expect(await a.store.invites()).toEqual([])
  // The answer was lost: the same link from the same hub gets the same answer; from another hub nothing.
  expect(await b.listener.knock(read)).toEqual({ dockKey: a.tls.dockKey })
  const stranger = await hub('x')
  await expect(stranger.listener.knock(read)).rejects.toMatchObject({ status: 410, message: 'Used or run out' })
  // Waiting: no messages and no changes either way, nothing that alerts, but the safety-code steps pass.
  expect(await status(a.store.fromDevice(dock, 'alice-laptop', env(dock)))).toBe(422)
  expect(await status(b.store.fromDevice(dock, 'bob-laptop', env(dock)))).toBe(422)
  expect(await status(a.store.submit(dock, env(dock, { kind: 'commit', alert: false, body: framed('early') }), { device: 'alice-laptop' }))).toBe(422)
  expect(await status(b.store.submit(dock, env(dock, { kind: 'commit', alert: false, body: framed('early') }), { device: 'bob-laptop' }))).toBe(422)
  expect(await status(a.store.deliver(dock, env(dock)))).toBe(422)
  expect(await status(b.store.fromDevice(dock, 'bob-laptop', env(dock, { kind: 'sas', alert: true })))).toBe(400)
  await b.store.fromDevice(dock, 'bob-laptop', env(dock, { kind: 'sas', alert: false }))
  expect(await settle(async () => (await kinds(a, dock, 'alice-laptop')).includes('sas'), [a, b])).toBe(true)
  // The first Welcome: taken once by the ordering hub, and the dock opens on both sides.
  const welcome = env(dock, { kind: 'welcome', epoch: -1, alert: false, body: framed('welcome bob') })
  expect(await a.store.submit(dock, welcome, { device: 'alice-laptop' })).toMatchObject({ accepted: true })
  expect(await settle(async () => (await kinds(b, dock, 'bob-laptop')).includes('welcome'), [a, b])).toBe(true)
  expect((await a.store.list())[0]!.state).toBe('open')
  expect((await b.store.list())[0]!.state).toBe('open')
  const words = env(dock)
  await b.store.fromDevice(dock, 'bob-laptop', words)
  expect(await settle(async () => (await a.store.mail(dock, 'alice-laptop')).items.some((i) => i.nonce === words.nonce), [a, b])).toBe(true)
  // A second first Welcome is told the one taken; after the first change none is taken any more.
  expect(await a.store.submit(dock, env(dock, { kind: 'welcome', epoch: -1, alert: false, body: framed('another') }), { device: 'alice-laptop' })).toMatchObject({ accepted: false })
  expect(await a.store.submit(dock, env(dock, { kind: 'commit', epoch: 1, alert: false, body: framed('refresh') }), { device: 'alice-laptop' })).toMatchObject({ accepted: true })
  expect(await status(a.store.submit(dock, env(dock, { kind: 'welcome', epoch: -1, alert: false, body: framed('late') }), { device: 'alice-laptop' }))).toBe(422)
})

test('a link is read with URL, names its own parts, and is refused by its own hub', async () => {
  const fp = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(':')
  const token = crypto.randomBytes(32).toString('base64url')
  for (const address of ['127.0.0.1:4100', '[fd7a:115c::1]:4100', 'dock.example.ts.net:443']) {
    const link = makeLink(address, 'AAAAAAAAAAAAAAAAAAAAAA', fp, token)
    expect(readLink(link)).toEqual({ address: address.replace(/^\[(.*)\]/, '[$1]'), dock: 'AAAAAAAAAAAAAAAAAAAAAA', fingerprint: fp, token })
  }
  for (const bad of ['https://127.0.0.1:4100/1/AAAAAAAAAAAAAAAAAAAAAA#x.y', 'vocorum-dock://127.0.0.1/1/AAAAAAAAAAAAAAAAAAAAAA#a.b', 'vocorum-dock://u:p@127.0.0.1:1/1/AAAAAAAAAAAAAAAAAAAAAA#a.b', 'nonsense', 42]) expect(readLink(bad)).toBeNull()
  const a = await hub('a')
  const made = await a.store.invite('alice-laptop', 'x')
  await expect(a.listener.knock(readLink(makeLink(a.listener.address(), made.dock, a.listener.fingerprint(), made.token))!)).rejects.toMatchObject({ status: 400 })
})

test('a link that names another certificate, or a hub that is gone, says so and no more', async () => {
  const [a, b, other] = [await hub('a'), await hub('b'), await hub('o')]
  const made = await a.store.invite('alice-laptop', 'x')
  await expect(b.listener.knock(readLink(makeLink(a.listener.address(), made.dock, other.tls.fingerprint, made.token))!)).rejects.toMatchObject({ message: 'Not the hub of this link' })
  await expect(b.listener.knock(readLink(makeLink('127.0.0.1:1', made.dock, a.tls.fingerprint, made.token))!)).rejects.toMatchObject({ message: 'Could not be reached' })
  await expect(b.listener.knock(readLink(makeLink(a.listener.address(), made.dock, a.tls.fingerprint, crypto.randomBytes(32).toString('base64url')))!)).rejects.toMatchObject({ message: 'Used or run out' })
})

test('hello is limited per invite: five a minute, and a stranger knocking on one keeps no other invite shut', async () => {
  const now = { t: 1_000_000_000 }
  const a = await hub('a', now)
  const [one, two] = [await a.store.invite('alice-laptop', '1'), await a.store.invite('alice-laptop', '2')]
  const peer = { ca: 'AA', address: '127.0.0.1:9', dockKey: crypto.randomBytes(32).toString('base64url') }
  for (let i = 0; i < 5; i++) expect(await status(a.store.hello(one.dock, 'wrong', peer))).toBe(404)
  expect(await status(a.store.hello(one.dock, one.token, peer))).toBe(429)
  expect(await status(a.store.hello(two.dock, two.token, peer))).toBe(200)
  now.t += 60_000
  expect(await status(a.store.hello(one.dock, one.token, peer))).toBe(200)
})

test('invites: at most five open, the same attempt gives the same dock a new token, and they end with their device', async () => {
  const a = await hub('a')
  const first = await a.store.invite('alice-laptop', 'same')
  const again = await a.store.invite('alice-laptop', 'same')
  expect(again.dock).toBe(first.dock)
  expect(again.token).not.toBe(first.token)
  const peer = { ca: 'AA', address: '127.0.0.1:9', dockKey: crypto.randomBytes(32).toString('base64url') }
  expect(await status(a.store.hello(first.dock, first.token, peer))).toBe(404)
  expect((await a.store.invites()).map((i) => i.dock)).toEqual([again.dock])
  for (const n of [1, 2, 3, 4]) await a.store.invite('alice-desktop', String(n))
  expect(await status(a.store.invite('alice-desktop', '5'))).toBe(429)
  await a.store.withdraw(again.dock)
  await a.store.invite('alice-laptop', 'other')
  await a.store.removeDevice('alice-laptop')
  expect(await a.store.invites()).toHaveLength(4)
  await a.store.sweepDevices(new Set(['alice-laptop']))
  expect(await a.store.invites()).toEqual([])
  expect(JSON.stringify(await a.store.db.execute('SELECT * FROM dock_invites'))).not.toContain(first.token)
})

test('a dock still waiting for the code after a day is undocked; an undocked one is never made anew', async () => {
  const now = { t: 1_000_000_000 }
  const [a, b] = [await hub('a', now), await hub('b')]
  const { dock, read, dockKey } = await docked(a, b)
  now.t += 23 * 3600_000
  await a.store.sweep()
  expect((await a.store.list())[0]!.state).toBe('waiting for the code')
  now.t += 2 * 3600_000
  await a.store.sweep()
  expect(await a.store.list()).toEqual([])
  await b.store.undock(dock)
  void dockKey
  expect(await status(b.store.join(dock, 'bob-laptop', { ca: read.fingerprint, address: read.address }))).toBe(410)
})

test('a restored follower takes no first Welcome, and the first port is kept', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  const { dock } = await docked(a, b)
  const restored = await DockStore.open(path.join(b.dir, 'restored.db'))
  cleanup.push(() => restored.close())
  await restored.restoreDocks(await b.store.backupRows())
  expect(await status(restored.submit(dock, env(dock, { kind: 'welcome', epoch: -1, alert: false, body: framed('w') }), 'peer'))).toBe(409)
  expect(await a.store.listenPort()).toBeNull()
  await a.store.keepPort(4100)
  await a.store.keepPort(4200)
  expect(await a.store.listenPort()).toBe(4100)
})

test('two hubs race for one link: one docks, the other is told used; a lost answer is asked again', async () => {
  const [a, b, c] = [await hub('a'), await hub('b'), await hub('c')]
  const made = await a.store.invite('alice-laptop', 'race')
  const read = readLink(makeLink(a.listener.address(), made.dock, a.listener.fingerprint(), made.token))!
  const results = await Promise.allSettled([b.listener.knock(read), c.listener.knock(read)])
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason.message)).toEqual(['Used or run out'])
  const winner = results[0]!.status === 'fulfilled' ? b : c
  expect(await winner.listener.knock(read)).toEqual({ dockKey: a.tls.dockKey })
})

test('a crash between the accepting hub\'s row and the answer: the same link again finishes it, and the half-made row answers 409', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  const made = await a.store.invite('alice-laptop', 'crash')
  const read = readLink(makeLink(a.listener.address(), made.dock, a.listener.fingerprint(), made.token))!
  expect(await b.store.join(read.dock, 'bob-laptop', { ca: read.fingerprint, address: read.address })).toBe(true)
  expect(await status(b.store.deliver(read.dock, env(read.dock, { kind: 'sas', alert: false })))).toBe(409)
  expect(await b.store.list()).toEqual([{ id: read.dock, role: 'follower', state: 'joining', fault: null }])
  expect(await b.store.join(read.dock, 'bob-laptop', { ca: read.fingerprint, address: read.address })).toBe(true)
  await b.store.joined(read.dock, (await b.listener.knock(read)).dockKey)
  expect((await b.store.list())[0]!.state).toBe('waiting for the code')
  expect(await b.store.join(read.dock, 'bob-laptop', { ca: read.fingerprint, address: read.address })).toBe(false)
})

test('a stranger\'s 100 knocks on made-up docks hold nobody up; ten wrong tokens end a real invite', async () => {
  const now = { t: 1_000_000_000 }
  const [a, b] = [await hub('a', now), await hub('b')]
  const made = await a.store.invite('alice-laptop', 'k')
  const peer = { ca: 'AA', address: '127.0.0.1:9', dockKey: crypto.randomBytes(32).toString('base64url') }
  for (let i = 0; i < 100; i++) expect(await status(a.store.hello(crypto.randomBytes(16).toString('base64url'), made.token, peer))).toBe(404)
  const read = readLink(makeLink(a.listener.address(), made.dock, a.listener.fingerprint(), made.token))!
  expect(await b.listener.knock(read)).toEqual({ dockKey: a.tls.dockKey })
  const other = await a.store.invite('alice-laptop', 'k2')
  for (let i = 0; i < 10; i++) {
    expect([404, 429]).toContain(await status(a.store.hello(other.dock, 'wrong', peer)))
    now.t += 30_000
  }
  expect(await status(a.store.hello(other.dock, other.token, peer))).toBe(404)
  expect(await a.store.invites()).toEqual([])
})

test('once used, the pinned certificate is the credential: a new address is taken, another dock key is not', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  const { dock, read } = await docked(a, b)
  const peer = { ca: b.tls.fingerprint, address: '127.0.0.1:4999', dockKey: b.tls.dockKey }
  expect(await status(a.store.hello(dock, 'anything', peer))).toBe(200)
  expect((await a.store.peer(dock))!.address).toBe('127.0.0.1:4999')
  expect(await status(a.store.hello(dock, 'anything', { ...peer, dockKey: crypto.randomBytes(32).toString('base64url') }))).toBe(409)
  void read
})

test('only the inviting side sends the first Welcome: not the friend\'s device, not through the friend\'s hub', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  const { dock } = await docked(a, b)
  const his = env(dock, { kind: 'welcome', epoch: -1, alert: false, body: framed('from bob') })
  expect(await status(b.store.submit(dock, his, { device: 'bob-laptop' }))).toBe(422)
  expect(await status(a.store.submit(dock, his, 'peer'))).toBe(422)
  expect((await a.store.list())[0]!.state).toBe('waiting for the code')
  expect(await a.store.submit(dock, env(dock, { kind: 'welcome', epoch: -1, alert: false, body: framed('welcome bob') }), { device: 'alice-laptop' })).toMatchObject({ accepted: true })
})

test('the same attempt after its link was used is told so in words', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  await docked(a, b)
  await expect(a.store.invite('alice-laptop', 'attempt-1')).rejects.toMatchObject({ status: 409, message: 'This link was used' })
})

test('with docks, a dock key gone is never replaced without a word; without, it is made', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  await docked(a, b)
  for (const file of ['dock-sign.key', 'dock-tls.key']) {
    const kept = fs.readFileSync(path.join(a.dir, file))
    fs.rmSync(path.join(a.dir, file))
    await expect(ensureDockTls(a.dir, false)).rejects.toThrow(`${file} missing while docks exist`)
    fs.writeFileSync(path.join(a.dir, file), kept)
  }
  expect((await ensureDockTls(a.dir, false)).dockKey).toBe(a.tls.dockKey)
})

test('the first port is chosen outside the range outgoing connections take theirs from', async () => {
  const a = await hub('a')
  expect(a.listener.port).toBeGreaterThanOrEqual(20000)
  expect(a.listener.port).toBeLessThanOrEqual(29999)
  const port = a.listener.port
  const second = new DockListener(a.store, a.tls)
  await expect(second.listen('127.0.0.1', port)).rejects.toMatchObject({ code: 'EADDRINUSE' })
  await a.store.keepPort(port)
  await a.store.keepPort(port + 1)
  expect(await a.store.listenPort()).toBe(port)
  await a.store.keepPort(port + 1, true)
  expect(await a.store.listenPort()).toBe(port + 1)
})

test('a dock.db from before the waiting column opens and gets it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-old-'))
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { DatabaseSync } = await import('node:sqlite')
  const old = new DatabaseSync(path.join(dir, 'dock.db'))
  old.exec("CREATE TABLE docks (id TEXT PRIMARY KEY, peer_address TEXT, peer_dock_key TEXT, peer_ca TEXT, role TEXT NOT NULL, state TEXT NOT NULL, first_epoch INTEGER NOT NULL, created INTEGER NOT NULL, undocked INTEGER, fault TEXT, out_tries INTEGER NOT NULL DEFAULT 0, out_next INTEGER NOT NULL DEFAULT 0)")
  old.exec("INSERT INTO docks (id, role, state, first_epoch, created) VALUES ('d-old', 'sequencer', 'open', 1, 1)")
  old.close()
  const store = await DockStore.open(path.join(dir, 'dock.db'))
  cleanup.push(() => store.close())
  expect(await store.list()).toEqual([{ id: 'd-old', role: 'sequencer', state: 'open', fault: null }])
})

test('Reviewer\'s run of three hubs: a second device, a late take, a sixth press, a used link, a bad address', async () => {
  const now = { t: 1_000_000_000 }
  // The first hub's clock stands: its tries are counted by the minute, and a sixth one in the next minute is the first of five again.
  const [a, b] = [await hub('a', { t: now.t }), await hub('b', now)]
  const made = await a.store.invite('alice-laptop', 'r')
  const read = readLink(makeLink(a.listener.address(), made.dock, a.listener.fingerprint(), made.token))!
  // Tried while the other hub was off, taken almost a day later: its day starts when it is taken.
  await b.store.join(read.dock, 'bob-laptop', { ca: read.fingerprint, address: read.address })
  now.t += 23 * 3600_000 + 59 * 60_000
  await b.store.joined(read.dock, (await b.listener.knock(read)).dockKey)
  now.t += 2 * 60_000
  await b.store.sweep()
  expect((await b.store.list())[0]!.state).toBe('waiting for the code')
  // The same link on a second device of his: refused, it joins as an added device.
  await expect(b.store.join(read.dock, 'bob-desktop', { ca: read.fingerprint, address: read.address })).rejects.toMatchObject({ status: 409 })
  // A link truly used: the joining row goes, nothing lingers in his list.
  const c = await hub('c')
  await c.store.join(read.dock, 'carol-laptop', { ca: read.fingerprint, address: read.address })
  await expect(c.listener.knock(read)).rejects.toMatchObject({ status: 410 })
  await c.store.notJoined(read.dock)
  expect(await c.store.list()).toEqual([])
  // A sixth press within a minute: not dead, just too soon.
  const other = await a.store.invite('alice-laptop', 'r2')
  const wrong = readLink(makeLink(a.listener.address(), other.dock, a.listener.fingerprint(), crypto.randomBytes(32).toString('base64url')))!
  for (let i = 0; i < 5; i++) await expect(c.listener.knock(wrong)).rejects.toMatchObject({ status: 410 })
  await expect(c.listener.knock(wrong)).rejects.toMatchObject({ status: 429, message: 'Try again in a minute' })
})

test('an address is a name, an IPv4 or an IPv6 in brackets, with a port, nothing else', async () => {
  const { parseAddress } = await import('../src/dock-listener.ts')
  for (const good of ['127.0.0.1:1', 'dock.example.ts.net:443', '[fd7a:115c::1]:4100']) expect(parseAddress(good)).not.toBeNull()
  for (const bad of ['a\u0000b:1', 'a b:1', 'a\nb:1', '[zz::1]:1', 'host:0', 'host:65536', 'host', ':1', '-a:1', 'a/b:1', 'x'.repeat(256) + ':1']) expect(parseAddress(bad)).toBeNull()
})

test('a joining row whose device was signed out is taken over by another of his devices; otherwise 409 stays', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  const made = await a.store.invite('alice-laptop', 'o')
  const read = readLink(makeLink(a.listener.address(), made.dock, a.listener.fingerprint(), made.token))!
  await b.store.join(read.dock, 'bob-phone', { ca: read.fingerprint, address: read.address })
  await expect(b.store.join(read.dock, 'bob-laptop', { ca: read.fingerprint, address: read.address })).rejects.toMatchObject({ status: 409 })
  await b.store.removeDevice('bob-phone')
  expect(await b.store.join(read.dock, 'bob-laptop', { ca: read.fingerprint, address: read.address })).toBe(true)
  await b.store.joined(read.dock, (await b.listener.knock(read)).dockKey)
  expect(await b.store.has(read.dock, 'bob-laptop')).toBe(true)
})

test('a lost hello answer: the back-off against a hub still joining ends when it shows itself; the link again is 200 once docked', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  const made = await a.store.invite('alice-laptop', 'lost')
  const read = readLink(makeLink(a.listener.address(), made.dock, a.listener.fingerprint(), made.token))!
  await b.store.join(read.dock, 'bob-laptop', { ca: read.fingerprint, address: read.address })
  await b.listener.knock(read) // answered at a, the answer lost: b is still joining
  await a.store.fromDevice(made.dock, 'alice-laptop', env(made.dock, { kind: 'sas', alert: false }))
  expect(await settle(async () => Number((await a.store.db.execute({ sql: 'SELECT out_tries FROM docks WHERE id = ?', args: [made.dock] })).rows[0]!['out_tries']) > 0, [a])).toBe(true)
  await a.store.db.execute({ sql: 'UPDATE docks SET out_next = ? WHERE id = ?', args: [Date.now() + 15 * 60_000, made.dock] })
  // The same link again: b shows itself to a with the pinned certificate, the step goes at once.
  await b.store.joined(read.dock, (await b.listener.knock(read)).dockKey)
  expect(await settle(async () => (await kinds(b, made.dock, 'bob-laptop')).includes('sas'), [a])).toBe(true)
  // And a day later, on the finished dock: no knock, simply docked.
  expect(await b.store.join(read.dock, 'bob-laptop', { ca: read.fingerprint, address: read.address })).toBe(false)
})

for (const how of ['restored', 'full'] as const) test(`two hubs that both refuse each other for now do not wake each other without end: ${how}`, async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  const { dock } = await docked(a, b)
  await a.store.fromDevice(dock, 'alice-laptop', env(dock, { kind: 'sas', alert: false }))
  await b.store.fromDevice(dock, 'bob-laptop', env(dock, { kind: 'sas', alert: false }))
  const tries: Record<string, number> = { a: 0, b: 0 }
  for (const [n, h] of [['a', a], ['b', b]] as const) {
    if (how === 'restored') await h.store.db.execute({ sql: "UPDATE docks SET state = 'restored' WHERE id = ?", args: [dock] })
    const real = h.store.deliver.bind(h.store)
    h.store.deliver = (async (...args: Parameters<typeof real>) => {
      tries[n]!++
      if (how === 'full') throw new DockError(507, 'Mailbox full')
      return real(...args)
    }) as typeof real
  }
  a.listener.kick()
  b.listener.kick()
  await new Promise((r) => setTimeout(r, 3000))
  expect(tries['a']).toBeLessThanOrEqual(4)
  expect(tries['b']).toBeLessThanOrEqual(4)
}, 30_000)

test('the group of my own devices: restored, it opens once every one of its devices told its last change', async () => {
  const a = await hub('a')
  const own = `self-${crypto.randomBytes(16).toString('base64url')}`
  const mine = async (d: string) => d.startsWith('alice-')
  await a.store.createOwn(own, 'alice-laptop', mine)
  await a.store.addDevice(own, 'alice-phone')
  await expect(a.store.createOwn(`self-${crypto.randomBytes(16).toString('base64url')}`, 'alice-tablet', mine)).rejects.toMatchObject({ status: 409 })
  const commit = env(own, { kind: 'commit', epoch: 0, alert: false, body: framed('add phone') })
  const { hash } = (await a.store.submit(own, commit, { device: 'alice-laptop' })) as { hash: string }
  const rows = await a.store.backupRows()
  const b = await hub('b')
  await b.store.restoreDocks(rows)
  expect((await b.store.list()).find((d) => d.id === own)?.state).toBe('restored')
  await b.store.learn(own, [{ repair: 0, epoch: 0, hash }], 'device', 'alice-laptop')
  expect((await b.store.list()).find((d) => d.id === own)?.state).toBe('restored')
  await b.store.learn(own, [{ repair: 0, epoch: 0, hash }], 'device', 'alice-phone')
  expect((await b.store.list()).find((d) => d.id === own)?.state).toBe('open')
  // When none of the old group's devices is signed in any more, a new one replaces it.
  for (const d of ['alice-laptop', 'alice-phone']) await a.store.removeDevice(d)
  const fresh = `self-${crypto.randomBytes(16).toString('base64url')}`
  await a.store.createOwn(fresh, 'alice-tablet', async (d) => d === 'alice-tablet')
  expect((await a.store.list()).filter((d) => d.role === 'self').map((d) => d.id)).toEqual([fresh])
})

// Cases from a review of the group of my own devices.
const H = () => crypto.randomBytes(32).toString('base64url')
const ownId = () => `self-${crypto.randomBytes(16).toString('base64url')}`
const mineA = async (d: string) => d.startsWith('alice-')
const row = async (h: Hub, id: string) => (await h.store.list()).find((d) => d.id === id)

test('a restored group opens whichever device tells first; a device added later knows only its own part', async () => {
  for (const order of [['phone', 'laptop'], ['laptop', 'phone']]) {
    const [a, b] = [await hub('a'), await hub('b')]
    const own = ownId()
    const all = Array.from({ length: 5 }, (_, epoch) => ({ repair: 0, epoch, hash: H() }))
    await a.store.createOwn(own, 'alice-laptop', mineA)
    await a.store.addDevice(own, 'alice-phone')
    await b.store.restoreDocks(await a.store.backupRows())
    const lists: Record<string, typeof all> = { laptop: all, phone: all.slice(2) }
    for (const d of order) await b.store.learn(own, lists[d]!, 'device', `alice-${d}`)
    expect(await row(b, own), order.join(' then ')).toMatchObject({ state: 'open', fault: null })
  }
})

test('while a group is open a device list adds nothing and faults nothing: 409 to that device alone', async () => {
  const a = await hub('a')
  const own = ownId()
  await a.store.createOwn(own, 'alice-laptop', mineA)
  await a.store.addDevice(own, 'alice-phone')
  expect(await status(a.store.learn(own, [{ repair: 0, epoch: 0, hash: H() }], 'device', 'alice-phone'))).toBe(409)
  expect(await a.store.submit(own, env(own, { kind: 'commit', epoch: 0, alert: false, body: framed('real') }), { device: 'alice-laptop' })).toMatchObject({ accepted: true })
  expect(await status(a.store.learn(own, [{ repair: 0, epoch: 0, hash: H() }], 'device', 'alice-laptop'))).toBe(409)
  expect(await row(a, own)).toMatchObject({ state: 'open', fault: null })
  expect(await a.store.submit(own, env(own, { kind: 'commit', epoch: 1, alert: false, body: framed('next') }), { device: 'alice-laptop' })).toMatchObject({ accepted: true })
})

test('a device signed out after the others told opens the restored group', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  const own = ownId()
  await a.store.createOwn(own, 'alice-laptop', mineA)
  await a.store.addDevice(own, 'alice-phone')
  await b.store.restoreDocks(await a.store.backupRows())
  await b.store.learn(own, [], 'device', 'alice-laptop')
  expect((await row(b, own))?.state).toBe('restored')
  await b.store.removeDevice('alice-phone')
  expect((await row(b, own))?.state).toBe('open')
})

test('two devices at once make one group of my own devices', async () => {
  const a = await hub('a')
  const said = await Promise.all(['alice-laptop', 'alice-phone'].map((d) => status(a.store.createOwn(ownId(), d, mineA))))
  expect(said.sort()).toEqual([200, 409])
  expect((await a.store.list()).filter((d) => d.role === 'self')).toHaveLength(1)
})

test('a link naming a group of own devices is no dock link, and is not joined', async () => {
  const [a, b] = [await hub('a'), await hub('b')]
  const own = ownId()
  expect(readLink(makeLink(a.listener.address(), own, a.listener.fingerprint(), 'B'.repeat(43)))).toBeNull()
  expect(await status(b.store.join(own, 'bob-laptop', { ca: 'x', address: '127.0.0.1:1' }))).toBe(400)
  expect(await b.store.list()).toEqual([])
})

test('a Welcome at the head of a list contradicts nothing when a device added later told first: both orders, a device and the other hub', async () => {
  for (const by of ['device', 'peer'] as const) {
    for (const phoneFirst of [true, false]) {
      const [a, b] = [await hub('a'), await hub('b')]
      await a.store.createDock({ id: 'dw', peerAddress: 'peer.example:1', peerDockKey: 'k', peerCa: 'ca', role: 'follower', firstEpoch: 1 })
      for (const d of ['alice-laptop', 'alice-phone']) await a.store.addDevice('dw', d)
      await b.store.restoreDocks(await a.store.backupRows())
      const all = [{ repair: 0, epoch: -1, hash: H() }, ...Array.from({ length: 5 }, (_, i) => ({ repair: 0, epoch: i + 1, hash: H() }))]
      const phone = () => b.store.learn('dw', all.slice(4), 'device', 'alice-phone')
      const whole = () => b.store.learn('dw', all, by, by === 'device' ? 'alice-laptop' : undefined)
      if (phoneFirst) await phone()
      await whole()
      if (!phoneFirst) await phone()
      expect(await row(b, 'dw'), `${by}, phone ${phoneFirst ? 'first' : 'last'}`).toMatchObject({ fault: null, state: by === 'peer' ? 'open' : 'restored' })
    }
  }
  // A repaired group of my own devices begins with (r, -1).
  const [a, b] = [await hub('a'), await hub('b')]
  const own = ownId()
  await a.store.createOwn(own, 'alice-laptop', mineA)
  await a.store.addDevice(own, 'alice-phone')
  await b.store.restoreDocks(await a.store.backupRows())
  const all = [{ repair: 1, epoch: -1, hash: H() }, ...Array.from({ length: 4 }, (_, i) => ({ repair: 1, epoch: i + 1, hash: H() }))]
  await b.store.learn(own, all.slice(3), 'device', 'alice-phone')
  await b.store.learn(own, all, 'device', 'alice-laptop')
  expect(await row(b, own)).toMatchObject({ fault: null, state: 'open' })
})
