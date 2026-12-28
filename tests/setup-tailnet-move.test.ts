// A hub that had only the listener for the app on this computer (no private network then): once
// Tailscale is up, plain `vocorum setup` moves the device listener to it, and says the app here
// pairs again (a new certificate authority).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { DEVICE_HTTP_PORT, DEVICE_PORT, HUB_PORT, hubPaths, initHub } from '../src/config.ts'
import { setup, stillPaired } from '../src/setup.ts'

const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-bin-'))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-moving-'))
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-repo-'))
const PATH = process.env['PATH']

beforeAll(() => {
  fs.writeFileSync(path.join(fake, 'tailscale'), `#!/bin/sh
case "$1" in ip) echo 100.64.0.9 ;; status) echo '{"Self":{"DNSName":"desk.example.ts.net.","UserID":1},"User":{"1":{"LoginName":"someone@example.org"}}}' ;; esac
`, { mode: 0o755 })
  process.env['PATH'] = `${fake}${path.delimiter}${PATH}`
  for (const f of ['dist/hub.mjs', 'web/dist/index.html']) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true })
    fs.writeFileSync(path.join(repo, f), '')
  }
  initHub(hubPaths(root), { privateListener: { address: '127.0.0.1', port: 47443, httpPort: 47080, names: ['localhost'], allowedCidrs: ['127.0.0.1/32'], localApp: true } })
})

afterAll(() => {
  process.env['PATH'] = PATH
  for (const dir of [fake, root, repo]) fs.rmSync(dir, { recursive: true, force: true })
})

test('plain setup moves the device listener to the Tailscale address it now finds, and says the app here pairs again', async () => {
  const result = await setup(hubPaths(root), { service: false, yes: false, dryRun: true, json: true, repo })
  expect(result.listener).toMatchObject({ address: '100.64.0.9' })
  expect(result.listener?.localApp).toBeUndefined()
  expect([result.listener?.port, result.listener?.httpPort], 'a hub that has ports keeps them').toEqual([47443, 47080])
  const said = result.steps.map((s) => s.detail).join('\n')
  expect(said).toMatch(/moves? .*100\.64\.0\.9/)
  expect(said).toMatch(/pairs? again/)
  expect(said).toMatch(/vocorum pair .*--here/)
  expect(said, 'ports of its own are not ports another hub has').not.toMatch(/is taken/)
})

test('a new hub takes the first ports of the list the app looks at', async () => {
  const fresh = path.join(root, 'fresh')
  const { listener } = await setup(hubPaths(fresh), { service: false, yes: false, dryRun: true, json: true, repo })
  expect([listener?.address, listener?.port, listener?.httpPort]).toEqual(['100.64.0.9', 17443, 17080])
})

test('a new hub takes ports that no outgoing connection is given, so nothing holds them while it restarts', () => {
  for (const port of [HUB_PORT, DEVICE_PORT, DEVICE_HTTP_PORT]) {
    expect(port).toBeGreaterThan(1024)
    expect(port).toBeLessThan(32768)
  }
})

test('after new names, setup names the devices that stay signed in from before', () => {
  const at = (address: string, names: string[]) => ({ address, port: 47443, httpPort: 47080, names, allowedCidrs: [] })
  const devices = [{ id: 'a1', name: 'iPhone' }, { id: 'b2', name: 'Laptop' }]
  expect(stillPaired(devices, at('100.64.0.9', ['old.example']), at('100.64.0.9', ['new.example']))).toMatch(/iPhone \(a1\), Laptop \(b2\)/)
  expect(stillPaired(devices, at('100.64.0.9', ['old.example']), at('100.64.0.9', ['old.example']))).toBeNull()
  expect(stillPaired([], at('100.64.0.9', ['old.example']), at('100.64.0.9', ['new.example']))).toBeNull()
})
