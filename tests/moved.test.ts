// The hub on another computer than before (moved.ts): the one where it was stops, and can still be read.

import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { caFiles, ensureCa } from '../src/ca.ts'
import { MOVED } from '../src/charge.ts'
import { hubPaths, initHub, type HubConfig, type HubPaths } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { askThere, beforeItRuns, cameFrom, claim, Moves, readMoved, settle, STEP_BACK, takeBack } from '../src/moved.ts'
import { setup } from '../src/setup.ts'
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
  there = hubPaths(fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-there-')))
  thereConfig = initHub(there, { privateListener: listener('127.0.0.3', port) })
  fs.cpSync(t.paths.ca, there.ca, { recursive: true })
}, 60_000)
afterAll(async () => {
  await t?.cleanup()
  if (there) fs.rmSync(there.root, { recursive: true, force: true })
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
