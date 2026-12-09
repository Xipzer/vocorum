// UI bundles: the hub serves what the signer wrote and nothing else, and never signs.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ui-'))
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice

function publish(seq: number, bytes: Buffer, { sign = true } = {}) {
  const sha = crypto.createHash('sha256').update(bytes).digest('hex')
  fs.mkdirSync(path.join(dir, 'bundles'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'manifests'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'bundles', sha), bytes)
  const manifest = JSON.stringify({ seq, commit: 'c'.repeat(40), shell: { min: '0.3.0', max: '0.3.99' }, hub_api: 1, bundle_sha256: sha })
  fs.writeFileSync(path.join(dir, 'manifests', `${seq}.json`), manifest)
  if (sign) fs.writeFileSync(path.join(dir, 'manifests', `${seq}.sig`), crypto.sign(null, Buffer.from(manifest), privateKey).toString('base64'))
  return { sha, manifest }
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
  expect((await owner.json('/client/hub/update')).reach).toEqual({ pages: true, apps: 'next-app-update' })
})

test('the newest signed manifest is offered byte for byte; one still waiting for its signature is not', async () => {
  const first = publish(1, Buffer.from('bundle one'))
  publish(2, Buffer.from('bundle two'), { sign: false })
  const offered = await owner.json('/client/ui/manifest')
  // A signed bundle is there: an update reaches the desktop app as well.
  expect((await owner.json('/client/hub/update')).reach).toEqual({ pages: true, apps: 'bundles' })
  expect(offered.seq).toBe(1)
  expect(offered.hubApi).toBe(1)
  expect(offered.manifest).toBe(first.manifest)
  expect(crypto.verify(null, Buffer.from(offered.manifest), publicKey, Buffer.from(offered.signature, 'base64'))).toBe(true)
  const bundle = await owner.fetch(`/client/ui/bundle/${first.sha}`)
  expect(bundle.status).toBe(200)
  expect(bundle.headers.get('cache-control')).toContain('immutable')
  expect(Buffer.from(await bundle.arrayBuffer()).toString()).toBe('bundle one')
})

test('only bundles named by their hash are served', async () => {
  for (const name of ['0'.repeat(64), '..%2F..%2Fconfig.json', 'ABC', 'f'.repeat(63)]) expect((await owner.fetch(`/client/ui/bundle/${name}`)).status).toBe(404)
})

test('devices report what they run; a refusal is kept for the owner', async () => {
  expect((await owner.fetch('/client/ui/report', { method: 'POST', json: { status: 'maybe' } })).status).toBe(400)
  await owner.json('/client/ui/report', { method: 'POST', json: { seq: 3, status: 'refused', reason: 'signature does not match' } })
  const seen = await owner.json('/client/ui/reports')
  expect(seen.reports).toEqual([expect.objectContaining({ name: 'owner-laptop', seq: 3, status: 'refused', reason: 'signature does not match' })])
})

test('a device without a session gets nothing', async () => {
  expect((await fetch(`${t.hub.localUrl}/client/ui/manifest`)).status).toBe(403)
})
