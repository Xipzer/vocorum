// What the hub says of a service beyond its state: its project, the memory it holds (sent again only when it
// moved by enough to read), the processor time it takes, what an action did, and Clear for one that failed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { steadyMemory, type ServiceOutcome, type ServiceSummary } from '../src/services.ts'
import { LOGIN, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, state: string
const MB = 1 << 20
const hourAgo = () => new Date(Date.now() - 3_600_000).toISOString()
const unit = (id: string, extra: Record<string, unknown> = {}) => ({ Id: id, Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 4100, NRestarts: 0, FragmentPath: path.join(os.homedir(), '.config/systemd/user', id), WorkingDirectory: '', UnitFileState: 'enabled', ActiveEnterTimestamp: hourAgo(), InactiveEnterTimestamp: '', ExecMainStartTimestamp: '', Triggers: '', MemoryCurrent: String(200 * MB), CPUUsageNSec: '1000000000', ...extra })
const failed = (id: string, extra: Record<string, unknown> = {}) => unit(id, { ActiveState: 'failed', SubState: 'failed', Result: 'exit-code', MainPID: 0, MemoryCurrent: '[not set]', ...extra })
const machine = (units: unknown[]) => fs.writeFileSync(state, JSON.stringify({ units }))
const services = () => t.hub.sessions.services
const get = async (url: string, init?: RequestInit) => {
  const r = await fetch(`${t.hub.localUrl}${url}`, { ...init, headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  return { status: r.status, body: await r.json() as { services: ServiceSummary[]; host: { machine: string | null; memory: number }; usage: { memory: number | null; cpu: number | null }; outcome: ServiceOutcome; error?: string } }
}
const act = (name: string, verb: string) => get(`/client/services/${name}/${verb}`, { method: 'POST' })
const named = async (name: string) => (await get('/client/services')).body.services.find((s) => s.unit === name)

beforeAll(async () => {
  state = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'service-facts-')), 'systemctl.json')
  machine([unit('shop-api.service')])
  vi.stubEnv('FAKE_SYSTEMCTL_STATE', state)
  vi.stubEnv('VOCORUM_SYSTEMCTL', path.resolve(import.meta.dirname, 'fake-systemctl.mjs'))
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-kimaki-fixture'))
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  expect(await services().available).toBe(true)
})
afterAll(async () => {
  await t?.cleanup()
  if (state) fs.rmSync(path.dirname(state), { recursive: true, force: true })
})

test('memory is sent again only once it is a tenth, and 16 MB, off what was sent', () => {
  expect(steadyMemory(undefined, 200 * MB)).toBe(200 * MB)
  expect(steadyMemory(200 * MB, 215 * MB)).toBe(200 * MB)
  expect(steadyMemory(200 * MB, 221 * MB)).toBe(221 * MB)
  expect(steadyMemory(20 * MB, 30 * MB)).toBe(20 * MB)
  expect(steadyMemory(20 * MB, 40 * MB)).toBe(40 * MB)
  expect(steadyMemory(200 * MB, 100 * MB)).toBe(100 * MB)
  // One that stopped holds nothing; one that is up again starts from what it holds then.
  expect(steadyMemory(200 * MB, null)).toBe(null)
  expect(steadyMemory(null, 21 * MB)).toBe(21 * MB)
})

test('a service has its memory, and the project of the newest thread that worked on it', async () => {
  const inner = services() as unknown as { origins: Map<string, string[]>; originsAt: number }
  inner.origins = new Map([['shop-api', ['901', '902']], ['notes', ['903']]])
  inner.originsAt = performance.now()
  const known = vi.spyOn(t.hub.sessions, 'summaryOf').mockImplementation((id) => (id === '902' ? { project: 'shop' } as never : undefined))
  machine([unit('shop-api.service'), unit('notes.service', { MemoryCurrent: '[not set]' }), unit('idle.service', { ActiveState: 'inactive', SubState: 'dead', MemoryCurrent: String(3 * MB) })])
  await services().poll()
  known.mockRestore()
  // The newest thread is not known here (it was deleted): the next one says the project.
  expect(await named('shop-api.service')).toMatchObject({ project: 'shop', memory: 200 * MB })
  expect(await named('notes.service')).toMatchObject({ project: null, memory: null })
  expect(await named('idle.service')).toMatchObject({ project: null, memory: null })
})

test('the processor time it takes is measured between two looks', async () => {
  const clock = vi.spyOn(performance, 'now')
  const at = performance.now()
  const look = async (ms: number, nsec: string) => {
    clock.mockReturnValue(at + ms)
    machine([unit('shop-api.service', { CPUUsageNSec: nsec })])
    await services().poll()
    return (await get('/client/services/shop-api.service/events')).body.usage.cpu
  }
  try {
    await look(100_000, '1000000000')
    expect(await look(110_000, '3500000000')).toBeCloseTo(0.25)
    // An action's own look a moment later: too short to measure, the last share stands.
    expect(await look(110_500, '3600000000')).toBeCloseTo(0.25)
    // Started again: its count starts over, so there is no share until the next look.
    expect(await look(125_000, '20000000')).toBe(null)
    expect(await look(135_000, '20020000000')).toBeCloseTo(2)
    expect(await look(150_000, '[not set]')).toBe(null)
  } finally { clock.mockRestore() }
})

test('the machine is named when a bot said it is this computer', async () => {
  expect((await get('/client/services')).body.host).toEqual({ machine: null, here: [], memory: os.totalmem(), told: 'hub' })
  const nodes = vi.spyOn(t.hub.queues, 'machineNodes').mockReturnValue([{ machine: 'attic', hostname: 'somewhere-else' }, { machine: 'workshop', hostname: os.hostname().toUpperCase() }] as never)
  expect((await get('/client/services')).body.host.machine).toBe('workshop')
  nodes.mockRestore()
})

test('an action says what it did: when it went down and came up, and how long it had run', async () => {
  machine([unit('shop-api.service')])
  await services().poll()
  const { outcome } = (await act('shop-api.service', 'restart')).body
  expect(outcome).toMatchObject({ unit: 'shop-api.service', verb: 'restart', status: 'running' })
  expect(Date.parse(outcome.since!)).toBeGreaterThanOrEqual(Date.parse(outcome.stopped!))
  expect(Math.abs(outcome.ran! - 3_600_000)).toBeLessThan(20_000)
  const stopped = (await act('shop-api.service', 'stop')).body.outcome
  expect(stopped).toMatchObject({ verb: 'stop', status: 'stopped', since: null })
  expect(stopped.stopped).toBeTruthy()
  // It was not up: there is nothing to say of before.
  expect((await act('shop-api.service', 'start')).body.outcome).toMatchObject({ verb: 'start', status: 'running', stopped: null, ran: null })
})

test('Clear takes the mark off what failed, and is refused for anything else', async () => {
  machine([unit('shop-api.service'), failed('import-prices.service', { FragmentPath: '/run/user/1000/systemd/transient/import-prices.service', UnitFileState: 'transient' }), failed('mailer.service')])
  await services().poll()
  expect((await act('shop-api.service', 'clear')).status).toBe(409)
  expect((await act('shop-api.service', 'mask')).status).toBe(400)
  expect((await act('nothing.service', 'clear')).status).toBe(404)
  // A one-off goes with its mark; one with its own file stands as stopped.
  expect((await act('import-prices.service', 'clear')).body).toMatchObject({ outcome: { verb: 'clear', status: null, stopped: null, since: null } })
  expect((await act('mailer.service', 'clear')).body.outcome).toMatchObject({ status: 'stopped' })
  const left = (await get('/client/services')).body.services
  expect(left.map((s) => [s.unit, s.status]).sort()).toEqual([['mailer.service', 'stopped'], ['shop-api.service', 'running']])
})
