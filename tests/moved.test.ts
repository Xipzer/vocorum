// The hub on another computer than before (moved.ts): the one where it was stops, and can still be read.

import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { caFiles, ensureCa } from '../src/ca.ts'
import { MOVED } from '../src/charge.ts'
import { hubPaths, initHub, type HubConfig, type HubPaths } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { askThere, beforeItRuns, cameFrom, canSave, claim, Moves, readMoved, SAVE, savedOnceMore, settle, STEP_BACK, takeBack } from '../src/moved.ts'
import { setup } from '../src/setup.ts'
import { keep, mend } from '../src/last-good.ts'
import { lastNight } from '../src/last-night.ts'
import { chooseFolder, unpack } from '../src/night-copy.ts'
import { RESTIC } from './global-setup.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const freePort = () => new Promise<number>((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address() as net.AddressInfo; server.close(() => resolve(port)) })
})
const NAME = 'hub.home.arpa'
const listener = (address: string, port: number) => ({ address, port, httpPort: null, names: [NAME], allowedCidrs: ['127.0.0.0/8'] })
let t: Awaited<ReturnType<typeof startTestHub>>, device: TestDevice, config: HubConfig
let there: HubPaths, thereConfig: HubConfig, channel = '', port = 0
const left: boolean[] = []
let fails = false
const run = async () => {
  const hub = (t.hub = new Hub({ paths: t.paths, config, port: 0, webDir: path.join(t.paths.root, 'web'), stepsBack: async (restart) => { if (fails) throw new Error('no such job'); left.push(restart) } }))
  void hub.start().catch(() => {})
  await vi.waitFor(async () => expect((await fetch(`${hub.localUrl}/client/status`)).status).toBeLessThan(500), 30_000)
  await vi.waitFor(async () => expect(await askThere(caFiles(t.paths.ca), NAME, { address: '127.0.0.2', port })).not.toBeNull(), 30_000)
  if (device) (device as unknown as { hub: Hub }).hub = hub
}
const again = async () => (await t.hub.stop(), await run())
const say = (content: string) => device.fetch(`/client/channels/${channel}/messages`, { method: 'POST', json: { content, nonce: `n-${content}`, enforce_nonce: true } })
const inCharge = async () => (await device.fetch('/hub/in-charge')).json()
const other = (holder: () => string | null = () => null) => new Moves(there, thereConfig, async (restart) => void left.push(restart), async () => holder())

beforeAll(async () => {
  t = await startTestHub()
  port = await freePort()
  config = initHub(t.paths, { privateListener: listener('127.0.0.2', port) })
  await again()
  device = await pairedDevice(t.hub)
  channel = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'work', type: 0 })).id
  expect((await say('before')).status).toBe(200)
  // Another computer with the same hub, as a backup brings it.
  // In a folder of its own: what is laid out beside it is told apart from what other tests lay out.
  there = hubPaths(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-there-')), 'hub'))
  thereConfig = initHub(there, { privateListener: listener('127.0.0.3', port) })
  fs.cpSync(t.paths.ca, there.ca, { recursive: true })
}, 60_000)
afterAll(async () => {
  await t?.cleanup()
  if (there) fs.rmSync(path.dirname(there.root), { recursive: true, force: true })
})

test('one that was never anywhere else says nothing of it, and that it would step back', async () => {
  const answer = await device.fetch('/hub/in-charge')
  expect([answer.status, (await answer.json() as { reason: string }).reason]).toEqual([404, 'can-step-back'])
  expect(await askThere(caFiles(there.ca), NAME, { address: '127.0.0.2', port })).toEqual({ epoch: 0, in_charge: true, can: true })
})

test('only the same hub is heard, and only one that counts higher', async () => {
  const tell = (body: object) => device.fetch(STEP_BACK, { method: 'POST', json: body }).then((r) => r.status)
  const to = { address: '127.0.0.3', port }, right = claim(caFiles(there.ca), { epoch: 1, to })
  expect(await tell({})).toBe(403)
  expect(await tell({ ...right, epoch: 2 })).toBe(403)
  expect(await tell({ ...right, to: { ...to, address: '127.0.0.4' } })).toBe(403)
  expect(await tell(claim(caFiles(there.ca), { epoch: 0, to }))).toBe(409)
  const stranger = hubPaths(fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-stranger-')))
  await ensureCa(caFiles(stranger.ca), { names: [NAME], ips: ['127.0.0.1'] })
  expect(await tell(claim(caFiles(stranger.ca), { epoch: 9, to }))).toBe(403)
  fs.rmSync(stranger.root, { recursive: true, force: true })
  expect([left, readMoved(t.paths), (await say('still here')).status]).toEqual([[], null, 200])
})

test('it saves once more: what is sent meanwhile waits and comes once, there or here', async () => {
  const files = caFiles(there.ca), place = { address: '127.0.0.2', port }, nights = t.hub.nightCopies
  const drop = (night: string) => void dropped.push(night), dropped: string[] = []
  let made: ((since: number | null) => void) | null = null, its: string | null = null
  Object.assign(nights, { folderStore: async () => its, onceMore: () => new Promise((done) => { made = done }) })
  const statusOf = async (json: object) => (await device.fetch(SAVE, { method: 'POST', json })).status
  // Only the same hub is heard, and a word for the one is none for the other.
  expect(await statusOf({ do: 'save' })).toBe(403)
  expect(await statusOf({ do: 'save', ...claim(files, { epoch: 0, to: place }) })).toBe(403)
  expect(await statusOf({ do: 'save', ...claim(files, { epoch: 0, to: place }, 'vocorum: save once more: look') })).toBe(403)
  expect(await statusOf(claim(files, { epoch: 1, to: { address: '127.0.0.3', port } }, 'vocorum: save once more: save'))).toBe(403)

  // Only into the very backup that was opened there.
  expect(await canSave(files, NAME, place, 'a-store')).toBe(false)
  its = 'another-store'
  expect(await canSave(files, NAME, place, 'a-store')).toBe(false)
  its = 'a-store'
  expect(await canSave(files, NAME, place, 'a-store')).toBe(true)
  expect((await say('nothing has begun')).status).toBe(200)

  const waits = async (content: string) => { const no = await say(content); return [no.status, (await no.json() as { reason: string }).reason] }
  const has = async (content: string) => (await (await device.fetch(`/client/channels/${channel}/messages`)).json() as { messages?: Array<{ content: string }> } & Array<{ content: string }>)
  const count = async (content: string) => JSON.stringify(await has(content)).split(`"${content}"`).length - 1

  // It could not: it goes on by itself, and says so to who asks.
  let tried = savedOnceMore(files, NAME, place, { take: async () => 'night', drop, wait: 50 })
  await vi.waitFor(() => expect(made).not.toBeNull())
  expect(await waits('sent meanwhile')).toEqual([503, 'not_in_charge'])
  expect(await count('sent meanwhile')).toBe(0)
  expect((await device.fetch(`/client/channels/${channel}/messages`)).status).toBe(200)
  made!(null)
  expect(await tried).toBeNull()
  expect((await say('sent meanwhile')).status).toBe(200)
  expect(await count('sent meanwhile')).toBe(1)
  Object.assign((t.hub as unknown as { moves: object }).moves, { failed: 0 })

  // It did; the folder takes its time to bring that one here, and it holds all the while.
  made = null
  let looks = 0
  tried = savedOnceMore(files, NAME, place, { take: async (from) => { expect(from).toBe(since); return ++looks < 4 ? null : 'night' }, drop, wait: 50 })
  await vi.waitFor(() => expect(made).not.toBeNull())
  expect(looks).toBe(0)
  const since = Date.now()
  made!(since)
  expect([await tried, looks]).toEqual(['night', 4])
  expect(await waits('held')).toEqual([503, 'not_in_charge'])
  expect(await inCharge()).toMatchObject({ reason: 'can-step-back' })

  // He left it there: the old one goes on at once.
  made = null
  let gone = false
  tried = savedOnceMore(files, NAME, place, { take: async () => null, drop, stopped: () => gone, wait: 50 })
  await new Promise((done) => setTimeout(done, 300))
  gone = true
  expect(await tried).toBeNull()
  expect((await say('held')).status).toBe(200)
  expect(await count('held')).toBe(1)
}, 60_000)

test('the line between the two breaks: nothing of the old one stops, and only a copy with everything in it is taken', async () => {
  const files = caFiles(there.ca), place = { address: '127.0.0.2', port }, dropped: number[] = []
  const { moves } = t.hub as unknown as { moves: Moves }, whole = moves.saves.bind(moves), broken = (what: () => boolean) => { moves.saves = (said, by) => (what() ? Promise.reject(new Error('the line')) : whole(said, by)) }
  Object.assign(t.hub.nightCopies, { folderStore: async () => 'a-store', onceMore: async () => Date.now() })
  const statusOf = async (json: object) => (await device.fetch(SAVE, { method: 'POST', json })).status
  const sends = async (content: string) => (await say(content)).status, goesOn = async () => { moves.saves = whole; return statusOf({ do: 'over', ...claim(files, { epoch: 0, to: place }, 'vocorum: save once more: over') }) }
  const move = (silent: number, came: () => void = () => {}) => savedOnceMore(files, NAME, place, { take: async (since) => { came(); return since }, drop: (night) => void dropped.push(night), wait: 30, silent })

  // Some answers are lost: asked again, and the same copy is taken.
  let lost = 0
  broken(() => lost++ < 3)
  expect(await move(5000)).toEqual(expect.any(Number))
  expect([dropped, await sends('one')]).toEqual([[], 503])
  await goesOn()
  expect(await sends('one')).toBe(200)

  // It breaks as the copy arrives, and the old one goes on meanwhile and takes a message: that copy will not do, the next one has it.
  let times = 0
  broken(() => false)
  const night = await move(5000, () => { if (!times++) moves.saves = async (said, by) => { moves.saves = whole; await goesOn(); expect(await sends('between')).toBe(200); return whole(said, by) } })
  expect(times).toBe(2)
  expect(dropped).toHaveLength(1)
  expect(night).toBeGreaterThan(dropped[0]!)
  await goesOn()

  // It stays broken: the new one gives up, and the old one was never told to stop.
  broken(() => false)
  expect(await move(300, () => broken(() => true)), 'as the copy arrives').toBeNull()
  expect(await move(300), 'before it was asked').toBeNull()
  moves.saves = whole
  await goesOn()
  expect([await sends('after'), readMoved(t.paths)?.to]).toEqual([200, undefined])
}, 60_000)

test.skipIf(!fs.existsSync(RESTIC))('its last night comes in the place of the one that was opened, with what was written since', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-drive-')), nights = t.hub.nightCopies as Partial<typeof t.hub.nightCopies>, place = { address: '127.0.0.2', port }
  // As it is, without what the tests above put in their place.
  delete nights.folderStore
  delete nights.onceMore
  const put = (at: string) => { fs.mkdirSync(path.join(at, 'restic'), { recursive: true }); fs.copyFileSync(RESTIC, path.join(at, 'restic', path.basename(RESTIC))) }
  put(t.paths.root)
  put(there.root)
  Object.assign(t.hub.nightCopies, { command: [process.execPath, path.join(import.meta.dirname, '../bin/vocorum.js')] })
  try {
    const key = await chooseFolder(t.paths, work)
    expect((await say('in the first')).status).toBe(200)
    expect(await t.hub.nightCopies.onceMore()).toEqual(expect.any(Number))
    expect((await say('since then')).status).toBe(200)
    // One was under way as he pressed: it read what there was before the last message, and is not taken for the last.
    const first = await unpack(there, work, { ask: async () => key })
    void t.hub.nightCopies.run()
    expect((await say('while it was made')).status).toBe(200)
    expect(await canSave(caFiles(hubPaths(first.dir).ca), NAME, place, first.store)).toBe(true)
    const last = (await lastNight(there, first, { folder: work, key: async () => key, now: { name: NAME, place } }))!
    expect(fs.existsSync(first.dir)).toBe(false)
    expect((await say('after the last')).status).toBe(503)
    const db = createClient({ url: `file:${path.join(last.dir, 'twin.db')}` })
    const rows = (await db.execute("SELECT content FROM Message WHERE content IN ('in the first', 'since then', 'while it was made', 'after the last')")).rows.map((r) => r['content'])
    db.close()
    expect(rows.sort()).toEqual(['in the first', 'since then', 'while it was made'])
    // Left: nothing of it stays, and the old one goes on.
    last.gone()
    expect(fs.existsSync(last.dir)).toBe(false)
    await vi.waitFor(async () => expect((await say('after the last')).status).toBe(200), 5000)
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}, 120_000)

test('it goes on by itself some minutes after the last word, and holds as long as it is told to', async () => {
  const files = caFiles(there.ca), place = { address: '127.0.0.2', port }, held: boolean[] = []
  const moves = new Moves(t.paths, t.hub.options.config, async () => {}), can = { store: async () => 'a-store', copy: async () => 1, hold: (on: object | false) => void held.push(on !== false) }
  const word = (does: string) => moves.saves({ do: does, ...claim(files, { epoch: 0, to: place }, `vocorum: save once more: ${does}`) }, can)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    expect(await word('stay'), 'one that holds nothing begins nothing').toEqual({ can: false })
    expect(held).toEqual([])
    await word('save')
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(4 * 60_000)
      expect(await word('stay')).toMatchObject({ can: true })
    }
    expect(held).toEqual([true])
    vi.advanceTimersByTime(6 * 60_000)
    expect(held).toEqual([true, false])
  } finally {
    vi.useRealTimers()
    moves.stop()
  }
})

test('a setup on the other computer asks before it stops the one that runs, and one of an update leaves it alone', async () => {
  const repo = path.join(there.root, 'repo')
  for (const f of ['dist/hub.mjs', 'web/dist/index.html']) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true })
    fs.writeFileSync(path.join(repo, f), '')
  }
  const other = { ...there, config: path.join(there.root, 'before.json') }
  initHub(other, { privateListener: listener('127.0.0.2', port) })
  const run = (more: object) => setup(other, { service: false, yes: true, dryRun: false, json: true, repo, address: '127.0.0.3', ...more })
  await expect(run({})).rejects.toThrow('The hub also runs at 127.0.0.2, and stops there')
  expect((await run({ dryRun: true })).steps.map((s) => s.detail)).toContain('the hub also runs at 127.0.0.2: it stops there, and goes on here')
  expect([left, readMoved(there)]).toEqual([[], null])
})

test('the one it came from is told: it takes nothing more, can be read, ends its agents and says where the hub is', async () => {
  settle(there, null)
  cameFrom(there, { address: '127.0.0.2', port })
  // Its agents were not ended there: it is told again, though it takes nothing already.
  fails = true
  const tell = () => device.fetch(STEP_BACK, { method: 'POST', json: claim(caFiles(there.ca), { epoch: 2, to: { address: '127.0.0.3', port } }) }).then((r) => r.status)
  expect([await tell(), await tell(), (await say('no more')).status]).toEqual([409, 409, 409])
  fails = false
  const moves = other()
  moves.start(() => {})
  await vi.waitFor(() => expect(readMoved(there)).toEqual({ epoch: 2 }), 10_000)
  moves.stop()
  expect(left).toEqual([true])
  const no = await say('too late')
  expect([no.status, await no.json()]).toEqual([409, { error: MOVED, reason: 'moved' }])
  expect((await device.fetch(`/client/channels/${channel}/messages`)).status).toBe(200)
  expect(await inCharge()).toEqual({ epoch: 2, in_charge: false, others: [{ address: '127.0.0.3', port }] })
  // The same after its next start, and agents started meanwhile end too.
  await again()
  expect(left).toEqual([true, false])
  expect((await say('too late as well')).status).toBe(409)
  expect(await inCharge()).toMatchObject({ epoch: 2, in_charge: false })
}, 60_000)

test('one that counts higher from earlier moves is told all the same: the backup was made before them', async () => {
  left.length = 0
  await t.hub.stop()
  fs.writeFileSync(path.join(t.paths.root, 'moved.json'), JSON.stringify({ epoch: 7 }))
  await run()
  const moves = other()
  cameFrom(there, { address: '127.0.0.2', port })
  moves.start(() => {})
  await vi.waitFor(() => expect(readMoved(there)).toEqual({ epoch: 8 }), 10_000)
  moves.stop()
  expect(await inCharge()).toMatchObject({ epoch: 8, in_charge: false })
  expect(left).toEqual([true])
  fs.writeFileSync(path.join(t.paths.root, 'moved.json'), JSON.stringify({ epoch: 2, to: { address: '127.0.0.3', port } }))
}, 60_000)

test('it does not become the hub again by a setup or an update, only by the word for it', async () => {
  const again = (more: object) => setup(t.paths, { service: false, yes: true, dryRun: false, json: true, repo: '/nonexistent', ...more })
  await expect(again({})).rejects.toThrow('runs on another computer now, at 127.0.0.3')
  expect(takeBack(t.paths)).toBe(true)
  expect(readMoved(t.paths)).toEqual({ epoch: 3, from: { address: '127.0.0.3', port } })
  expect(takeBack(t.paths)).toBe(false)
})

test('one that slept while the hub went elsewhere learns it by who has its name', async () => {
  left.length = 0
  fs.writeFileSync(path.join(t.paths.root, 'moved.json'), JSON.stringify({ epoch: 3 }))
  await again()
  expect((await say('here again')).status).toBe(200)
  // Its number is the higher one, or nobody has the name: it stays.
  fs.writeFileSync(path.join(there.root, 'moved.json'), JSON.stringify({ epoch: 3 }))
  expect(await other(() => '127.0.0.2').look()).toBeNull()
  fs.rmSync(path.join(there.root, 'moved.json'))
  expect(await other().look()).toBeNull()
  // A computer that has the name, without this hub on it.
  expect(await other(() => '127.0.0.4').look()).toBeNull()
  expect(left).toEqual([])
  expect((await other(() => '127.0.0.2').look())?.others()).toEqual([{ address: '127.0.0.2', port }])
  expect([left, readMoved(there)]).toEqual([[false], { epoch: 3, to: { address: '127.0.0.2', port } }])
}, 60_000)

test('a broken file never brings back what stood before the last move', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-moved-')), file = path.join(root, 'moved.json'), from = { address: '192.0.2.1', port: 17443 }
  cameFrom({ root }, from)
  fs.writeFileSync(file, JSON.stringify({ epoch: 2, to: from }))
  keep({ root })
  expect(takeBack({ root })).toBe(true)
  fs.writeFileSync(file, '{ "epo')
  expect(mend({ root })).toEqual(['moved.json'])
  expect(readMoved({ root })).toEqual({ epoch: 3, from })
  fs.rmSync(root, { recursive: true })
})

test('a backup brings the number; the same hub brought back here keeps what it knew', () => {
  const [a, b] = ['a', 'b'].map((name) => ({ root: fs.mkdirSync(path.join(there.root, name), { recursive: true })! }))
  const has = (at: { root: string }, moved: object) => fs.writeFileSync(path.join(at.root, 'moved.json'), JSON.stringify(moved))
  has(a!, { epoch: 4, from: { address: '127.0.0.2', port } })
  settle(a!, null)
  expect(readMoved(a!), 'a copy tells nobody anything').toEqual({ epoch: 5 })
  has(b!, { epoch: 7 })
  settle(a!, b!)
  expect(readMoved(a!)).toEqual({ epoch: 7 })
  has(b!, { epoch: 7, to: { address: '127.0.0.9', port } })
  settle(a!, b!)
  expect(readMoved(a!), 'the hub again only by the word for it').toEqual({ epoch: 7, to: { address: '127.0.0.9', port } })
  fs.rmSync(path.join(b!.root, 'moved.json'))
  settle(a!, b!)
  expect(readMoved(a!)).toBeNull()
})

test('one put back in the place of a hub that went elsewhere asks first, also where that one only sleeps', () => {
  const place = { address: '127.0.0.9', port }
  expect(beforeItRuns(place, true, null)).toContain('which does not answer')
  expect(beforeItRuns(place, true, { epoch: 2, in_charge: true, can: true })).toContain('It stops there')
  expect(beforeItRuns(place, true, { epoch: 2, in_charge: false, can: true })).toBeNull()
  expect(beforeItRuns(place, false, { epoch: 0, in_charge: true, can: false })).toContain('does not stop by itself')
  // Where the backup was made: a computer that is gone.
  expect(beforeItRuns(place, false, null)).toBeNull()
})
