// A hub that is open on this computer alone still gives the Vocorum app here a way in: a
// listener of its own on loopback, with its own CA, so `vocorum pair --here` works. It never
// listens on the network, and no other device is offered a link to it.

import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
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
  fs.rmSync(path.join(t.paths.root, 'config.json'), { force: true })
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
