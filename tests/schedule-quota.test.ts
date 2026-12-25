// Exercise both routes against the scheduler's SQLite store, without a timer firing or a network send.
import type http from 'node:http'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { expect, onTestFinished, test, vi } from 'vitest'
import type { Hub } from '../src/hub.ts'
import { nextCron, Schedules, type Schedule } from '../src/schedules.ts'
import { Attempts } from '../src/attempts.ts'
import { HubStore } from '../src/store.ts'

const content = '  Keep this line.\nAnd this one.  '
const full = { status: 429, message: 'At most 100 pending schedules' }

async function fixture() {
  const store = new HubStore(':memory:')
  const send = vi.fn()
  const postMessage = vi.fn(async () => ({ id: '301' }))
  const schedules = new Schedules({ attempts: new Attempts(() => store),
    store, events: { send },
    api: { postMessage }, userOf: (device: { userId: string }) => device.userId,
    access: { viewable: async () => ({ type: 11 }), can: async () => true },
    twin: { sentBefore: async () => null, prisma: { user: { findMany: async () => [] } } },
    agentChats: { has: () => true },
  } as unknown as Hub)
  onTestFinished(async () => {
    await setImmediate()
    schedules.stop()
    store.close()
  })
  await store.migrate()
  await schedules.start()
  const owner = { userId: '101', device: await store.createDevice('one', '101') }
  const other = { userId: '102', device: await store.createDevice('two', '102') }
  const at = Date.now() + 3_600_000
  const message = { kind: 'message', channel_id: '201', content, delivery: 'queue', flags: 4096, at }
  const request = (method: string, route: string, body = {}, viewer = owner) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method, headers: {} })
    return schedules.handleClient(req as http.IncomingMessage, `/client/${route}`, viewer)
  }
  const fill = (n: number) => store.db.batch(Array.from({ length: n }, (_, i) => ({
    sql: `INSERT INTO schedules (id,user_id,kind,channel_id,next_at,status,created_at) VALUES (?,?,'message','201',?,'pending',?)`,
    args: [`slot-${i}`, owner.userId, at, Date.now()],
  })), 'write')
  const reminder = async (id: string) => {
    await store.db.execute({
      sql: `INSERT INTO schedules (id,user_id,kind,channel_id,content,status,last_run_at,created_at) VALUES (?,?,'reminder','201',?,'done',?,?)`,
      args: [id, owner.userId, content, at - 1, at - 2],
    })
  }
  const pending = async () => (await store.db.execute("SELECT id FROM schedules WHERE user_id = '101' AND status = 'pending'")).rows.length
  const rows = async () => (await store.db.execute('SELECT * FROM schedules ORDER BY id')).rows
  return { schedules, send, postMessage, owner, other, at, message, request, fill, reminder, pending, rows }
}

test('two concurrent creates can take only one remaining slot', async () => {
  const f = await fixture()
  await f.fill(99)
  const results = await Promise.allSettled([f.schedules.create(f.owner, f.message), f.schedules.create(f.owner, f.message)])
  expect(await f.pending()).toBe(100)
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining(full) })
  expect(results).toContainEqual({ status: 'fulfilled', value: expect.objectContaining({ content, delivery: 'queue', flags: 4096, next_at: f.at }) })
  await setImmediate()
  expect(f.send.mock.calls.map(([event]) => event)).toEqual(['SCHEDULE_UPDATE'])
})

for (const route of ['schedules', 'reminders']) {
  test(`${route}: a due reminder needs a slot; moving it once pending needs none`, async () => {
    const f = await fixture()
    await f.fill(100)
    await f.reminder('due')
    const before = await f.rows()
    await expect(f.request('PATCH', `${route}/due`, { at: f.at })).rejects.toMatchObject(full)
    await expect(f.request('PATCH', `${route}/due`, { at: f.at }, f.other)).rejects.toMatchObject({ status: 404 })
    await setImmediate()
    expect(f.send).not.toHaveBeenCalled()
    expect(await f.rows()).toEqual(before)
    await f.request('DELETE', 'schedules/slot-0')
    expect(await f.pending()).toBe(99)
    for (const at of [f.at, f.at + 60_000]) {
      const result = await f.request('PATCH', `${route}/due`, { at })
      expect(result).toMatchObject(route === 'reminders'
        ? { id: 'due', note: content, at, due: false }
        : { id: 'due', content, next_at: at, status: 'pending' })
      expect(await f.pending()).toBe(100)
    }
  })
}

test('the two snooze routes compete for the same last slot', async () => {
  const f = await fixture()
  await f.fill(99)
  await f.reminder('first')
  await f.reminder('second')
  const results = await Promise.allSettled(['reminders/first', 'schedules/second'].map(path => f.request('PATCH', path, { at: f.at })))
  expect(await f.pending()).toBe(100)
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining(full) })
  await setImmediate()
  expect(f.send).toHaveBeenCalledTimes(1)
})

test('a repeat advances without another slot and keeps its result when cancelled', async () => {
  const f = await fixture()
  const cron = `${(new Date().getUTCMinutes() + 30) % 60} * * * *`
  const r = await f.request('POST', 'schedules', { ...f.message, cron }) as Schedule
  await f.fill(99)
  await f.schedules.runDue(r.next_at!)
  expect(f.postMessage).toHaveBeenCalledTimes(1)
  expect(await f.pending()).toBe(100)
  const row = async () => (await f.rows()).find(s => s['id'] === r.id)
  expect(await row()).toMatchObject({ content, next_at: nextCron(cron, r.next_at!), last_result: 'posted 301' })
  await expect(f.request('POST', 'schedules', f.message)).rejects.toMatchObject(full)
  await f.request('DELETE', `schedules/${r.id}`)
  expect(await row()).toMatchObject({ content, status: 'cancelled', last_result: 'posted 301' })
  expect(await f.pending()).toBe(99)
})

test('only the reminder route can change the next time of a pending reminder with a repeat', async () => {
  const f = await fixture()
  const cron = `${(new Date().getUTCMinutes() + 30) % 60} * * * *`
  const r = await f.request('POST', 'schedules', { kind: 'reminder', channel_id: '201', content, cron }) as Schedule
  await f.fill(99)
  await expect(f.request('PATCH', `schedules/${r.id}`, { at: f.at })).rejects.toMatchObject({ status: 404 })
  await expect(f.request('PATCH', `reminders/${r.id}`, { at: f.at })).resolves.toMatchObject({ id: r.id, note: content, at: f.at })
  expect(await f.pending()).toBe(100)
})

test('a reminder dismissed while the snooze request is being read stays dismissed', async () => {
  const f = await fixture()
  await f.reminder('due')
  const body = Readable.from((async function* () {
    await f.request('DELETE', 'schedules/due')
    yield Buffer.from(JSON.stringify({ at: f.at }))
  })())
  const req = Object.assign(body, { method: 'PATCH', headers: {} })
  await expect(f.schedules.handleClient(req as http.IncomingMessage, '/client/reminders/due', f.owner)).rejects.toMatchObject({ status: 404 })
  expect(await f.pending()).toBe(0)
  await setImmediate()
  expect(f.send.mock.calls.map(([event]) => event)).toEqual(['SCHEDULE_UPDATE'])
})

test('scheduled messages and reminders share capacity only within the same viewer', async () => {
  const f = await fixture()
  await f.fill(99)
  const created = await f.request('POST', 'schedules', f.message) as Schedule
  const reminder = { channel_id: '201', note: content, at: f.at }
  await expect(f.request('POST', 'reminders', reminder)).rejects.toMatchObject(full)
  await expect(f.request('PATCH', `schedules/${created.id}`, { at: f.at + 1 })).resolves.toMatchObject({ id: created.id, content, next_at: f.at + 1 })
  await expect(f.request('POST', 'reminders', reminder, f.other)).resolves.toMatchObject({ note: content, at: f.at })
  expect(await f.pending()).toBe(100)
})
