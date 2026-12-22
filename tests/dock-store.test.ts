// The hub's dock mailbox (src/dock.ts) on its own, against a temporary dock.db.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DOCK_LIMITS, DockError, DockStore, bodyHash, type DockLimits, type Envelope } from '../src/dock.ts'

const dirs: string[] = []
const stores: DockStore[] = []

async function fresh(now = { t: 1_000_000 }, limits: Partial<DockLimits> = {}, role: 'sequencer' | 'follower' = 'sequencer') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-'))
  dirs.push(dir)
  const store = await DockStore.open(path.join(dir, 'dock.db'), () => now.t, limits)
  stores.push(store)
  await store.createDock({ id: 'd1', peerAddress: 'peer.example:1', peerDockKey: 'k', peerCa: 'ca', role, firstEpoch: 1 })
  return { store, dir, now }
}

afterEach(() => {
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const own = { device: 'laptop' }
const nonce = () => crypto.randomBytes(16).toString('base64url')
const body = (size = 256) => crypto.randomBytes(size).toString('base64')
// As the crate frames it: the MLS message's length, the message, zeros to a power of two of at least 256.
const framed = (inner: Buffer) => {
  const size = Math.max(256, 2 ** Math.ceil(Math.log2(inner.length + 4)))
  const out = Buffer.alloc(size)
  out.writeUInt32BE(inner.length, 0)
  inner.copy(out, 4)
  return out
}
const mail = (over: Partial<Envelope> = {}): Envelope => ({ v: 1, dock: 'd1', kind: 'app', repair: 0, epoch: 3, to: 'group', nonce: nonce(), alert: true, body: body(), ...over })
const commit = (repair: number, epoch: number, label: string) => {
  const b = framed(Buffer.from(label))
  return { envelope: mail({ kind: epoch === -1 ? 'welcome' : 'commit', repair, epoch, alert: false, body: b.toString('base64') }), hash: bodyHash(b) }
}
const status = async (p: Promise<unknown>) => p.then(() => 0, (e: unknown) => (e instanceof DockError ? e.status : -1))
const count = async (store: DockStore, sql: string) => Number((await store.db.execute(sql)).rows[0]!['n'])

describe('dock mailbox', () => {
  it('stores one copy per device and nonce, and a second try of the same nonce stores nothing', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.addDevice('d1', 'desktop')
    const m = mail()
    expect(await store.deliver('d1', m)).toEqual({ stored: 2 })
    expect(await store.deliver('d1', m)).toEqual({ stored: 0 })
    const { items } = await store.mail('d1', 'laptop')
    await store.ack('d1', 'laptop', { run: store.run, seq: items[0]!.seq })
    expect(await store.deliver('d1', m)).toEqual({ stored: 0 })
    expect((await store.mail('d1', 'laptop')).items).toEqual([])
  })

  it('addresses devices by route only, at most 64 routes, and adding a device twice at once gives one route', async () => {
    const { store } = await fresh()
    const [route, again] = await Promise.all([store.addDevice('d1', 'laptop'), store.addDevice('d1', 'laptop')])
    expect(again).toBe(route)
    await store.addDevice('d1', 'desktop')
    expect(route).not.toContain('laptop')
    expect(await store.deliver('d1', mail({ to: [route] }))).toEqual({ stored: 1 })
    expect((await store.mail('d1', 'desktop')).items).toEqual([])
    expect(await status(store.deliver('d1', mail({ to: Array.from({ length: 65 }, () => route) })))).toBe(400)
  })

  it('refuses a body that is not padded, too large, or an unknown kind, and commits outside submit', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    expect(await status(store.deliver('d1', mail({ body: body(300) })))).toBe(400)
    expect(await status(store.deliver('d1', mail({ body: body(100) })))).toBe(400)
    expect(await status(store.deliver('d1', mail({ body: body(DOCK_LIMITS.body * 2) })))).toBe(413)
    expect(await status(store.deliver('d1', mail({ kind: 'note' })))).toBe(400)
    expect(await status(store.deliver('d1', mail({ dock: 'd2' })))).toBe(400)
    expect(await status(store.deliver('d1', commit(0, 1, 'c').envelope))).toBe(400)
  })

  it('answers 507 when the mailbox is full, by bytes and by count', async () => {
    const { store } = await fresh(undefined, { waitingBytes: 4 * 1024 })
    await store.addDevice('d1', 'laptop')
    for (let i = 0; i < 4; i++) await store.deliver('d1', mail({ body: body(1024) }))
    expect(await status(store.deliver('d1', mail({ body: body(1024) })))).toBe(507)
    const counted = (await fresh(undefined, { waitingItems: 3 })).store
    await counted.addDevice('d1', 'laptop')
    for (let i = 0; i < 3; i++) await counted.deliver('d1', mail())
    expect(await status(counted.deliver('d1', mail()))).toBe(507)
  })

  it('counts a full mailbox without reading the blobs', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    const plan = (await store.db.execute("EXPLAIN QUERY PLAN SELECT device, COUNT(*) AS n, SUM(size) AS bytes, MIN(received) AS oldest FROM dock_mail INDEXED BY dock_mail_waiting WHERE dock = 'd1' AND control = 0 AND acked IS NULL GROUP BY device")).rows.map((r) => String(r['detail'])).join(' ')
    expect(plan).toContain('COVERING INDEX dock_mail_waiting')
  })

  it('a cursor from another run reads from the start', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.deliver('d1', mail())
    await store.deliver('d1', mail())
    const first = await store.mail('d1', 'laptop')
    const last = first.items.at(-1)!.seq
    expect((await store.mail('d1', 'laptop', { run: first.run, after: last })).items).toEqual([])
    const oldRun = first.run
    await store.newRun()
    expect((await store.mail('d1', 'laptop', { run: oldRun, after: last })).items).toHaveLength(2)
    expect(await status(store.ack('d1', 'laptop', { run: oldRun, seq: last }))).toBe(409)
  })

  it('one answer stops at 4 MB and says there is more', async () => {
    const { store } = await fresh(undefined, { answerBytes: 3 * 1024 })
    await store.addDevice('d1', 'laptop')
    for (let i = 0; i < 5; i++) await store.deliver('d1', mail({ body: body(1024) }))
    const first = await store.mail('d1', 'laptop')
    expect(first.items).toHaveLength(3)
    expect(first.more).toBe(true)
    const rest = await store.mail('d1', 'laptop', { run: first.run, after: first.items.at(-1)!.seq })
    expect(rest.items).toHaveLength(2)
    expect(rest.more).toBe(false)
  })

  it('alerts only for app mail marked to alert, and not once any device read it, also after taking it', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.addDevice('d1', 'phone')
    await store.deliver('d1', mail({ kind: 'receipt', alert: true }))
    await store.deliver('d1', mail({ kind: 'sas', alert: true }))
    expect(await store.owesAlert('d1', 'phone')).toBe(false)
    const m = mail()
    await store.deliver('d1', m)
    expect(await store.owesAlert('d1', 'phone')).toBe(true)
    // Taken now on the laptop, read there later: the phone is no longer owed.
    const { run, items } = await store.mail('d1', 'laptop')
    await store.ack('d1', 'laptop', { run, seq: items.at(-1)!.seq })
    expect(await store.owesAlert('d1', 'phone')).toBe(true)
    await store.read('d1', [m.nonce])
    expect(await store.owesAlert('d1', 'phone')).toBe(false)
    // Read while taking: the same.
    const n = mail()
    await store.deliver('d1', n)
    const got = await store.mail('d1', 'laptop', { run, after: items.at(-1)!.seq })
    await store.ack('d1', 'laptop', { run, seq: got.items.at(-1)!.seq, read: true })
    expect(await store.owesAlert('d1', 'phone')).toBe(false)
  })

  it('takes a commit, stores it for this hub and queues it for the peer in one step, by the body hash', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    const a = commit(0, 1, 'a')
    expect(await store.submit('d1', a.envelope, own)).toEqual({ accepted: true, hash: a.hash })
    expect(await store.submit('d1', a.envelope, own)).toEqual({ accepted: true, hash: a.hash })
    const b = commit(0, 1, 'b')
    expect(await store.submit('d1', b.envelope, 'peer')).toEqual({ accepted: false, hash: a.hash })
    expect((await store.mail('d1', 'laptop')).items.map((i) => i.nonce)).toEqual([a.envelope.nonce])
    expect((await store.dueForPeer()).map((d) => d.nonce)).toEqual([a.envelope.nonce])
    expect(await status(store.submit('d1', commit(0, 3, 'c').envelope, own))).toBe(422)
    expect(await store.submit('d1', commit(0, 2, 'c').envelope, own)).toMatchObject({ accepted: true })
  })

  it('a commit that does not fit is not taken (the line stays open)', async () => {
    const { store } = await fresh(undefined, { controlItems: 1 })
    await store.addDevice('d1', 'laptop')
    await store.deliver('d1', mail({ kind: 'contest', alert: false }))
    const a = commit(0, 1, 'a')
    expect(await status(store.submit('d1', a.envelope, own))).toBe(507)
    expect(await store.epochList('d1')).toEqual([])
    const { run, items } = await store.mail('d1', 'laptop')
    await store.ack('d1', 'laptop', { run, seq: items[0]!.seq })
    expect(await store.submit('d1', a.envelope, own)).toEqual({ accepted: true, hash: a.hash })
  })

  it('commits pass a mailbox and a line to the other hub full of messages, and all is read in the order it came (rule 10)', async () => {
    const { store } = await fresh(undefined, { waitingItems: 2 })
    await store.addDevice('d1', 'laptop')
    await store.deliver('d1', mail())
    await store.deliver('d1', mail())
    expect(await status(store.deliver('d1', mail()))).toBe(507)
    await store.queueForPeer('d1', mail())
    await store.queueForPeer('d1', mail())
    expect(await status(store.queueForPeer('d1', mail()))).toBe(507)
    expect(await store.submit('d1', commit(0, 1, 'a').envelope, own)).toMatchObject({ accepted: true })
    expect(await store.deliver('d1', mail({ kind: 'contest', alert: false }))).toEqual({ stored: 1 })
    expect((await store.mail('d1', 'laptop')).items.map((i) => i.kind)).toEqual(['app', 'app', 'commit', 'contest'])
  })

  it('counts epochs per repair number; the first repair for a number is taken and a lower one refused (rules 1, 2)', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.submit('d1', commit(0, 1, 'a').envelope, own)
    const w1 = commit(1, -1, 'w1')
    expect(await store.submit('d1', w1.envelope, own)).toEqual({ accepted: true, hash: w1.hash })
    expect(await store.submit('d1', commit(1, -1, 'other').envelope, 'peer')).toEqual({ accepted: false, hash: w1.hash })
    expect(await status(store.submit('d1', commit(0, 2, 'old group').envelope, own))).toBe(422)
    expect(await store.submit('d1', commit(1, 1, 'c').envelope, own)).toMatchObject({ accepted: true })
    expect(await status(store.submit('d1', commit(0, -1, 'lower').envelope, own))).toBe(422)
  })

  it('mail read and taken in parts leaves nothing out, with a commit among the messages', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    const sent: string[] = []
    for (let i = 0; i < 7; i++) {
      const m = i === 5 ? commit(0, 1, 'a').envelope : mail()
      sent.push(m.nonce)
      await (i === 5 ? store.submit('d1', m, own) : store.deliver('d1', m))
    }
    const seen: string[] = []
    for (let more = true, after = 0; more;) {
      const got = await store.mail('d1', 'laptop', { run: store.run, after }, 3)
      seen.push(...got.items.map((i) => i.nonce))
      after = got.items.at(-1)!.seq
      await store.ack('d1', 'laptop', { run: got.run, seq: after })
      more = got.more
    }
    expect(seen).toEqual(sent)
  })

  it('a laptop in a drawer never stops the dock: it loses its place when its mail fills the room', async () => {
    const now = { t: 1_000_000 }
    const { store } = await fresh(now, { waitingItems: 100, controlItems: 100 })
    await store.addDevice('d1', 'laptop')
    await store.addDevice('d1', 'desktop')
    await store.addDevice('d1', 'drawer')
    for (let day = 0; day < 20; day++) {
      now.t += 24 * 3600_000
      for (let i = 0; i < 10; i++) {
        const c = commit(0, day * 10 + i + 1, `${day}-${i}`).envelope
        expect(await store.submit('d1', c, { device: 'desktop' })).toMatchObject({ accepted: true })
        await store.sentToPeer('d1', c.nonce)
        await store.deliver('d1', mail())
      }
      const got = await store.mail('d1', 'desktop', {}, 500)
      expect(got.items).toHaveLength(20)
      await store.ack('d1', 'desktop', { run: got.run, seq: got.items.at(-1)!.seq })
      expect(await status(store.mail('d1', 'drawer'))).toBe(day < 10 ? 0 : 404)
    }
  })

  it('a device that was here this week keeps its place, however much is sent to it', async () => {
    const { store, now } = await fresh(undefined, { waitingItems: 5, waitingBytes: 4 * 1024 })
    await store.addDevice('d1', 'laptop')
    for (let i = 0; i < 5; i++) await store.deliver('d1', mail())
    now.t += DOCK_LIMITS.awayMs - 1
    expect(await status(store.deliver('d1', mail()))).toBe(507)
    expect(await status(store.deliver('d1', mail({ body: body(4096) })))).toBe(507)
    expect((await store.mail('d1', 'laptop')).items).toHaveLength(5)
  })

  it('the other hub only passes commits on, and keeps their list', async () => {
    const { store } = await fresh(undefined, {}, 'follower')
    await store.addDevice('d1', 'laptop')
    const a = commit(0, 1, 'a')
    expect(await store.submit('d1', a.envelope, own)).toEqual({ forwarded: true })
    expect((await store.dueForPeer()).map((d) => d.nonce)).toEqual([a.envelope.nonce])
    expect((await store.mail('d1', 'laptop')).items).toEqual([])
    const b = commit(0, 2, 'b')
    expect(await store.submit('d1', b.envelope, 'peer')).toEqual({ forwarded: true })
    expect((await store.mail('d1', 'laptop')).items.map((i) => i.nonce)).toEqual([b.envelope.nonce])
    expect(await store.epochList('d1')).toEqual([{ repair: 0, epoch: 2, hash: b.hash }])
  })

  it('nobody can use up the repair numbers', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    for (const far of [Number.MAX_SAFE_INTEGER, DOCK_LIMITS.repairAhead + 1]) expect(await status(store.submit('d1', commit(far, -1, 'far').envelope, 'peer'))).toBe(409)
    expect(await status(store.learn('d1', [{ repair: Number.MAX_SAFE_INTEGER, epoch: -1, hash: 'x'.repeat(43) }], 'device'))).toBe(400)
    expect(await store.submit('d1', commit(1, -1, 'honest').envelope, own)).toMatchObject({ accepted: true })
  })

  it('the outbox goes in strict order, waits per dock, drops what is refused for good, and closes on 410', async () => {
    const { store, now } = await fresh()
    const [m1, m2] = [mail(), mail()]
    await store.queueForPeer('d1', m1)
    await store.queueForPeer('d1', m2)
    expect((await store.dueForPeer()).map((d) => d.nonce)).toEqual([m1.nonce])
    expect(await store.peerFailed('d1', m1.nonce, 503)).toBe('waits')
    expect(await store.dueForPeer()).toEqual([])
    now.t += 2000
    expect((await store.dueForPeer()).map((d) => d.nonce)).toEqual([m1.nonce])
    for (let i = 0; i < 30; i++) {
      await store.peerFailed('d1', m1.nonce)
      now.t += 15 * 60_000
    }
    expect((await store.dueForPeer()).map((d) => d.nonce)).toEqual([m1.nonce])
    expect(await store.peerFailed('d1', m1.nonce, 413)).toBe('dropped')
    expect((await store.refused('d1')).map((r) => r.nonce)).toEqual([m1.nonce])
    expect((await store.dueForPeer()).map((d) => d.nonce)).toEqual([m2.nonce])
    await store.sentToPeer('d1', m2.nonce)
    expect(await store.dueForPeer()).toEqual([])
    await store.queueForPeer('d1', mail())
    expect(await store.peerFailed('d1', (await store.dueForPeer())[0]!.nonce, 410)).toBe('undocked')
    expect(await status(store.deliver('d1', mail()))).toBe(410)
  })

  it('the outbox has the same limit as the mailbox', async () => {
    const { store } = await fresh(undefined, { waitingItems: 2 })
    await store.queueForPeer('d1', mail())
    await store.queueForPeer('d1', mail())
    expect(await status(store.queueForPeer('d1', mail()))).toBe(507)
  })

  it('keeps at most so many taken nonces per dock, the oldest going first', async () => {
    const { store, now } = await fresh(undefined, { keptNonces: 3 })
    await store.addDevice('d1', 'laptop')
    for (let i = 0; i < 6; i++) {
      await store.deliver('d1', mail())
      const { run, items } = await store.mail('d1', 'laptop')
      await store.ack('d1', 'laptop', { run, seq: items[0]!.seq })
      now.t += 1
    }
    await store.deliver('d1', mail())
    expect(await count(store, 'SELECT COUNT(*) AS n FROM dock_mail WHERE acked IS NOT NULL')).toBe(3)
  })

  it('only the ordering hub orders, and a new dock starts at its first epoch', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    expect(await status(store.submit('d1', commit(0, 0, 'before').envelope, own))).toBe(422)
    expect(await store.submit('d1', commit(0, 1, 'first').envelope, own)).toMatchObject({ accepted: true })
  })

  it('a restored ordering hub orders nothing until its list was compared with the other hub', async () => {
    const { store, dir } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.submit('d1', commit(0, 1, 'a').envelope, own)
    const rows = await store.backupRows()
    const restored = await DockStore.open(path.join(dir, 'restored.db'))
    stores.push(restored)
    await restored.restoreDocks(rows)
    await restored.addDevice('d1', 'laptop')
    expect(await restored.deliver('d1', mail())).toEqual({ stored: 1 })
    // An old commit again, for the epoch already given before the backup's copy was lost: refused, not taken.
    expect(await status(restored.submit('d1', commit(0, 1, 'stale').envelope, own))).toBe(409)
    expect(await status(restored.submit('d1', commit(1, -1, 'repair').envelope, own))).toBe(409)
    const a = commit(0, 1, 'a')
    expect(await restored.learn('d1', [{ repair: 0, epoch: 1, hash: a.hash }], 'peer')).toEqual({ added: 1 })
    expect(await restored.submit('d1', commit(0, 2, 'b').envelope, own)).toMatchObject({ accepted: true })
    expect(restored.run).not.toBe(store.run)
  })

  it('a hub behind one of its devices orders nothing, and catches up from the list', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    const [one, two, three] = [commit(0, 1, 'one'), commit(0, 2, 'two'), commit(0, 3, 'three')]
    await store.submit('d1', one.envelope, own)
    const device = [{ repair: 0, epoch: 1, hash: one.hash }, { repair: 0, epoch: 2, hash: two.hash }, { repair: 0, epoch: 3, hash: three.hash }]
    expect(await store.reportPosition('d1', 'laptop', device[2]!)).toEqual({ behind: true, fault: false })
    expect(await status(store.submit('d1', commit(0, 2, 'other').envelope, own))).toBe(409)
    expect(await store.learn('d1', device, 'device')).toEqual({ added: 2 })
    expect(await store.reportPosition('d1', 'laptop', device[2]!)).toEqual({ behind: false, fault: false })
    expect(await store.submit('d1', commit(0, 4, 'four').envelope, own)).toMatchObject({ accepted: true })
  })

  it('a stolen device that names a change that never was cannot hold up its own removal', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.addDevice('d1', 'stolen')
    await store.submit('d1', commit(0, 1, 'a').envelope, own)
    const never = { repair: 0, epoch: 900, hash: 'x'.repeat(43) }
    expect(await store.reportPosition('d1', 'stolen', never)).toEqual({ behind: true, fault: false })
    expect(await status(store.submit('d1', commit(0, 2, 'removal').envelope, own))).toBe(409)
    // Signed out at the hub, the first step after a theft: what it named goes with it.
    await store.removeDevice('stolen')
    expect(await store.submit('d1', commit(0, 2, 'removal').envelope, own)).toMatchObject({ accepted: true })
    // And a repair is possible also while it is still there.
    await store.addDevice('d1', 'other')
    await store.reportPosition('d1', 'other', never)
    expect(await store.submit('d1', commit(1, -1, 'repair').envelope, own)).toMatchObject({ accepted: true })
    expect(await status(store.reportPosition('d1', 'gone', never))).toBe(404)
  })

  it('a device that still names a change from before the last repair holds nothing up', async () => {
    const { store, dir } = await fresh()
    await store.addDevice('d1', 'laptop')
    const w = commit(1, -1, 'w1')
    await store.submit('d1', w.envelope, own)
    const restored = await DockStore.open(path.join(dir, 'restored.db'))
    stores.push(restored)
    await restored.restoreDocks(await store.backupRows())
    await restored.addDevice('d1', 'laptop')
    const old = { repair: 0, epoch: 5, hash: 'x'.repeat(43) }
    expect(await restored.reportPosition('d1', 'laptop', old)).toEqual({ behind: true, fault: false })
    await restored.learn('d1', [{ repair: 1, epoch: -1, hash: w.hash }], 'peer')
    expect(await restored.reportPosition('d1', 'laptop', old)).toEqual({ behind: false, fault: false })
    expect(await restored.submit('d1', commit(1, 1, 'next').envelope, own)).toMatchObject({ accepted: true })
  })

  it('a restored ordering hub learns what it had taken from the other hub, and takes no second one', async () => {
    const follower = (await fresh(undefined, {}, 'follower')).store
    const { store, dir } = await fresh()
    await store.addDevice('d1', 'laptop')
    for (const n of [1, 2]) {
      const c = commit(0, n, `c${n}`)
      await store.submit('d1', c.envelope, own)
      await follower.submit('d1', c.envelope, 'peer')
    }
    const restored = await DockStore.open(path.join(dir, 'restored.db'))
    stores.push(restored)
    await restored.restoreDocks(await store.backupRows())
    await restored.addDevice('d1', 'laptop')
    expect(await restored.learn('d1', await follower.epochList('d1'), 'peer')).toEqual({ added: 2 })
    expect(await restored.submit('d1', commit(0, 1, 'another').envelope, own)).toMatchObject({ accepted: false })
    expect(await restored.submit('d1', commit(0, 3, 'next').envelope, own)).toMatchObject({ accepted: true })
  })

  it('a list that is not the beginning of the other stops commits until a repair (6.5)', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    const [one, two] = [commit(0, 1, 'one'), commit(0, 2, 'two')]
    await store.submit('d1', one.envelope, own)
    await store.submit('d1', two.envelope, own)
    const forked = commit(0, 2, 'forked')
    expect(await status(store.learn('d1', [{ repair: 0, epoch: 1, hash: one.hash }, { repair: 0, epoch: 2, hash: forked.hash }], 'peer'))).toBe(409)
    expect(await status(store.submit('d1', commit(0, 3, 'three').envelope, own))).toBe(409)
    expect(await store.reportPosition('d1', 'laptop', { repair: 0, epoch: 2, hash: forked.hash })).toEqual({ behind: false, fault: true })
    const w = commit(1, -1, 'w1')
    expect(await store.submit('d1', w.envelope, own)).toEqual({ accepted: true, hash: w.hash })
    expect(await store.submit('d1', commit(1, 1, 'after').envelope, own)).toMatchObject({ accepted: true })
  })

  it('a list that only goes further is learnt; one that skips is refused', async () => {
    const { store } = await fresh(undefined, {}, 'follower')
    const h = (x: string) => crypto.createHash('sha256').update(x).digest('base64url')
    expect(await store.learn('d1', [{ repair: 0, epoch: 1, hash: h('a') }, { repair: 0, epoch: 2, hash: h('b') }], 'peer')).toEqual({ added: 2 })
    expect(await store.learn('d1', [{ repair: 0, epoch: 1, hash: h('a') }], 'peer')).toEqual({ added: 0 })
    expect(await status(store.learn('d1', [{ repair: 0, epoch: 4, hash: h('d') }], 'peer'))).toBe(409)
  })

  it('undock drops everything but a closed row, also from the WAL file, and refuses anything later', async () => {
    const { store, dir } = await fresh()
    await store.addDevice('d1', 'laptop')
    const marker = Buffer.from('MARKER-dock-mail-0f3c')
    await store.deliver('d1', mail({ body: framed(marker).toString('base64') }))
    await store.queueForPeer('d1', mail())
    await store.submit('d1', commit(0, 1, 'a').envelope, own)
    await store.undock('d1')
    for (const table of ['dock_mail', 'dock_devices', 'dock_outbox', 'dock_epochs']) expect(await count(store, `SELECT COUNT(*) AS n FROM ${table}`)).toBe(0)
    expect((await store.backupRows())[0]).toMatchObject({ id: 'd1', state: 'undocked', peer_address: null, peer_ca: null })
    expect(await status(store.deliver('d1', mail()))).toBe(410)
    expect(await status(store.addDevice('d1', 'laptop'))).toBe(410)
    for (const f of fs.readdirSync(dir)) expect(fs.readFileSync(path.join(dir, f)).includes(marker)).toBe(false)
  })

  it('a device signed out at the hub loses its rows and mail, also through the sweep', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.addDevice('d1', 'desktop')
    await store.deliver('d1', mail())
    await store.sweepDevices(new Set(['desktop']))
    expect(await count(store, "SELECT COUNT(*) AS n FROM dock_mail WHERE device = 'laptop'")).toBe(0)
    expect(await count(store, "SELECT COUNT(*) AS n FROM dock_devices WHERE device = 'laptop'")).toBe(0)
    expect((await store.mail('d1', 'desktop')).items).toHaveLength(1)
  })

  it('a device away for 30 days loses its route with its mail, so it joins again instead of reading a hole', async () => {
    const { store, now } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.addDevice('d1', 'desktop')
    await store.deliver('d1', mail())
    const { run, items } = await store.mail('d1', 'desktop')
    await store.ack('d1', 'desktop', { run, seq: items[0]!.seq })
    now.t += DOCK_LIMITS.holdMs + 1
    expect(await store.sweep()).toEqual([{ dock: 'd1', device: 'laptop' }])
    expect(await count(store, "SELECT COUNT(*) AS n FROM dock_devices WHERE device = 'laptop'")).toBe(0)
    expect(await store.deliver('d1', mail())).toEqual({ stored: 1 })
  })

  it('keeps a body only until it is taken, and backups see the docks only', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.deliver('d1', mail())
    const { run, items } = await store.mail('d1', 'laptop')
    await store.ack('d1', 'laptop', { run, seq: items[0]!.seq })
    expect((await store.db.execute('SELECT body FROM dock_mail')).rows[0]!['body']).toBeNull()
    expect(Object.keys((await store.backupRows())[0]!).sort()).toEqual(['created', 'devices', 'first_epoch', 'id', 'peer_address', 'peer_ca', 'peer_dock_key', 'role', 'state', 'undocked', 'waiting'])
  })

  it('keeps the highest turn per device and gives it back as seen; a sign-out forgets it', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    expect((await store.mail('d1', 'laptop')).seen).toBe(0)
    await store.noteTurn('laptop', 7)
    await store.noteTurn('laptop', 5)
    expect((await store.mail('d1', 'laptop')).seen).toBe(7)
    expect(await status(store.noteTurn('laptop', -1))).toBe(400)
    await store.removeDevice('laptop')
    await store.addDevice('d1', 'laptop')
    expect((await store.mail('d1', 'laptop')).seen).toBe(0)
  })

  it('a Welcome for an own added device waits beside its commit and goes out, first in its box, when the hash is taken', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    const add = commit(0, 1, 'add desktop')
    const w = { device: 'desktop', nonce: nonce(), body: framed(Buffer.from('welcome')).toString('base64') }
    expect(await store.submit('d1', add.envelope, own, w)).toEqual({ accepted: true, hash: add.hash })
    expect((await store.mail('d1', 'laptop')).items.map((i) => i.kind)).toEqual(['commit'])
    expect((await store.mail('d1', 'desktop')).items.map((i) => i.kind)).toEqual(['welcome'])
    // Given again for the taken hash: nothing changes.
    expect(await store.submit('d1', add.envelope, own, w)).toEqual({ accepted: true, hash: add.hash })
    expect((await store.mail('d1', 'desktop')).items).toHaveLength(1)
    expect(await count(store, 'SELECT COUNT(*) AS n FROM dock_welcomes')).toBe(0)
  })

  it('a Welcome beside a commit that loses is deleted, and none is taken from the other hub', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.submit('d1', commit(0, 1, 'theirs').envelope, 'peer')
    const mine = commit(0, 1, 'mine')
    const w = { device: 'desktop', nonce: nonce(), body: framed(Buffer.from('welcome')).toString('base64') }
    expect(await store.submit('d1', mine.envelope, own, w)).toMatchObject({ accepted: false })
    expect(await count(store, "SELECT COUNT(*) AS n FROM dock_devices WHERE device = 'desktop'")).toBe(0)
    expect(await count(store, 'SELECT COUNT(*) AS n FROM dock_welcomes')).toBe(0)
    expect(await status(store.submit('d1', commit(0, 2, 'x').envelope, 'peer', w))).toBe(400)
  })

  it('on the other hub the Welcome goes out when the taken commit comes back', async () => {
    const { store } = await fresh(undefined, {}, 'follower')
    await store.addDevice('d1', 'laptop')
    const add = commit(0, 1, 'add desktop')
    const w = { device: 'desktop', nonce: nonce(), body: framed(Buffer.from('welcome')).toString('base64') }
    expect(await store.submit('d1', add.envelope, own, w)).toEqual({ forwarded: true })
    expect(await count(store, "SELECT COUNT(*) AS n FROM dock_devices WHERE device = 'desktop'")).toBe(0)
    await store.submit('d1', add.envelope, 'peer')
    await store.submit('d1', add.envelope, 'peer')
    expect((await store.mail('d1', 'desktop')).items.map((i) => i.kind)).toEqual(['welcome'])
    expect((await store.mail('d1', 'laptop')).items.map((i) => i.kind)).toEqual(['commit'])
  })

  it('a change this hub knows only from the list still reaches its devices when it comes', async () => {
    const { store } = await fresh(undefined, {}, 'follower')
    await store.addDevice('d1', 'laptop')
    const c = commit(0, 1, 'a')
    // The other hub's list was read (after a restore) while the change itself still waited in its line.
    await store.learn('d1', [{ repair: 0, epoch: 1, hash: c.hash }], 'peer')
    await store.submit('d1', c.envelope, 'peer')
    expect((await store.mail('d1', 'laptop')).items.map((i) => i.kind)).toEqual(['commit'])
  })

  it('a change given again to an ordering hub that knows it only from the list goes to all', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    const c = commit(0, 1, 'a')
    await store.learn('d1', [{ repair: 0, epoch: 1, hash: c.hash }], 'peer')
    expect(await store.submit('d1', c.envelope, own)).toEqual({ accepted: true, hash: c.hash })
    expect((await store.mail('d1', 'laptop')).items.map((i) => i.kind)).toEqual(['commit'])
    expect(await store.dueForPeer()).toHaveLength(1)
  })

  it('a device that joins again as a new one finds its Welcome first, and what came since stays', async () => {
    const { store } = await fresh()
    for (const d of ['laptop', 'desktop']) await store.addDevice('d1', d)
    await store.deliver('d1', mail())
    const again = commit(0, 1, 'desktop again')
    const w = { device: 'desktop', nonce: nonce(), body: framed(Buffer.from('welcome')).toString('base64') }
    await store.submit('d1', again.envelope, own, w)
    expect((await store.mail('d1', 'desktop')).items.map((i) => i.kind)).toEqual(['welcome'])
    expect((await store.mail('d1', 'laptop')).items.map((i) => i.kind)).toEqual(['app', 'commit'])
    await store.deliver('d1', mail())
    await store.submit('d1', again.envelope, own, { ...w, nonce: nonce() })
    expect((await store.mail('d1', 'desktop')).items.map((i) => i.kind)).toEqual(['welcome', 'app'])
  })

  it('no Welcome is left behind: not one given late on the other hub, nor one for a change that was never taken, nor of a device signed out', async () => {
    const { store } = await fresh(undefined, {}, 'follower')
    await store.addDevice('d1', 'laptop')
    const left = () => count(store, 'SELECT COUNT(*) AS n FROM dock_welcomes')
    const w = (device: string) => ({ device, nonce: nonce(), body: framed(Buffer.from('welcome')).toString('base64') })
    await store.submit('d1', commit(0, 1, 'mine').envelope, own, w('desktop'))
    const theirs = commit(0, 1, 'theirs')
    await store.submit('d1', theirs.envelope, 'peer')
    expect(await left()).toBe(0)
    await store.submit('d1', commit(0, 1, 'late').envelope, own, w('desktop'))
    expect(await left()).toBe(0)
    await store.submit('d1', commit(0, 2, 'never').envelope, own, w('desktop'))
    await store.submit('d1', commit(1, -1, 'repair').envelope, 'peer')
    expect(await left()).toBe(0)
    await store.submit('d1', commit(1, 1, 'add').envelope, own, w('phone'))
    await store.noteTurn('phone', 3)
    await store.sweepDevices(new Set(['laptop']))
    expect(await left()).toBe(0)
    expect(await count(store, 'SELECT COUNT(*) AS n FROM dock_turns')).toBe(0)
  })

  it('a device gets its mail only once the disk has it: after a power cut its number goes to other mail', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    const real = fs.fdatasync
    const held: Array<() => void> = []
    const disk = vi.spyOn(fs, 'fdatasync').mockImplementation(((fd: number, done: (error: Error | null) => void) => void held.push(() => real(fd, done))) as typeof fs.fdatasync)
    try {
      await store.deliver('d1', mail())
      let answered = false
      const reading = store.mail('d1', 'laptop').then((m) => { answered = true; return m.items.length })
      await new Promise((r) => setTimeout(r, 150))
      expect(answered).toBe(false)
      disk.mockRestore()
      for (const go of held.splice(0)) go()
      expect(await reading).toBe(1)
    } finally {
      disk.mockRestore()
      for (const go of held.splice(0)) go()
    }
  })

  it('undock leaves no sealed body behind, in the file or its WAL, also with writes flushed together', async () => {
    const { store, dir } = await fresh()
    await store.addDevice('d1', 'laptop')
    const marker = Buffer.from('UNDOCK-MARKER-'.repeat(20))
    await store.deliver('d1', mail({ body: framed(marker).toString('base64') }))
    await store.queueForPeer('d1', mail({ body: framed(marker).toString('base64') }))
    await store.undock('d1')
    for (const f of ['dock.db', 'dock.db-wal']) {
      const file = path.join(dir, f)
      if (fs.existsSync(file)) expect(fs.readFileSync(file).includes(marker.subarray(0, 28))).toBe(false)
    }
  })

  it('a backup holds each open dock\'s own devices: restored, they get mail with a new run, and one signed out meanwhile is swept', async () => {
    const { store, dir } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.addDevice('d1', 'desktop')
    await store.deliver('d1', mail())
    const rows = JSON.parse(JSON.stringify(await store.backupRows()))
    expect(rows[0].devices.map((d: { device: string }) => d.device)).toEqual(['desktop', 'laptop'])
    expect(JSON.stringify(rows)).not.toMatch(/body|ahead|turn/)
    const restored = await DockStore.open(path.join(dir, 'restored.db'))
    stores.push(restored)
    await restored.restoreDocks(rows)
    const answer = await restored.mail('d1', 'laptop')
    expect(answer.run).not.toBe(store.run)
    expect(answer.items).toEqual([])
    // The other hub's `to` still fits: the same routes.
    expect(await count(restored, 'SELECT COUNT(*) AS n FROM dock_devices')).toBe(2)
    expect((await restored.backupRows())[0]!['devices']).toEqual(rows[0].devices)
    await restored.sweepDevices(new Set(['laptop']))
    expect(await status(restored.mail('d1', 'desktop'))).toBe(404)
    // An older backup without the list: the docks come back, the devices join again.
    const older = await DockStore.open(path.join(dir, 'older.db'))
    stores.push(older)
    await older.restoreDocks(rows.map(({ devices: _, ...r }: Record<string, unknown>) => r))
    expect(await status(older.mail('d1', 'laptop'))).toBe(404)
  })

  it('an undocked dock is backed up without devices', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.undock('d1')
    expect((await store.backupRows())[0]!['devices']).toEqual([])
  })
})
