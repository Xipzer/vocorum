import { expect, test, vi } from 'vitest'
import { matchesSchedule } from '../web/src/schedule-receipt.ts'
import { pairedDevice, startTestHub } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { nextCron, type Schedule } from '../src/schedules.ts'

test('a schedule asked for again after a lost answer is the one already made, also while the first is on its way and once it was sent', async () => {
  const t = await startTestHub()
  const demo = await startDemoBot(t.hub)
  const send = vi.spyOn(t.hub.api, 'postMessage').mockResolvedValue({ id: '90001' } as never)
  try {
    const owner = await pairedDevice(t.hub, 'schedule attempt')
    expect((await owner.json('/client/state')).features).toContain('schedule-attempts')
    const at = Date.now() + 120_000
    const create = (body: object) => owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: demo.thread.id, content: 'Once', at, ...body } })
    const all = async () => (await owner.json('/client/schedules')).schedules
    const [one, two] = await Promise.all([create({ attempt: 'a' }), create({ attempt: 'a' })])
    expect([two.id, (await create({ attempt: 'a' })).id]).toEqual([one.id, one.id])
    expect(await all()).toHaveLength(1)
    // Something else under the same id is refused; the same words under another id are a second message.
    expect((await owner.fetch('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: demo.thread.id, content: 'Other', at, attempt: 'a' } })).status).toBe(409)
    expect((await create({ attempt: 'b' })).id).not.toBe(one.id)
    const [first, again] = [await create({ kind: 'reminder', attempt: 'c' }), await create({ kind: 'reminder', attempt: 'c' })]
    expect(again.id).toBe(first.id)
    await t.hub.schedules.runDue(at + 11)
    expect(await create({ attempt: 'a' })).toMatchObject({ id: one.id, status: 'done' })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at + 90_000)
    expect(await create({ attempt: 'a' })).toMatchObject({ id: one.id, status: 'done' })
    expect((await owner.fetch('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: demo.thread.id, content: 'Late', at, attempt: 'd' } })).status).toBe(400)
    clock.mockRestore()
    expect(send).toHaveBeenCalledTimes(2)
  } finally {
    await demo.stop()
    await t.cleanup()
    send.mockRestore()
  }
}, 60_000)

test('the local Hub returns the stored schedule, including defaults, time zone and delivery', async () => {
  const t = await startTestHub()
  const demo = await startDemoBot(t.hub)
  // Exercise the scheduler and its stored result without posting any message.
  const send = vi.spyOn(t.hub.api, 'postMessage').mockResolvedValue({ id: '90001' } as never)
  try {
    const owner = await pairedDevice(t.hub, 'schedule receipt')
    const viewer = t.hub.options.config.ownerUserId
    const at = Date.now() + 120_000
    const base = { kind: 'message' as const, channel_id: demo.thread.id, content: '  One\nTwo  ' }
    const create = async (body: object): Promise<Schedule> => owner.json('/client/schedules', { method: 'POST', json: body })
    const once = await create({ ...base, at })
    expect(once).toMatchObject({ ...base, user_id: viewer, status: 'pending', flags: 0, delivery: null, cron: null, zone: null, next_at: at, message_id: null, last_run_at: null, last_result: null })
    expect(matchesSchedule({ ...base, at }, viewer, once)).toBe(true)
    expect(once.id).toMatch(/\S/)
    expect(Number.isSafeInteger(once.created_at)).toBe(true)
    expect(once).not.toHaveProperty('at')
    await t.hub.schedules.runDue(at + 11)
    const done = (await owner.json('/client/schedules')).schedules.find((s: Schedule) => s.id === once.id)
    // A create also carries the person's list revision, which is no part of the stored row.
    const { revision: _, revision_epoch: __, ...row } = once as Schedule & { revision?: number; revision_epoch?: string }
    expect(done).toMatchObject({ ...row, status: 'done', next_at: null, last_run_at: at + 11, last_result: 'posted 90001' })
    expect(matchesSchedule({ ...base, at }, viewer, done)).toBe(false)
    const queued = await create({ ...base, at, flags: 4096 | 64, delivery: 'queue', zone: 'Europe/London' })
    expect(queued).toMatchObject({ ...base, next_at: at, flags: 4096, delivery: 'queue', zone: null, user_id: viewer })
    expect(matchesSchedule({ ...base, at, flags: 4096 | 64, delivery: 'queue' }, viewer, queued)).toBe(true)
    const cron = '12 9 * * 1', zone = 'Asia/Tokyo'
    const repeat = await create({ ...base, cron: ` ${cron} `, zone, delivery: 'fork' })
    expect(repeat).toMatchObject({ ...base, cron, zone, flags: 0, delivery: 'fork', next_at: nextCron(cron, repeat.created_at, zone) })
    const request = { ...base, cron: ` ${cron} `, zone, delivery: 'fork' as const }
    expect(matchesSchedule(request, viewer, repeat)).toBe(true)
    for (const changed of [
      { id: '' }, { id: ' ' }, { id: 42 }, { kind: 'reminder' }, { user_id: 'different' }, { channel_id: 'other' },
      { content: base.content.trim() }, { flags: 4096 }, { delivery: 'queue' }, { message_id: '987' },
      { status: 'failed' }, { status: 'done' }, { status: 'cancelled' }, { status: 'dismissed' }, { status: 'other' },
      { last_run_at: at }, { last_result: 'prior' }, { next_at: null }, { next_at: at + 1 }, { created_at: NaN },
    ]) {
      expect(matchesSchedule({ ...base, at }, viewer, { ...once, ...changed } as Schedule)).toBe(false)
      expect(matchesSchedule(request, viewer, { ...repeat, ...changed } as Schedule)).toBe(false)
    }
    for (const key of Object.keys(row)) {
      const partial = { ...once }
      Reflect.deleteProperty(partial, key)
      expect(matchesSchedule({ ...base, at }, viewer, partial)).toBe(false)
    }
    expect(matchesSchedule({ ...base, at }, viewer, { ...once, zone })).toBe(false)
    expect(matchesSchedule({ ...base, at }, viewer, { ...once, cron })).toBe(false)
    expect(matchesSchedule(request, viewer, { ...repeat, zone: 'UTC' })).toBe(false)
    expect(matchesSchedule(request, viewer, { ...repeat, cron: '10 9 * * 1' })).toBe(false)
    expect(matchesSchedule(request, viewer, { ...repeat, next_at: repeat.next_at! + 604_800_000 })).toBe(false)
    expect(matchesSchedule({ ...base, at }, viewer, queued)).toBe(false)
    // The Hub accepts a slightly overdue one-off. The timer may run
    // before we read it back; only a still-pending receipt retains its due time.
    const due = Date.now() - 1000
    const immediate = await create({ ...base, at: due })
    expect(['pending', 'done']).toContain(immediate.status)
    expect(matchesSchedule({ ...base, at: due }, viewer, immediate)).toBe(immediate.status === 'pending')
    await t.hub.schedules.runDue()
    const fired = (await owner.json('/client/schedules')).schedules.find((s: Schedule) => s.id === immediate.id)
    expect(fired).toMatchObject({ status: 'done', next_at: null, last_result: 'posted 90001' })
    expect(matchesSchedule({ ...base, at: due }, viewer, fired)).toBe(false)
    expect(send).toHaveBeenCalledTimes(2)
  } finally {
    await demo.stop()
    await t.cleanup()
    send.mockRestore()
  }
}, 60_000)
