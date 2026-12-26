// The services list changes often and is large. A window that says it takes the change alone
// (its focus message's `takes`) is sent SERVICES_CHANGED with what changed; a window that does not
// say (an older app) still gets the whole list as SERVICES.
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { newsOf, type ServiceSummary } from '../src/services.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
const open = async (frames: Array<{ t: string; d: Record<string, unknown> }>) => {
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  return socket
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
})
afterAll(async () => {
  if (t) await t.cleanup()
})

test('a window that takes the change gets only what changed; one that does not say gets the list', async () => {
  const newer: Array<{ t: string; d: Record<string, unknown> }> = [], older: typeof newer = []
  const a = await open(newer), b = await open(older)
  a.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: true, takes: ['services-delta', 'Not A Form', 7] } }))
  await waitFor(() => t.hub.events.connections().some((c) => c.takes.has('services-delta')))
  const unit = (name: string) => ({ unit: name, kind: 'service', description: '', status: 'running', sub: 'running', pid: 1, since: null, restarts: 0, enabled: true, transient: false, version: null, next: null, threads: [], timer: null, runs: null })
  const services = [unit('a.service'), unit('b.service'), unit('c.service')]
  const emit = (t.hub.sessions.services as unknown as { emit: (event: string, data: unknown) => void }).emit
  emit('SERVICES', { services, changed: [services[1]], removed: ['old.service'] })
  await waitFor(() => newer.some((f) => f.t === 'SERVICES_CHANGED') && older.some((f) => f.t === 'SERVICES'))
  expect(newer.find((f) => f.t === 'SERVICES_CHANGED')!.d).toEqual({ changed: [services[1]], removed: ['old.service'] })
  expect(newer.some((f) => f.t === 'SERVICES')).toBe(false)
  expect(older.find((f) => f.t === 'SERVICES')!.d).toEqual({ services })
  expect(older.some((f) => f.t === 'SERVICES_CHANGED')).toBe(false)
  const replicas = { spare: { cutAt: null, ageSeconds: null, level: 'red', verify: null } }
  emit('SERVICES', { services, changed: [], removed: [], replicas })
  await waitFor(() => newer.some((f) => f.t === 'SERVICES_CHANGED' && f.d['replicas']) && older.some((f) => f.t === 'SERVICES' && f.d['replicas']))
  expect(newer.find((f) => f.t === 'SERVICES_CHANGED' && f.d['replicas'])!.d).toEqual({ changed: [], removed: [], replicas })
  expect(older.find((f) => f.t === 'SERVICES' && f.d['replicas'])!.d).toEqual({ services, replicas })
  // Only what it named, and only names that look like one.
  expect([...t.hub.events.connections().find((c) => c.takes.size)!.takes]).toEqual(['services-delta'])
  a.close()
  b.close()
})

test('a window that shows no services hears only what is news of them', async () => {
  const still: Array<{ t: string; d: Record<string, unknown> }> = [], shows: typeof still = []
  const a = await open(still), b = await open(shows)
  a.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: true, takes: ['services-delta', 'services-still'] } }))
  b.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: true, takes: ['services-delta'] } }))
  await waitFor(() => t.hub.events.connections().filter((c) => c.takes.has('services-delta')).length === 2 && t.hub.events.connections().some((c) => c.takes.has('services-still')))
  const { services } = t.hub.sessions as unknown as { services: { emit(event: string, data: unknown): void } }
  const row = { unit: 'a.service', status: 'running', memory: 2 }
  services.emit('SERVICES', { services: [row], changed: [row], removed: [], news: null })
  services.emit('SERVICES', { services: [row], changed: [row, { ...row, unit: 'b.service' }], removed: [], news: [row] })
  const heard = (all: typeof still) => all.filter((f) => f.t === 'SERVICES_CHANGED').map((f) => (f.d['changed'] as unknown[]).length)
  await waitFor(() => heard(shows).length === 2 && heard(still).length === 1)
  expect(heard(shows)).toEqual([1, 2])
  expect(heard(still)).toEqual([1])
  a.close()
  b.close()
})

test('what a service weighs and each run of a timer is no news; whether it is well is', () => {
  const s = { unit: 'a.service', status: 'stopped', timer: 'a.timer', memory: 1, next: null, lastRun: null, threads: [] } as unknown as ServiceSummary
  expect(newsOf({ ...s, memory: 9, next: '2026-01-01T00:00:00Z', lastRun: { at: '2026-01-01T00:00:00Z', ok: true, error: null } })).toBe(newsOf(s))
  // Its whole run is `starting`, as systemd says of a job that ends by itself.
  expect(newsOf({ ...s, status: 'starting', sub: 'start', pid: 7, since: '2026-01-01T00:00:00Z' })).toBe(newsOf(s))
  // The counts call one well that runs, or waits for its time.
  expect(newsOf({ ...s, status: 'running', pid: 7 })).toBe(newsOf({ ...s, status: 'waiting' }))
  expect(newsOf({ ...s, status: 'running' })).not.toBe(newsOf(s))
  expect(newsOf({ ...s, status: 'starting', timer: null })).not.toBe(newsOf(s))
  expect(newsOf({ ...s, status: 'failed' })).not.toBe(newsOf(s))
  expect(newsOf({ ...s, threads: ['81'] })).not.toBe(newsOf(s))
})
