// A hub that is open on this computer alone still gives the Vocorum app here a way in: a
// listener of its own on loopback, with its own CA, so `vocorum pair --here` works. It never
// listens on the network, and no other device is offered a link to it.

import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { deviceListener, initHub, loadConfig, type PrivateListenerConfig } from '../src/config.ts'
import { securityLevel } from '../src/doctor.ts'
import { Hub } from '../src/hub.ts'
import { setup } from '../src/setup.ts'
import { startTestHub } from './helpers.ts'

const linux = process.platform === 'linux'
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-repo-'))
let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let planned: PrivateListenerConfig | null

beforeAll(async () => {
  fs.mkdirSync(path.join(repo, 'dist'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'web/dist'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'dist/hub.mjs'), '')
  fs.writeFileSync(path.join(repo, 'web/dist/index.html'), '')
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  // A computer without a hub: a folder that keeps the messages but not the config is refused.
  fs.rmSync(t.paths.root, { recursive: true, force: true })
  const result = await setup(t.paths, { open: true, service: false, yes: false, dryRun: true, json: true, repo })
  planned = result.listener
  if (!planned) return
  const config = initHub(t.paths, { localAccess: 'open', privateListener: { ...planned, port: 0, httpPort: 0 } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web` })
  await hub.start()
}, 60_000)

afterAll(async () => {
  await hub?.stop()
  fs.rmSync(repo, { recursive: true, force: true })
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test('setup --open plans a listener on loopback only, without asking to open the network', () => {
  expect(planned).toMatchObject({ address: '127.0.0.1', names: ['localhost'], allowedCidrs: ['127.0.0.1/32'], localApp: true })
  expect(deviceListener({ ...loadConfig(t.paths)!, privateListener: planned })).toBeNull()
  expect(securityLevel({ ...loadConfig(t.paths)!, privateListener: planned })).toMatch(/^level 1 of 4/)
})

test('the app on this computer gets a pairing link, and the listener answers on loopback alone', async () => {
  process.env['VOCORUM_DIR'] = t.paths.root
  const { pairingLinks } = await import('../src/onboard-cli.ts')
  const live = { ...hub.options.config, privateListener: { ...planned!, port: hub.privateListener!.port, httpPort: 47080 } }
  const links = await pairingLinks(live, 'ABCDEFGHJK', { here: true })
  expect(links.native).toMatch(/^vocorum:\/\/pair\?/)
  const query = new URL(links.native!).searchParams
  expect(query.get('a')).toBe('127.0.0.1')
  expect(query.get('h')).toBe('localhost')

  const ca = fs.readFileSync(hub.privateListener!.files.caCert)
  const status = (host: string) =>
    new Promise<number | string>((resolve) => {
      const req = https.request({ host, port: hub.privateListener!.port, path: '/client/auth/status', ca, servername: 'localhost', headers: { host: `localhost:${hub.privateListener!.port}` } }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'))
      req.end()
    })
  expect(await status('127.0.0.1')).toBe(200)
  // Linux answers the whole 127/8 on loopback: another address there must find nothing.
  if (linux) expect(await status('127.0.0.2')).toBe('ECONNREFUSED')
})

// A closed hub the same way: with no private network, or with a loopback address given, setup still
// gives the app here its listener, says why no other device can come, and pair points at --here.
test('setup on a computer with no private network: the app here can pair, and setup says what other devices need', async () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-bin-'))
  fs.writeFileSync(path.join(fake, 'tailscale'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  fs.writeFileSync(path.join(fake, 'ip'), '#!/bin/sh\necho []\n', { mode: 0o755 })
  const PATH = process.env['PATH']
  process.env['PATH'] = `${fake}${path.delimiter}${PATH}`
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-closed-'))
  try {
    const { hubPaths } = await import('../src/config.ts')
    const result = await setup(hubPaths(root), { service: false, yes: false, dryRun: true, json: true, repo })
    expect(result.listener).toMatchObject({ address: '127.0.0.1', names: ['localhost'], localApp: true })
    const said = result.steps.map((s) => s.detail).join('\n')
    expect(said).toMatch(/no private network found/)
    expect(said).toMatch(/https:\/\/tailscale\.com\/download/)
    expect(said).not.toMatch(/run vocorum setup|vocorum setup --address/)
  } finally {
    process.env['PATH'] = PATH
    fs.rmSync(fake, { recursive: true, force: true })
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('setup --address 127.0.0.1 is the same loopback listener for the app here', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-closed-'))
  try {
    const { hubPaths } = await import('../src/config.ts')
    const result = await setup(hubPaths(root), { address: '127.0.0.1', service: false, yes: false, dryRun: true, json: true, repo })
    expect(result.listener).toMatchObject({ address: '127.0.0.1', names: ['localhost'], allowedCidrs: ['127.0.0.1/32'], localApp: true })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('pair without --here on such a hub points at --here, never back at setup', async () => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const env = { ...process.env, VOCORUM_DIR: t.paths.root }
  const said = await promisify(execFile)(process.execPath, ['bin/vocorum.js', 'pair', 'laptop'], { env }).then((r) => r.stdout, (e: { stderr: string }) => `refused: ${e.stderr}`)
  expect(said).toMatch(/refused: .*--here/s)
  expect(said).not.toMatch(/vocorum setup/)
})

test('doctor asks no name of a loopback listener to resolve', async () => {
  const { doctor } = await import('../src/doctor.ts')
  const checks = await doctor(t.paths)
  expect(checks.filter((c) => c.id.startsWith('name '))).toEqual([])
  expect(checks.find((c) => c.id === 'private-listener')).toMatchObject({ status: 'ok' })
  // `vocorum pair phone` is refused on it.
  expect(checks.find((c) => c.id === 'devices')).toMatchObject({ status: 'warn', fix: expect.stringContaining('Settings, Devices, Add a device') })
})

test('Add a device on such a hub offers the app on this computer (download, Open in app) and no other device', async () => {
  // Open on this computer: the browser here signs in as its owner with no passkey.
  const origin = `http://localhost:${hub.port}`
  const local = await fetch(`${origin}/client/auth/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: '{}' })
  const cookie = local.headers.get('set-cookie')!.split(';')[0]!
  const add = () => fetch(`${origin}/client/devices/pair`, { method: 'POST', headers: { 'content-type': 'application/json', origin, cookie }, body: '{}' })
  const response = await add()
  expect(response.status).toBe(200)
  const added = (await response.json()) as { qr: string | null; hub: unknown; app_link: string | null; downloads: Array<{ platform: string }> }
  // No QR and no hub name: nothing another device could use.
  expect(added.qr).toBeNull()
  expect(added.hub).toBeNull()
  // The app here: its loopback link, and the app to download first.
  const query = new URL(added.app_link!).searchParams
  expect(added.app_link).toMatch(/^vocorum:\/\/pair\?/)
  expect([query.get('a'), query.get('h')]).toEqual(['127.0.0.1', 'localhost'])
  expect(added.downloads.length).toBeGreaterThan(0)
  if (process.platform !== 'linux') return
  // A .deb only where this computer can install one.
  const real = fs.existsSync
  for (const dpkg of [true, false]) {
    const look = vi.spyOn(fs, 'existsSync').mockImplementation((file) => (file === '/usr/bin/dpkg' ? dpkg : real(file)))
    const { downloads } = await add().then((r) => r.json() as Promise<typeof added>).finally(() => look.mockRestore())
    expect(downloads.map((d) => d.platform).filter((name) => name.startsWith('linux')).sort()).toEqual(['linux-x86_64-appimage', ...(dpkg ? ['linux-x86_64-deb'] : [])])
  }
})

// Review L1: a later `private setup --address` (say after installing Tailscale) makes a listener for
// devices; the loopback one's localhost name and 127.0.0.1-only allow list are not carried into it.
test('private setup --address after the loopback listener makes a normal device listener', async () => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-l1-'))
  fs.copyFileSync(path.join(t.paths.root, 'config.json'), path.join(root, 'config.json'))
  expect(JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).privateListener).toMatchObject({ localApp: true })
  const env = { ...process.env, VOCORUM_DIR: root }
  await promisify(execFile)(process.execPath, ['bin/vocorum.js', 'private', 'setup', '--address', '192.0.2.10'], { env })
  const after = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).privateListener as PrivateListenerConfig
  expect(after).toMatchObject({ address: '192.0.2.10', names: ['hub.home.arpa'], allowedCidrs: ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'] })
  expect(after.localApp).toBeUndefined()
  expect(deviceListener({ privateListener: after })).not.toBeNull()
  fs.rmSync(root, { recursive: true, force: true })
}, 60_000)
