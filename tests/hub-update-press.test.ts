// The owner's one press on Update now, on the hub's side: it stands until its update has ended. What holds the update up is
// said, and it goes in as soon as that is over.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { updateSources } from '../src/extensions.ts'
import { thisProcess } from '../src/folder-owner.ts'
import { PutOff } from '../src/put-off.ts'
import { apply } from '../src/updates.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

// The updater is its own process; here it runs in this one, on the hub's own state folder.
const updater = vi.hoisted(() => ({ runs: [] as Promise<unknown>[], starts: null as null | (() => void) }))
vi.mock('../src/discord/local.ts', async (original) => {
  const real = await original<typeof import('../src/discord/local.ts')>()
  return { ...real, detach: async (paths: Parameters<typeof apply>[0]) => { updater.starts?.(); const run = apply(paths, paths.root); run.catch(() => {}); updater.runs.push(run) } }
})

const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
let newest: string | null = 'b'.repeat(40)
let offline = false
// How the install of this moment ends.
let install: () => Promise<void> = async () => {}
let people = 0
beforeAll(async () => {
  t = await startTestHub()
  updateSources.push({
    runs: () => true, ownBackup: true,
    look: async () => { if (offline) throw new Error('git ls-remote failed', { cause: new Error('fatal: unable to access the source') }); return ({ current: release('a'.repeat(40), 'Old'), source: 'test', target: newest, available: newest ? [release(newest, 'New')] : [], blocked: null }) },
    install: async (_paths, _repo, _found, step) => { step('build', 'Building'); await install() },
  })
  vi.spyOn(t.hub.voice, 'holding').mockImplementation(() => people)
  owner = await pairedDevice(t.hub, 'owner-laptop')
  await owner.json('/client/hub/update/check', { method: 'POST' })
})
afterEach(async () => {
  await Promise.all(updater.runs.splice(0))
  await waitFor(() => (t.hub.updates as unknown as { following: unknown }).following === null)
  updater.starts = null
  people = 0
})
afterAll(async () => {
  updateSources.pop()
  vi.restoreAllMocks()
  await t?.cleanup()
})
const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const press = async () => {
  const said = await owner.fetch('/client/hub/update', { method: 'POST', json: {} })
  return [said.status, await said.json()] as const
}
const seen = () => owner.json('/client/hub/update')
const ended = () => waitFor(async () => { const { run } = await seen(); return run?.status !== 'running' && run })

test('Try again right after a quick failure starts another update, not the minute after', async () => {
  install = async () => { throw new Error('The build broke') }
  expect(await press()).toEqual([200, { started: true }])
  expect(await ended()).toMatchObject({ status: 'failed', error: expect.stringMatching(/ask your agent to look at it\.$/) })
  await waitFor(() => (t.hub.updates as unknown as { following: unknown }).following === null)
  expect(await press()).toEqual([200, { started: true }])
  expect(updater.runs).toHaveLength(2)
})

test('an updater that does not start is said, and the next press tries again', async () => {
  updater.starts = () => { throw new Error('No room for another program') }
  expect((await press())[0]).toBe(500)
  updater.starts = null
  install = async () => {}
  expect(await press()).toEqual([200, { started: true }])
  expect(updater.runs).toHaveLength(1)
})

test('a computer without internet is named at once, not a minute later as an update that did not start; the version is tried again', async () => {
  await owner.json('/client/hub/update/check', { method: 'POST' })
  offline = true
  try {
    expect(await press()).toEqual([200, { started: true }])
    expect(await ended()).toMatchObject({ status: 'failed', to: newest, error: 'The new version could not be fetched. See that the hub’s computer is online, then try again.' })
  } finally { offline = false }
  await Promise.allSettled(updater.runs.splice(0))
  const updates = t.hub.updates as unknown as { following: unknown; mode: string; next(saved: unknown): unknown; saved(): unknown }
  await waitFor(() => updates.following === null)
  const auto = () => updates.next.call({ mode: 'auto', pressed: null }, updates.saved())
  expect(auto()).toBeNull()
  await rest(20)
  await owner.json('/client/hub/update/check', { method: 'POST' })
  expect(auto()).not.toBeNull()
})

test('while the updater of the version before still works, the press waits for it and then goes in', async () => {
  const lock = path.join(t.paths.root, 'update.lock')
  await Promise.all(updater.runs)
  await owner.json('/client/hub/update/check', { method: 'POST' })
  fs.writeFileSync(lock, JSON.stringify(thisProcess()))
  install = async () => {}
  expect(await press()).toEqual([200, { started: true }])
  expect(await seen()).toMatchObject({ waits: 'update' })
  expect(updater.runs).toHaveLength(0)
  fs.rmSync(lock)
  await waitFor(() => updater.runs.length === 1)
  expect((await seen()).waits).toBeNull()
})

test('in a call the press waits: the devices hear it, and it goes in a moment after the call, also when a newer version came meanwhile', async () => {
  await owner.json('/client/hub/update/check', { method: 'POST' })
  const told = vi.spyOn(t.hub.events, 'send')
  const waits = () => told.mock.calls.filter(([type]) => type === 'HUB_UPDATE').map(([, d]) => (d as { waits: string | null }).waits)
  people = 2
  expect(await press()).toEqual([409, { error: 'Somebody is in a call. The update goes in by itself when it has ended.', summary: expect.objectContaining({ waits: 'call', run: expect.anything() }) }])
  expect(waits()).toEqual(['call'])
  newest = 'c'.repeat(40)
  await owner.json('/client/hub/update/check', { method: 'POST' })
  expect(await seen()).toMatchObject({ waits: 'call', checked: { target: newest } })
  expect(updater.runs).toHaveLength(0)

  // Another call begins while it is tried: put off, and waited for once more.
  let tried = 0
  install = async () => { if (!tried++) { await rest(600); people = 1; throw new PutOff() } }
  people = 0
  const over = performance.now()
  await waitFor(() => updater.runs.length === 1)
  expect(performance.now() - over).toBeLessThan(5000)
  await waitFor(async () => tried === 1 && (await seen()).waits === 'call')
  people = 0
  await waitFor(() => updater.runs.length === 2)
  expect(await ended()).toMatchObject({ status: 'done', to: newest })
  told.mockRestore()
})

test('a press whose version is gone before it went in is over: it does not install another one on another day', async () => {
  const look = () => owner.json('/client/hub/update/check', { method: 'POST' })
  newest = 'd'.repeat(40)
  await look()
  people = 1
  expect((await press())[0]).toBe(409)
  newest = null
  await look()
  expect((await seen()).waits).toBeNull()
  people = 0
  newest = 'e'.repeat(40)
  await look()
  await rest(2500)
  expect(updater.runs).toHaveLength(0)
})

test('a press during an update from the command line is over with that one', async () => {
  const state = path.join(t.paths.root, 'update.json')
  await owner.json('/client/hub/update/check', { method: 'POST' })
  const kept = JSON.parse(fs.readFileSync(state, 'utf8')), run = { from: 'a'.repeat(40), to: newest, started_at: Date.now(), finished_at: null as number | null, status: 'running', step: 'build', error: null as string | null, pid: process.pid, beat_at: Date.now() }
  fs.writeFileSync(state, JSON.stringify({ ...kept, run }))
  expect(await press()).toEqual([200, { started: true }])
  fs.writeFileSync(state, JSON.stringify({ ...kept, run: { ...run, status: 'failed', error: 'No', finished_at: Date.now() } }))
  await waitFor(() => (t.hub.updates as unknown as { pressed: unknown }).pressed === null)
  expect(updater.runs).toHaveLength(0)
})
