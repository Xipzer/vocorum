// A hub that only its own computer can open, and the press in Settings that lets the owner's other devices in: it is
// offered once a private network is there, also one installed while the hub runs, and only at that computer.

import type { HubPaths } from '../src/config.ts'
import type { OwnWay } from '../src/own-way.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { initHub, saveConfig } from '../src/config.ts'
import type { Job } from '../src/discord/local.ts'
import { Hub } from '../src/hub.ts'
import type { Reach, Tailscale } from '../src/reach.ts'
import { startTestHub } from './helpers.ts'

const machine = vi.hoisted(() => ({ jobs: [] as Job[], started: [] as string[][] }))
vi.mock('../src/discord/local.ts', async (original) => ({
  ...(await original<typeof import('../src/discord/local.ts')>()),
  jobs: async () => machine.jobs,
  detach: async (_paths: unknown, name: string, args: string[]) => { machine.started.push([name, ...args]); return '' },
}))

const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-bin-'))
const PATH = process.env['PATH']
let t: Awaited<ReturnType<typeof startTestHub>>

beforeAll(async () => {
  // No Tailscale of this computer's own.
  fs.writeFileSync(path.join(bin, 'ip'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 })
  process.env['PATH'] = bin
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  t.config = initHub(t.paths, { localAccess: 'open' })
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web') })
  await t.hub.start()
  const signedIn = await fetch(`${origin()}/client/auth/local`, { method: 'POST', headers: { origin: origin(), 'content-type': 'application/json' }, body: '{}' })
  cookie = signedIn.headers.getSetCookie()[0]!.split(';')[0]!
}, 60_000)

afterAll(async () => {
  process.env['PATH'] = PATH
  await t?.cleanup()
  fs.rmSync(bin, { recursive: true, force: true })
})

const origin = () => `http://localhost:${t.hub.port}`
let cookie = ''
const ask = async (method = 'GET', headers: Record<string, string> = {}) => {
  const r = await fetch(`${origin()}/client/setup/reach`, { method, headers: { origin: origin(), cookie, 'content-type': 'application/json', ...headers }, ...(method === 'POST' && { body: '{}' }) })
  return { status: r.status, body: await r.json() as Reach & Tailscale & { tailscale: Tailscale } }
}

test.skipIf(process.platform === 'win32')('it is offered as soon as a private network is there, and starts one setup', async () => {
  expect(await ask()).toMatchObject({ status: 200, body: { state: 'here', network: null, failed: null } })
  expect((await ask('POST')).status).toBe(409)

  expect((await ask()).body.tailscale).toEqual({ is: 'missing', account: null, sign_in: null, phones: [] })

  // Installed while the hub runs, which looked for it before. First nobody is signed in: the press asks for its page.
  const says = (status: object, up = 'exit 0') => fs.writeFileSync(path.join(bin, 'tailscale'), `#!/bin/sh\ncase "$1" in ip) exit 1 ;; up) ${up} ;; status) cat <<'E'\n${JSON.stringify(status)}\nE\n;; esac\n`, { mode: 0o755 })
  says({ BackendState: 'Stopped' })
  fs.symlinkSync('/bin/cat', path.join(bin, 'cat'))
  expect((await ask()).body.tailscale.is).toBe('off')
  says({ BackendState: 'NeedsLogin', AuthURL: '' }, 'exit 1')
  expect((await ask()).body.tailscale).toMatchObject({ is: 'signed-out', sign_in: null })
  expect((await ask('PUT')).body).toMatchObject({ error: expect.stringContaining(process.platform === 'linux' ? 'sudo tailscale up' : 'Open Tailscale') })
  says({ BackendState: 'NeedsLogin', AuthURL: '' }, 'echo "not running? connect: no such file" >&2; exit 1')
  expect((await ask('PUT')).body).toMatchObject({ error: expect.stringContaining(process.platform === 'linux' ? 'enable --now tailscaled' : 'Open Tailscale') })
  // A slow line: it was not refused, so nobody is sent for an administrator.
  says({ BackendState: 'NeedsLogin', AuthURL: '' }, 'exec /bin/sleep 12')
  expect((await ask('PUT')).body).toMatchObject({ error: expect.stringContaining('has not answered yet') })
  says({ BackendState: 'NeedsLogin', AuthURL: 'https://login.example.com/a/1' })
  expect(await ask('PUT')).toMatchObject({ status: 200, body: { is: 'signed-out', sign_in: 'https://login.example.com/a/1' } })
  says({ BackendState: 'NeedsLogin', AuthURL: 'javascript:alert(1)' })
  expect((await ask()).body.tailscale.sign_in).toBeNull()
  // Phones of the same account: not a computer, nor a phone that somebody else shares.
  says({ BackendState: 'Running', Self: { UserID: 1, OS: 'linux' }, User: { 1: { LoginName: 'sam@example.com' }, 2: { LoginName: 'kim@example.com' } }, Peer: {
    a: { UserID: 1, OS: 'iOS', DNSName: 'sams-iphone.example.ts.net.', HostName: 'localhost' }, b: { UserID: 1, OS: 'macOS', DNSName: 'mac.example.ts.net.' }, c: { UserID: 2, OS: 'android', DNSName: 'kims.example.ts.net.' } } })
  expect((await ask()).body.tailscale).toEqual({ is: 'on', account: 'sam@example.com', sign_in: null, phones: ['sams-iphone'] })

  fs.writeFileSync(path.join(bin, 'tailscale'), `#!/bin/sh
case "$1" in ip) echo 100.64.0.9 ;; status) echo '{"Self":{"DNSName":"desk.example.ts.net."}}' ;; esac
`, { mode: 0o755 })
  expect((await ask()).body).toMatchObject({ state: 'here', network: 'tailscale', again: false })
  expect(machine.started).toEqual([])

  expect(await ask('POST')).toMatchObject({ status: 202, body: { state: 'opening' } })
  // The person asked for no new code there: the page makes the one it shows. The agent stays as it is.
  expect(machine.started).toEqual([['reach', 'setup', '--yes', '--no-pair', '--no-agent']])

  // Pressed again meanwhile, from another window: still the one.
  const job = { name: 'reach', pid: 1, unit: null, log: '', started: new Date().toISOString(), running: true, last: '' } as unknown as Job
  machine.jobs = [job]
  expect(await ask('POST')).toMatchObject({ body: { state: 'opening' } })
  expect(machine.started).toHaveLength(1)

  machine.jobs = [{ ...job, running: false, last: 'openssl is missing. Install it first.' } as Job]
  expect((await ask()).body).toMatchObject({ state: 'here', failed: 'openssl is missing. Install it first.' })

  saveConfig(t.paths, { ...t.config, privateListener: { address: '100.64.0.9', port: 47443, httpPort: 47080, names: ['hub.home.arpa'], allowedCidrs: ['100.64.0.0/10'] } as never })
  // One that went well, before this hub started.
  machine.jobs = [{ ...job, running: false, started: new Date(Date.now() - 86_400_000).toISOString(), last: 'To add your phone later' } as Job]
  expect((await ask()).body).toMatchObject({ state: 'here', failed: null })

  // Written down, but this hub does not listen there before it has started again.
  machine.jobs = [job]
  expect((await ask()).body).toMatchObject({ state: 'opening' })
  saveConfig(t.paths, t.config)
})

test('not from another computer, nor through a proxy on this one', async () => {
  machine.started = []
  expect((await ask('PUT', { 'x-forwarded-for': '203.0.113.7' })).status).toBeGreaterThanOrEqual(400)
  for (const headers of [{ 'x-forwarded-for': '203.0.113.7' }, { origin: 'https://example.com' }] as Record<string, string>[]) {
    expect((await ask('POST', headers)).status).toBeGreaterThanOrEqual(400)
  }
  expect(machine.started).toEqual([])
})

test('the hub\'s own way, asked for its page to sign in and not answered yet: it is said, and a page that came is handed on', async () => {
  const { wakeTailscale } = await import('../src/reach.ts')
  const way = (url: string | null) => { const now = { is: 'signed-out', url, name: null, address: null, login: null, phones: [], expires: null, why: null }; return { now, signIn: async () => now, settled: async () => now } as unknown as OwnWay }
  const paths = { root: '/nowhere' } as HubPaths
  await expect(wakeTailscale(paths, way(null))).rejects.toThrow('has not answered yet')
  expect(await wakeTailscale(paths, way('https://login.example.com/a/1'))).toMatchObject({ own: true, is: 'signed-out', sign_in: 'https://login.example.com/a/1' })
})
