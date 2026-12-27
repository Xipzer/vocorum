// A message with files can be scheduled: the hub keeps which ones and sends them with it, whichever
// of his devices they came from. Nobody can schedule a file somebody else sent up.

import { expect, test } from 'vitest'
import type { Schedule } from '../src/schedules.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const upload = async (device: TestDevice, name: string): Promise<string> =>
  (await device.json('/client/uploads', { method: 'POST', headers: { 'content-type': 'text/plain', 'x-filename': name }, body: Buffer.from(name) })).id

test('the files go with the message at its time, once, and again with each repeat', async () => {
  const t = await startTestHub()
  try {
    const phone = await pairedDevice(t.hub, 'phone'), ipad = await pairedDevice(t.hub, 'iPad')
    const { device: sam } = await memberDevice(t.hub, 'sam')
    const general = (await phone.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id as string
    const posted = async () => (await phone.json(`/client/channels/${general}/messages`)).messages as Array<{ content: string; attachments: Array<{ id: string; filename: string; description?: string }> }>
    const schedule = (device: TestDevice, body: object) => device.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general, content: '', at: Date.now() + 60_000, ...body } })

    expect((await phone.json('/client/state')).features).toContain('schedule-files')
    const [plan, list] = [await upload(phone, 'plan.txt'), await upload(phone, 'SPOILER_list.txt')]
    const files = [{ id: plan, filename: 'plan.txt', description: 'The plan' }, { id: list, filename: 'SPOILER_list.txt' }]

    // No words are needed beside a file. The row says which files; his other device reads the same.
    const first: Schedule = await schedule(phone, { attachmentIds: [plan, list], descriptions: { [plan]: ' The plan ' } })
    expect(first).toMatchObject({ content: '', files })
    expect((await ipad.json('/client/schedules')).schedules[0]).toMatchObject({ id: first.id, files })
    await t.hub.schedules.runDue(first.next_at! + 1)
    await t.hub.schedules.runDue(first.next_at! + 2)
    expect((await posted()).map((m) => m.attachments.map((a) => [a.id, a.filename, a.description]))).toEqual([[[plan, 'plan.txt', 'The plan'], [list, 'SPOILER_list.txt', undefined]]])

    // Cancelled on the phone and scheduled again on the iPad: the same file. A repeat takes it every time.
    const daily: Schedule = await schedule(ipad, { content: 'Every day', cron: '0 9 * * *', attachmentIds: [plan] })
    await t.hub.schedules.runDue(daily.next_at!)
    const [again] = (await phone.json('/client/schedules')).schedules.filter((s: Schedule) => s.id === daily.id) as [Schedule]
    await t.hub.schedules.runDue(again.next_at!)
    expect((await posted()).filter((m) => m.content === 'Every day').map((m) => m.attachments.map((a) => a.id))).toEqual([[plan], [plan]])

    // Its words can go while it has a file; without one they are what it is.
    const edit = (id: string) => phone.json(`/client/schedules/${id}`, { method: 'PATCH', json: { content: '' } })
    expect(await edit(daily.id)).toMatchObject({ content: '', files: [{ id: plan }] })
    const words: Schedule = await schedule(phone, { content: 'Words alone' })
    expect(words).not.toHaveProperty('files')
    await expect(edit(words.id)).rejects.toThrow('-> 400')
    await expect(schedule(phone, {})).rejects.toThrow('-> 400')

    // Asked again after a lost answer it is the one already made; with other files it is another message.
    const at = Date.now() + 60_000, once = { content: 'Once', at, attempt: 'lost', attachmentIds: [plan] }
    const made: Schedule = await schedule(phone, once)
    expect(await schedule(phone, once)).toMatchObject({ id: made.id, files: [{ id: plan }] })
    await expect(schedule(phone, { ...once, attachmentIds: [plan, list] })).rejects.toThrow('-> 409')

    // Not another person's file, nor one that is not there.
    await expect(schedule(sam, { content: 'mine now', attachmentIds: [plan] })).rejects.toThrow('Unknown attachment')
    await expect(schedule(phone, { content: 'x', attachmentIds: ['158000000000000000'] })).rejects.toThrow('Unknown attachment')
    await expect(sam.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'mine now', attachmentIds: [plan] } })).rejects.toThrow('Unknown attachment')
  } finally { await t.cleanup() }
})

test('the model picked for the thread it begins goes with the message, each time', async () => {
  const t = await startTestHub()
  try {
    const phone = await pairedDevice(t.hub, 'phone')
    const state = await phone.json('/client/state'), general = state.channels.find((c: { name: string }) => c.name === 'general').id as string
    expect(state.features).toContain('schedule-start')
    const start = { model: 'example/quick-2', variant: 'high' }
    const schedule = (body: object) => phone.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general, content: 'Later', at: Date.now() + 60_000, ...body } })
    const posted = async (content: string) => ((await phone.json(`/client/channels/${general}/messages`)).messages as Array<{ id: string; content: string; start?: object }>).filter((m) => m.content === content)

    const once: Schedule = await schedule({ start })
    expect(once).toMatchObject({ start })
    expect((await phone.json('/client/schedules')).schedules[0]).toMatchObject({ id: once.id, start })
    await t.hub.schedules.runDue(once.next_at! + 1)
    const sent = await posted('Later')
    expect(sent).toMatchObject([{ start }])

    const daily: Schedule = await schedule({ content: 'Every day', cron: '0 9 * * *', start: { model: start.model } })
    await t.hub.schedules.runDue(daily.next_at!)
    const again = (await phone.json('/client/schedules')).schedules.find((s: Schedule) => s.id === daily.id) as Schedule
    await t.hub.schedules.runDue(again.next_at!)
    expect((await posted('Every day')).map((m) => m.start)).toEqual([{ model: start.model }, { model: start.model }])

    // Asked again after a lost answer it is the one already made; on another model it is another message.
    const lost = { at: Date.now() + 60_000, attempt: 'lost' }
    const made: Schedule = await schedule({ ...lost, start })
    expect(await schedule({ ...lost, start })).toMatchObject({ id: made.id, start })
    await expect(schedule({ ...lost, start: { model: 'example/other' } })).rejects.toThrow('-> 409')

    expect(await schedule({ content: 'On its own' })).not.toHaveProperty('start')
    await expect(schedule({ start: { model: 'quick' } })).rejects.toThrow('-> 400')
    const thread = await phone.json(`/client/channels/${general}/messages/${sent[0]!.id}/threads`, { method: 'POST', json: { name: 'Begun' } })
    await expect(schedule({ channel_id: thread.id, start })).rejects.toThrow('-> 400')
  } finally { await t.cleanup() }
})
