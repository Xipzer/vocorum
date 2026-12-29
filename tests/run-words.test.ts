// How a run that stopped reads outside its chat: its cause in a few words, never the provider's own (src/run-words.ts).
// And a message whose words are only inside its components, a table's or a callout's: those (src/message-words.ts).
import { MessageFlags } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { PushPayload } from '../src/notifications.ts'
import { messagePreview } from '../src/preview-text.ts'
import { runWords } from '../src/run-words.ts'
import { startDemoBot } from './demo-bot.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'
import { plainText } from '../src/sessions.ts'

const control = (...causes: string[]) => [{ type: 1, components: causes.map((c) => ({ type: 2, style: 1, label: 'Resume', custom_id: `run-resume:a7:${c}` })) }]
const raw = '-# ✗ ECONNREFUSED: sample provider detail'

test('a cause in a few words; a retry with its time; everything else as it is', () => {
  expect(runWords(control('network'), raw)).toBe('The connection failed.')
  expect(runWords(control('model:openai/gpt-5.2', 'account'), raw)).toBe('Out of credit or at its limit.')
  expect(runWords(control('wait'), '-# retrying in 58h 39m, at 4 Dec 12:05 UTC (attempt 2): sample')).toBe('Trying again in 58h 39m (attempt 2).')
  expect(runWords(control('wait'), '-# retrying <t:1766400000:R>, at <t:1766400000:t> (attempt 2): sample')).toBe('Trying again <t:1766400000:f> (attempt 2).')
  for (const c of [undefined, null, [], '[]', '{broken run-resume:', control('later'), [{ type: 1, components: [{ type: 2, custom_id: 'other' }] }]]) expect(runWords(c, raw)).toBe(raw)
  expect(messagePreview({ id: '1', authorId: '2', content: raw, attachments: '[]', components: JSON.stringify(control('login')), extra: null }).content).toBe('The model’s login expired.')
})

const box = (...texts: string[]) => ({ type: 17, components: texts.map((content) => ({ type: 10, content })) })

test('a message without a text of its own says what stands inside its components; a covered box says only that it is one', () => {
  const table = [box('## Left out', '901: a comma'), { type: 9, components: [{ type: 10, content: '902: no date' }], accessory: { type: 2, style: 2, label: 'Open', custom_id: 'open' } }]
  for (const components of [table, JSON.stringify(table)]) {
    expect(runWords(components, '')).toBe('## Left out\n901: a comma\n902: no date')
    expect(runWords(components, 'Two rows:')).toBe('Two rows:')
  }
  expect(messagePreview({ id: '1', authorId: '2', content: '', attachments: '[]', components: JSON.stringify(table), extra: null }).content).toBe('## Left out\n901: a comma\n902: no date')
  expect(runWords([{ ...box('901: a comma'), spoiler: true }], '')).toBe('Spoiler')
  // Each text's spoilers are its own: a lone mark in another, or a code mark left open there, uncovers none.
  for (const lone of ['open || shut', '```', '`']) for (const texts of [[lone, '||901: a comma||'], [lone, '||901: a comma||', lone]]) {
    const said = plainText(messagePreview({ id: '1', authorId: '2', content: '', attachments: '[]', components: JSON.stringify([box(...texts)]), extra: null }).content)
    expect(said, JSON.stringify(texts)).not.toContain('901')
  }
  const picture = [{ type: 12, items: [{ media: { url: 'https://example.com/a.png' } }] }]
  for (const none of [undefined, null, [], '[]', '{broken', control('later'), picture, [box(' ')]]) expect(runWords(none, '')).toBe('')
})

let t: Awaited<ReturnType<typeof startTestHub>>, demo: Awaited<ReturnType<typeof startDemoBot>>, owner: TestDevice
const notices: PushPayload[] = []
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  demo = await startDemoBot(t.hub)
  owner = await pairedDevice(t.hub)
  await t.hub.notifications.flush()
  vi.spyOn(t.hub.events, 'notifyApps').mockImplementation((payload) => { notices.push(payload as PushPayload); return new Set<string>() })
})
afterAll(async () => { vi.restoreAllMocks(); await demo?.stop(); await t?.cleanup() })

test('an alert is still sent for a name in the message itself, and says the cause; the message keeps its words', async () => {
  const content = `${raw} <@${t.config.ownerUserId}>`
  const m = await demo.website.send({ content, components: control('network') } as never)
  await t.hub.notifications.flush()
  expect(notices.filter((n) => n.message_id === m.id)).toEqual([expect.objectContaining({ kind: 'mention', body: 'The connection failed.' })])
  expect(await t.hub.twin.prisma.message.findUnique({ where: { id: m.id } })).toMatchObject({ content })
})

test('a reminder about it says the cause in the list and when it is due', async () => {
  const m = await demo.website.send({ content: raw, components: control('blocked') } as never)
  const r = await owner.json('/client/reminders', { method: 'POST', json: { channel_id: demo.website.id, message_id: m.id, at: Date.now() + 3_600_000 } })
  const row = (await owner.json('/client/schedules')).schedules.find((s: { id: string }) => s.id === r.id)
  expect(row.message.content).toBe('The provider blocked the reply.')
  await t.hub.schedules.runDue(r.at)
  expect(notices.filter((n) => n.message_id === m.id && n.kind === 'reminder').map((n) => n.body)).toEqual(['The provider blocked the reply.'])
})

test('the newest message of a thread and its state say the cause, and an error that names him asks nothing', async () => {
  const thread = await demo.kimaki.threads.create({ name: 'Stopped run' })
  await t.hub.twin.simulateUserMessage({ channelId: thread.id, userId: t.config.ownerUserId, content: 'Go on' })
  await thread.send({ content: `${raw} <@${t.config.ownerUserId}>`, components: control('account') } as never)
  const state = await owner.json('/client/state')
  expect(state.threads.find((c: { id: string }) => c.id === thread.id).last_message.content).toBe('Out of credit or at its limit.')
  await expect.poll(() => t.hub.sessions.summaryOf(thread.id)).toMatchObject({ state: 'failed', error: 'Out of credit or at its limit.' })
})

test('a covered text after a lone mark is not shown in an alert or a search result', async () => {
  const m = await demo.kimaki.send({ flags: MessageFlags.IsComponentsV2, components: [box(`<@${t.config.ownerUserId}> lighthouse, open || shut`, '||901: a comma||')] } as never)
  await t.hub.notifications.flush()
  const alerts = notices.filter((n) => n.message_id === m.id).map((n) => n.body)
  const found = (await owner.json('/client/search?q=lighthouse')).results.map((r: { snippet: string }) => r.snippet)
  expect([alerts.length, found.length]).toEqual([1, 1])
  for (const said of [...alerts, ...found]) expect.soft(said).not.toContain('901')
})

test('a table is said on its thread\'s card, in the list of reminders and when one is due', async () => {
  const thread = await demo.kimaki.threads.create({ name: 'Rows left out' })
  const m = await thread.send({ flags: MessageFlags.IsComponentsV2, components: [box('901: a comma')] } as never)
  const state = await owner.json('/client/state')
  expect.soft(state.threads.find((c: { id: string }) => c.id === thread.id).last_message).toMatchObject({ id: m.id, content: '901: a comma' })
  const r = await owner.json('/client/reminders', { method: 'POST', json: { channel_id: thread.id, message_id: m.id, at: Date.now() + 3_600_000 } })
  const row = (await owner.json('/client/schedules')).schedules.find((s: { id: string }) => s.id === r.id)
  expect.soft(row.message.content).toBe('901: a comma')
  await t.hub.schedules.runDue(r.at)
  expect.soft(notices.filter((n) => n.message_id === m.id && n.kind === 'reminder').map((n) => n.body)).toEqual(['901: a comma'])
})
