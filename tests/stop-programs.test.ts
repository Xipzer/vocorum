// Stop over the hub's own route: for its owner alone, of what agents left running, and never the hub, a Kimaki bot or
// OpenCode, as a program or as a service. The machine is made up: no process of this one is sent a signal.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { ServiceSummary } from '../src/services.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, dir: string, proc: string
const UP = 1_000_000
function made(pid: number, args: string[], group: string, session = `ses_${'a'.repeat(12)}`) {
  const at = path.join(proc, String(pid)), fields = Array.from({ length: 50 }, () => '0')
  fs.mkdirSync(path.join(at, 'fd'), { recursive: true })
  Object.assign(fields, { 0: 'S', 1: '1', 19: String((UP - 7200) * 100) })
  for (const [file, text] of Object.entries({ stat: `${pid} (${args[0]}) ${fields.join(' ')}`, comm: `${args[0]}\n`, environ: session && `OPENCODE_SESSION_ID=${session}\0`, cmdline: `${args.join('\0')}\0`, cgroup: `0::/app.slice/${group}\n`, statm: '1 1 0 0 0 0 0' })) fs.writeFileSync(path.join(at, file), text)
}
const file = () => path.join(dir, 'systemctl.json')
const services = () => t.hub.sessions.services
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-programs-'))
  proc = path.join(dir, 'proc')
  fs.mkdirSync(proc)
  fs.writeFileSync(path.join(proc, 'uptime'), `${UP}.00 1.00\n`)
  made(20, ['node', '/srv/watch.js'], 'run-u1.scope')
  made(30, ['node', '/srv/x/kimaki/dist/cli.js'], 'run-u2.scope')
  made(41, ['node', '/srv/x/kimaki/dist/cli.js'], 'bot.service', '')
  made(42, ['node', '/srv/shop.js'], 'shop.service', '')
  const unit = (Id: string, MainPID: number) => ({ Id, Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID, NRestarts: 0, FragmentPath: path.join(os.homedir(), '.config/systemd/user', Id), InvocationID: Id })
  fs.writeFileSync(file(), JSON.stringify({ units: [unit('bot.service', 41), unit('shop.service', 42)] }))
  vi.stubEnv('VOCORUM_PROC', proc)
  vi.stubEnv('FAKE_SYSTEMCTL_STATE', file())
  vi.stubEnv('VOCORUM_SYSTEMCTL', path.resolve(import.meta.dirname, 'fake-systemctl.mjs'))
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-kimaki-fixture'))
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  await waitFor(() => services().list().length === 2)
}, 60_000)
afterAll(async () => { await t?.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs() })

const stop = (device: TestDevice, ids: unknown) => device.fetch('/client/services/programs/stop', { method: 'POST', json: { ids } })

test('what an agent left running: the owner alone, by the ids of the list, and not a Kimaki bot', async () => {
  const { programs } = await owner.json<{ programs: Array<{ id: string; stops: boolean }> }>('/client/services/programs')
  expect(programs.map((p) => [p.id, p.stops]).sort()).toEqual([['run-u1.scope', true], ['run-u2.scope', false]])
  const { device: member } = await memberDevice(t.hub, 'sam')
  expect((await stop(member, ['run-u1.scope'])).status).toBe(403)
  for (const ids of [undefined, [], 'run-u1.scope', [7], ['../1'], Array.from({ length: 51 }, (_, i) => `run-u${i}.scope`)]) expect((await stop(owner, ids)).status, JSON.stringify(ids)).toBe(400)
  expect(await (await stop(owner, ['run-u2.scope', 'shop.service', '42'])).json()).toMatchObject({ results: ['refused', 'gone', 'gone'] })
  expect(fs.existsSync(path.join(proc, '30'))).toBe(true)
  // It ends while it is asked.
  setTimeout(() => fs.rmSync(path.join(proc, '20'), { recursive: true }), 300)
  expect(await (await stop(owner, ['run-u1.scope'])).json()).toMatchObject({ results: ['stopped'], programs: [{ id: 'run-u2.scope' }] })
}, 30_000)

test('a service that is the bot is restarted and not stopped, before and after; another is', async () => {
  const keeps = () => Object.fromEntries(services().list().map((s: ServiceSummary) => [s.unit, s.keeps === true]))
  expect(keeps()).toEqual({ 'bot.service': true, 'shop.service': false })
  expect((await owner.fetch('/client/services/bot.service/stop', { method: 'POST' })).status).toBe(409)
  expect(services().list().find((s) => s.unit === 'bot.service')?.status).toBe('running')
  // A script that becomes the bot after it was looked at, under the same number.
  made(42, ['node', '/srv/x/kimaki/dist/cli.js'], 'shop.service', '')
  await services().poll()
  expect(keeps()['shop.service']).toBe(true)
  made(43, ['node', '/srv/shop.js'], 'shop.service', '')
  const again = JSON.parse(fs.readFileSync(file(), 'utf8'))
  again.units[1].MainPID = 43
  fs.writeFileSync(file(), JSON.stringify(again))
  await services().poll()
  expect(keeps()['shop.service']).toBe(false)
  // Between two runs, with no process to look at, it is still the bot.
  const state = JSON.parse(fs.readFileSync(file(), 'utf8'))
  Object.assign(state.units[0], { ActiveState: 'activating', SubState: 'auto-restart', MainPID: 0 })
  fs.writeFileSync(file(), JSON.stringify(state))
  await services().poll()
  expect(keeps()['bot.service']).toBe(true)
  expect((await owner.fetch('/client/services/shop.service/stop', { method: 'POST' })).status).toBe(200)
  expect(services().list().find((s) => s.unit === 'shop.service')?.status).toBe('stopped')
})
