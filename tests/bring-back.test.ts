// A backup brought back in the app (src/bring-back.ts): found by itself on a new hub, opened by its key, told before it comes,
// and never where a hub is in use. What the job then does is tests/backup.test.ts and tests/moved.test.ts.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { backup } from '../src/backup.ts'
import type { BackView } from '../src/bring-back-types.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { restic, type Store } from '../src/restic.ts'
import { RESTIC } from './global-setup.ts'
import { lastNight } from '../src/last-night.ts'
import { memberDevice, pairedDevice, startTestHub } from './helpers.ts'

vi.mock('../src/last-night.ts', { spy: true })
const ROUTE = '/client/backup/back', KEY = 'ABCDE-FGH1K', ready = fs.existsSync(RESTIC) && process.platform === 'linux'
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-back-')), cloud = path.join(work, 'Dropbox'), HOME = process.env['HOME']
let t: Awaited<ReturnType<typeof startTestHub>>, cookie = ''
const begun: Array<{ dir: string; here: boolean; whole: boolean }> = []

async function ask(method = 'GET', body?: object, query = ''): Promise<{ status: number; said: BackView & { error?: string } }> {
  const origin = `http://localhost:${t.hub.port}`
  const answer = await fetch(`${origin}${ROUTE}${query}`, { method, headers: { origin, cookie, 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) })
  return { status: answer.status, said: await answer.json() as BackView }
}
const opened = () => vi.waitFor(async () => { const { said } = await ask(); expect(said.stage).not.toBe('opening'); return said }, 30_000)
const laid = () => fs.readdirSync(path.dirname(t.paths.root)).filter((name) => name.startsWith('.vocorum-restore-'))

beforeAll(async () => {
  if (!ready) return
  // A computer that is gone, whose hub nobody can ask any more.
  const old = await startTestHub()
  initHub(old.paths, { port: 47123, privateListener: { address: '192.0.2.1', port: 17443, httpPort: 17080, names: ['old-desk.example.ts.net'], allowedCidrs: ['192.0.2.0/24'] } })
  await old.hub.store.createPairing('phone')
  fs.mkdirSync(path.join(work, 'whole'), { recursive: true })
  fs.rmSync(path.join(work, 'whole'), { recursive: true })
  await backup(old.paths, path.join(work, 'whole'))
  await old.cleanup()
  const key = path.join(work, 'key'), store: Store = { at: path.join(cloud, 'Computer', 'Vocorum backup'), key }
  fs.writeFileSync(key, `${KEY}\n`)
  fs.mkdirSync(path.dirname(store.at), { recursive: true })
  await restic(RESTIC, store, ['init', '--quiet'])
  await restic(RESTIC, store, ['backup', '.', '--host', 'vocorum', '--quiet', '--time', '2030-01-31 03:32:00'], { cwd: path.join(work, 'whole') })
}, 120_000)

beforeEach(async () => {
  if (!ready) return
  begun.length = 0
  await t?.cleanup()
  t = await startTestHub()
  await t.hub.stop()
  fs.rmSync(path.join(t.paths.root, 'backup.json'), { force: true })
  t.config = initHub(t.paths, { localAccess: 'open' })
  fs.mkdirSync(path.join(t.paths.root, 'restic'), { recursive: true })
  fs.copyFileSync(RESTIC, path.join(t.paths.root, 'restic', path.basename(RESTIC)))
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web') })
  Object.assign(t.hub.bringBack, { begin: async (dir: string, here: boolean) => void begun.push({ dir, here, whole: fs.existsSync(path.join(dir, 'hub.db')) }) })
  await t.hub.start()
  cookie = (await t.hub.auth.localSession(t.config.ownerUserId)).cookie.split(';')[0]!
  process.env['HOME'] = work
}, 120_000)
afterAll(async () => {
  process.env['HOME'] = HOME
  await t?.cleanup()
  fs.rmSync(work, { recursive: true, force: true })
})

test.skipIf(!ready)('a new hub finds it in a cloud folder; a wrong key opens nothing; with the right one the night is told, and comes back after one more yes', async () => {
  expect((await ask()).said).toMatchObject({ offered: true })
  const found = await vi.waitFor(async () => { const { said } = await ask(); expect(said.looking).toBe(false); return said.found }, 10_000)
  expect(found).toEqual([{ name: 'Dropbox', folder: path.join(cloud, 'Computer') }])
  // Copied there a moment ago as a whole, its files tell no time: none is made up.
  const nights = path.join(cloud, 'Computer/Vocorum backup'), made = new Date('2030-01-31T03:32:00Z')
  fs.utimesSync(path.join(nights, 'config'), made, new Date('2030-01-01T12:00:00Z'))
  for (const name of fs.readdirSync(path.join(nights, 'snapshots'))) fs.utimesSync(path.join(nights, 'snapshots', name), made, made)
  await ask('GET', undefined, '?again')
  await vi.waitFor(async () => expect((await ask()).said.found[0]?.at).toBe(+made), 10_000)

  const folder = found[0]!.folder
  await ask('POST', { folder, key: '' })
  expect((await opened()).failed).toBe('This backup needs its key.')
  await ask('POST', { folder, key: 'nonsense' })
  expect((await opened()).failed).toBe('That key does not open this backup.')
  expect(laid()).toEqual([])

  await ask('POST', { folder, key: KEY.toLowerCase() })
  const said = await opened()
  expect(said).toMatchObject({ stage: 'asks', at: +new Date('2030-01-31T03:32:00'), port: 47123, signIn: true })
  expect(said.beside, 'that computer is gone').toBeUndefined()
  expect([laid().length, begun]).toEqual([1, []])
  // Left: nothing of it stays.
  await ask('DELETE')
  expect(laid()).toEqual([])
  // Left while it was still being opened.
  await ask('POST', { folder, key: KEY })
  await vi.waitFor(() => expect(laid()).toHaveLength(1), 30_000)
  await ask('DELETE')
  await vi.waitFor(() => expect(laid()).toEqual([]), 30_000)
  expect((await ask()).said.stage).toBeUndefined()
  // One that ends without having put anything in its place is said, and nothing waits for it for ever.
  const jobs = path.join(t.paths.root, 'jobs.json')
  await ask('POST', { folder, key: KEY })
  await opened()
  await ask('POST', { go: true })
  fs.writeFileSync(jobs, JSON.stringify([{ name: 'bring-back', pid: null, unit: null, log: '', started: new Date().toISOString() }]))
  expect((await ask()).said).toMatchObject({ failed: 'It could not be brought back. This hub is as it was.' })
  expect((await ask()).said.stage).toBeUndefined()
  fs.rmSync(jobs)
  for (const name of laid()) fs.rmSync(path.join(path.dirname(t.paths.root), name), { recursive: true })
  begun.length = 0
  await ask('POST', { folder, key: KEY })
  await opened()
  // One that cannot be begun leaves nothing behind.
  const { begin } = t.hub.bringBack
  Object.assign(t.hub.bringBack, { begin: async () => { throw new Error('no such job') } })
  expect((await ask('POST', { go: true })).said).toMatchObject({ failed: 'It could not be brought back. This hub is as it was.' })
  expect(laid()).toEqual([])
  Object.assign(t.hub.bringBack, { begin })
  await ask('POST', { folder, key: KEY })
  await opened()
  // Pressed twice at once, it is one.
  const both = await Promise.all([ask('POST', { go: true }), ask('POST', { go: true })])
  expect(both.map(({ said }) => said.stage)).toEqual(['starting', 'starting'])
  expect(begun).toEqual([{ dir: expect.stringContaining('.vocorum-restore-'), here: false, whole: true }])
  // This hub ends now, and leaves it to the job.
  await t.hub.stop()
  expect(laid()).toHaveLength(1)
}, 60_000)

test.skipIf(!ready)('never in the place of a hub that is in use, nor for anybody but its owner at its own computer', async () => {
  await ask('POST', { folder: path.join(work, 'whole'), key: '' })
  expect(await opened()).toMatchObject({ stage: 'asks', signIn: true })
  // He wrote to his agent since the page asked: that would go aside with this hub.
  const channel = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'work', type: 0 })).id
  const phone = await pairedDevice(t.hub, 'phone')
  await phone.fetch(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'hello', nonce: 'n-1', enforce_nonce: true } })
  expect((await ask('POST', { go: true })).status).toBe(409)
  await t.hub.twin.prisma.message.deleteMany({ where: { channelId: channel } })
  // Or signed in on two devices.
  await pairedDevice(t.hub, 'tablet')
  const late = await ask('POST', { go: true })
  expect([late.status, late.said.error, begun]).toEqual([409, 'This hub is in use by now. Nothing was changed.', []])
  // Or while the hub that still runs saved once more: that night goes, and he hears why.
  const gone = vi.fn(), wait = Promise.withResolvers<void>()
  vi.mocked(lastNight).mockImplementationOnce(async () => (await wait.promise, { dir: work, at: undefined, store: '', gone, left: () => {} } as unknown as Awaited<ReturnType<typeof lastNight>>))
  const tablet = (await t.hub.store.listDevices()).find((d) => d.name === 'tablet')!
  await t.hub.store.revokeDevice(tablet.id)
  Object.assign(t.hub.bringBack, { last: { name: 'old-desk', folder: work, key: '' }, night: { dir: work, gone: () => {}, left: () => {} } })
  Object.assign((t.hub.bringBack as unknown as { now: object }).now, { beside: 'old-desk', saves: true })
  expect((await ask('POST', { go: true })).said).toMatchObject({ stage: 'saving' })
  await pairedDevice(t.hub, 'tablet')
  wait.resolve()
  await vi.waitFor(async () => expect((await ask()).said).toMatchObject({ failed: 'This hub is in use by now. Nothing was changed.' }), 10_000)
  expect((await ask()).said.stage).toBeUndefined()
  await vi.waitFor(() => expect(gone).toHaveBeenCalledOnce())
  expect(begun).toEqual([])
  await ask('DELETE')
  expect((await ask()).said).toEqual({ offered: false, found: [], looking: false })
  expect((await ask('POST', { folder: work, key: '' })).status).toBe(403)
  const { device } = await memberDevice(t.hub, 'robin')
  for (const other of [phone, device]) expect(await other.json(ROUTE)).toMatchObject({ offered: false })
}, 60_000)
