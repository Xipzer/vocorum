// The page's side of mention-counted-once.test.ts: what a state has counted is not added again. The real store, the api held by hand.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, type HubStateIn } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const me = { id: '31', username: 'Owner' }
const state = { input_guild_id: '12', bot: { id: '20' }, me, device: { id: '54' }, users: [me], guilds: [{ id: '12' }], guild: { id: '12' }, hub_owner: false,
  channels: [{ id: '71', guild_id: '12', type: 0 }], threads: [], features: [], roles: {}, read: {}, mentions: {}, lasts: {} } as unknown as HubStateIn
beforeEach(async () => {
  class StorageCopy {
    [key: string]: unknown
    getItem(key: string) { return Object.hasOwn(this, key) ? String(this[key]) : null }
    setItem(key: string, value: string) { this[key] = String(value) }
    removeItem(key: string) { delete this[key] }
  }
  vi.stubGlobal('localStorage', new StorageCopy())
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const quiet = api as unknown as Record<string, () => Promise<unknown>>
  for (const name of ['inbox', 'markUnread', 'schedules', 'routines', 'requests', 'markRead'])
    if (typeof quiet[name] === 'function') vi.spyOn(quiet, name).mockResolvedValue({})
  vi.spyOn(api, 'overview').mockResolvedValue({ machines: [], sessions: [] } as never)
  vi.spyOn(api, 'bookmarks').mockResolvedValue({ bookmarks: [] })
  vi.spyOn(api, 'state').mockResolvedValue(structuredClone(state))
  store.setOnline(true)
  await store.loadState()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})


const NOW = Date.now()
const at = (ms: number) => String((BigInt(NOW + ms) - 1420070400000n) << 22n)
const tell = (id: string) => (store as unknown as { applyEvent(t: string, d: unknown): void }).applyEvent('MESSAGE_CREATE', { id, channel_id: '71', type: 0, content: '<@31> look', author: { id: '9', username: 'Agent' }, mentions: [], attachments: [], embeds: [], timestamp: new Date(NOW).toISOString() })
const answer = (last: string, mentions: number, just: string[] = []) => ({ ...structuredClone(state), mentions_just_counted: just, channels: [{ id: '71', guild_id: '12', type: 0, last_message_id: last }], read: { '71': at(-60_000) }, mentions: { '71': mentions } }) as unknown as HubStateIn

test('a mention the state has counted is not counted again when it is told after it, the next one is', async () => {
  vi.mocked(api.state).mockResolvedValue(answer(at(0), 1, [at(0)]))
  await store.loadState()
  tell(at(0))
  expect(store.data.mentions['71']).toBe(1)
  tell(at(10))
  expect(store.data.mentions['71']).toBe(2)
})

test('one told while the state is on its way counts once, in the answer or after it', async () => {
  for (const [told, last, counted] of [[at(20), at(20), 1], [at(30), at(-20), 0]] as const) {
    const reply = Promise.withResolvers<HubStateIn>()
    vi.mocked(api.state).mockReturnValueOnce(reply.promise as never)
    const loaded = store.loadState()
    await Promise.resolve()
    tell(told)
    reply.resolve(answer(last, counted))
    await loaded
    expect([store.lasts['71'], store.data.mentions['71']]).toEqual([told, 1])
  }
})

// From Discord: its picture was still on its way here as a later message came.
test('one written after the state, with an older id than its newest message, is counted', async () => {
  vi.mocked(api.state).mockResolvedValue(answer(at(0), 0))
  await store.loadState()
  tell(at(-10))
  expect(store.data.mentions['71']).toBe(1)
})

// A hub so new that he has read nothing there yet.
test('on a new hub only the first state starts him with nothing unread: a mention after it stays when the state is read again', async () => {
  const fresh = (last: string, mentions: number) => ({ ...answer(last, mentions), me: { id: '32' }, read: {} }) as unknown as HubStateIn
  vi.mocked(api.state).mockResolvedValue({ ...fresh(at(-5000), 0), channels: [{ id: '71', guild_id: '12', type: 0 }] } as unknown as HubStateIn)
  await store.loadState()
  vi.mocked(api.state).mockResolvedValue(fresh(at(0), 1))
  await store.loadState()
  expect(store.data.mentions['71']).toBe(1)
})
