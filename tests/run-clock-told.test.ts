// The hub's list of the agents is read twice as the app starts: before the line stands, when nobody can say how long a run
// has gone on, and again with that. Nothing else of the run is new then, and who shows its time goes by the session's object.
import { expect, test, vi } from 'vitest'
import { api } from '../web/src/api.ts'
import { elapsedRun } from '../web/src/run-clock.ts'
import { store } from '../web/src/store.ts'

test('the time of a run that is told after the run is news to who shows it, and only once', async () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const now = 1_800_000_000_000
  const run = { id: '83', title: 'Fixture', state: 'busy', since: '', runStartedAt: now - 14 * 60_000, activity: { working: true, workers: false, source: 'agent' } }
  vi.spyOn(api, 'overview').mockImplementation(async () => structuredClone({ server_time_ms: now, machines: [], sessions: [run] }) as never)
  Object.assign(store.data, { online: false })
  await store.loadOverview()
  const early = store.data.sessions['83']
  expect(elapsedRun(early)).toBeNull()
  Object.assign(store.data, { online: true })
  await store.loadOverview()
  const told = store.data.sessions['83']
  expect(told).not.toBe(early)
  expect(Math.round(elapsedRun(told)! / 60_000)).toBe(14)
  await store.loadOverview()
  expect(store.data.sessions['83']).toBe(told)
  expect(elapsedRun(told)).not.toBeNull()
})
