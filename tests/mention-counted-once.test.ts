// A mention is counted once, whenever a device reads its state: the answer has every mention up to the newest message it
// names, and none after it; the app adds those it is told of later (store.ts). 23 December 2026: a page that opened while
// a mention landed showed the chat unread without its number.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { startDemoBot } from './demo-bot.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

type State = { mentions: Record<string, number>; mentions_just_counted: string[]; channels: Array<{ id: string; last_message_id?: string }> }
let t: Awaited<ReturnType<typeof startTestHub>>, demo: Awaited<ReturnType<typeof startDemoBot>>, me: TestDevice, room: string
const last = (s: State) => s.channels.find((c) => c.id === room)?.last_message_id
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  me = await pairedDevice(t.hub)
  demo = await startDemoBot(t.hub)
  room = demo.website.id
  await me.json('/client/read', { method: 'PUT', json: { read: { [room]: (await demo.website.send('read up to here')).id } } })
}, 55_000)
afterAll(async () => { vi.restoreAllMocks(); await demo?.stop(); await t?.cleanup() })

test('one that is written and not told yet is in the answer that names it, and in no count without a name', async () => {
  const told = Promise.withResolvers<void>(), news = (t.hub.twin as unknown as { once: { news: { turn(id: string, task: () => Promise<unknown>): Promise<unknown> } } }).once.news
  const turn = news.turn.bind(news)
  const held = vi.spyOn(news, 'turn').mockImplementation((id, task) => turn(id, async () => { await told.promise; return task() }))
  const before = (await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: room } })).lastMessageId
  const sent = demo.website.send(`<@${t.config.ownerUserId}> now`)
  const id = await waitFor(async () => { const now = (await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: room } })).lastMessageId; return now !== before && now })
  const state = await me.json<State>('/client/state')
  expect([last(state), state.mentions[room], state.mentions_just_counted]).toEqual([id, 1, [id]])
  const count = async () => (await t.hub.search.mentionCounts(t.config.ownerUserId, await t.hub.store.readState(t.config.ownerUserId), new Set([room])))[room] ?? 0
  expect(await count()).toBe(0)
  // Told while the count is on its way: the app has added it, so the count it gets after has it too.
  const search = t.hub.search as unknown as { settle(): Promise<void> }, settle = search.settle.bind(search)
  vi.spyOn(search, 'settle').mockImplementationOnce(async () => { told.resolve(); await sent; return settle() })
  expect(await count()).toBe(1)
  held.mockRestore()
  expect(await count()).toBe(1)
})

test('one that comes after the answer has its chats is not in its count', async () => {
  const counts = t.hub.search.mentionCounts.bind(t.hub.search)
  let late = ''
  vi.spyOn(t.hub.search, 'mentionCounts').mockImplementationOnce(async (...args) => {
    late = (await demo.website.send(`<@${t.config.ownerUserId}> later`)).id
    return counts(...args)
  })
  const state = await me.json<State>('/client/state')
  expect(late).not.toBe('')
  expect(last(state)).not.toBe(late)
  expect(state.mentions[room]).toBe(1)
  expect((await me.json<State>('/client/state')).mentions[room]).toBe(2)
})
