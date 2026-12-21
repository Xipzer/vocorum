// The list of scheduled messages holds what is waiting or failed, reminders, and what was sent in
// the last day (a screen that asked to cancel it reads there that it was posted); not every message
// ever sent.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, channel: string
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  channel = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)
afterAll(async () => { await t?.cleanup() })

test('messages sent before today are not in the list', async () => {
  const HOUR = 3_600_000, now = Date.now()
  const make = async (content: string, row: object, json: object = {}) => {
    const { id } = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: channel, content, at: now + HOUR, ...json } })
    for (const [field, value] of Object.entries(row)) await t.hub.store.db.execute({ sql: `UPDATE schedules SET ${field} = ? WHERE id = ?`, args: [value, id] })
  }
  const sent = { status: 'done', next_at: null, last_result: 'posted 1' }
  await make('Waiting', {})
  await make('Failed long ago', { status: 'failed', next_at: null, last_run_at: now - 900 * HOUR })
  await make('Sent an hour ago', { ...sent, last_run_at: now - HOUR })
  await make('Sent last week', { ...sent, last_run_at: now - 168 * HOUR })
  await make('Reminded last week', { status: 'done', next_at: null, last_run_at: now - 168 * HOUR }, { kind: 'reminder' })
  const { schedules } = await owner.json('/client/schedules')
  expect(schedules.map((s: { content: string }) => s.content).sort()).toEqual(['Failed long ago', 'Reminded last week', 'Sent an hour ago', 'Waiting'])
})
