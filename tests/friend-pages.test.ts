// The screens of the apps on a hub that is not the publisher's own: it takes the page that was signed for the version it runs,
// and nothing else, whatever lies on the publisher's page. Made-up keys and pages.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { FriendPages, LIST, takePage, type Runs } from '../src/friend-pages.ts'
import { signText, UPDATE, type Pair } from '../src/update-trust.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-pages-'))
const maker = () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  return { secret: privateKey, open: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') }
}
const [key, pageKey, thief] = [maker(), maker(), maker()]
const pair: Pair = { pair: 0, key: key.open, spare: maker().open }
const sum = (bytes: Buffer | string) => crypto.createHash('sha256').update(bytes).digest('hex')
const [ONE, TWO] = ['1'.repeat(40), '2'.repeat(40)]
const runs = (commit = ONE, hubApi: number | null = 1): Runs => ({ commit, hubApi })

let signed: Record<string, string> = {}, there: Record<string, Buffer> = {}, asked: string[] = []
const page = http.createServer((req, res) => {
  asked.push(req.url!)
  const body = there[req.url!]
  if (!body) return void res.writeHead(404).end()
  res.end(body)
})
let from = ''
beforeAll(async () => {
  await new Promise<void>((done) => page.listen(0, '127.0.0.1', done))
  from = `http://127.0.0.1:${(page.address() as AddressInfo).port}/`
})
afterAll(() => {
  page.close()
  fs.rmSync(work, { recursive: true, force: true })
})

let n = 0, dir = ''
beforeEach(() => {
  dir = path.join(work, String(++n), 'app-pages')
  signed = {}
  there = {}
  asked = []
  return () => vi.restoreAllMocks()
})

function tar(files: Record<string, string>, kind = '0') {
  const blocks = Object.entries(files).flatMap(([name, text]) => {
    const head = Buffer.alloc(512), body = Buffer.from(text)
    head.write(name, 0)
    head.write(body.length.toString(8).padStart(11, '0'), 124)
    head.write(kind, 156)
    return [head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]
  })
  return zlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
type Page = { number: number; commit: string; manifest: string; signature: string; hub: number }
const app = (words: string) => ({ 'index.html': `<p>${words}</p>`, 'assets/same.js': 'the same in each' })
/** Lays a page down as the publisher does, and says how the list names it. */
function publish(number: number, commit: string, files: Record<string, string> = app(`${number}`), change: { archive?: Buffer; says?: object } = {}): Page {
  const archive = change.archive ?? tar(files)
  const manifest = Buffer.from(JSON.stringify({ seq: number, commit, for: 'public', hub_api: 1, shell: { min: '0.3.0', max: '0.3.99' }, bundle_sha256: sum(archive), files: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, sum(text)])), ...change.says }))
  there[`/page-${number}.json`] = manifest
  there[`/page-${number}.tgz`] = archive
  return { number, commit, manifest: sum(manifest), signature: crypto.sign(null, manifest, pageKey.secret).toString('base64'), hub: 1 }
}
function list(number: number, pages: Page[], by = key, first = LIST) {
  const { text, signature } = signText(first, { list: number, at: '2026-01-05T10:00:00Z', pages }, by.secret)
  signed = { 'pages.txt': text, 'pages.sig': signature }
}
const files = async (name: string) => signed[name] ?? null
const take = (of = runs()) => takePage(dir, files, pair, of, from)
const lies = () => [...(fs.readdirSync(dir, { recursive: true }) as string[]).sort(), JSON.parse(fs.readFileSync(path.join(dir, 'noted.json'), 'utf8')).number]

test('the page of this version is taken once, and then a newer one of it', async () => {
  const first = publish(5, ONE)
  list(1, [first, publish(6, TWO)])
  expect(await take()).toEqual({ took: 5, fresh: true })
  expect(fs.readFileSync(path.join(dir, 'manifests/5.json'))).toEqual(there['/page-5.json'])
  expect(fs.readFileSync(path.join(dir, 'manifests/5.sig'), 'utf8')).toBe(first.signature)
  expect(asked).toEqual(['/page-5.json', '/page-5.tgz'])
  asked = []
  expect(await take()).toEqual({ took: 5, fresh: false })
  expect(asked).toEqual([])
  list(2, [first, publish(7, ONE)])
  expect(await take()).toEqual({ took: 7, fresh: true })
  // An app that has the one before fetches only what is new in it.
  expect(fs.readdirSync(path.join(dir, 'files'))).toEqual([`${sum('<p>7</p>')}.br`])
  expect(zlib.brotliDecompressSync(fs.readFileSync(path.join(dir, 'files', `${sum('<p>7</p>')}.br`))).toString()).toBe('<p>7</p>')
})

test('the last pages stay for the apps that run them, with nothing of those before', async () => {
  for (let number = 1; number <= 6; number++) {
    list(number, [publish(number, ONE)])
    await take()
  }
  expect(fs.readdirSync(path.join(dir, 'manifests')).sort()).toEqual([3, 4, 5, 6].flatMap((k) => [`${k}.json`, `${k}.sig`]))
  expect(fs.readdirSync(path.join(dir, 'bundles'))).toHaveLength(4)
  expect(fs.readdirSync(path.join(dir, 'files'))).toHaveLength(4)
})

test('nothing for this version is no fault', async () => {
  expect(await take()).toEqual({ left: 'there is no list of pages', wrong: false })
  list(1, [publish(5, TWO)])
  expect(await take()).toEqual({ left: 'the list names no page for this version', wrong: false })
  list(1, [publish(5, ONE)])
  expect(await take(runs(ONE, 2))).toMatchObject({ wrong: false })
  expect(fs.readdirSync(dir)).toEqual(['noted.json'])
})

test('a list counts from when it was read: one from before a page was taken back is not believed again', async () => {
  const page = publish(5, ONE)
  list(2, [])
  expect(await take()).toMatchObject({ wrong: false })
  list(1, [page])
  expect(await take()).toMatchObject({ left: expect.stringMatching(/list 1 of the pages is older/), wrong: true })
})

test('a signature that is not the one in the list is put right', async () => {
  const page = publish(5, ONE)
  list(1, [page])
  await take()
  fs.writeFileSync(path.join(dir, 'manifests/5.sig'), 'wrong')
  expect(await take()).toEqual({ took: 5, fresh: true })
  expect(fs.readFileSync(path.join(dir, 'manifests/5.sig'), 'utf8')).toBe(page.signature)
})

const wrongs: Record<string, [() => void, RegExp]> = {
  'a list signed by another key': [() => list(3, [publish(9, ONE)], thief), /not signed by Vocorum/],
  'a list signed with the key of the pages': [() => list(3, [publish(9, ONE)], pageKey), /not signed by Vocorum/],
  'a list without the signature of a page': [() => list(3, [{ ...publish(9, ONE), signature: '' }]), /not signed by Vocorum/],
  'a list signed for something else': [() => list(3, [publish(9, ONE)], key, UPDATE), /not signed by Vocorum/],
  'an older list': [() => list(1, [publish(9, ONE)]), /list 1 of the pages is older/],
  'a list that goes back to an older page': [() => list(3, [publish(4, ONE)]), /page 4 is older/],
  'another manifest': [() => (list(3, [publish(9, ONE)]), publish(9, ONE, app('changed'))), /not the one the list names/],
  'a manifest that is missing': [() => (list(3, [publish(9, ONE)]), delete there['/page-9.json']), /not the one the list names/],
  'a page of another number': [() => list(3, [publish(9, ONE, app('9'), { says: { seq: 10 } })]), /something else of itself/],
  'a page that is not for the public': [() => list(3, [publish(9, ONE, app('9'), { says: { for: 'own' } })]), /something else of itself/],
  'another archive': [() => (list(3, [publish(9, ONE)]), (there['/page-9.tgz'] = tar(app('changed')))), /archive of page-9/],
  'an archive cut off': [() => (list(3, [publish(9, ONE)]), (there['/page-9.tgz'] = there['/page-9.tgz']!.subarray(0, 60))), /archive of page-9/],
  'a file that is not as signed': [() => list(3, [publish(9, ONE, app('9'), { archive: tar(app('changed')) })]), /a file in page-9/],
  'a file too many': [() => list(3, [publish(9, ONE, app('9'), { archive: tar({ ...app('9'), '../more': 'x' }) })]), /a file in page-9/],
  'a file too few': [() => list(3, [publish(9, ONE, app('9'), { archive: tar({ 'index.html': '<p>9</p>' }) })]), /a file in page-9/],
  'a link in it': [() => list(3, [publish(9, ONE, app('9'), { archive: tar(app('9'), '2') })]), /a file in page-9/],
}
for (const [what, [lay, why]] of Object.entries(wrongs)) test(`${what}: nothing is kept of it`, async () => {
  list(2, [publish(5, ONE)])
  await take()
  const was = lies()
  lay()
  expect(await take()).toEqual({ left: expect.stringMatching(why), wrong: true })
  expect(lies()).toEqual(was)
})

test('the apps are offered the page of the version that runs: the next one’s waits for the switch, and one that comes later is told', async () => {
  const t = await startTestHub()
  try {
    dir = t.hub.uiBundles.dir
    const device = await pairedDevice(t.hub, 'laptop')
    const running = vi.spyOn(t.hub.updates, 'runs').mockReturnValue(ONE)
    const told = vi.spyOn(t.hub.events, 'send')
    const pages = new FriendPages(dir, { asks: () => true, keys: () => pair, files: async () => files }, from)
    list(1, [publish(5, ONE)])
    expect(await pages.look(ONE)).toBe(true)
    t.hub.uiBundles.look()
    expect(told).toHaveBeenCalledWith('UI_BUNDLE', { seq: 5 })
    expect(await pages.look(ONE)).toBe(false)
    // As the updater does it, before the switch.
    list(2, [publish(6, TWO)])
    expect(await take(runs(TWO, null))).toEqual({ took: 6, fresh: true })
    expect((await device.json('/client/ui/manifest')).seq).toBe(5)
    running.mockReturnValue(TWO)
    expect((await device.json('/client/ui/manifest')).seq).toBe(6)
    // A version without a page: the apps keep the one they have.
    running.mockReturnValue('3'.repeat(40))
    expect((await device.fetch('/client/ui/manifest')).status).toBe(404)
  } finally {
    await t.cleanup()
  }
})

test('a publisher that cannot be reached is a line in the log, and a hub with updates off asks nobody', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  let asks = true
  const reads = vi.fn(async () => { throw new Error('no way there') })
  const pages = new FriendPages(dir, { asks: () => asks, keys: () => pair, files: reads }, from)
  expect(await pages.look(ONE)).toBe(false)
  expect(said.mock.calls.flat().join()).toContain('no way there')
  asks = false
  expect(await pages.look(ONE)).toBe(false)
  expect(await pages.look(null)).toBe(false)
  expect(reads).toHaveBeenCalledTimes(1)
})
