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

test('a hub that is a device of its own in Tailscale keeps that address, also when the computer gets a Tailscale later', async () => {
  const own = path.join(root, 'own'), paths = hubPaths(own), run = () => setup(paths, { service: false, yes: false, dryRun: true, json: true, repo })
  const called = (address: string, name: string) => { fs.mkdirSync(path.join(own, 'own-way'), { recursive: true }); fs.writeFileSync(path.join(own, 'own-way/at.json'), JSON.stringify({ address, name, login: 'sam@example.com' })) }
  initHub(paths, { privateListener: { address: '127.0.0.1', port: 17443, httpPort: 17080, names: ['localhost'], allowedCidrs: ['127.0.0.1/32'], localApp: true } })
  called('100.64.0.5', 'vocorum.example.ts.net')
  const { listener } = await run()
  expect(listener).toMatchObject({ own: true, address: '100.64.0.5', names: ['vocorum.example.ts.net', 'hub.home.arpa'] })
  initHub(paths, { privateListener: listener })
  expect((await run()).listener).toEqual(listener)
  // Taken out there and signed in anew, it may be called otherwise: the listener goes with it.
  called('100.64.0.9', 'vocorum-1.example.ts.net')
  expect((await run()).listener).toMatchObject({ own: true, address: '100.64.0.9', names: ['vocorum-1.example.ts.net', 'hub.home.arpa'] })
})

// `vocorum setup --address` on a new computer: it took that computer's own name, which the certificate authority may not
// sign. So there was a new one, and every device had to be set up anew.
test('a hub put back on a computer with another address and name keeps the name its devices know, asked for the address or not', async () => {
  const back = path.join(root, 'back'), paths = hubPaths(back), before = { address: '100.64.0.2', port: 17443, httpPort: 17080, names: ['old-desk.example.ts.net', 'hub.home.arpa'], allowedCidrs: ['100.64.0.0/10'] }
  initHub(paths, { privateListener: before, publicUrl: 'https://old-desk.example.ts.net:17443' })
  const run = (more = {}) => setup(paths, { service: false, yes: false, dryRun: true, json: true, repo, ...more })
  for (const { listener, steps } of [await run({ address: '100.64.0.9' }), await run(), await run({ open: true, again: true })]) {
    expect(listener).toMatchObject({ address: '100.64.0.9', port: 17443, httpPort: 17080, names: before.names })
    expect(steps.map((s) => s.detail).join('\n')).toMatch(/app address https:\/\/old-desk\.example\.ts\.net:17443/)
  }
  expect((await run({ address: '100.64.0.9', names: ['desk.example.ts.net'] })).listener?.names, 'asked for, it is done').toEqual(['desk.example.ts.net'])
  expect((await run({ address: '10.0.0.5' })).listener?.names, 'no name of Tailscale leads there').toEqual(['hub.home.arpa', 'old-desk.example.ts.net'])
  // Signed in to somebody else's Tailscale: his devices are not there, so it does not go along unless he says so.
  initHub(paths, { tailscaleLogin: 'sam@example.com' })
  expect((await run({ open: true, again: true })).listener).toEqual(before)
  expect((await run({ yes: true })).listener?.address).toBe('100.64.0.9')
  initHub(paths, { tailscaleLogin: 'someone@example.org' })
  expect((await run({ open: true, again: true })).listener?.address).toBe('100.64.0.9')
  // One that is still here stays, whatever Tailscale says beside it.
  initHub(paths, { privateListener: { ...before, address: '127.0.0.1' } })
  expect((await run()).listener?.address).toBe('127.0.0.1')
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
  expect(stillPaired(devices, at('100.64.0.9', ['old.example']), at('100.64.0.2', ['old.example'])), 'they find it by its name').toBeNull()
  expect(stillPaired([], at('100.64.0.9', ['old.example']), at('100.64.0.9', ['new.example']))).toBeNull()
})
