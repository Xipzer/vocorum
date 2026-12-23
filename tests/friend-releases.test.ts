// The apps of a hub that is not the publisher's own: its devices are offered what the publisher's signed
// list names, and nothing else, whatever the page or this hub's folder holds. Made-up keys and page.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { AppReleases } from '../src/app-releases.ts'
import { FriendReleases, LIST } from '../src/friend-releases.ts'
import { KEYS, signText, UPDATE, type Pair } from '../src/update-trust.ts'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-friend-'))
const maker = () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  return { secret: privateKey, open: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') }
}
const [key, spare, key1, spare1, thief] = Array.from({ length: 5 }, maker) as [M, M, M, M, M]
type M = ReturnType<typeof maker>
const pair: Pair = { pair: 0, key: key.open, spare: spare.open }

// The publisher's page: what is signed there, and the files of its releases.
let signed: Record<string, string> = {}
let there: Record<string, Buffer> = {}
let requests: http.IncomingMessage[] = []
let reads = 0
let asks = true
const page = http.createServer((req, res) => {
  requests.push(req)
  const body = there[decodeURIComponent(req.url!)]
  if (!body) return void res.writeHead(404).end()
  res.end(body)
})
beforeAll(() => new Promise<void>((done) => page.listen(0, '127.0.0.1', done)))
afterAll(() => {
  page.close()
  fs.rmSync(work, { recursive: true, force: true })
})

let n = 0
let dir = ''
let apps: AppReleases
let friend: FriendReleases
const start = () => {
  apps = new AppReleases(dir)
  friend = new FriendReleases(apps, dir, { asks: () => asks, keys: () => pair, files: async () => (reads++, async (name) => signed[name] ?? null) }, `http://127.0.0.1:${(page.address() as AddressInfo).port}/`)
}
beforeEach(() => {
  dir = path.join(work, String(++n))
  signed = {}
  there = {}
  requests = []
  reads = 0
  asks = true
  start()
  return () => vi.restoreAllMocks()
})

const NAMES = { 'linux-x86_64-appimage': 'amd64.AppImage', 'linux-x86_64-deb': 'amd64.deb', 'darwin-aarch64': 'universal.app.tar.gz', 'darwin-x86_64': 'universal.app.tar.gz' }
const release = (version: string) => {
  const files = Object.fromEntries(Object.entries(NAMES).map(([platform, end]) => {
    const name = `Vocorum_${version}_${end}`
    const data = Buffer.from(`${name} built`)
    there[`/v${version}/${name}`] = data
    return [platform, { name, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex'), signature: `minisign of ${name}` }]
  }))
  return { version, notes: `Notes of ${version}`, pub_date: '2026-12-23T12:00:00Z', files, withdrawn: [] as string[], at: '2026-12-23T12:00:00Z' }
}
const list = (says: Record<string, unknown>, by: M = key, first = LIST) => {
  const { text, signature } = signText(first, { hub_number: 1, app_number: 1, ...says }, by.secret)
  Object.assign(signed, { 'apps.txt': text, 'apps.sig': signature, 'apps.ui.sig': 'signed for the apps\n' })
}
const ask = (current = '0.2.96', { bundle = 'appimage', os: system = 'linux', arch = 'x86_64', now = true } = {}) => friend.update(system, arch, current, 'https://hub.example', bundle, now)
// Asked, fetched, asked again: what an app has by its second question.
const offered = async (current?: string, how?: Parameters<typeof ask>[1]) => {
  await ask(current, how)
  await friend.settled()
  return ask(current, how)
}
// The hub looks at most once a minute: here a minute has passed.
const later = () => {
  const now = performance.now()
  vi.spyOn(performance, 'now').mockReturnValue(now + 20 * 60_000)
}

test('a device is offered the newest version for its system, with the list as it was signed, and only that file is fetched', async () => {
  list(release('0.3.0'))
  expect(await ask()).toBeNull()
  await friend.settled()
  const update = (await ask())!
  expect(update).toEqual({ version: '0.3.0', notes: 'Notes of 0.3.0', pub_date: '2026-12-23T12:00:00Z', url: 'https://hub.example/client/app/files/0.3.0/Vocorum_0.3.0_amd64.AppImage', signature: 'minisign of Vocorum_0.3.0_amd64.AppImage', list: { text: signed['apps.txt'], signature: 'signed for the apps' } })
  expect(fs.readFileSync(apps.file('0.3.0', 'Vocorum_0.3.0_amd64.AppImage')!.path, 'utf8')).toBe('Vocorum_0.3.0_amd64.AppImage built')
  expect(requests.map((r) => r.url)).toEqual(['/v0.3.0/Vocorum_0.3.0_amd64.AppImage'])
  // Nothing of the hub or its people in the request.
  expect(Object.keys(requests[0]!.headers).sort()).toEqual(expect.arrayContaining(['host', 'user-agent']))
  expect(Object.keys(requests[0]!.headers).filter((h) => !['host', 'connection', 'user-agent', 'accept', 'accept-language', 'accept-encoding', 'sec-fetch-mode'].includes(h))).toEqual([])
  expect(requests[0]!.headers['user-agent']).toBe('vocorum')
  // Another system here fetches its own, once for both kinds of Mac.
  expect((await offered('0.2.96', { os: 'darwin', bundle: 'app', arch: 'aarch64' }))?.version).toBe('0.3.0')
  expect((await ask('0.2.96', { os: 'darwin', bundle: 'app', arch: 'x86_64' }))?.version).toBe('0.3.0')
  expect(requests).toHaveLength(2)
  // Up to date, or a system the publisher builds nothing for.
  expect(await ask('0.3.0')).toBeNull()
  expect(await offered('0.2.96', { bundle: 'rpm' })).toBeNull()
  // The same after a restart, with the page gone.
  signed = {}
  start()
  expect((await ask())?.version).toBe('0.3.0')
})

test('what is not the publisher\'s list changes nothing', async () => {
  const good = release('0.3.0')
  for (const put of [
    () => list(good, thief),
    () => list(good, key, UPDATE),
    () => { list(good); signed['apps.txt'] = signed['apps.txt']!.replace('0.3.0', '0.3.1') },
    () => list({ ...good, source: 'elsewhere' }),
    () => list({ ...good, hub_number: 1_000_001 }),
    () => list({ ...good, files: { 'linux-x86_64-appimage': { ...good.files['linux-x86_64-appimage'], name: '../release.json' } } }),
    () => { list(good); delete signed['apps.ui.sig'] },
  ]) {
    signed = {}
    put()
    start()
    expect(await offered()).toBeNull()
    expect(friend.list()).toBeNull()
  }
  expect(requests).toEqual([])
})

test('a file changed on the page is not taken, and a shorter or longer one neither', async () => {
  for (const data of ['Vocorum_0.3.0_amd64.AppImage built?', 'Vocorum_0.3.0_amd64.AppImage', 'Vocorum_0.3.0_amd64.AppImage BUILT']) {
    list(release('0.3.0'))
    there['/v0.3.0/Vocorum_0.3.0_amd64.AppImage'] = Buffer.from(data)
    start()
    expect(await offered()).toBeNull()
    expect(apps.list()).toEqual([])
    expect(fs.readdirSync(dir).filter((name) => name !== 'list.json')).toEqual([])
  }
})

test('an older list never comes back; a newer one replaces the version, and the old files go when the new ones are here', async () => {
  const old = release('0.3.0')
  list({ ...old, hub_number: 5 })
  await offered()
  list({ ...release('0.3.1'), hub_number: 6 })
  later()
  // While the new one comes, the old one is not offered: the list no longer names it.
  expect(await ask()).toBeNull()
  await friend.settled()
  expect((await ask())?.version).toBe('0.3.1')
  expect(apps.list().map((r) => r.version)).toEqual(['0.3.1'])
  list({ ...old, hub_number: 5 })
  vi.restoreAllMocks()
  start()
  expect((await ask('0.2.99'))?.version).toBe('0.3.1')
})

test('a withdrawn version is gone before it is fetched, while it comes, and after it was offered', async () => {
  const bad = release('0.3.0')
  list({ ...bad, withdrawn: ['0.3.0'] })
  expect(await offered()).toBeNull()
  expect(requests).toEqual([])
  // Offered, then withdrawn: the press on Update asks for the file, and it is not there any more.
  list({ ...bad, hub_number: 2 })
  start()
  expect((await offered())?.version).toBe('0.3.0')
  list({ ...bad, hub_number: 3, withdrawn: ['0.3.0'] })
  later()
  await friend.beforeFile()
  expect(apps.file('0.3.0', 'Vocorum_0.3.0_amd64.AppImage')).toBeNull()
  expect(await ask()).toBeNull()
  // The app hears it from the list too.
  expect(friend.list()!.text).toContain('"withdrawn": [\n  "0.3.0"')
})

test('a hub with releases of its own, or with updates off, asks nobody', async () => {
  list(release('0.3.0'))
  asks = false
  expect(await offered()).toBeNull()
  expect(friend.list()).toBeNull()
  asks = true
  await offered()
  // Its own take the place of the publisher's, also under the same version.
  const from = path.join(work, `own-${n}`)
  fs.mkdirSync(from)
  fs.writeFileSync(path.join(from, 'own.AppImage'), 'own')
  fs.writeFileSync(path.join(from, 'own.AppImage.sig'), 'own signature')
  fs.writeFileSync(path.join(from, 'release.json'), JSON.stringify({ version: '0.3.0', files: { 'linux-x86_64-appimage': { update: 'own.AppImage' } } }))
  apps.publish(from)
  ;[reads, requests] = [0, []]
  later()
  const update = await offered()
  expect(update).toMatchObject({ version: '0.3.0', signature: 'own signature' })
  expect(update).not.toHaveProperty('list')
  await friend.beforeFile()
  expect([friend.list(), reads, requests]).toEqual([null, 0, []])
})

test('the page is asked at most hourly, and once a minute right before an install', async () => {
  list(release('0.3.0'))
  await ask('0.2.96', { now: false })
  await friend.settled()
  for (let i = 0; i < 5; i++) await Promise.all([ask(), friend.beforeFile()])
  expect(reads).toBe(1)
  later()
  await ask('0.2.96', { now: false })
  expect(reads).toBe(1)
  await Promise.all([ask(), ask(), friend.beforeFile()])
  expect(reads).toBe(2)
})

test('after a change of keys the list goes by the new pair, with numbers of its own', async () => {
  const { text, signature } = signText(KEYS, { pair: 1, key: key1.open, spare: spare1.open, at: '2026-12-23T12:00:00Z' }, spare.secret)
  list({ ...release('0.3.0'), hub_number: 9 })
  await offered()
  Object.assign(signed, { 'keys/1.txt': text, 'keys/1.sig': signature })
  // The old key signs nothing any more.
  list({ ...release('0.3.1'), hub_number: 10 })
  start()
  expect((await offered())?.version).toBe('0.3.0')
  list({ ...release('0.3.1'), hub_number: 1_000_001 }, key1)
  start()
  expect((await offered())?.version).toBe('0.3.1')
})

test('a version put out again under its number: the file the list names now, not the one from before', async () => {
  const first = release('0.3.0')
  list(first)
  await offered()
  const name = 'Vocorum_0.3.0_amd64.AppImage'
  const data = Buffer.from('built again')
  there[`/v0.3.0/${name}`] = data
  list({ ...first, hub_number: 2, files: { ...first.files, 'linux-x86_64-appimage': { name, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex'), signature: 'minisign of the second' } } })
  later()
  expect((await offered())?.signature).toBe('minisign of the second')
  expect(fs.readFileSync(apps.file('0.3.0', name)!.path, 'utf8')).toBe('built again')
})

test('what a download left when the hub stopped is gone at the next start', () => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '.fetch-half'), 'half')
  start()
  expect(fs.existsSync(path.join(dir, '.fetch-half'))).toBe(false)
})
