// A thread's message count, as the Hub stamps it (count_epoch, count_revision): the highest
// revision of one Hub start wins, whichever of a state, a history card or a THREAD_COUNT frame
// brings it, and in whatever order they land. A state says its stamp once, for all its rows; an
// earlier Hub said it in each. A count frame never adds a thread or starts a read.
// An older Hub stamps nothing, and its counts apply as before.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, type ChannelIn, type HubStateIn } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

beforeEach(() => {
  class StorageCopy {
    [key: string]: unknown
    getItem(key: string) { return Object.hasOwn(this, key) ? String(this[key]) : null }
    setItem(key: string, value: string) { this[key] = String(value) }
    removeItem(key: string) { delete this[key] }
  }
  vi.stubGlobal('localStorage', new StorageCopy())
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.spyOn(api, 'inbox').mockResolvedValue({ mentions: [] })
  vi.spyOn(api, 'markUnread').mockResolvedValue({})
  vi.spyOn(api, 'overview').mockResolvedValue({ machines: [], sessions: [] })
  vi.spyOn(api, 'schedules').mockResolvedValue({ schedules: [] })
  vi.spyOn(api, 'routines').mockResolvedValue({ machines: [] })
  vi.spyOn(api, 'bookmarks').mockResolvedValue({ bookmarks: [] })
  vi.spyOn(api, 'services').mockResolvedValue({ available: false, services: [] })
  vi.spyOn(api, 'requests').mockResolvedValue({ requests: [] })
  vi.spyOn(api, 'markRead').mockResolvedValue({})
  vi.spyOn(api, 'messages')
  vi.spyOn(api, 'state')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const fresh = () => new (store.constructor as new () => typeof store)()
function hold(state: HubStateIn, target: typeof store) {
  let release!: () => void
  vi.mocked(api.state).mockReturnValueOnce(new Promise((resolve) => { release = () => resolve(structuredClone(state)) }))
  const landing = target.loadState()
  return { land: () => { release(); return landing } }
}

type Stamp = { epoch?: string; revision?: number }
const THREAD = '700', PARENT = '5'
const row = (count: number, { epoch, revision }: Stamp = {}): ChannelIn => ({
  id: THREAD, type: 11, parent_id: PARENT, guild_id: '9', message_count: count, last_message_id: '80',
  ...(epoch !== undefined && { count_epoch: epoch }), ...(revision !== undefined && { count_revision: revision }),
} as ChannelIn)
const state = (threads: ChannelIn[], user = '1') => ({
  bot: { id: '3' }, me: { id: user }, device: { id: '4' }, hub_owner: true,
  channels: [{ id: PARENT, type: 0, guild_id: '9' }], threads, read: {}, mentions: {}, guilds: [],
} as unknown as HubStateIn)
const counted = (s: typeof store, id = THREAD) => s.messageCount(id)
const frame = (count: number, epoch: string, revision: number, id = THREAD) =>
  ({ id, guild_id: '9', parent_id: PARENT, message_count: count, count_epoch: epoch, count_revision: revision })

test('a state read before the second reply does not lower the count that reply raised (19t)', async () => {
  const s = fresh()
  await hold(state([row(1, { epoch: 'a', revision: 1 })]), s).land()
  const older = hold(state([row(1, { epoch: 'a', revision: 1 })]), s)
  s.apply('MESSAGE_CREATE', { id: '81', channel_id: THREAD, author: { id: '2' }, content: 'Second reply', timestamp: new Date().toISOString() })
  s.apply('THREAD_COUNT', frame(2, 'a', 2))
  s.apply('MESSAGE_UPDATE', { id: '81', channel_id: THREAD, author: { id: '2' }, content: 'Second reply, edited', edited_timestamp: new Date().toISOString() })
  expect(counted(s)).toBe(2)
  await older.land()
  expect(counted(s)).toBe(2)
})

test('a later frame with an older revision does not lower a newer state', async () => {
  const s = fresh()
  await hold(state([row(3, { epoch: 'a', revision: 3 })]), s).land()
  s.apply('THREAD_COUNT', frame(2, 'a', 2))
  expect(counted(s)).toBe(3)
  s.apply('THREAD_COUNT', frame(3, 'a', 3))
  expect(counted(s)).toBe(3)
  s.apply('THREAD_COUNT', frame(1, 'a', 4))
  expect(counted(s)).toBe(1)
})

test('a new Hub start is a new epoch: its count applies, and its own revisions order from there', async () => {
  const s = fresh()
  await hold(state([row(5, { epoch: 'a', revision: 9 })]), s).land()
  s.apply('THREAD_COUNT', frame(6, 'b', 1))
  expect(counted(s)).toBe(6)
  await hold(state([row(6, { epoch: 'b', revision: 1 })]), s).land()
  s.apply('THREAD_COUNT', frame(4, 'b', 0))
  expect(counted(s)).toBe(6)
})

test('a state that says its stamp once orders every row of it', async () => {
  const s = fresh(), other = { ...row(8), id: '702' }
  const read = (count: number, revision: number, epoch = 'a') => hold({ ...state([row(count), other]), thread_counts: { epoch, revision } } as HubStateIn, s)
  await read(1, 5).land()
  const older = read(1, 5)
  s.apply('THREAD_COUNT', frame(2, 'a', 6))
  await older.land()
  expect(counted(s)).toBe(2)
  // Raised before the state was read, and told after it.
  await read(3, 9).land()
  s.apply('THREAD_COUNT', frame(2, 'a', 7))
  expect(counted(s)).toBe(3)
  s.apply('THREAD_COUNT', frame(7, 'a', 8, '702'))
  expect(counted(s, '702')).toBe(8)
  s.apply('THREAD_COUNT', frame(9, 'a', 10, '702'))
  expect(counted(s, '702')).toBe(9)
  s.apply('THREAD_UPDATE', { ...row(1), name: 'Renamed' })
  expect(counted(s)).toBe(3)
  // Another start of the Hub counts from 0 again.
  await read(2, 0, 'b').land()
  expect(counted(s)).toBe(2)
  s.apply('THREAD_COUNT', frame(4, 'b', 1))
  expect(counted(s)).toBe(4)
  expect(s.data.state).not.toHaveProperty('thread_counts')
})

test('an unstamped count, a gateway thread update, cannot lower a stamped one', async () => {
  const s = fresh()
  await hold(state([row(4, { epoch: 'a', revision: 2 })]), s).land()
  s.apply('THREAD_UPDATE', { ...row(3), name: 'Renamed' })
  expect(counted(s)).toBe(4)
  expect(s.data.state?.threads.find((c) => c.id === THREAD)?.name).toBe('Renamed')
})

test('a count frame never adds a thread, and never starts a read', async () => {
  const s = fresh()
  await hold(state([row(1, { epoch: 'a', revision: 1 })]), s).land()
  vi.mocked(api.state).mockClear()
  s.apply('THREAD_COUNT', frame(7, 'a', 5, '701'))
  s.apply('THREAD_COUNT', { ...frame(2, 'a', 6), message_count: -1 })
  s.apply('THREAD_COUNT', { ...frame(2, 'a', 6), count_revision: 'seven' })
  expect(s.data.state?.threads.map((c) => c.id)).toEqual([THREAD])
  expect(counted(s)).toBe(1)
  s.apply('THREAD_COUNT', frame(2, 'a', 6))
  expect(counted(s)).toBe(2)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(api.state).not.toHaveBeenCalled()
  expect(api.messages).not.toHaveBeenCalled()
})

test('an older Hub stamps nothing: its state and thread updates set the count as before', async () => {
  const s = fresh()
  await hold(state([row(2)]), s).land()
  expect(counted(s)).toBe(2)
  s.apply('THREAD_UPDATE', row(3))
  expect(counted(s)).toBe(3)
  await hold(state([row(1)]), s).land()
  expect(counted(s)).toBe(1)
})

test('a stamped count from one Hub does not outlive a restart into an older Hub', async () => {
  const s = fresh()
  await hold(state([row(4, { epoch: 'a', revision: 8 })]), s).land()
  await hold(state([row(2)]), s).land()
  expect(counted(s)).toBe(2)
  s.apply('THREAD_UPDATE', row(3))
  expect(counted(s)).toBe(3)
})

test('another viewer starts from their own counts', async () => {
  const s = fresh()
  await hold(state([row(4, { epoch: 'a', revision: 8 })]), s).land()
  await hold(state([row(2, { epoch: 'a', revision: 3 })], '2'), s).land()
  expect(counted(s)).toBe(2)
})
