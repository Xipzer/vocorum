// What failed can be put away, or given a new time; and a message is never in the chat twice for it,
// also when the send reached the chat and something after it failed.
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, channel: string
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  channel = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)
afterEach(() => { vi.restoreAllMocks() })
afterAll(async () => { await t?.cleanup() })

type Row = { id: string; status: string; next_at: number | null; last_run_at: number | null; last_result: string | null }
const HOUR = 3_600_000
const make = async (json: object): Promise<Row & { next_at: number }> => owner.json('/client/schedules', { method: 'POST', json: { channel_id: channel, ...json } })
const row = async (id: string): Promise<Row | undefined> => (await owner.json('/client/schedules')).schedules.find((s: Row) => s.id === id)
const drop = (id: string, json?: object) => owner.fetch(`/client/schedules/${id}`, { method: 'DELETE', ...(json && { json }) })
const move = (id: string, at: number, json = {}) => owner.fetch(`/client/schedules/${id}`, { method: 'PATCH', json: { at, ...json } })
const posted = (content: string) => t.hub.twin.prisma.message.count({ where: { channelId: channel, content } })
const refuse = (after = false) => {
  const send = t.hub.api.postMessage.bind(t.hub.api)
  return vi.spyOn(t.hub.api, 'postMessage').mockImplementation(async (...args) => {
    if (after) await send(...args)
    throw new Error('You cannot send messages here')
  })
}
async function failed(content: string) {
  const s = await make({ kind: 'message', content, at: Date.now() + HOUR })
  const spy = refuse()
  await t.hub.schedules.runDue(s.next_at)
  spy.mockRestore()
  expect(await row(s.id)).toMatchObject({ status: 'failed', next_at: null, last_result: 'You cannot send messages here' })
  return s.id
}

test('a failed message is dismissed; a second time changes nothing', async () => {
  const id = await failed('Put away')
  expect((await drop(id)).status).toBe(200)
  expect(await row(id)).toBeUndefined()
  expect((await drop(id)).status).toBe(404)
  await t.hub.schedules.runDue(Date.now() + 48 * HOUR)
  expect(await posted('Put away')).toBe(0)
})

test('one dismissed by mistake is what it was, for its owner alone, and is not sent by it', async () => {
  const id = await failed('Back again'), was = await row(id)
  const back = (who: string) => owner.fetch(`/client/schedules/${who}`, { method: 'PATCH', json: { undo: true } })
  await drop(id)
  expect((await back(id)).status).toBe(200)
  expect(await row(id)).toEqual(was)
  // The answer was lost and it is asked again.
  expect((await back(id)).status).toBe(200)
  await t.hub.schedules.runDue(Date.now() + 48 * HOUR)
  expect(await posted('Back again')).toBe(0)
  await t.hub.store.db.execute({ sql: "UPDATE schedules SET user_id = 'another' WHERE id = ?", args: [id] })
  expect((await back(id)).status).toBe(404)
  // Cancelled before its time is not dismissed: that is made anew.
  const waits = await make({ kind: 'message', content: 'Not this way', at: Date.now() + HOUR })
  await drop(waits.id)
  expect((await back(waits.id)).status).toBe(404)
})

test('a failed message moved to a new time is sent once then', async () => {
  const id = await failed('Try later')
  const at = Date.now() + 2 * HOUR
  expect((await move(id, at)).status).toBe(200)
  expect(await row(id)).toMatchObject({ status: 'pending', next_at: at })
  await t.hub.schedules.runDue(at)
  await t.hub.schedules.runDue(at + HOUR)
  expect(await posted('Try later')).toBe(1)
  expect(await row(id)).toMatchObject({ status: 'done' })
})

test('a failed message is sent now by the hub\'s own clock, once however often it is asked', async () => {
  const id = await failed('Now please')
  const seen = (await row(id))!, expect_ = { status: seen.status, next_at: null, last_run_at: seen.last_run_at }
  const now = (json = {}) => owner.fetch(`/client/schedules/${id}`, { method: 'PATCH', json: { at: 'now', expect: expect_, ...json } })
  const answers = await Promise.all([now(), now(), now()])
  expect(answers.map((r) => r.status).filter((s) => s === 200)).toHaveLength(1)
  await vi.waitFor(async () => expect(await posted('Now please')).toBe(1), 5000)
  await t.hub.schedules.runDue(Date.now() + HOUR)
  expect(await posted('Now please')).toBe(1)
})

test('a send that reached the chat before something failed counts as sent, and cannot be moved', async () => {
  const s = await make({ kind: 'message', content: 'Arrived', at: Date.now() + HOUR })
  const spy = refuse(true)
  await t.hub.schedules.runDue(s.next_at)
  spy.mockRestore()
  expect(await posted('Arrived')).toBe(1)
  expect(await row(s.id)).toMatchObject({ status: 'done', last_result: expect.stringMatching(/^posted \d+$/) })
  expect((await move(s.id, Date.now() + 2 * HOUR)).status).toBe(404)
})

test('the same words sent by hand do not stand for the failed one: it moves, and is sent once', async () => {
  const id = await failed('continue')
  await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'continue' } })
  const at = Date.now() + 2 * HOUR
  expect((await move(id, at)).status).toBe(200)
  await t.hub.schedules.runDue(at)
  await t.hub.schedules.runDue(at + HOUR)
  expect(await posted('continue')).toBe(2)
})

test('a failed row whose send did arrive is refused by that send\'s own receipt', async () => {
  const s = await make({ kind: 'message', content: 'Arrived late', at: Date.now() + HOUR })
  await t.hub.schedules.runDue(s.next_at)
  await t.hub.store.db.execute({ sql: "UPDATE schedules SET status = 'failed', due_at = ?, last_result = 'disk I/O error' WHERE id = ?", args: [s.next_at, s.id] })
  const res = await move(s.id, Date.now() + 2 * HOUR)
  expect([res.status, (await res.json() as { error: string }).error]).toEqual([409, 'This message has already been posted.'])
  await t.hub.schedules.runDue(Date.now() + 48 * HOUR)
  expect(await posted('Arrived late')).toBe(1)
  expect((await drop(s.id)).status).toBe(200)
})

test('a row an older hub marked failed may have been sent: only the person can send it again', async () => {
  const id = await failed('Old failure')
  await t.hub.store.db.execute({ sql: 'UPDATE schedules SET due_at = NULL WHERE id = ?', args: [id] })
  const at = Date.now() + 2 * HOUR, res = await move(id, at)
  expect([res.status, await res.json()]).toEqual([409, { error: 'This message may have been sent.', reason: 'may_have_sent' }])
  expect(await row(id)).toMatchObject({ status: 'failed', next_at: null })
  expect((await move(id, at, { may_have_sent: true })).status).toBe(200)
  await t.hub.schedules.runDue(at)
  expect(await posted('Old failure')).toBe(1)
})

test('a new time asked for while the message is being sent waits for that send, and is refused', async () => {
  const s = await make({ kind: 'message', content: 'Under way', at: Date.now() + HOUR })
  const send = t.hub.api.postMessage.bind(t.hub.api), begun = Promise.withResolvers<void>(), go = Promise.withResolvers<void>()
  vi.spyOn(t.hub.api, 'postMessage').mockImplementationOnce(async (...args) => {
    begun.resolve()
    await go.promise
    return send(...args)
  })
  const run = t.hub.schedules.runDue(s.next_at)
  await begun.promise
  const asked = move(s.id, Date.now() + 2 * HOUR)
  await new Promise((resolve) => setTimeout(resolve, 200))
  go.resolve()
  await run
  expect((await asked).status).toBe(404)
  await t.hub.schedules.runDue(Date.now() + 48 * HOUR)
  expect(await posted('Under way')).toBe(1)
})

test('a message sent just before the hub stopped is not sent again by moving it', async () => {
  const s = await make({ kind: 'message', content: 'Before the stop', at: Date.now() + HOUR })
  await t.hub.schedules.runDue(s.next_at)
  // As the row stood when the hub stopped between the send and its result.
  await t.hub.store.db.execute({ sql: "UPDATE schedules SET status = 'pending', next_at = ?, last_run_at = NULL, last_result = NULL WHERE id = ?", args: [s.next_at, s.id] })
  expect((await move(s.id, Date.now() + 2 * HOUR)).status).toBe(409)
  await t.hub.schedules.runDue(Date.now() + 48 * HOUR)
  expect(await posted('Before the stop')).toBe(1)
  expect(await row(s.id)).toMatchObject({ status: 'done' })
})

test('a failed reminder can be done or set for later, and an action from a screen that is behind is refused', async () => {
  const fail = async (content: string) => {
    const r = await make({ kind: 'reminder', content, at: Date.now() + HOUR })
    vi.spyOn(t.hub.access, 'listed').mockResolvedValueOnce(false)
    await t.hub.schedules.runDue(r.next_at)
    const now = (await row(r.id))!
    expect(now).toMatchObject({ status: 'failed', last_result: 'The channel is no longer visible' })
    return now
  }
  const done = await fail('Done')
  expect((await drop(done.id, { expect: { status: done.status, next_at: null, last_run_at: done.last_run_at } })).status).toBe(200)
  const later = await fail('Later'), at = Date.now() + 2 * HOUR
  const seen = { expect: { status: later.status, next_at: null, last_run_at: later.last_run_at } }
  expect((await move(later.id, at, seen)).status).toBe(200)
  const behind = await move(later.id, at + HOUR, seen)
  expect(behind.status).toBe(409)
  expect(await row(later.id)).toMatchObject({ status: 'pending', next_at: at })
})

const words = (id: string, content: string, was?: string) => owner.fetch(`/client/schedules/${id}`, { method: 'PATCH', json: { content, ...(was !== undefined && { was }) } })

test('new words for a waiting message are what is sent, at the same time', async () => {
  const s = await make({ kind: 'message', content: 'Frist draft', at: Date.now() + HOUR })
  const res = await words(s.id, 'First draft', 'Frist draft')
  expect([res.status, await res.json()]).toMatchObject([200, { content: 'First draft', status: 'pending', next_at: s.next_at }])
  await t.hub.schedules.runDue(s.next_at)
  expect([await posted('Frist draft'), await posted('First draft')]).toEqual([0, 1])
  // It is in the chat now, and edited there.
  expect((await words(s.id, 'Too late', 'First draft')).status).toBe(404)
})

test('a repeat takes new words for the times to come, and a failed message keeps waiting for its person', async () => {
  const s = await make({ kind: 'message', content: 'Old numbers', cron: '0 9 * * 1' })
  await t.hub.schedules.runDue(s.next_at)
  expect((await words(s.id, 'New numbers', 'Old numbers')).status).toBe(200)
  await t.hub.schedules.runDue(s.next_at + 7 * 24 * HOUR)
  expect([await posted('Old numbers'), await posted('New numbers')]).toEqual([1, 1])
  await drop(s.id)
  const id = await failed('Wrong words')
  expect((await words(id, 'Right words', 'Wrong words')).status).toBe(200)
  await t.hub.schedules.runDue(Date.now() + 48 * HOUR)
  expect(await posted('Right words')).toBe(0)
  expect(await row(id)).toMatchObject({ status: 'failed', content: 'Right words' })
})

test('words changed on another device meanwhile are not lost, and empty ones or a stranger\'s are refused', async () => {
  const s = await make({ kind: 'message', content: 'One', at: Date.now() + HOUR })
  expect((await words(s.id, 'Two', 'One')).status).toBe(200)
  const res = await words(s.id, 'Three', 'One')
  expect([res.status, ((await res.json()) as { schedule: unknown }).schedule]).toMatchObject([409, { content: 'Two' }])
  // The same answer asked for again, its first reply lost.
  expect((await words(s.id, 'Two', 'One')).status).toBe(200)
  expect((await words(s.id, '  ', 'Two')).status).toBe(400)
  const reminder = await make({ kind: 'reminder', content: 'Note', at: Date.now() + HOUR })
  expect((await words(reminder.id, 'Other', 'Note')).status).toBe(404)
  await t.hub.store.db.execute({ sql: "UPDATE schedules SET user_id = 'someone' WHERE id = ?", args: [s.id] })
  expect((await words(s.id, 'Mine', 'Two')).status).toBe(404)
})

test('new words saved while the message is being sent are refused, and the old ones were sent once', async () => {
  const s = await make({ kind: 'message', content: 'Going out', at: Date.now() + HOUR })
  const send = t.hub.api.postMessage.bind(t.hub.api), begun = Promise.withResolvers<void>(), go = Promise.withResolvers<void>()
  vi.spyOn(t.hub.api, 'postMessage').mockImplementationOnce(async (...args) => {
    begun.resolve()
    await go.promise
    return send(...args)
  })
  const run = t.hub.schedules.runDue(s.next_at)
  await begun.promise
  const asked = words(s.id, 'Changed my mind', 'Going out')
  await new Promise((resolve) => setTimeout(resolve, 200))
  go.resolve()
  await run
  expect((await asked).status).toBe(404)
  expect([await posted('Going out'), await posted('Changed my mind')]).toEqual([1, 0])
})

// The write that says what came of a send is refused, as by a full disk: the row still waits, at a time that is past.
async function unrecorded(at: number, restarted: boolean) {
  const db = t.hub.store.db, batch = db.batch.bind(db)
  const spy = vi.spyOn(db, 'batch').mockImplementation((statements, ...rest) => {
    const [first] = statements
    if (typeof first === 'object' && first.sql.startsWith('UPDATE schedules SET status = ?')) return Promise.reject(new Error('database or disk is full'))
    return batch(statements, ...rest)
  })
  await expect(t.hub.schedules.runDue(at)).rejects.toThrow('could not be run or recorded')
  spy.mockRestore()
  if (restarted) (t.hub.schedules as unknown as { unrecorded: Map<string, unknown> }).unrecorded.clear()
}

test.each([false, true])('new words for a message that was sent and not yet recorded as sent are refused (hub restarted: %s)', async (restarted) => {
  const s = await make({ kind: 'message', content: `Went out ${restarted}`, at: Date.now() + HOUR })
  await unrecorded(s.next_at, restarted)
  expect((await words(s.id, `New ${restarted}`, `Went out ${restarted}`)).status).toBe(409)
  await t.hub.schedules.runDue(s.next_at)
  expect([await posted(`Went out ${restarted}`), await posted(`New ${restarted}`)]).toEqual([1, 0])
  expect(await row(s.id)).toMatchObject({ status: 'done', content: `Went out ${restarted}` })
})

test.each([false, true])('for a repeat they are for the next time, not for the one that went out (hub restarted: %s)', async (restarted) => {
  const old = `Weekly ${restarted}`, fresh = `Weekly, new ${restarted}`
  const s = await make({ kind: 'message', content: old, cron: '0 9 * * 2' })
  await unrecorded(s.next_at, restarted)
  expect((await words(s.id, fresh, old)).status).toBe(200)
  await t.hub.schedules.runDue(s.next_at)
  expect([await posted(old), await posted(fresh)]).toEqual([1, 0])
  await t.hub.schedules.runDue(s.next_at + 7 * 24 * HOUR)
  expect([await posted(old), await posted(fresh)]).toEqual([1, 1])
  await drop(s.id)
})
