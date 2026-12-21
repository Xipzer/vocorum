// The scheduler wakes itself for the next due message or reminder. One database read that fails
// (a full disk, a lock) must not leave it asleep until somebody changes a schedule.
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, channel: string
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  channel = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)
afterEach(() => { vi.restoreAllMocks() })
afterAll(async () => { await t?.cleanup() })

const make = async (content: string, at: number): Promise<{ id: string }> => owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: channel, content, at } })
const status = async (id: string) => (await t.hub.store.db.execute({ sql: 'SELECT status FROM schedules WHERE id = ?', args: [id] })).rows[0]?.['status']
const posted = (content: string) => t.hub.twin.prisma.message.count({ where: { channelId: channel, content } })

test('a message is still sent after one failed look for what is next', async () => {
  const soon = await make('Due soon', Date.now() + 3000)
  const db = t.hub.store.db, execute = db.execute.bind(db)
  let failed = 0
  vi.spyOn(db, 'execute').mockImplementation(((statement: Parameters<typeof execute>[0]) => {
    if (!failed && typeof statement === 'string' && statement.includes('MIN(next_at)')) {
      failed++
      return Promise.reject(new Error('database is locked'))
    }
    return execute(statement)
  }) as typeof db.execute)
  // Any change looks again for what is next.
  await make('Due tomorrow', Date.now() + 86_400_000)
  await waitFor(() => failed === 1)
  await waitFor(async () => (await status(soon.id)) === 'done', { timeout: 15_000 })
  expect(await posted('Due soon')).toBe(1)
}, 30_000)

test('while a due message cannot be taken up the hub tries again at a pace, and sends it once', async () => {
  let tries = 0, broken = true
  const devices = t.hub.store.listDevices.bind(t.hub.store)
  vi.spyOn(t.hub.store, 'listDevices').mockImplementation(async () => {
    if (!broken) return devices()
    tries++
    throw new Error('disk I/O error')
  })
  const at = Date.now() + 500
  const id = 'paced'
  await t.hub.store.db.execute({ sql: "INSERT INTO schedules (id, user_id, kind, channel_id, content, next_at, status, created_at) SELECT ?, user_id, 'message', channel_id, 'Paced', ?, 'pending', ? FROM schedules LIMIT 1", args: [id, at, Date.now()] })
  t.hub.schedules.stop()
  await t.hub.schedules.start()
  await waitFor(() => tries > 0)
  await new Promise((resolve) => setTimeout(resolve, 1500))
  expect(tries).toBe(1)
  expect(await status(id)).toBe('pending')
  broken = false
  await waitFor(async () => (await status(id)) === 'done', { timeout: 15_000 })
  expect(await posted('Paced')).toBe(1)
}, 40_000)

test('one that cannot be recorded does not hold up the others that are due, and is itself sent once', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const at = Date.now() + 700
  const stuck = await make('Stuck', at)
  const next = await make('Next one', at)
  const db = t.hub.store.db, batch = db.batch.bind(db)
  vi.spyOn(db, 'batch').mockImplementation(((statements: Array<{ args?: unknown[] }>, ...rest: []) =>
    statements.some((s) => s.args?.includes(stuck.id)) ? Promise.reject(new Error('database is locked')) : batch(statements as never, ...rest)) as typeof db.batch)
  await waitFor(async () => (await status(next.id)) === 'done', { timeout: 4000 })
  expect(await posted('Next one')).toBe(1)
  expect(await status(stuck.id)).toBe('pending')
  vi.restoreAllMocks()
  await waitFor(async () => (await status(stuck.id)) === 'done', { timeout: 15_000 })
  // Its sending ran more than once: its receipt keeps it to one message.
  expect(await posted('Stuck')).toBe(1)
}, 40_000)

test('a reminder that cannot be recorded rings once, not at every try', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const rung = vi.spyOn(t.hub.notifications, 'pushAll')
  const reminder = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: channel, content: 'Ring once', at: Date.now() + 500 } }) as { id: string }
  const db = t.hub.store.db, batch = db.batch.bind(db)
  let refused = 0
  const locked = vi.spyOn(db, 'batch').mockImplementation(((statements: Array<{ args?: unknown[] }>, ...rest: []) =>
    statements.some((s) => s.args?.includes(reminder.id)) ? (refused++, Promise.reject(new Error('database is locked'))) : batch(statements as never, ...rest)) as typeof db.batch)
  await waitFor(() => refused === 2, { timeout: 15_000 })
  locked.mockRestore()
  await waitFor(async () => (await status(reminder.id)) === 'done', { timeout: 15_000 })
  expect(rung.mock.calls.filter(([message]) => message.body === 'Ring once')).toHaveLength(1)
}, 40_000)
