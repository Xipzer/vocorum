// UI bundles: the hub serves what the signer wrote and nothing else, and never signs.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { cleanReason } from '../src/ui-bundles.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ui-'))
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice

function publish(seq: number, bytes: Buffer, { sign = true, page }: { sign?: boolean; page?: string } = {}) {
  const sha = crypto.createHash('sha256').update(bytes).digest('hex')
  fs.mkdirSync(path.join(dir, 'bundles'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'manifests'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'bundles', sha), bytes)
  const manifest = JSON.stringify({ seq, commit: 'c'.repeat(40), shell: { min: '0.3.0', max: '0.3.99' }, hub_api: 1, bundle_sha256: sha, ...(page !== undefined && { files: { 'index.html': crypto.createHash('sha256').update(page).digest('hex') } }) })
  fs.writeFileSync(path.join(dir, 'manifests', `${seq}.json`), manifest)
  if (sign) fs.writeFileSync(path.join(dir, 'manifests', `${seq}.sig`), crypto.sign(null, Buffer.from(manifest), privateKey).toString('base64'))
  return { sha, manifest }
}

// Someone invited to the hub, who does not run it.
async function memberDevice() {
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'reader@example.test' })
  await t.hub.reload()
  const member = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
  await member.pair(invite.code)
  return member
}

beforeAll(async () => {
  process.env['VOCORUM_UI_BUNDLES'] = dir
  t = await startTestHub()
  delete process.env['VOCORUM_UI_BUNDLES']
  owner = await pairedDevice(t.hub, 'owner-laptop')
})
afterAll(async () => {
  await t?.cleanup()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('no bundle yet: none offered', async () => {
  expect((await owner.fetch('/client/ui/manifest')).status).toBe(404)
  // The Updates page then says an update reaches the desktop app only with its own next update.
  expect((await owner.json('/client/hub/update')).reach).toEqual({ pages: true, apps: 'next-app-update', screens: 'none' })
})

test('the newest signed manifest is offered byte for byte; one still waiting for its signature is not', async () => {
  const first = publish(1, Buffer.from('bundle one'))
  publish(2, Buffer.from('bundle two'), { sign: false })
  const offered = await owner.json('/client/ui/manifest')
  // A signed bundle is there: an update reaches the desktop app as well.
  const reach = { pages: true, apps: 'bundles', ui: { seq: 1, commit: 'c'.repeat(40), least: '0.3.0' }, screens: 'out' }
  expect((await owner.json('/client/hub/update')).reach).toEqual(reach)
  const spy = vi.spyOn(t.hub.uiBundles, 'latest')
  try {
    expect((await owner.json('/client/hub/update')).reach).toEqual(reach)
    expect(spy).not.toHaveBeenCalled()
  } finally { spy.mockRestore() }
  expect(offered.seq).toBe(1)
  expect(offered.hubApi).toBe(1)
  expect(offered.manifest).toBe(first.manifest)
  expect(crypto.verify(null, Buffer.from(offered.manifest), publicKey, Buffer.from(offered.signature, 'base64'))).toBe(true)
  const bundle = await owner.fetch(`/client/ui/bundle/${first.sha}`)
  expect(bundle.status).toBe(200)
  expect(bundle.headers.get('cache-control')).toContain('immutable')
  expect(Buffer.from(await bundle.arrayBuffer()).toString()).toBe('bundle one')
})

test('the summary drops invalid identities and refreshes on publication', async () => {
  const file = path.join(dir, 'manifests', '2.json')
  publish(2, Buffer.from('two'))
  for (const body of ['{', JSON.stringify({ seq: 1, commit: 'd'.repeat(40) }), JSON.stringify({ seq: 2, commit: 'not a hash' })]) {
    fs.writeFileSync(file, body)
    t.hub.uiBundles.look()
    expect((await owner.json('/client/hub/update')).reach.ui).toBeUndefined()
  }
  publish(2, Buffer.from('two'))
  t.hub.uiBundles.look()
  expect((await owner.json('/client/hub/update')).reach.ui).toEqual({ seq: 2, commit: 'c'.repeat(40), least: '0.3.0' })
})

test('the hub says whether the screens of the version it serves are out, on their way or not to come, and tells the devices soon', async () => {
  const web = t.hub.options.webDir!, app = fs.readFileSync(path.join(web, 'index.html'), 'utf8'), next = `${app}<p>The next version</p>`
  const screens = async () => (await owner.json('/client/hub/update')).reach.screens
  const sent = vi.spyOn(t.hub.events, 'send')
  try {
    publish(3, Buffer.from('three'), { page: app })
    t.hub.uiBundles.look()
    expect(await screens()).toBe('out')
    // Another version is served now, as after an update. Its bundle is on its way, and no other one is taken for it.
    fs.writeFileSync(path.join(web, 'index.html'), next)
    t.hub.uiBundles.serves()
    expect(await screens()).toBe('coming')
    publish(4, Buffer.from('four'), { page: `${app}<p>Yet another</p>` })
    t.hub.uiBundles.look()
    expect(await screens()).toBe('coming')
    sent.mockClear()
    publish(5, Buffer.from('five'), { page: next, sign: false })
    t.hub.uiBundles.look()
    expect(await screens()).toBe('coming')
    publish(5, Buffer.from('five'), { page: next })
    const signed = performance.now()
    await waitFor(() => sent.mock.calls.some(([type]) => type === 'UI_BUNDLE'))
    expect(performance.now() - signed).toBeLessThan(5000)
    expect(await screens()).toBe('out')

    // Nothing new in them: the signer has had its time, and none is waited for.
    fs.writeFileSync(path.join(web, 'index.html'), app)
    t.hub.uiBundles.serves()
    expect(await screens()).toBe('coming')
    const now = performance.now()
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now + 12 * 60_000)
    expect(await screens()).toBe('none')
    clock.mockRestore()
  } finally {
    sent.mockRestore()
    for (const seq of [3, 4, 5]) for (const kind of ['json', 'sig']) fs.rmSync(path.join(dir, 'manifests', `${seq}.${kind}`), { force: true })
    fs.writeFileSync(path.join(web, 'index.html'), app)
    t.hub.uiBundles.serves()
  }
})

test('an app that names the number it has is sent the manifest only when a higher one is signed', async () => {
  const { seq } = await owner.json('/client/ui/manifest')
  for (const above of [seq, seq + 1]) {
    const none = await owner.fetch(`/client/ui/manifest?above=${above}`)
    expect([none.status, await none.text()]).toEqual([204, ''])
  }
  for (const above of [seq - 1, 0, 'x', '']) expect((await owner.json(`/client/ui/manifest?above=${above}`)).seq).toBe(seq)
})

test('a file that changed is served by itself, packed, by the hash of what is in it', async () => {
  const body = Buffer.from('console.log(1)\n'.repeat(400)), sha = crypto.createHash('sha256').update(body).digest('hex')
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true })
  const packed = zlib.brotliCompressSync(body)
  fs.writeFileSync(path.join(dir, 'files', `${sha}.br`), packed)
  const file = await owner.fetch(`/client/ui/file/${sha}`)
  expect(file.status).toBe(200)
  expect(file.headers.get('content-encoding')).toBe('br')
  expect(file.headers.get('content-length')).toBe(String(packed.length))
  expect(file.headers.get('cache-control')).toContain('immutable')
  expect(Buffer.from(await file.arrayBuffer()).equals(body)).toBe(true)
  expect((await fetch(`${t.hub.localUrl}/client/ui/file/${sha}`)).status).toBe(403)
})

test('only bundles and files named by their hash are served', async () => {
  for (const name of ['0'.repeat(64), '..%2F..%2Fconfig.json', 'ABC', 'f'.repeat(63)])
    for (const kind of ['bundle', 'file']) expect((await owner.fetch(`/client/ui/${kind}/${name}`)).status).toBe(404)
})

test('devices report what they run; a refusal is kept for the owner', async () => {
  expect((await owner.fetch('/client/ui/report', { method: 'POST', json: { status: 'maybe' } })).status).toBe(400)
  await owner.json('/client/ui/report', { method: 'POST', json: { seq: 3, status: 'refused', reason: 'signature does not match' } })
  const seen = await owner.json('/client/ui/reports')
  expect(seen.reports).toEqual([expect.objectContaining({ name: 'owner-laptop', seq: 3, status: 'refused', reason: 'signature does not match' })])
})

test('the shell reports an app update that waits on the device key: kept with the device and logged, like its other reports', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const tablet = await pairedDevice(t.hub, 'tablet')
  try {
    const sent = await tablet.fetch('/client/ui/report', { method: 'POST', json: { status: 'update-waits', reason: 'device key not readable for 26 h; update 0.2.90 waits', ago: 120 } })
    expect(sent.status).toBe(200)
    const seen = (await owner.json('/client/ui/reports')).reports.filter((r: { name: string }) => r.name === 'tablet')
    expect(seen).toEqual([expect.objectContaining({ name: 'tablet', status: 'update-waits', reason: 'device key not readable for 26 h; update 0.2.90 waits', seq: null })])
    expect(Date.now() - seen[0].at).toBeGreaterThanOrEqual(120_000)
    expect(warned.mock.calls.map((c) => c[0])).toContain('[ui] tablet: update-waits: device key not readable for 26 h; update 0.2.90 waits (120 s ago)')
    // It says nothing about which UI the device loaded.
    expect((await tablet.json('/client/devices')).devices.find((d: { name: string }) => d.name === 'tablet').loaded).toBeUndefined()
    expect((await tablet.fetch('/client/ui/report', { method: 'POST', json: { status: 'reconnected', reason: '61 tries in 1043 s; 2 not reached, 58 reached but not greeted' } })).status).toBe(200)
    expect(warned.mock.calls.map((c) => c[0])).toContain('[ui] tablet: reconnected: 61 tries in 1043 s; 2 not reached, 58 reached but not greeted')
    // What became of what he sent once he had left the app.
    expect((await tablet.fetch('/client/ui/report', { method: 'POST', json: { status: 'sent-on', reason: 'status 200, no error; made in front 12 ms; 26000000 bytes' } })).status).toBe(200)
    expect(warned.mock.calls.map((c) => c[0])).toContain('[ui] tablet: sent-on: status 200, no error; made in front 12 ms; 26000000 bytes')
    // The numbers of an iPhone's day: longer than any other word of it, and kept whole.
    const day = '0.2.111; 2026-12-25T00:00:00Z to 2026-12-26T00:00:00Z; processor 312 s, gpu 88 s; front 4021 s, background 812 s; memory peak 812 MB, suspended 120 MB; written 210 MB; wifi up 3 MB, down 120 MB; mobile up 2 MB, down 14 MB; starts 3, mid 400 ms, longest 900 ms; hangs 3, mid 400 ms, longest 900 ms; hitches scrolling 1.2, all 0.8 ms per s'
    expect((await tablet.fetch('/client/ui/report', { method: 'POST', json: { status: 'day', reason: day } })).status).toBe(200)
    expect(warned.mock.calls.map((c) => c[0])).toContain(`[ui] tablet: day: ${day}`)
    // A word the hub does not know is still refused, and the refusal names this one among those it takes.
    const unknown = await tablet.fetch('/client/ui/report', { method: 'POST', json: { status: 'update-sleeps' } })
    expect(unknown.status).toBe(400)
    expect(((await unknown.json()) as { error: string }).error).toContain('update-waits')
  } finally {
    warned.mockRestore()
  }
})

test('the shell reports a lost page and a memory warning; the reason is kept as plain words, 20 a device, for the owner alone', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const phone = await pairedDevice(t.hub, 'phone')
  for (const [status, reason] of [['page-lost', 'content process ended; reload 1'], ['page-recovered', 'reload 1 drew after 840 ms'], ['gave-up', 'content process ended; 2 reloads in 60 s did not load'], ['process-failed', 'gpu exited code -1073741819 crashed'], ['memory-warning', 'footprint 812 MB, available 140 MB'], ['page-new', 'ended; away 1260 s, footprint 210 MB, available 1890 MB; page 95 min, 34 chats; ended after 840 s; kept 12']] as const) {
    expect((await phone.fetch('/client/ui/report', { method: 'POST', json: { status, reason, seq: 9 } })).status, status).toBe(200)
  }
  let seen = (await owner.json('/client/ui/reports')).reports.filter((r: { name: string }) => r.name === 'phone')
  expect(seen.map((r: { status: string }) => r.status)).toEqual(['page-lost', 'page-recovered', 'gave-up', 'process-failed', 'memory-warning', 'page-new'])
  expect(seen[4]).toMatchObject({ seq: 9, reason: 'footprint 812 MB, available 140 MB' })
  expect(warned.mock.calls.map((c) => c[0])).toContain('[ui] phone: memory-warning: footprint 812 MB, available 140 MB')

  // A reason is a device's own text: no line break, markup or quote reaches the log or the owner, and it is short.
  await phone.json('/client/ui/report', { method: 'POST', json: { status: 'memory-warning', reason: 'footprint 1 MB\n[ui] owner-laptop: refused <script>"x"</script> \u001b[31m' + 'y'.repeat(500) } })
  seen = (await owner.json('/client/ui/reports')).reports.filter((r: { name: string }) => r.name === 'phone')
  expect(seen.at(-1).reason).toBe(('footprint 1 MB ui owner-laptop: refused scriptxscript 31m' + 'y'.repeat(500)).slice(0, 400))
  expect(warned.mock.calls.every((c) => !/[\n<>"\u001b]/.test(String(c[0])))).toBe(true)
  expect(cleanReason('   ')).toBeNull()
  expect(cleanReason(7)).toBeNull()

  // One that waited on the device says how long ago it happened.
  const before = Date.now()
  await phone.json('/client/ui/report', { method: 'POST', json: { status: 'page-lost', reason: 'content process ended; reload 1', ago: 90 } })
  const waited = (await owner.json('/client/ui/reports')).reports.filter((r: { name: string }) => r.name === 'phone').at(-1)
  expect(waited.at).toBeGreaterThanOrEqual(before - 90_000)
  expect(waited.at).toBeLessThanOrEqual(Date.now() - 90_000)

  // The next `loaded` does not take the warning away; the 21st report takes the oldest.
  for (let i = 0; i < 12; i++) await phone.json('/client/ui/report', { method: 'POST', json: { status: 'loaded', seq: 100 + i } })
  seen = (await owner.json('/client/ui/reports')).reports.filter((r: { name: string }) => r.name === 'phone')
  expect(seen).toHaveLength(20)
  expect(seen[0]).toMatchObject({ status: 'page-lost', reason: 'content process ended; reload 1' })
  expect(seen.some((r: { status: string }) => r.status === 'memory-warning')).toBe(true)
  await phone.json('/client/ui/report', { method: 'POST', json: { status: 'loaded', seq: 113 } })
  seen = (await owner.json('/client/ui/reports')).reports.filter((r: { name: string }) => r.name === 'phone')
  expect(seen).toHaveLength(20)
  expect(seen[0].status).toBe('page-recovered')
  expect(seen.at(-1)).toMatchObject({ status: 'loaded', seq: 113 })
  // The owner's own device still has its one report from before.
  expect((await owner.json('/client/ui/reports')).reports.filter((r: { name: string }) => r.name === 'owner-laptop')).toHaveLength(1)

  // Someone who is not the hub's owner may report, and reads nothing.
  const member = await memberDevice()
  expect((await member.fetch('/client/ui/report', { method: 'POST', json: { status: 'memory-warning', reason: 'footprint 2 MB, available 3 MB' } })).status).toBe(200)
  expect((await member.fetch('/client/ui/reports')).status).toBe(403)
  // How long he had the app open is his own: neither the log nor the owner gets the numbers of his day, nor the owner's own while nothing is recorded.
  const days = async () => [warned.mock.calls.filter((c) => String(c[0]).includes(': day')).length, (await owner.json('/client/ui/reports')).reports.filter((r: { status: string }) => r.status === 'day').length]
  const day = { method: 'POST', json: { status: 'day', reason: '0.2.111; front 4021 s' } }, had = await days()
  expect((await member.fetch('/client/ui/report', day)).status).toBe(200)
  await owner.json('/client/telemetry/setting', { method: 'PUT', json: { on: false } })
  try {
    expect((await phone.fetch('/client/ui/report', day)).status).toBe(200)
  } finally {
    await owner.json('/client/telemetry/setting', { method: 'PUT', json: { on: true } })
  }
  expect(await days()).toEqual(had)
  warned.mockRestore()
})

test('what a shell would serve is never taken for what a page loaded; the last load keeps its time', async () => {
  const tablet = await pairedDevice(t.hub, 'Sample tablet')
  const row = async () => (await tablet.json('/client/devices')).devices.find((d: { name: string }) => d.name === 'Sample tablet')
  const id = (await row()).id
  // The shell names the pack it would serve when it connects; no page has drawn it.
  await t.hub.store.setDeviceApp(id, { version: '0.2.68', build: null, platform: 'windows', ui: { commit: 'abc1234def56', source: 'bundle', seq: 37 } })
  expect((await row()).app.ui).toEqual({ commit: 'abc1234def56', source: 'bundle', seq: 37 })
  expect((await row()).loaded).toBeUndefined()
  // Only a page that drew says what it loaded. A report that waited on the device keeps when it happened.
  const before = Date.now()
  await tablet.json('/client/ui/report', { method: 'POST', json: { status: 'loaded', seq: 36, commit: 'd'.repeat(40), ago: 3 * 86_400 } })
  let loaded = (await row()).loaded
  expect(loaded).toMatchObject({ seq: 36, commit: 'd'.repeat(40) })
  expect(loaded.at).toBeLessThanOrEqual(Date.now() - 3 * 86_400_000)
  expect(loaded.at).toBeGreaterThanOrEqual(before - 3 * 86_400_000)
  expect((await row()).app.ui.seq).toBe(37)
  // The shell connecting again, a refusal or an older report that waited longer do not change it.
  await t.hub.store.setDeviceApp(id, { version: '0.2.68', build: null, platform: 'windows', ui: { commit: 'abc1234def56', source: 'bundle', seq: 37 } })
  await tablet.json('/client/ui/report', { method: 'POST', json: { status: 'refused', seq: 37, reason: 'signature does not match' } })
  await tablet.json('/client/ui/report', { method: 'POST', json: { status: 'loaded', seq: 35, ago: 5 * 86_400 } })
  expect((await row()).loaded).toEqual(loaded)
  // It is kept by the hub's store, not only in memory.
  expect((await t.hub.store.deviceLoaded()).get(id)).toEqual(loaded)
  await tablet.json('/client/ui/report', { method: 'POST', json: { status: 'loaded', seq: 37, commit: 'e'.repeat(40) } })
  loaded = (await row()).loaded
  expect(loaded).toMatchObject({ seq: 37, commit: 'e'.repeat(40) })
  expect(loaded.at).toBeGreaterThan(Date.now() - 60_000)
})

test('a device without a session gets nothing', async () => {
  expect((await fetch(`${t.hub.localUrl}/client/ui/manifest`)).status).toBe(403)
})
