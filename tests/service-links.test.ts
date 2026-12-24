// A service that is only an SSH link to another computer: while that computer is off it waits for
// it by name and is no failure, whatever systemd counts meanwhile, and it is tried at once when the
// computer answers again. One whose computer is on, and a service of any other kind, fail as before.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { ServiceLinks, linkArgs, linkEnd, linkMachine, type LinkEnd } from '../src/service-links.ts'
import { startTestHub, waitFor } from './helpers.ts'

const exec = (command: string) => `{ path=/usr/bin/ssh ; argv[]=${command} ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }`
const LINK = exec('/usr/bin/ssh -N -o BatchMode=yes -L 127.0.0.1:9003:127.0.0.1:9001 studio')
const config = (more = '') => `host studio\nhostname 203.0.113.7\nport 22\nhostkeyalias sams-studio-mac\n${more}`

let t: Awaited<ReturnType<typeof startTestHub>>, dir: string, state: string, on = true, installed = true
// The hub's own service, where it is one.
const HUB = { Id: 'hub.service', MainPID: process.pid, FragmentPath: '/usr/lib/systemd/user/hub.service', ExecStart: exec('/usr/bin/node hub.mjs') }
const services = () => t.hub.sessions.services
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString()
const unit = (more: Record<string, unknown> = {}) => ({ Id: 'speech-link.service', Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 4100, NRestarts: 0, FragmentPath: path.join(os.homedir(), '.config/systemd/user/speech-link.service'), WorkingDirectory: '', UnitFileState: 'enabled', ActiveEnterTimestamp: ago(3600), ExecStart: LINK, ...more })
const down = { ActiveState: 'activating', SubState: 'auto-restart', MainPID: 0, RestartUSecNext: '10s' }
// Each look asks the far end afresh, as looks half a minute apart do.
const look = async (more: Record<string, unknown> = {}) => {
  fs.writeFileSync(state, JSON.stringify({ units: [unit(more), ...(installed ? [unit(HUB)] : [])] }))
  Object.assign(services(), { far: new ServiceLinks(async () => on) })
  await services().poll()
  return services().list().find((s) => s.unit === 'speech-link.service')!
}
const kinds = async () => (await t.hub.store.serviceEvents('speech-link.service')).map((e) => [e.kind, e.detail].filter(Boolean).join(' ')).reverse()

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-links-'))
  state = path.join(dir, 'systemctl.json')
  fs.writeFileSync(state, JSON.stringify({ units: [unit()] }))
  const ssh = path.join(dir, 'ssh')
  fs.writeFileSync(ssh, `#!/bin/sh\ncat <<'END'\n${config()}END\n`, { mode: 0o755 })
  vi.stubEnv('VOCORUM_SSH', ssh)
  vi.stubEnv('FAKE_SYSTEMCTL_STATE', state)
  vi.stubEnv('VOCORUM_SYSTEMCTL', path.resolve(import.meta.dirname, 'fake-systemctl.mjs'))
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-kimaki-fixture'))
  t = await startTestHub({ extensions: [] })
  await waitFor(() => services().list().length === 1)
}, 60_000)
afterAll(async () => { await t?.cleanup(); vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }) })

test('only a unit that runs ssh and nothing else is a link', () => {
  expect(linkArgs(LINK)?.at(-1)).toBe('studio')
  expect(linkArgs(exec('/usr/bin/autossh -M 0 studio'))).toEqual(['-M', '0', 'studio'])
  for (const other of ['/bin/bash -c ssh studio', '/usr/bin/node server.js ssh', '/usr/bin/ssh']) expect(linkArgs(exec(other))).toBeNull()
  expect(linkArgs(undefined)).toBeNull()
})

test('a link through something else says nothing of its far end', () => {
  expect(linkEnd(config())).toEqual({ host: 'studio', hostname: '203.0.113.7', port: 22, alias: 'sams-studio-mac' })
  expect(linkEnd(config('proxyjump none\n'))).not.toBeNull()
  expect(linkEnd(config('proxyjump gate\n'))).toBeNull()
  expect(linkEnd(config('proxycommand nc %h %p\n'))).toBeNull()
})

test('the computer has the name the hub gives it', () => {
  const end = linkEnd(config())!
  const node = { machine: 'Sam’s desk', hostname: 'Studio.local', tailnet_host: null, tailnet_dns: null, last_seen: '' }
  expect(linkMachine(end, [node], [])).toBe('Sam’s desk')
  expect(linkMachine(end, [], ['Studio Mac', 'Attic'])).toBe('Studio Mac')
  // Two could be meant, or none: the link's own word.
  expect(linkMachine(end, [], ['Studio', 'Mac'])).toBe('studio')
  expect(linkMachine(end, [], ['Attic'])).toBe('studio')
  // A part of a word is no name.
  expect(linkMachine(end, [], ['Stud'])).toBe('studio')
})

test('a computer that is off is asked behind the back of the look after the first time', async () => {
  let asked = 0
  const links = new ServiceLinks(async (_: LinkEnd) => { asked += 1; return false })
  expect((await links.away(LINK))?.host).toBe('studio')
  expect((await links.away(LINK))?.host).toBe('studio')
  expect(asked).toBe(1)
  expect(await links.away(exec('/usr/bin/node server.js'))).toBeNull()
  expect(asked).toBe(1)
})

test('while the computer is off it waits, with one line of history, and is tried at once when it is back', async () => {
  on = false
  const first = await look({ ...down, NRestarts: 1 })
  expect(first).toMatchObject({ status: 'waiting', awaits: 'studio' })
  // Between two tries ssh stands as running for a few seconds; the count goes on.
  expect(await look({ NRestarts: 2, ActiveEnterTimestamp: ago(4) })).toEqual(first)
  expect(await look({ ...down, NRestarts: 40 })).toEqual(first)
  expect(await kinds()).toEqual(['awaits studio'])

  on = true
  // Its next try is minutes away: the hub asks for it now.
  expect(await look({ ...down, NRestarts: 40, RestartUSecNext: '4min 30s' })).toEqual(first)
  expect(JSON.parse(fs.readFileSync(state, 'utf8')).units[0].SubState).toBe('running')
  const back = await look({ NRestarts: 0, ActiveEnterTimestamp: ago(0) })
  expect(back.status).toBe('running')
  expect(back.awaits).toBeUndefined()
  expect(await kinds()).toEqual(['awaits studio', 'started'])
}, 60_000)

test('a link that does not come up although its computer is back is broken from the second look on', async () => {
  on = false
  await look({ ...down, NRestarts: 5 })
  on = true
  expect(await look({ ...down, NRestarts: 6 })).toMatchObject({ status: 'waiting', awaits: 'studio' })
  expect(await look({ ...down, NRestarts: 7 })).toMatchObject({ status: 'restarting', restarts: 7 })
}, 60_000)

test('a hub that is no service of this login touches none of them', async () => {
  installed = false
  try {
    on = false
    await look({ ...down, NRestarts: 5 })
    on = true
    expect(await look({ ...down, NRestarts: 6, RestartUSecNext: '4min 30s' })).toMatchObject({ status: 'waiting', awaits: 'studio' })
    expect(JSON.parse(fs.readFileSync(state, 'utf8')).units[0].SubState).toBe('auto-restart')
  } finally { installed = true }
}, 60_000)

test('a link whose computer is on, and any other service, fail as they did', async () => {
  on = true
  expect(await look({ ...down, NRestarts: 3 })).toMatchObject({ status: 'restarting', restarts: 3 })
  on = false
  expect(await look({ ...down, NRestarts: 3, ExecStart: exec('/usr/bin/node server.js') })).toMatchObject({ status: 'restarting' })
  // One that gave up is not coming back by itself.
  expect(await look({ ActiveState: 'failed', SubState: 'failed', MainPID: 0 })).toMatchObject({ status: 'failed' })
}, 60_000)
