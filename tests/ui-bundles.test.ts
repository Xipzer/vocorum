// UI bundles: the hub serves what the signer wrote and nothing else, and never signs.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { changed, cleanReason } from '../src/ui-bundles.ts'
import { rebuild } from '../src/ui-difference.mjs'
import { UiDifferences } from '../src/ui-differences.ts'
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
  // An app whose line broke has the beginning and asks for the rest.
  const rest = await owner.fetch(`/client/ui/bundle/${first.sha}`, { headers: { range: 'bytes=7-' } })
  expect([rest.status, rest.headers.get('content-range'), rest.headers.get('x-vocorum-size'), await rest.text()]).toEqual([206, 'bytes 7-9/10', '3', 'one'])
  const past = await owner.fetch(`/client/ui/bundle/${first.sha}`, { headers: { range: 'bytes=10-' } })
  expect([past.status, past.headers.get('content-range')]).toEqual([416, 'bytes */10'])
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
  expect(file.headers.get('x-vocorum-size')).toBe(String(packed.length))
  expect(file.headers.get('cache-control')).toContain('immutable')
  expect(Buffer.from(await file.arrayBuffer()).equals(body)).toBe(true)
  expect((await fetch(`${t.hub.localUrl}/client/ui/file/${sha}`)).status).toBe(403)
})

// A program of some 60 KB as a build leaves it; `turn` gives its short names anew, `more` stands in the middle of it.
function program(turn: number, more = '') {
  const name = (n: number) => 'abcdefghijklmnopqrstuvwxyz'[(n + turn) % 26]! + (n % 7 ? '' : 'x')
  const line = (n: number) => `function open${n * 7919}(${name(n)},${name(n + 1)}){return ${name(n)}.width>${n}?${name(n + 1)}(${name(n)}):"panel ${(n * 48271) % 65537}"}`
  return Buffer.from([...Array.from({ length: 300 }, (_, n) => line(n)), more, ...Array.from({ length: 300 }, (_, n) => line(n + 300))].join('\n'))
}
function file(body: Buffer) {
  const sum = crypto.createHash('sha256').update(body).digest('hex'), at = path.join(dir, 'files', `${sum}.br`)
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true })
  fs.writeFileSync(at, zlib.brotliCompressSync(body))
  return { body, sum, file: at, size: fs.statSync(at).size }
}
const kept = (from: { sum: string }, to: { sum: string }) => path.join(t.paths.root, 'ui-differences', `${from.sum}-${to.sum}.br`)
const get = async (pathname: string) => {
  const answer = await owner.fetch(pathname)
  return { status: answer.status, size: Number(answer.headers.get('content-length')), body: Buffer.from(await answer.arrayBuffer()) }
}

test('an app that names the file it has is sent what differs, one that names none the whole file', async () => {
  const old = file(program(0)), now = file(program(3, 'function added(){return "something new"}'))
  const differs = `/client/ui/file/${now.sum}?from=${old.sum}`, at = kept(old, now)
  // Two at once. On a computer that has much to do, each may get the whole file before it is made.
  await Promise.all([get(differs), get(differs)])
  await waitFor(() => fs.existsSync(at))
  const { ino } = fs.statSync(at), made = await get(differs)
  expect(made.status).toBe(226)
  expect(made.size).toBeLessThan(now.size / 3)
  expect(rebuild(old.body, made.body).equals(now.body)).toBe(true)
  // An app of before names none. One that has another build, or nothing the hub knows, gets the whole file too.
  for (const from of ['', `?from=${'0'.repeat(64)}`, '?from=../../config.json', '?from=']) {
    const whole = await get(`/client/ui/file/${now.sum}${from}`)
    expect([whole.status, whole.size, whole.body.equals(now.body)], from).toEqual([200, now.size, true])
  }
  expect((await owner.fetch(`/client/ui/file/${'0'.repeat(64)}?from=${old.sum}`)).status).toBe(404)
  expect((await fetch(`${t.hub.localUrl}/client/ui/file/${now.sum}?from=${old.sum}`)).status).toBe(403)

  // It is made once: also after the old file is gone from the signer's folder, and by a hub that has started since.
  fs.rmSync(old.file)
  expect(await new UiDifferences(path.dirname(at)).between(old, now, now.size)).toEqual({ file: at, size: made.size })
  expect(fs.statSync(at).ino).toBe(ino)
})

test('where nothing is alike, and where the file is small, it is sent whole, and that is not tried again', async () => {
  const old = file(crypto.randomBytes(20_000)), now = file(crypto.randomBytes(20_000)), small = file(Buffer.from('a short one')), before = file(Buffer.from('a short 1'))
  for (const [from, to] of [[old, now], [before, small]] as const) {
    const whole = await get(`/client/ui/file/${to.sum}?from=${from.sum}`)
    expect([whole.status, whole.body.equals(to.body)]).toEqual([200, true])
  }
  const at = kept(old, now)
  await waitFor(() => fs.existsSync(at))
  const first = fs.statSync(at)
  expect(first.size).toBe(0)
  expect((await get(`/client/ui/file/${now.sum}?from=${old.sum}`)).status).toBe(200)
  expect(fs.statSync(at).ino).toBe(first.ino)
  expect(fs.existsSync(kept(before, small))).toBe(false)
})

test('an app waits a moment for what is just being made; what is damaged is not made; the oldest go', async () => {
  const folder = path.join(t.paths.root, 'ui-differences-tried'), side = (n: number) => { const { file: at, sum, size } = file(program(n)); return { file: at, sum, size } }
  const old = side(1), now = side(2)
  const hurried = new UiDifferences(folder, 0)
  expect(await hurried.between(old, now, now.size)).toBeNull()
  await waitFor(() => fs.existsSync(path.join(folder, `${old.sum}-${now.sum}.br`)))
  expect((await hurried.between(old, now, now.size))!.size).toBeLessThan(now.size / 3)

  // Two old ones of 20 MB, with nothing in them: together with this one more than there is room for.
  for (const [name, age] of [['older', 2000], ['old', 1000]] as const) {
    fs.writeFileSync(path.join(folder, name), '')
    fs.truncateSync(path.join(folder, name), 20e6)
    fs.utimesSync(path.join(folder, name), Date.now() / 1000 - age, Date.now() / 1000 - age)
  }
  const spoilt = side(4)
  fs.writeFileSync(spoilt.file, zlib.brotliCompressSync(program(5)))
  // Why stands in the hub's log.
  expect(await new UiDifferences(folder, 60_000).between(spoilt, now, now.size)).toBeNull()
  expect(fs.readdirSync(folder).sort()).toEqual([`${old.sum}-${now.sum}.br`, `${spoilt.sum}-${now.sum}.br`, 'old'].sort())

  // The hub stops while two are wanted: neither comes, and nothing is put into the folder after that.
  const gone = path.join(t.paths.root, 'ui-differences-stopped'), stopped = new UiDifferences(gone, 60_000)
  const both = [stopped.between(old, now, now.size), stopped.between(now, old, old.size)]
  await waitFor(() => (stopped as unknown as { running?: unknown }).running !== undefined)
  stopped.stop()
  expect(await Promise.all(both)).toEqual([null, null])
  expect(fs.existsSync(gone)).toBe(false)

  // Nowhere to keep it: the whole file is sent, and the hub goes on.
  fs.writeFileSync(path.join(t.paths.root, 'taken'), '')
  expect(await new UiDifferences(path.join(t.paths.root, 'taken'), 60_000).between(old, now, now.size)).toBeNull()
})

test('an app that names the manifest it has is sent what differs from that', async () => {
  // As long as a real one, whose files stay the same but for a few.
  const list = (n: number) => Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`fonts/${i}.woff2`, crypto.createHash('sha256').update(i === 7 ? `${n}` : `font ${i}`).digest('hex')]))
  const write = (seq: number, files: Record<string, string>) => {
    const manifest = JSON.stringify({ seq, commit: 'c'.repeat(40), shell: { min: '0.3.0', max: '0.3.99' }, hub_api: 1, bundle_sha256: '0'.repeat(64), files })
    fs.writeFileSync(path.join(dir, 'manifests', `${seq}.json`), manifest)
    fs.writeFileSync(path.join(dir, 'manifests', `${seq}.sig`), crypto.sign(null, Buffer.from(manifest), privateKey).toString('base64'))
    return Buffer.from(manifest)
  }
  try {
    const old = write(6, list(6)), now = write(7, list(7)), whole = await owner.json('/client/ui/manifest?above=6')
    expect(whole).toEqual({ seq: 7, manifest: now.toString(), signature: whole.signature, hubApi: 1 })
    let offered: { difference: string; signature: string } | undefined
    await waitFor(async () => (offered = await owner.json('/client/ui/manifest?above=6&from=6'))!.difference !== undefined)
    if (!offered) return
    expect(offered).toEqual({ seq: 7, difference: expect.any(String), signature: whole.signature, hubApi: 1 })
    expect(offered.difference.length).toBeLessThan(500)
    const again = rebuild(old, Buffer.from(offered.difference, 'base64'))
    expect(crypto.verify(null, again, publicKey, Buffer.from(offered.signature, 'base64'))).toBe(true)
    expect(again.equals(now)).toBe(true)
    // One the hub has no more, and what is no number.
    for (const from of [5, 0, 'x', '../../config', '']) expect(await owner.json(`/client/ui/manifest?above=6&from=${from}`), `${from}`).toEqual(whole)
    expect((await owner.fetch('/client/ui/manifest?above=7&from=6')).status).toBe(204)
  } finally {
    for (const seq of [6, 7]) for (const kind of ['json', 'sig']) fs.rmSync(path.join(dir, 'manifests', `${seq}.${kind}`), { force: true })
  }
})

test('what differs is ready before an app asks, for the bundle it runs and for the one it keeps to move to', async () => {
  const made: number[] = []
  const write = (seq: number, files: Record<string, { sum: string }>) => {
    const manifest = JSON.stringify({ seq, commit: 'c'.repeat(40), hub_api: 1, bundle_sha256: '0'.repeat(64), files: Object.fromEntries(Object.entries(files).map(([name, { sum }]) => [name, sum])) })
    fs.writeFileSync(path.join(dir, 'manifests', `${seq}.json`), manifest)
    fs.writeFileSync(path.join(dir, 'manifests', `${seq}.sig`), crypto.sign(null, Buffer.from(manifest), privateKey).toString('base64'))
    made.push(seq)
    return { sum: crypto.createHash('sha256').update(manifest).digest('hex') }
  }
  const [style, icon] = [file(Buffer.concat([program(20), Buffer.from('style')])), file(Buffer.from('an icon'))]
  const page = (turn: number) => file(program(turn, `function made${turn}(){}`))
  const pages = [8, 9, 10, 11, 12].map(page), nobody = pages[1]!
  const bundle = (n: number) => write(80 + n, { [`assets/index-${'abcde'[n]}2345678.js`]: pages[n]!, 'assets/style-12345678.css': style, 'icon.svg': n < 4 ? icon : file(Buffer.from('another icon')) })
  const phone = await pairedDevice(t.hub, 'phone-asleep')
  try {
    // The phone runs 80, keeps 82 to move to, and is put away. Of 81 nobody has anything.
    const lists = [bundle(0), bundle(1), bundle(2)]
    await t.hub.store.setDeviceLoaded((await t.hub.store.listDevices()).find((d) => d.name === 'phone-asleep')!.id, { seq: 80, commit: 'c'.repeat(40), at: Date.now() })
    await phone.json('/client/ui/manifest?above=80&from=80')
    await waitFor(async () => (await t.hub.store.heldBundles(0)).includes(82))
    // Two come out in its sleep, the second while the hub is still busy with the first: what is ready in the end is for that.
    lists.push(bundle(3))
    t.hub.uiBundles.look()
    lists.push(bundle(4))
    t.hub.uiBundles.look()
    const newest = pages[4]!
    await waitFor(() => [0, 2].every((n) => fs.existsSync(kept(pages[n]!, newest)) && fs.existsSync(kept(lists[n]!, lists[4]!))))
    expect(fs.existsSync(kept(nobody, newest))).toBe(false)
    // The phone wakes and has it without a wait.
    const asked = await phone.fetch(`/client/ui/file/${newest.sum}?from=${pages[2]!.sum}`)
    expect(asked.status).toBe(226)
    expect(rebuild(pages[2]!.body, Buffer.from(await asked.arrayBuffer())).equals(newest.body)).toBe(true)
    // It is done once for each that comes out, not at every look.
    const making = vi.spyOn(UiDifferences.prototype, 'make')
    try {
      t.hub.uiBundles.look()
      expect(making).not.toHaveBeenCalled()
    } finally { making.mockRestore() }
  } finally {
    for (const seq of made) for (const kind of ['json', 'sig']) fs.rmSync(path.join(dir, 'manifests', `${seq}.${kind}`), { force: true })
  }
})

test('the hub pairs the files of two bundles as the app does', () => {
  const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((is) => is.repeat(64)) as [string, string, string, string, string]
  // By its place whatever the build's hash in its name is, by its whole name first; what is the same is not asked for.
  expect(changed({ 'assets/index-BfNOiXwh.js': a, 'icon.svg': b, 'fonts/x.woff2': c }, { 'assets/index-_x-9AbCd.js': d, 'icon.svg': e, 'fonts/y.woff2': c })).toEqual([{ from: a, to: d }, { from: b, to: e }])
  // Of two at one place the first by its sum, as the app finds it; one that has nothing before it comes whole.
  expect(changed({ 'assets/index-22222222.js': b, 'assets/index-11111111.js': a }, { 'assets/index-33333333.js': d, 'assets/new-33333333.js': e })).toEqual([{ from: a, to: d }])
  // So many that the app takes the archive.
  const many = (turn: string) => Object.fromEntries(Array.from({ length: 65 }, (_, n) => [`${n}.js`, `${turn}${n}`]))
  expect(changed(many('old'), many('new'))).toEqual([])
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
  // The numbers of a day are taken only while he records.
  await t.hub.telemetry.set(true)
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
    // One comes each time he leaves the app: in the log, and it pushes nothing out of the list.
    const kept = async () => (await owner.json('/client/ui/reports')).reports.filter((r: { name: string }) => r.name === 'tablet').length
    const before = await kept()
    expect((await tablet.fetch('/client/ui/report', { method: 'POST', json: { status: 'still-picture', reason: 'made in 3.1 ms, lay 1200 ms: background' } })).status).toBe(200)
    expect(warned.mock.calls.map((c) => c[0])).toContain('[ui] tablet: still-picture: made in 3.1 ms, lay 1200 ms: background')
    expect(await kept()).toBe(before)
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
  for (const [status, reason] of [['page-lost', 'content process ended; reload 1'], ['page-recovered', 'reload 1 drew after 840 ms'], ['gave-up', 'content process ended; 2 reloads in 60 s did not load'], ['stood-still', 'no answer for 15 s after a press; at c'], ['process-failed', 'gpu exited code -1073741819 crashed'], ['memory-warning', 'footprint 812 MB, available 140 MB'], ['page-new', 'ended; away 1260 s, footprint 210 MB, available 1890 MB; page 95 min, 34 chats; ended after 840 s; kept 12']] as const) {
    expect((await phone.fetch('/client/ui/report', { method: 'POST', json: { status, reason, seq: 9 } })).status, status).toBe(200)
  }
  let seen = (await owner.json('/client/ui/reports')).reports.filter((r: { name: string }) => r.name === 'phone')
  expect(seen.map((r: { status: string }) => r.status)).toEqual(['page-lost', 'page-recovered', 'gave-up', 'stood-still', 'process-failed', 'memory-warning', 'page-new'])
  expect(seen[5]).toMatchObject({ seq: 9, reason: 'footprint 812 MB, available 140 MB' })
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
  for (let i = 0; i < 11; i++) await phone.json('/client/ui/report', { method: 'POST', json: { status: 'loaded', seq: 100 + i } })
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
  // Nor when he left it, each time.
  const left = { method: 'POST', json: { status: 'still-picture', reason: 'made in 3.1 ms, lay 1200 ms: background' } }
  expect((await member.fetch('/client/ui/report', day)).status).toBe(200)
  expect((await member.fetch('/client/ui/report', left)).status).toBe(200)
  // Nor when it stood still in his hands.
  // Nor when a phone was awake at night.
  const night = { method: 'POST', json: { status: 'night', reason: 'nothing newer than 799; 1 kB in 0.3 s, wifi' } }
  expect((await member.fetch('/client/ui/report', night)).status).toBe(200)
  const stood = { method: 'POST', json: { status: 'strain', reason: 'still for 359 ms; 0.2.114; 2026-01-02T00:00:00Z; at 1a2b 3c4d; in WebKit, UIKitCore' } }
  expect((await member.fetch('/client/ui/report', stood)).status).toBe(200)
  await owner.json('/client/telemetry/setting', { method: 'PUT', json: { on: false } })
  try {
    expect((await phone.fetch('/client/ui/report', day)).status).toBe(200)
    expect((await phone.fetch('/client/ui/report', left)).status).toBe(200)
    expect((await phone.fetch('/client/ui/report', stood)).status).toBe(200)
  } finally {
    await owner.json('/client/telemetry/setting', { method: 'PUT', json: { on: true } })
  }
  expect(await days()).toEqual(had)
  expect(warned.mock.calls.filter((c) => /: (still-picture|strain|night)/.test(String(c[0])))).toEqual([])
  expect((await phone.fetch('/client/ui/report', { method: 'POST', json: { status: 'night', reason: 'fetched 799; had 752; 59 kB in 3.4 s, wifi' } })).status).toBe(200)
  expect(warned.mock.calls.map((c) => c[0])).toContain('[ui] phone: night: fetched 799; had 752; 59 kB in 3.4 s, wifi')
  expect((await phone.fetch('/client/ui/report', stood)).status).toBe(200)
  expect(warned.mock.calls.map((c) => c[0])).toContain('[ui] phone: strain: still for 359 ms; 0.2.114; 2026-01-02T00:00:00Z; at 1a2b 3c4d; in WebKit, UIKitCore')
  expect((await owner.json('/client/ui/reports')).reports.filter((r: { status: string }) => r.status === 'strain')).toEqual([])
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
