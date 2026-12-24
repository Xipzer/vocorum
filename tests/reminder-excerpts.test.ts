// A reminder shows and delivers an excerpt of the message it is about only while that message is in
// the reminder's channel and the person may read that channel's history, checked again at delivery;
// access lost while the push subscriptions are looked up stops the notice or its excerpt.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import type { PushPayload } from '../src/notifications.ts'
import { startDemoBot } from './demo-bot.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: TestDevice
const notices: Array<PushPayload & { recipient?: string }> = []
const updates: Array<{ id: string; status: string; message: unknown }> = []
const raw = 'Synthetic reply\nwith a second line'
const excerpt = 'Synthetic reply with a second line'
const send = (content = raw) => demo.website.send(content)
const at = () => Date.now() + 3_600_000
const remind = (device: TestDevice, message_id: string, note = '') =>
  device.json('/client/reminders', { method: 'POST', json: { channel_id: demo.website.id, message_id, at: at(), note } })
const row = async (device: TestDevice, id: string) =>
  (await device.json('/client/schedules')).schedules.find((s: { id: string }) => s.id === id)
const bodies = (id: string) => notices.filter(n => n.message_id === id && n.kind === 'reminder').map(n => n.body)

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  demo = await startDemoBot(t.hub)
  owner = await pairedDevice(t.hub)
  await t.hub.notifications.flush()
  vi.spyOn(t.hub.events, 'notifyApps').mockImplementation((payload, only) => {
    notices.push({ ...payload as PushPayload, recipient: only.userId })
    return new Set<string>()
  })
  const sendEvent = t.hub.events.send.bind(t.hub.events)
  vi.spyOn(t.hub.events, 'send').mockImplementation((event, data, audience) => {
    if (event === 'SCHEDULE_UPDATE') updates.push(data as typeof updates[number])
    return sendEvent(event, data, audience)
  })
})

afterAll(async () => {
  vi.restoreAllMocks()
  await demo?.stop()
  await t?.cleanup()
})

test('a no-note reminder delivers the excerpt the list shows, of the message as it is at delivery', async () => {
  const target = await send('Earlier reply')
  const r = await remind(owner, target.id)
  await target.edit(raw)
  await t.hub.schedules.runDue(r.at)
  expect(bodies(target.id)).toEqual([excerpt])
  expect(await row(owner, r.id)).toMatchObject({ content: '', status: 'done', message: { content: excerpt } })
})

test('a time in the message is told from one moment, however long the alert takes to go', async () => {
  const target = await send(`It goes on <t:${Math.floor(Date.now() / 1000) + 40}:R>`)
  const r = await remind(owner, target.id)
  const worded = t.hub.notifications.worded.bind(t.hub.notifications)
  const slow = vi.spyOn(t.hub.notifications, 'worded').mockImplementation(async (...of) => { await new Promise((go) => setTimeout(go, 1100)); return worded(...of) })
  try { await t.hub.schedules.runDue(r.at) } finally { slow.mockRestore() }
  expect(bodies(target.id)).toEqual([expect.stringMatching(/^It goes on in \d+ seconds$/)])
})

test('bot and human messages keep the 160 character limit, and a note wins', async () => {
  const content = raw.repeat(9)
  const bot = await send(content)
  const person = await t.hub.twin.simulateUserMessage({ channelId: demo.website.id, userId: t.config.ownerUserId, content })
  const expected = content.replace(/\s+/g, ' ').slice(0, 160)
  for (const target of [bot, person]) {
    const r = await remind(owner, target.id)
    await t.hub.schedules.runDue(r.at)
    expect(bodies(target.id)).toEqual([expected])
  }
  const noted = await remind(owner, bot.id, 'Read the reply')
  await t.hub.schedules.runDue(noted.at)
  expect(bodies(bot.id)).toEqual([expected, 'Read the reply'])
})

test('deleted targets expose no excerpt and keep the generic reminder', async () => {
  const target = await send()
  const r = await remind(owner, target.id)
  await target.delete()
  await t.hub.schedules.runDue(r.at)
  expect((await row(owner, r.id)).message).toBeNull()
  expect(bodies(target.id)).toEqual(['Reminder'])
})

test('old rows resolve by channel and message together, without rewriting the saved reminder', async () => {
  const target = await send()
  const when = at()
  for (const [id, channel] of [['old-match', demo.website], ['old-mismatch', demo.kimaki]] as const) {
    await t.hub.store.db.execute({
      sql: "INSERT INTO schedules (id, user_id, kind, channel_id, message_id, next_at, status, created_at) VALUES (?, ?, 'reminder', ?, ?, ?, 'pending', ?)",
      args: [id, t.config.ownerUserId, channel.id, target.id, when, Date.now()],
    })
    const saved = await row(owner, id)
    expect(saved.content).toBe('')
    if (id === 'old-match') expect(saved.message).toMatchObject({ content: excerpt })
    else expect(saved.message).toBeNull()
  }
  await t.hub.schedules.runDue(when)
  expect(bodies(target.id).sort()).toEqual(['Reminder', excerpt])
})

test.each([P.READ_MESSAGE_HISTORY, P.VIEW_CHANNEL])('a reminder respects withdrawn access (%s) on read and delivery', async deny => {
  const { userId, device } = await memberDevice(t.hub, `reader${deny}`)
  const target = await send()
  const r = await remind(device, target.id)
  expect((await row(device, r.id)).message).toBeTruthy()
  await owner.json(`/client/channels/${demo.website.id}/permissions/${userId}`, { method: 'PUT', json: { type: 1, deny: String(deny), allow: '0' } })
  await t.hub.schedules.runDue(r.at)
  const lost = deny === P.VIEW_CHANNEL
  expect(bodies(target.id)).toEqual(lost ? [] : ['Reminder'])
  expect(await row(device, r.id)).toMatchObject({ status: lost ? 'failed' : 'done', message: null })
  expect((await waitFor(() => updates.find(u => u.id === r.id && u.status !== 'pending'))).message).toBeNull()
})

test.each(['mention', 'reminder', 'excerpt', 'note'])('access changes during the delivery lookup: %s', async kind => {
  const { userId, device } = await memberDevice(t.hub, `leaving${kind}`)
  const losesChannel = kind === 'mention' || kind === 'reminder'
  const deny = losesChannel ? P.VIEW_CHANNEL : P.READ_MESSAGE_HISTORY
  await t.hub.notifications.flush()
  const lookup = vi.spyOn(t.hub.store, 'pushSubscriptions').mockImplementationOnce(async () => {
    await owner.json(`/client/channels/${demo.website.id}/permissions/${userId}`, { method: 'PUT', json: { type: 1, deny: String(deny), allow: '0' } })
    return []
  })
  try {
    if (kind === 'mention') {
      const target = await send(`${raw} <@${userId}>`)
      await t.hub.notifications.flush()
      expect(lookup).toHaveBeenCalled()
      expect(notices.filter(n => n.message_id === target.id)).toEqual([])
      return
    }
    const target = await send()
    const r = await remind(device, target.id, kind === 'note' ? 'My note' : '')
    await t.hub.schedules.runDue(r.at)
    expect(lookup).toHaveBeenCalled()
    expect(bodies(target.id)).toEqual(losesChannel ? [] : [kind === 'note' ? 'My note' : 'Reminder'])
    expect(await row(device, r.id)).toMatchObject({ status: losesChannel ? 'failed' : 'done', message: null })
  } finally { lookup.mockRestore() }
})

// The list's excerpt keeps its marks for the page to read; the notice has the words alone.
const noticed: Record<string, string> = { 'escaped marks': '||literal|| and ||literal||', 'inline code': '||literal|| and Spoiler', 'fenced code': '||literal||' }
const nearCut = 'a'.repeat(144) + ' '
test.each([
  ['ordinary', 'Read ||hidden line|| later', 'Read Spoiler later'],
  ['crossing the cut', nearCut + '||hidden line beyond the cut|| done', nearCut + 'Spoiler done'],
  ['multiline', 'Read ||hidden\nline||\n later', 'Read Spoiler later'],
  ['escaped marks', '\\|\\|literal\\|\\| and \\||literal\\||', '\\|\\|literal\\|\\| and \\||literal\\||'],
  ['inline code', '`||literal||` and ||hidden||', '`||literal||` and Spoiler'],
  ['fenced code', '```\n||literal||\n```', '``` ||literal|| ```'],
  // Discord closes a spoiler at the nearest mark, in code or after a backslash too.
  ['a mark in code inside it', '||alpha `||` bravo||', 'Spoiler` bravo||'],
  ['an escaped mark inside it', '||alpha \\|| bravo||', 'Spoiler bravo||'],
  ['a fence inside it', 'Read ||\n```\nhidden\n```\n|| later', 'Read Spoiler later'],
  ['explicit note', 'Read ||hidden|| later', 'Read Spoiler later', 'My own reminder'],
] as const)('reminder excerpts and due notices hide spoilers: %s', async (_case, content, expected, note: string = '') => {
  const target = await t.hub.twin.simulateUserMessage({ channelId: demo.website.id, userId: t.config.ownerUserId, content })
  const r = await remind(owner, target.id, note)
  const saved = await row(owner, r.id)
  const pending = await waitFor(() => updates.find(u => u.id === r.id && u.status === 'pending'))
  const moved = await owner.json(`/client/schedules/${r.id}`, { method: 'PATCH', json: { at: at() } })
  await t.hub.schedules.runDue(moved.next_at)
  const done = await waitFor(() => updates.find(u => u.id === r.id && u.status === 'done'))
  expect(saved.content).toBe(note)
  expect(await t.hub.twin.prisma.message.findUnique({ where: { id: target.id } })).toMatchObject({ content })
  expect.soft(bodies(target.id)).toEqual([note || (noticed[_case] ?? expected)])
  for (const excerpt of [saved.message, pending.message, moved.message, done.message]) expect.soft(excerpt).toMatchObject({ content: expected })
})
