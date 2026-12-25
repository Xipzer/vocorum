// A person's schedule revision: raised in the same write as each change to their rows, read with
// their list, and never shared with anyone else.
import type http from 'node:http'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { expect, onTestFinished, test, vi } from 'vitest'
import type { Hub } from '../src/hub.ts'
import { Schedules } from '../src/schedules.ts'
import { Attempts } from '../src/attempts.ts'
import { HubStore } from '../src/store.ts'

async function fixture(store = new HubStore(':memory:')) {
  const send = vi.fn()
  const postMessage = vi.fn(async () => ({ id: '301' }))
  const schedules = new Schedules({ attempts: new Attempts(() => store),
    store, events: { send },
    api: { postMessage }, userOf: (device: { userId: string }) => device.userId,
    access: { viewable: async () => ({ type: 0 }), can: async () => true, listed: async () => true },
    notifications: { chain: async () => null, pushAll: async () => {} },
    twin: { sentBefore: async () => null, prisma: { user: { findMany: async () => [] }, message: { findMany: async () => [], findUnique: async () => null } } },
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
  const request = (method: string, route: string, body = {}, viewer = owner) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method, headers: {} })
    return schedules.handleClient(req as http.IncomingMessage, `/client/${route}`, viewer) as Promise<Record<string, unknown>>
  }
  const revision = async (userId = owner.userId) => Number((await store.db.execute({ sql: 'SELECT revision FROM schedule_revisions WHERE user_id = ?', args: [userId] })).rows[0]?.['revision'] ?? 0)
  const row = async (id: string) => (await store.db.execute({ sql: 'SELECT status, next_at, last_run_at FROM schedules WHERE id = ?', args: [id] })).rows[0]
  const insert = (id: string, userId: string, values: { kind?: string, status?: string, next_at?: number | null, channel?: string } = {}) => store.db.execute({
    sql: 'INSERT INTO schedules (id, user_id, kind, channel_id, content, next_at, status, last_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    args: [id, userId, values.kind ?? 'message', values.channel ?? '201', 'Hello', values.next_at === undefined ? at : values.next_at, values.status ?? 'pending', values.status === 'done' ? at - 1 : null, 1],
  })
  return { store, schedules, send, postMessage, owner, other, at, request, revision, row, insert }
}

test('a list with no writes yet reads revision 0 in the current epoch, and nothing is backfilled', async () => {
  const f = await fixture()
  await f.insert('old', f.owner.userId)
  expect(await f.request('GET', 'schedules')).toMatchObject({ revision: 0, revision_epoch: f.schedules.epoch })
  expect(await f.request('GET', 'reminders')).toMatchObject({ reminders: [], revision: 0, revision_epoch: f.schedules.epoch })
  expect((await f.store.db.execute('SELECT COUNT(*) AS n FROM schedule_revisions')).rows[0]!['n']).toBe(0)
  const columns = (await f.store.db.execute('PRAGMA table_info(schedule_revisions)')).rows.map(r => r['name'])
  expect(columns).toEqual(['user_id', 'revision'])
})

test('each create returns the revision of its own write, and lists read the same count', async () => {
  const f = await fixture()
  const made = await f.request('POST', 'schedules', { kind: 'message', channel_id: '201', content: 'Hello', at: f.at })
  expect(made).toMatchObject({ content: 'Hello', status: 'pending', revision: 1, revision_epoch: f.schedules.epoch })
  const reminder = await f.request('POST', 'reminders', { channel_id: '201', note: 'Later', at: f.at })
  expect(reminder).toMatchObject({ note: 'Later', due: false, revision: 2, revision_epoch: f.schedules.epoch })
  expect(await f.request('GET', 'schedules')).toMatchObject({ revision: 2, schedules: [expect.anything(), expect.anything()] })
  expect(await f.request('GET', 'reminders')).toMatchObject({ revision: 2, reminders: [expect.objectContaining({ note: 'Later' })] })
  // Events and other viewers carry no revision.
  await setImmediate()
  for (const [, payload] of f.send.mock.calls) expect(payload).not.toHaveProperty('revision')
  expect(await f.request('GET', 'schedules', {}, f.other)).toMatchObject({ schedules: [], revision: 0 })
  expect(await f.revision(f.other.userId)).toBe(0)
})

test('every writer of a person\'s rows raises their revision by one, and only theirs', async () => {
  const f = await fixture()
  await f.insert('bystander', f.other.userId)
  const steps: Array<[string, () => Promise<unknown>]> = [
    ['move a pending one-off', async () => { await f.insert('move', f.owner.userId); await f.request('PATCH', 'schedules/move', { at: f.at + 60_000 }) }],
    ['cancel', async () => { await f.insert('cancel', f.owner.userId); await f.request('DELETE', 'schedules/cancel') }],
    ['dismiss a fired reminder', async () => { await f.insert('dismiss', f.owner.userId, { kind: 'reminder', status: 'done', next_at: null }); await f.request('DELETE', 'schedules/dismiss') }],
    ['snooze a fired reminder', async () => { await f.insert('snooze', f.owner.userId, { kind: 'reminder', status: 'done', next_at: null }); await f.request('PATCH', 'reminders/snooze', { at: f.at }) }],
    ['delete a reminder', async () => { await f.insert('done', f.owner.userId, { kind: 'reminder' }); await f.request('DELETE', 'reminders/done') }],
    ['fire a due message', async () => { await f.insert('fire', f.owner.userId, { next_at: 1000 }); await f.schedules.runDue(2000) }],
    ['fail without a device', async () => { await f.insert('orphan', '103', { next_at: 1000 }); await f.schedules.runDue(2000) }],
  ]
  for (const [name, step] of steps) {
    const before = [await f.revision(), await f.revision('103')]
    await step()
    const after = [await f.revision(), await f.revision('103')]
    expect({ name, raised: after[0]! - before[0]! + after[1]! - before[1]! }).toEqual({ name, raised: 1 })
  }
  expect(await f.row('fire')).toMatchObject({ status: 'done' })
  expect(await f.row('orphan')).toMatchObject({ status: 'failed' })
  expect(await f.revision(f.other.userId)).toBe(0)
})

test('a refused or empty write leaves the revision alone', async () => {
  const f = await fixture()
  await f.insert('gone', f.owner.userId, { status: 'cancelled', next_at: null })
  await expect(f.request('DELETE', 'schedules/gone')).rejects.toMatchObject({ status: 404 })
  await expect(f.request('DELETE', 'schedules/unknown')).rejects.toMatchObject({ status: 404 })
  await expect(f.request('PATCH', 'schedules/unknown', { at: f.at })).rejects.toMatchObject({ status: 404 })
  await f.store.db.batch(Array.from({ length: 100 }, (_, i) => ({
    sql: "INSERT INTO schedules (id, user_id, kind, channel_id, next_at, status, created_at) VALUES (?, ?, 'message', '201', ?, 'pending', 1)",
    args: [`slot-${i}`, f.owner.userId, f.at],
  })), 'write')
  await expect(f.request('POST', 'schedules', { kind: 'message', channel_id: '201', content: 'Hello', at: f.at })).rejects.toMatchObject({ status: 429 })
  // A due occurrence moved while it was being posted: the update after the post matches nothing.
  await f.insert('raced', f.owner.userId, { next_at: 1000 })
  f.postMessage.mockImplementationOnce(async () => {
    await f.store.db.execute("UPDATE schedules SET next_at = 5000 WHERE id = 'raced'")
    return { id: '301' }
  })
  await f.schedules.runDue(2000)
  expect(f.postMessage).toHaveBeenCalledOnce()
  expect(await f.row('raced')).toMatchObject({ status: 'pending', next_at: 5000 })
  expect(await f.revision()).toBe(0)
})

test('the schedule change and its revision commit together or not at all', async () => {
  const f = await fixture()
  await f.insert('kept', f.owner.userId)
  await f.request('PATCH', 'schedules/kept', { at: f.at + 1 })
  expect(await f.revision()).toBe(1)
  const before = await f.row('kept')
  await f.store.db.execute("CREATE TRIGGER refuse BEFORE UPDATE ON schedule_revisions BEGIN SELECT RAISE(ABORT, 'refused'); END")
  await expect(f.request('PATCH', 'schedules/kept', { at: f.at + 2 })).rejects.toThrow('refused')
  await expect(f.request('DELETE', 'schedules/kept')).rejects.toThrow('refused')
  expect(await f.row('kept')).toEqual(before)
  await f.store.db.execute('DROP TRIGGER refuse')
  await f.store.db.execute("CREATE TRIGGER refuse BEFORE UPDATE ON schedules BEGIN SELECT RAISE(ABORT, 'refused'); END")
  await expect(f.request('DELETE', 'schedules/kept')).rejects.toThrow('refused')
  expect(await f.revision()).toBe(1)
})

test('a list reads its rows and revision in one read transaction', async () => {
  const f = await fixture()
  const batch = vi.spyOn(f.store.db, 'batch')
  await f.request('GET', 'schedules')
  await f.request('GET', 'reminders')
  const reads = batch.mock.calls.filter(([, mode]) => mode === 'read')
  expect(reads).toHaveLength(2)
  for (const [statements] of reads) expect(statements.map(s => typeof s === 'string' ? s : s.sql)).toEqual([
    'SELECT revision FROM schedule_revisions WHERE user_id = ?', expect.stringMatching(/^SELECT \* FROM schedules WHERE user_id = \?/),
  ])
})

test('removing a server raises the revision of each person whose schedules went with it', async () => {
  const f = await fixture()
  await f.insert('a1', f.owner.userId, { channel: '201' })
  await f.insert('a2', f.owner.userId, { channel: '202' })
  await f.insert('b1', f.other.userId, { channel: '202' })
  await f.insert('c1', '103', { channel: '299' })
  await f.request('PATCH', 'schedules/a1', { at: f.at + 1 })
  await f.store.removeGuild('900', ['201', '202'], [])
  expect([await f.revision(), await f.revision(f.other.userId), await f.revision('103')]).toEqual([2, 1, 0])
  expect((await f.store.db.execute('SELECT id FROM schedules')).rows.map(r => r['id'])).toEqual(['c1'])
})

test('a new start keeps the count and changes the epoch', async () => {
  const f = await fixture()
  await f.request('POST', 'schedules', { kind: 'message', channel_id: '201', content: 'Hello', at: f.at })
  const restarted = new Schedules({ store: f.store } as unknown as Hub)
  await restarted.start()
  restarted.stop()
  expect(restarted.epoch).not.toBe(f.schedules.epoch)
  expect(await f.revision()).toBe(1)
})
