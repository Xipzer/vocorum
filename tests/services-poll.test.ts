// What a look at the machine's units costs when nothing came of it: devices are sent the list (or
// what changed in it) only when it differs from what they were last sent, a change is never lost
// with a look that failed half-way, a message asks for a look of its own only when it names a
// unit it had not named, and a unit's history keeps what its page can show and no more.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { ServiceSummary } from '../src/services.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, state: string
type Frame = { t: string; d: { services?: ServiceSummary[]; changed?: ServiceSummary[]; removed?: string[] } }
// Two windows: one that takes the change alone, one (an older app) that is sent the whole list.
const newer: Frame[] = [], older: Frame[] = []
const sockets: WebSocket[] = []

const unit = (id: string, extra: Record<string, unknown> = {}) => ({ Id: id, Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 4100, NRestarts: 0, FragmentPath: path.join(os.homedir(), '.config/systemd/user', id), WorkingDirectory: '', UnitFileState: 'enabled', ActiveEnterTimestamp: '2026-01-01T00:00:00.000Z', InactiveEnterTimestamp: '', ExecMainStartTimestamp: '', Triggers: '', ...extra })
const stopped = (id: string, at: string) => unit(id, { ActiveState: 'inactive', SubState: 'dead', MainPID: 0, InactiveEnterTimestamp: at, ActiveEnterTimestamp: '' })
const machine = (units: unknown[]) => fs.writeFileSync(state, JSON.stringify({ units }))
const services = () => t.hub.sessions.services
// What either window was sent about services, in the order it came.
const arrived: Frame[] = []
const sent = () => arrived
// Frames are sent after the look that found them: long enough for one to arrive.
const settle = () => new Promise((resolve) => setTimeout(resolve, 300))

const open = async (frames: Frame[], takes?: string[]) => {
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  sockets.push(socket)
  socket.on('message', (raw) => {
    const frame = JSON.parse(String(raw)) as Frame
    frames.push(frame)
    if (frame.t === 'SERVICES' || frame.t === 'SERVICES_CHANGED') arrived.push(frame)
  })
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  if (takes) socket.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: true, takes } }))
}

beforeAll(async () => {
  state = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'services-poll-')), 'systemctl.json')
  machine([unit('poll-web.service'), unit('poll-feed.service'), unit('poll-job.service')])
  vi.stubEnv('FAKE_SYSTEMCTL_STATE', state)
  vi.stubEnv('VOCORUM_SYSTEMCTL', path.resolve(import.meta.dirname, 'fake-systemctl.mjs'))
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-kimaki-fixture'))
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  await open(newer, ['services-delta'])
  await open(older)
  await waitFor(() => t.hub.events.connections().some((c) => c.takes.has('services-delta')))
  expect(await services().available).toBe(true)
  await waitFor(() => services().list().length === 3)
})

afterAll(async () => {
  for (const socket of sockets) socket.close()
  await t?.cleanup()
  if (state) fs.rmSync(path.dirname(state), { recursive: true, force: true })
})

test('a look that finds the list as it was sends nothing; a change is sent once, to each window in its form', async () => {
  await services().poll()
  await services().poll()
  await settle()
  expect(sent()).toEqual([])

  machine([unit('poll-web.service'), stopped('poll-feed.service', '2026-01-02T00:00:00.000Z'), unit('poll-job.service')])
  await services().poll()
  await waitFor(() => sent().length === 2)
  const list = (await owner.json<{ services: ServiceSummary[] }>('/client/services')).services
  expect(list.map((s) => `${s.unit} ${s.status}`)).toEqual(['poll-feed.service stopped', 'poll-job.service running', 'poll-web.service running'])
  expect(newer.filter((f) => f.t.startsWith('SERVICES')).map((f) => [f.t, f.d])).toEqual([['SERVICES_CHANGED', { changed: [list[0]], removed: [] }]])
  expect(older.filter((f) => f.t.startsWith('SERVICES')).map((f) => [f.t, f.d])).toEqual([['SERVICES', { services: list }]])

  await services().poll()
  await services().poll()
  await settle()
  expect(sent().length).toBe(2)
})

test('a change found by a look that failed before it told anyone is sent by the next look', async () => {
  const before = sent().length
  const save = vi.spyOn(t.hub.store, 'saveServiceSnapshots').mockRejectedValueOnce(new Error('the disk is full'))
  try {
    machine([unit('poll-web.service'), stopped('poll-feed.service', '2026-01-02T00:00:00.000Z'), stopped('poll-job.service', '2026-01-03T00:00:00.000Z')])
    await expect(services().poll()).rejects.toThrow('the disk is full')
    await settle()
    expect(sent().length).toBe(before)
    // The machine is as it was at the failed look: the next one still has it to tell.
    await services().poll()
    await settle()
    const told = sent().slice(before)
    expect(told.map((f) => f.t).sort()).toEqual(['SERVICES', 'SERVICES_CHANGED'])
    expect(told.find((f) => f.t === 'SERVICES_CHANGED')!.d.changed!.map((s) => `${s.unit} ${s.status}`)).toEqual(['poll-job.service stopped'])
    expect(told.find((f) => f.t === 'SERVICES')!.d.services!.map((s) => `${s.unit} ${s.status}`)).toEqual(['poll-feed.service stopped', 'poll-job.service stopped', 'poll-web.service running'])
    // And what the hub keeps for its next start is what it told.
    expect(Object.fromEntries(Object.entries(await t.hub.store.serviceSnapshots()).map(([name, s]) => [name, (s as ServiceSummary).status]))).toEqual({ 'poll-feed.service': 'stopped', 'poll-job.service': 'stopped', 'poll-web.service': 'running' })
  } finally {
    save.mockRestore()
  }
})

test("a unit's history keeps the 200 events its page can show, the same ones in the same order, and does not grow past them", async () => {
  const WRITTEN = 500
  // Later than anything the tests above left in the history.
  const T = 4_000_000_000_000
  const count = async (name: string) => Number((await t.hub.store.db.execute({ sql: 'SELECT count(*) AS n FROM service_events WHERE unit = ?', args: [name] })).rows[0]!['n'])
  const all: Array<{ unit: string; at: number; kind: string; detail: string | null; n: number }> = []
  // Hundreds of writes one after another: without a wait for the disk at each, in this test only.
  await t.hub.store.db.execute('PRAGMA synchronous = OFF')
  for (let n = 0; n < WRITTEN; n++) {
    if (n % 50 === 0) await new Promise((resolve) => setImmediate(resolve))
    // Mostly in order of time; some carry an older time (a unit file's own date), some the same time as the one before.
    const at = n % 50 === 7 ? T + 1_000_000 + n : n % 9 === 0 ? T + 2_000_000 + (n - 1) * 1000 : T + 2_000_000 + n * 1000
    const event = { unit: 'history-busy.service', at, kind: n % 2 ? 'started' : 'stopped', detail: n % 5 === 0 ? `run ${n}` : null }
    all.push({ ...event, n: all.length })
    await t.hub.store.addServiceEvent(event)
    if (n >= 40) continue
    const calm = { unit: 'history-calm.service', at: T + 3_000_000 + n, kind: 'started', detail: null }
    all.push({ ...calm, n: all.length })
    await t.hub.store.addServiceEvent(calm)
  }
  await t.hub.store.db.execute('PRAGMA synchronous = FULL')
  // What the page asks for: the newest 200 of a unit, newest first, the later written first among equals.
  const newest = (of: typeof all) => [...of].sort((a, b) => b.at - a.at || b.n - a.n).slice(0, 200).map(({ n: _, ...event }) => event)
  const events = async (name: string) => (await owner.json(`/client/services/${encodeURIComponent(name)}/events`)).events
  expect(await events('history-busy.service')).toEqual(newest(all.filter((e) => e.unit === 'history-busy.service')))
  expect(await events('history-calm.service')).toEqual(newest(all.filter((e) => e.unit === 'history-calm.service')))
  // The newest of every unit together (not asked by the page today) is unchanged too.
  expect(await t.hub.store.serviceEvents(null)).toEqual(newest(all))
  expect(await count('history-busy.service')).toBe(200)
  expect(await count('history-calm.service')).toBe(40)
}, 60_000)

test('a message asks for a look of its own only when it names a unit it had not named', async () => {
  // No looks by the clock while this counts.
  services().stop()
  const channel: string = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'poll-asks' } })).id
  const asked = vi.spyOn(services(), 'poll')
  const quiet = async () => { await new Promise((resolve) => setTimeout(resolve, 900)); await services().poll(); asked.mockClear() }
  try {
    const { id } = await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'Restarting: systemctl --user restart poll-web' } })
    await waitFor(() => asked.mock.calls.length === 1)
    await waitFor(() => services().list().find((s) => s.unit === 'poll-web.service')!.threads.includes(channel))
    await quiet()
    // An agent's message grows as it is written: the same command, more text after it.
    for (const more of ['\nBuilding', '\nBuilding…', '\nBuilding… done', '\nBuilding… done. All tests pass.']) await owner.json(`/client/channels/${channel}/messages/${id}`, { method: 'PATCH', json: { content: `Restarting: systemctl --user restart poll-web${more}` } })
    await new Promise((resolve) => setTimeout(resolve, 900))
    expect(asked.mock.calls.length).toBe(0)
    // Words near a command that name no unit.
    await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'systemctl --user status poll-web' } })
    await new Promise((resolve) => setTimeout(resolve, 900))
    expect(asked.mock.calls.length).toBe(0)
    // Another unit named in the same message: news.
    await owner.json(`/client/channels/${channel}/messages/${id}`, { method: 'PATCH', json: { content: 'Restarting: systemctl --user restart poll-web poll-job' } })
    await waitFor(() => asked.mock.calls.length === 1)
    await waitFor(() => services().list().find((s) => s.unit === 'poll-job.service')!.threads.includes(channel))
    // Deleted: its thread leaves the unit at the next look, which the deletion asks for.
    await quiet()
    expect((await owner.fetch(`/client/channels/${channel}/messages/${id}`, { method: 'DELETE' })).status).toBe(204)
    await waitFor(() => asked.mock.calls.length === 1)
    await waitFor(() => !services().list().find((s) => s.unit === 'poll-web.service')!.threads.includes(channel))
  } finally {
    asked.mockRestore()
  }
}, 60_000)

// It said the newest commit of its folder: a one-off that failed ten days ago had 94 new versions since, all at the
// minute it failed, and they pushed what really happened out of its history.
test("a service's version is the commit its run began on, not what is committed beside it later", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'services-version-')), was = fs.readFileSync(state, 'utf8')
  const commit = (id: string) => { fs.mkdirSync(path.join(dir, '.git'), { recursive: true }); fs.writeFileSync(path.join(dir, '.git/HEAD'), `${id.repeat(40)}\n`) }
  const run = (id: string, at: string, more = {}) => machine([unit('versioned.service', { WorkingDirectory: dir, InvocationID: id, ActiveEnterTimestamp: at, ...more })])
  const now = async () => { await services().poll(); return services().list().find((s) => s.unit === 'versioned.service')!.version }
  const versions = async () => (await t.hub.store.serviceEvents('versioned.service')).filter((e) => e.kind === 'version').map((e) => [e.at, e.detail])
  try {
    commit('a')
    run('one', '2026-01-02T00:00:00.000Z')
    expect(await now()).toBe('aaaaaaa')
    commit('b')
    expect(await now()).toBe('aaaaaaa')
    // It fails, and is still what it was.
    run('one', '2026-01-02T00:00:00.000Z', { ActiveState: 'failed', SubState: 'failed', MainPID: 0 })
    commit('c')
    expect(await now()).toBe('aaaaaaa')
    expect(await versions()).toEqual([])
    run('two', '2026-01-03T00:00:00.000Z')
    expect(await now()).toBe('ccccccc')
    expect(await versions()).toEqual([[Date.parse('2026-01-03T00:00:00.000Z'), 'aaaaaaa → ccccccc']])
  } finally {
    fs.writeFileSync(state, was)
    fs.rmSync(dir, { recursive: true, force: true })
    await services().poll()
  }
}, 60_000)

test('a service that falls and is started again has one Crashed for each fall, whether a look saw it down or not', async () => {
  const was = fs.readFileSync(state, 'utf8')
  const at = (n: number) => `2026-01-02T00:0${n}:00.000Z`
  const look = async (n: number, restarts: number, more = {}) => { machine([unit('falls.service', { ActiveEnterTimestamp: at(n), NRestarts: restarts, ...more })]); await services().poll() }
  const kinds = async () => (await t.hub.store.serviceEvents('falls.service')).map((e) => e.kind).reverse()
  try {
    await look(0, 0)
    // Seen down, then up: systemd counts the restart as it starts.
    await look(0, 0, { ActiveState: 'activating', SubState: 'auto-restart', MainPID: 0 })
    await look(1, 1)
    expect(await kinds()).toEqual(['crashed', 'started', 'appeared'])
    // Down and up between two looks.
    await look(2, 2)
    expect(await kinds()).toEqual(['crashed', 'started', 'crashed', 'appeared'])
    // Restarted by hand: the count starts again.
    await look(3, 0)
    expect(await kinds()).toEqual(['crashed', 'started', 'crashed', 'restarted', 'appeared'])
  } finally {
    fs.writeFileSync(state, was)
    await services().poll()
  }
}, 60_000)

test('the Kimaki that the hub stopped to take its place is no failed service, and is back in the list with Stop', async () => {
  const was = fs.readFileSync(state, 'utf8'), side = path.join(t.hub.options.paths.root, 'discord-side.json')
  const listed = () => services().list().map((s) => s.unit)
  try {
    machine([unit('poll-web.service'), unit('own-kimaki.service', { ActiveState: 'failed', SubState: 'failed', MainPID: 0 })])
    await services().poll()
    expect(listed()).toContain('own-kimaki.service')
    fs.writeFileSync(side, JSON.stringify({ stage: 'ready', was: { how: 'systemd', name: 'own-kimaki.service', file: '/nowhere' } }))
    await services().poll()
    expect(listed()).toEqual(['poll-web.service'])
    fs.rmSync(side)
    await services().poll()
    expect(listed()).toContain('own-kimaki.service')
  } finally {
    fs.rmSync(side, { force: true })
    fs.writeFileSync(state, was)
    await services().poll()
  }
}, 60_000)
