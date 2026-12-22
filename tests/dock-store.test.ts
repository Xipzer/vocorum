// The hub's dock mailbox (src/dock.ts) on its own, against a temporary dock.db.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DOCK_LIMITS, DockError, DockStore, type DockLimits, type Envelope } from '../src/dock.ts'

const dirs: string[] = []
const stores: DockStore[] = []

async function fresh(now = { t: 1_000_000 }, limits: Partial<DockLimits> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-'))
  dirs.push(dir)
  const store = await DockStore.open(path.join(dir, 'dock.db'), () => now.t, limits)
  stores.push(store)
  await store.createDock({ id: 'd1', peerAddress: 'peer.example:1', peerDockKey: 'k', peerCa: 'ca', role: 'sequencer' })
  return { store, dir, now }
}

afterEach(() => {
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const nonce = () => crypto.randomBytes(16).toString('base64url')
const body = (size = 256) => crypto.randomBytes(size).toString('base64')
const mail = (over: Partial<Envelope> = {}): Envelope => ({ v: 1, dock: 'd1', kind: 'app', repair: 0, epoch: 3, to: 'group', nonce: nonce(), alert: true, body: body(), ...over })
const status = async (p: Promise<unknown>) => p.then(() => 0, (e: unknown) => (e instanceof DockError ? e.status : -1))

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

  it('addresses devices by route only, and the peer never needs a device id', async () => {
    const { store } = await fresh()
    const route = await store.addDevice('d1', 'laptop')
    await store.addDevice('d1', 'desktop')
    expect(route).not.toContain('laptop')
    expect(await store.deliver('d1', mail({ to: [route] }))).toEqual({ stored: 1 })
    expect((await store.mail('d1', 'desktop')).items).toEqual([])
  })

  it('refuses a body that is not padded, too large, or an unknown kind', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    expect(await status(store.deliver('d1', mail({ body: body(300) })))).toBe(400)
    expect(await status(store.deliver('d1', mail({ body: body(100) })))).toBe(400)
    expect(await status(store.deliver('d1', mail({ body: body(DOCK_LIMITS.body * 2) })))).toBe(413)
    expect(await status(store.deliver('d1', mail({ kind: 'note' })))).toBe(400)
    expect(await status(store.deliver('d1', mail({ dock: 'd2' })))).toBe(400)
  })

  it('answers 507 when the mailbox is full', async () => {
    // Small limits, the same checks: by bytes, then by count.
    const { store } = await fresh(undefined, { waitingBytes: 4 * 1024 })
    await store.addDevice('d1', 'laptop')
    for (let i = 0; i < 4; i++) await store.deliver('d1', mail({ body: body(1024) }))
    expect(await status(store.deliver('d1', mail({ body: body(1024) })))).toBe(507)
    const counted = (await fresh(undefined, { waitingItems: 3 })).store
    await counted.addDevice('d1', 'laptop')
    for (let i = 0; i < 3; i++) await counted.deliver('d1', mail())
    expect(await status(counted.deliver('d1', mail()))).toBe(507)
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

  it('alerts only for app mail marked to alert, and not once it was read or taken', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.deliver('d1', mail({ kind: 'receipt', alert: true }))
    await store.deliver('d1', mail({ kind: 'commit', alert: true }))
    expect(await store.owesAlert('d1', 'laptop')).toBe(false)
    await store.deliver('d1', mail())
    expect(await store.owesAlert('d1', 'laptop')).toBe(true)
    const { run, items } = await store.mail('d1', 'laptop')
    await store.ack('d1', 'laptop', { run, seq: items.at(-1)!.seq, read: true })
    expect(await store.owesAlert('d1', 'laptop')).toBe(false)
  })

  it('takes the first commit of an epoch, answers the same hash again, and names the taken one to others', async () => {
    const { store } = await fresh()
    const h = (s: string) => crypto.createHash('sha256').update(s).digest('base64url')
    expect(await store.takeCommit('d1', 0, 4, h('a'))).toEqual({ accepted: true, hash: h('a') })
    expect(await store.takeCommit('d1', 0, 4, h('a'))).toEqual({ accepted: true, hash: h('a') })
    expect(await store.takeCommit('d1', 0, 4, h('b'))).toEqual({ accepted: false, hash: h('a') })
    expect(await status(store.takeCommit('d1', 0, 6, h('c')))).toBe(409)
    expect(await store.takeCommit('d1', 0, 5, h('c'))).toEqual({ accepted: true, hash: h('c') })
  })

  it('counts epochs per repair number, so a repaired group starting at 0 is not "epoch moved" (rule 1)', async () => {
    const { store } = await fresh()
    const h = (x: string) => crypto.createHash('sha256').update(x).digest('base64url')
    await store.takeCommit('d1', 0, 0, h('a'))
    await store.takeCommit('d1', 0, 1, h('b'))
    expect(await store.takeRepair('d1', 1, h('w1'))).toEqual({ accepted: true, hash: h('w1') })
    expect(await store.takeCommit('d1', 1, 0, h('c'))).toEqual({ accepted: true, hash: h('c') })
  })

  it('takes the first repair for a number and refuses an equal or lower one after (rule 2)', async () => {
    const { store } = await fresh()
    const h = (x: string) => crypto.createHash('sha256').update(x).digest('base64url')
    expect(await store.takeRepair('d1', 1, h('mine'))).toEqual({ accepted: true, hash: h('mine') })
    expect(await store.takeRepair('d1', 1, h('theirs'))).toEqual({ accepted: false, hash: h('mine') })
    expect(await store.takeRepair('d1', 1, h('mine'))).toEqual({ accepted: true, hash: h('mine') })
    expect(await status(store.takeRepair('d1', 0, h('old')))).toBe(409)
    expect(await store.takeRepair('d1', 2, h('next'))).toEqual({ accepted: true, hash: h('next') })
  })

  it('commits and contests go first and have their own limit, so full messages cannot hold up a removal (rule 10)', async () => {
    const { store } = await fresh(undefined, { waitingItems: 2 })
    await store.addDevice('d1', 'laptop')
    await store.deliver('d1', mail())
    await store.deliver('d1', mail())
    expect(await status(store.deliver('d1', mail()))).toBe(507)
    expect(await store.deliver('d1', mail({ kind: 'commit', alert: false }))).toEqual({ stored: 1 })
    expect(await store.deliver('d1', mail({ kind: 'contest', alert: false }))).toEqual({ stored: 1 })
    const kinds = (await store.mail('d1', 'laptop')).items.map((i) => i.kind)
    expect(kinds).toEqual(['commit', 'contest', 'app', 'app'])
  })

  it('only the ordering hub orders commits', async () => {
    const { store } = await fresh()
    await store.createDock({ id: 'd2', peerAddress: 'p', peerDockKey: 'k', peerCa: 'ca', role: 'follower' })
    expect(await status(store.takeCommit('d2', 0, 1, 'x'.repeat(43)))).toBe(409)
  })

  it('undock drops mail, routes, epochs and the outbox at once, keeps a closed row, and refuses anything later', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.deliver('d1', mail())
    await store.queueForPeer('d1', mail())
    await store.takeCommit('d1', 0, 1, 'x'.repeat(43))
    await store.undock('d1')
    for (const table of ['dock_mail', 'dock_devices', 'dock_outbox', 'dock_epochs']) expect((await store.db.execute(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0]!['n']).toBe(0)
    expect((await store.backupRows())[0]).toMatchObject({ id: 'd1', state: 'undocked', peer_address: null, peer_ca: null })
    expect(await status(store.deliver('d1', mail()))).toBe(410)
    expect(await status(store.addDevice('d1', 'laptop'))).toBe(410)
  })

  it('a device signed out at the hub loses its rows and mail, also through the sweep', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.addDevice('d1', 'desktop')
    await store.deliver('d1', mail())
    await store.sweepDevices(new Set(['desktop']))
    expect((await store.db.execute("SELECT COUNT(*) AS n FROM dock_mail WHERE device = 'laptop'")).rows[0]!['n']).toBe(0)
    expect((await store.db.execute("SELECT COUNT(*) AS n FROM dock_devices WHERE device = 'laptop'")).rows[0]!['n']).toBe(0)
    expect((await store.mail('d1', 'desktop')).items).toHaveLength(1)
  })

  it('the outbox backs off up to 15 minutes and keeps trying', async () => {
    const { store, now } = await fresh()
    const m = mail()
    await store.queueForPeer('d1', m)
    for (let i = 0; i < 30; i++) {
      const [due] = await store.dueForPeer()
      expect(due?.nonce).toBe(m.nonce)
      await store.peerFailed(m.nonce)
      now.t += 15 * 60_000
    }
    await store.sentToPeer(m.nonce)
    expect(await store.dueForPeer()).toEqual([])
  })

  it('forgets taken nonces and untaken mail after 30 days', async () => {
    const { store, now } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.deliver('d1', mail())
    now.t += DOCK_LIMITS.holdMs + 1
    await store.sweep()
    expect((await store.db.execute('SELECT COUNT(*) AS n FROM dock_mail')).rows[0]!['n']).toBe(0)
  })

  it('keeps a body only until it is taken, and backups see no mail', async () => {
    const { store } = await fresh()
    await store.addDevice('d1', 'laptop')
    await store.deliver('d1', mail())
    const { run, items } = await store.mail('d1', 'laptop')
    await store.ack('d1', 'laptop', { run, seq: items[0]!.seq })
    expect((await store.db.execute('SELECT body FROM dock_mail')).rows[0]!['body']).toBeNull()
    expect(Object.keys((await store.backupRows())[0]!).sort()).toEqual(['id', 'peer_address', 'peer_ca', 'role', 'state'])
  })

  it('a hub restored from a backup orders nothing while one of its devices is ahead, and catches up from its list', async () => {
    const { store } = await fresh()
    const h = (x: string) => crypto.createHash('sha256').update(x).digest('base64url')
    await store.takeCommit('d1', 0, 1, h('one'))
    // The backup was taken here; the hub then took epoch 2 and 3, and was restored.
    const device = [{ repair: 0, epoch: 1, hash: h('one') }, { repair: 0, epoch: 2, hash: h('two') }, { repair: 0, epoch: 3, hash: h('three') }]
    expect(await store.reportPosition('d1', device[2]!)).toEqual({ behind: true, fault: false })
    expect(await status(store.takeCommit('d1', 0, 2, h('other')))).toBe(409)
    expect(await store.learn('d1', device)).toEqual({ added: 2 })
    expect(await store.reportPosition('d1', device[2]!)).toEqual({ behind: false, fault: false })
    expect(await store.takeCommit('d1', 0, 4, h('four'))).toEqual({ accepted: true, hash: h('four') })
  })

  it('a list that is not the beginning of the other stops ordering until a repair (6.5)', async () => {
    const { store } = await fresh()
    const h = (x: string) => crypto.createHash('sha256').update(x).digest('base64url')
    await store.takeCommit('d1', 0, 1, h('one'))
    await store.takeCommit('d1', 0, 2, h('two'))
    expect(await status(store.learn('d1', [{ repair: 0, epoch: 1, hash: h('one') }, { repair: 0, epoch: 2, hash: h('forked') }]))).toBe(409)
    expect(await status(store.takeCommit('d1', 0, 3, h('three')))).toBe(409)
    expect(await store.reportPosition('d1', { repair: 0, epoch: 2, hash: h('forked') })).toEqual({ behind: false, fault: true })
    expect(await store.takeRepair('d1', 1, h('w1'))).toEqual({ accepted: true, hash: h('w1') })
    expect(await store.takeCommit('d1', 1, 1, h('after'))).toEqual({ accepted: true, hash: h('after') })
    expect((await store.epochList('d1')).at(-2)).toEqual({ repair: 1, epoch: -1, hash: h('w1') })
  })

  it('a list that only goes further is learnt; one that skips is refused', async () => {
    const { store } = await fresh()
    const h = (x: string) => crypto.createHash('sha256').update(x).digest('base64url')
    await store.createDock({ id: 'd3', peerAddress: 'p', peerDockKey: 'k', peerCa: 'ca', role: 'follower' })
    expect(await store.learn('d3', [{ repair: 0, epoch: 1, hash: h('a') }, { repair: 0, epoch: 2, hash: h('b') }])).toEqual({ added: 2 })
    expect(await store.learn('d3', [{ repair: 0, epoch: 1, hash: h('a') }])).toEqual({ added: 0 })
    expect(await status(store.learn('d3', [{ repair: 0, epoch: 4, hash: h('d') }]))).toBe(409)
  })
})
