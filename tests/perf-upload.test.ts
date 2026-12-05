// A device's stall log reaches the hub's machine: PUT /client/perf keeps the latest per device under
// <root>/perf, and only a paired device may send one.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>

beforeAll(async () => {
  t = await startTestHub()
})
afterAll(async () => {
  await t.hub.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test('a paired device keeps its latest stall log on the hub; a stranger cannot', async () => {
  const phone = await pairedDevice(t.hub, 'phone')
  for (const n of [1, 2]) {
    const res = await phone.fetch('/client/perf', { method: 'PUT', json: { since: 1, totals: { MESSAGE_CREATE: { n } }, motions: [] } })
    expect(res.status).toBe(204)
  }
  const dir = path.join(t.paths.root, 'perf')
  const files = fs.readdirSync(dir)
  expect(files).toHaveLength(1)
  const kept = JSON.parse(fs.readFileSync(path.join(dir, files[0]!), 'utf8'))
  expect(kept.device).toBe('phone')
  expect(kept.log.totals.MESSAGE_CREATE.n).toBe(2)
  const stranger = await fetch(`http://127.0.0.1:${t.hub.port}/client/perf`, { method: 'PUT', body: '{}' })
  expect(stranger.status).toBeGreaterThanOrEqual(400)
})
