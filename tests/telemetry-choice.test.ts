// A hub records how its owner uses the app only once he turned it on (docs/telemetry.md), a new one as one from before the
// default was off. An update is a start on the same data.
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

type Started = Awaited<ReturnType<typeof startTestHub>>
const again = async (t: Started, between: (db: DatabaseSync) => void = () => {}) => {
  await t.hub.stop()
  const db = new DatabaseSync(t.paths.hubDb)
  try { between(db) } finally { db.close() }
  t.hub = new Hub(t.hub.options)
  await t.hub.start()
  return t.hub.telemetry.enabled
}

test('a new hub is off, and stays off over an update, until its owner turns it on; then that stays', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    expect(t.hub.telemetry.enabled).toBe(false)
    const owner = await pairedDevice(t.hub, 'desk')
    expect((await owner.json('/client/state')).telemetry).toBe(false)
    expect(await again(t)).toBe(false)
    const back = await pairedDevice(t.hub, 'desk again')
    await back.json('/client/telemetry/setting', { method: 'PUT', json: { on: true } })
    expect(await again(t)).toBe(true)
  } finally { await t.cleanup() }
})

test('an older hub on which nobody used the switch is off from its next start; one that was turned on or off stays so', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    expect(await again(t, (db) => db.exec("DELETE FROM hub_flags WHERE name = 'telemetry'"))).toBe(false)
    // From before the hub had any such settings.
    expect(await again(t, (db) => db.exec('DROP TABLE hub_flags'))).toBe(false)
    for (const on of [true, false]) {
      await t.hub.telemetry.set(on)
      expect(await again(t)).toBe(on)
    }
  } finally { await t.cleanup() }
})
