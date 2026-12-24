// The Workspace kit under /kit/<version>/ is patched in place (a fix in v1 to v3 reaches the pages
// that name those versions), so a device draws with its copy and asks behind it whether that is
// still the file: an unchanged file is a 304 of no body, and a changed one comes again. What a
// browser makes of it (the second open draws the fix; the hub away, the kept kit draws) is
// tests/kit-cache.browser.test.ts.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let kitFile = ''
const headers = { 'tailscale-user-login': 'owner@example.com' }

beforeAll(async () => {
  t = await startTestHub()
  const kit = path.join(t.paths.root, 'web', 'workspace-kit')
  fs.mkdirSync(path.join(kit, 'v1'), { recursive: true })
  fs.writeFileSync(path.join(kit, 'manifest.json'), JSON.stringify({ latest: 'v1', versions: [{ version: 'v1', files: [{ path: 'kit.js' }] }] }))
  kitFile = path.join(kit, 'v1', 'kit.js')
  fs.writeFileSync(kitFile, 'export const held = "before the fix"\n')
}, 60_000)

afterAll(() => t.cleanup())

const get = (more: Record<string, string> = {}) => fetch(`${t.origin()}/kit/v1/kit.js`, { headers: { ...headers, ...more } })

test('a kit file is asked about behind every open: unchanged it is a 304, changed it comes again', async () => {
  const first = await get()
  expect(first.status).toBe(200)
  expect(first.headers.get('cache-control')).toBe('public, max-age=0, stale-while-revalidate=31536000')
  const etag = first.headers.get('etag')
  expect(etag).toMatch(/^"[A-Za-z0-9_-]{22}"$/)
  expect(await first.text()).toContain('before the fix')

  const same = await get({ 'if-none-match': etag! })
  expect(same.status).toBe(304)
  expect(await same.text()).toBe('')
  expect(same.headers.get('etag')).toBe(etag)
  expect(same.headers.get('cache-control')).toBe('public, max-age=0, stale-while-revalidate=31536000')
  // A page with no origin reads the answer too.
  expect(same.headers.get('access-control-allow-origin')).toBe('*')
  // As a browser sends it: a list, or a weak tag.
  expect((await get({ 'if-none-match': `"other", W/${etag}` })).status).toBe(304)

  fs.writeFileSync(kitFile, 'export const held = "after the fix"\n')
  const changed = await get({ 'if-none-match': etag! })
  expect(changed.status).toBe(200)
  expect(changed.headers.get('etag')).not.toBe(etag)
  expect(await changed.text()).toContain('after the fix')
})

test('a kit file goes out packed to a device that takes it so, under the same tag', async () => {
  const text = `export const long = "${'words '.repeat(1000)}"\n`
  fs.writeFileSync(kitFile, text)
  const plain = await get({ 'accept-encoding': 'identity' })
  expect([plain.headers.get('content-encoding'), Number(plain.headers.get('content-length')), await plain.text()]).toEqual([null, text.length, text])
  for (const way of ['br', 'gzip']) {
    const packed = await get({ 'accept-encoding': way })
    expect(packed.headers.get('content-encoding')).toBe(way)
    expect(Number(packed.headers.get('content-length'))).toBeLessThan(text.length / 10)
    expect(packed.headers.get('vary')).toBe('Accept-Encoding')
    expect(packed.headers.get('etag')).toBe(plain.headers.get('etag'))
    expect(await packed.text()).toBe(text)
  }
})
