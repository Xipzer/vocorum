// A reminder action names the occurrence its device saw. Another device can
// snooze, dismiss or refire it first; the hub then refuses with the current row.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let a: TestDevice
let b: TestDevice
let channel: string

beforeAll(async () => {
  t = await startTestHub()
  a = await pairedDevice(t.hub, 'owner-laptop')
  b = await pairedDevice(t.hub, 'owner-phone')
  channel = (await a.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)

afterAll(async () => {
  await t?.cleanup()
})

type Row = { id: string; status: string; next_at: number | null; last_run_at: number | null }
const expectOf = (r: Row) => ({ status: r.status, next_at: r.next_at, last_run_at: r.last_run_at })
const changed = 'This reminder changed before your action. Here is the latest.'

// A due reminder as device A last read it.
async function fired(note: string) {
  const at = Date.now() + 3_000_000
  const s = await a.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: channel, content: note, at } })
  await t.hub.schedules.runDue(at)
  const row = async (): Promise<Row | undefined> => (await a.json('/client/schedules')).schedules.find((x: Row) => x.id === s.id)
  const seen = (await row())!
  expect(seen).toMatchObject({ status: 'done', next_at: null })
  return { id: s.id as string, seen, row }
}

async function refused(res: Response, current: Partial<Row>) {
  const body = await res.json() as { error: string; schedule: Row }
  expect(res.status).toBe(409)
  expect(body.error).toBe(changed)
  expect(body.schedule).toMatchObject(current)
  return body.schedule
}

test('Done on a reminder another device snoozed keeps the new time', async () => {
  const { id, seen, row } = await fired('done after later')
  const chosen = Date.now() + 6_000_000
  await b.json(`/client/schedules/${id}`, { method: 'PATCH', json: { at: chosen } })
  const res = await a.fetch(`/client/schedules/${id}`, { method: 'DELETE', json: { expect: expectOf(seen) } })
  await refused(res, { id, status: 'pending', next_at: chosen })
  expect(await row()).toMatchObject({ status: 'pending', next_at: chosen })
}, 30_000)

test('Later on a reminder another device snoozed keeps that choice', async () => {
  const { id, seen, row } = await fired('later after later')
  const chosen = Date.now() + 6_000_000
  await b.json(`/client/schedules/${id}`, { method: 'PATCH', json: { at: chosen } })
  const res = await a.fetch(`/client/schedules/${id}`, { method: 'PATCH', json: { at: Date.now() + 9_000_000, expect: expectOf(seen) } })
  await refused(res, { id, status: 'pending', next_at: chosen })
  expect(await row()).toMatchObject({ status: 'pending', next_at: chosen })
}, 30_000)

test('Later on an occurrence that fired again returns the newer one unchanged', async () => {
  const { id, seen, row } = await fired('later after refire')
  const chosen = Date.now() + 6_000_000
  await b.json(`/client/schedules/${id}`, { method: 'PATCH', json: { at: chosen } })
  await t.hub.schedules.runDue(chosen)
  const now = (await row())!
  expect(now.last_run_at).not.toBe(seen.last_run_at)
  const res = await a.fetch(`/client/schedules/${id}`, { method: 'PATCH', json: { at: Date.now() + 9_000_000, expect: expectOf(seen) } })
  await refused(res, { id, status: 'done', next_at: null, last_run_at: now.last_run_at })
  expect(await row()).toMatchObject(expectOf(now))
}, 30_000)

test('Later after another device dismissed it is still unknown', async () => {
  const { id, seen } = await fired('later after done')
  await b.json(`/client/schedules/${id}`, { method: 'DELETE' })
  const res = await a.fetch(`/client/schedules/${id}`, { method: 'PATCH', json: { at: Date.now() + 9_000_000, expect: expectOf(seen) } })
  expect(res.status).toBe(404)
}, 30_000)

test('the occurrence the device saw still takes Later and then Done', async () => {
  const { id, seen, row } = await fired('matching occurrence')
  const mine = Date.now() + 9_000_000
  const moved = await a.json(`/client/schedules/${id}`, { method: 'PATCH', json: { at: mine, expect: expectOf(seen) } })
  expect(moved).toMatchObject({ id, status: 'pending', next_at: mine, last_run_at: seen.last_run_at })
  expect(await a.json(`/client/schedules/${id}`, { method: 'DELETE', json: { expect: expectOf(moved) } })).toEqual({ cancelled: id })
  expect(await row()).toBeUndefined()
}, 30_000)

test('a request without an expected occurrence keeps the earlier behaviour', async () => {
  const { id, row } = await fired('no precondition')
  await b.json(`/client/schedules/${id}`, { method: 'PATCH', json: { at: Date.now() + 6_000_000 } })
  expect(await a.json(`/client/schedules/${id}`, { method: 'DELETE' })).toEqual({ cancelled: id })
  expect(await row()).toBeUndefined()
}, 30_000)

test('a malformed expected occurrence is refused before any write', async () => {
  const { id, seen, row } = await fired('malformed')
  for (const expect_ of [{ status: 'done' }, { ...expectOf(seen), next_at: 'soon' }, 'done']) {
    const res = await a.fetch(`/client/schedules/${id}`, { method: 'PATCH', json: { at: Date.now() + 9_000_000, expect: expect_ } })
    expect(res.status).toBe(400)
  }
  expect(await row()).toMatchObject(expectOf(seen))
}, 30_000)

test('the reminders routes refuse a changed occurrence the same way', async () => {
  const { id, seen, row } = await fired('reminders routes')
  const chosen = Date.now() + 6_000_000
  await b.json(`/client/schedules/${id}`, { method: 'PATCH', json: { at: chosen } })
  await refused(await a.fetch(`/client/reminders/${id}`, { method: 'PATCH', json: { at: Date.now() + 9_000_000, expect: expectOf(seen) } }), { id, next_at: chosen })
  await refused(await a.fetch(`/client/reminders/${id}`, { method: 'DELETE', json: { expect: expectOf(seen) } }), { id, next_at: chosen })
  expect(await row()).toMatchObject({ status: 'pending', next_at: chosen })
  const now = (await row())!
  expect(await a.json(`/client/reminders/${id}`, { method: 'DELETE', json: { expect: expectOf(now) } })).toEqual({ deleted: id })
  expect(await row()).toBeUndefined()
}, 30_000)

test('a DELETE body is read whatever its headers say; one that is not JSON keeps the earlier behaviour', async () => {
  const first = await fired('no content type')
  const chosen = Date.now() + 6_000_000
  await b.json(`/client/schedules/${first.id}`, { method: 'PATCH', json: { at: chosen } })
  // The occurrence, as JSON without a JSON content type: still compared.
  await refused(await a.fetch(`/client/schedules/${first.id}`, { method: 'DELETE', body: JSON.stringify({ expect: expectOf(first.seen) }), headers: { 'content-type': 'text/plain' } }), { id: first.id, next_at: chosen })
  await refused(await a.fetch(`/client/reminders/${first.id}`, { method: 'DELETE', body: JSON.stringify({ expect: expectOf(first.seen) }) }), { id: first.id, next_at: chosen })
  expect(await first.row()).toMatchObject({ status: 'pending', next_at: chosen })
  // A body that is not JSON names nothing: the delete goes ahead as before.
  expect(await a.json(`/client/schedules/${first.id}`, { method: 'DELETE', body: 'dismiss', headers: { 'content-type': 'application/json' } })).toEqual({ cancelled: first.id })
  expect(await first.row()).toBeUndefined()
}, 30_000)

test('a refused occurrence changes nothing, also not the revision', async () => {
  const { id, seen, row } = await fired('revision kept')
  await b.json(`/client/schedules/${id}`, { method: 'PATCH', json: { at: Date.now() + 6_000_000 } })
  const before = await a.json('/client/schedules')
  for (const [route, method, json] of [['schedules', 'DELETE', {}], ['schedules', 'PATCH', { at: Date.now() + 9_000_000 }], ['reminders', 'DELETE', {}], ['reminders', 'PATCH', { at: Date.now() + 9_000_000 }]] as const) {
    expect((await a.fetch(`/client/${route}/${id}`, { method, json: { ...json, expect: expectOf(seen) } })).status).toBe(409)
  }
  const after = await a.json('/client/schedules')
  expect(after.revision).toBe(before.revision)
  expect(await row()).toEqual(before.schedules.find((x: Row) => x.id === id))
}, 30_000)
