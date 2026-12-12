// The services list changes often and is large. A window that says it takes the change alone
// (its focus message's `takes`) is sent SERVICES_CHANGED with what changed; a window that does not
// say (an older app) still gets the whole list as SERVICES.
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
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
