// What happens is seldom one event of the hub: a message, its thread's count, the run's state, who types no more. Those
// that come right behind each other are told to the page once, so it is drawn once; what he does himself is told at once.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, type HubStateIn } from '../web/src/api.ts'
import { afterThoseInLine } from '../web/src/in-line.ts'
import { store } from '../web/src/store.ts'

const me = { id: '31', username: 'Owner' }
const given = () => ({ input_guild_id: '12', bot: { id: '20' }, me, device: { id: '54', name: 'Phone' }, users: [me], guilds: [{ id: '12', name: 'Home' }], guild: { id: '12', name: 'Home' }, hub_owner: true,
  channels: [{ id: '71', guild_id: '12', type: 0, name: 'general', position: 0, last_message_id: '900' }],
  threads: [{ id: '81', guild_id: '12', parent_id: '71', type: 11, name: 'one', message_count: 3, count_epoch: 'a', count_revision: 1, last_message_id: '901', thread_metadata: { archived: false } }],
  private_channels: [], features: [], roles: {}, members: {}, voice_states: [], presence: {}, notifications: { settings: {} }, favourites: [], closed_dms: {}, links: {}, output: {}, read: {}, mentions: {} }) as unknown as HubStateIn

const lineRun = () => new Promise<void>((done) => afterThoseInLine(done))
let told: string[], off: Array<() => void>
beforeEach(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const quiet = api as unknown as Record<string, () => Promise<unknown>>
  for (const name of ['inbox', 'markUnread', 'schedules', 'routines', 'bookmarks', 'requests', 'markRead', 'services'])
    if (typeof quiet[name] === 'function') vi.spyOn(quiet, name).mockResolvedValue({})
  vi.spyOn(api, 'overview').mockResolvedValue({ machines: [], sessions: [] } as never)
  vi.spyOn(api, 'state').mockResolvedValue(given() as never)
  store.setOnline(true)
  await store.loadState()
  await lineRun()
  told = []
  off = [
    store.subscribe(() => told.push('all')),
    store.onSession('81', () => told.push('session')),
    store.onLast('81', () => told.push('last')),
    store.onTyping('81', () => told.push('typing')),
  ]
})
afterEach(() => {
  off.forEach((stop) => stop())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const message = (id: string) => ({ id, channel_id: '81', author: { id: '20', username: 'Bot', bot: true }, content: 'Done', timestamp: '2026-01-01T00:00:00.000Z', type: 0, attachments: [], embeds: [], components: [] })
const count = (n: number) => ({ id: '81', message_count: n, count_epoch: 'a', count_revision: n })
const state = (is: string) => ({ id: '81', state: is, machine: 'desk', title: 'one' })

test('events that come together are applied at once and told once', async () => {
  store.apply('TYPING_START', { channel_id: '81', user_id: '20' })
  store.apply('MESSAGE_CREATE', message('950'))
  store.apply('THREAD_COUNT', count(4))
  store.apply('SESSION_STATE', state('busy'))
  store.apply('SESSION_STATE', state('waiting'))
  expect(store.last('81')).toBe('950')
  expect(store.data.sessions['81']?.state).toBe('waiting')
  expect(told).toEqual([])
  await lineRun()
  expect(told.toSorted()).toEqual(['all', 'last', 'session', 'typing'])
  // A count is told to what shows it, and to nobody else.
  const counted = vi.fn()
  off.push(store.onCount('81', counted))
  store.apply('THREAD_COUNT', count(5))
  await lineRun()
  expect(counted).toHaveBeenCalledTimes(1)
  expect(told.filter((x) => x === 'all')).toHaveLength(1)
  store.apply('SESSION_STATE', state('idle'))
  await lineRun()
  expect(told.filter((x) => x === 'all')).toHaveLength(2)
})

test('a chat that turns unread is counted once, and its next message not at all', async () => {
  const before = store.marks
  store.apply('MESSAGE_CREATE', message('960'))
  await lineRun()
  expect(store.marks).toBe(before + 1)
  store.apply('MESSAGE_CREATE', message('961'))
  await lineRun()
  expect(store.marks).toBe(before + 1)
})

test('what he does himself is told at once, with what had come until then', async () => {
  store.apply('THREAD_COUNT', count(6))
  store.notice('Copied')
  expect(told).toContain('all')
  const before = told.length
  await lineRun()
  expect(told).toHaveLength(before)
})

test('a slide holds what comes until it is over', async () => {
  const release = store.hold()
  store.apply('SESSION_STATE', state('failed'))
  await lineRun()
  expect(told).toEqual([])
  release()
  expect(told.toSorted()).toEqual(['all', 'session'])
})

test('a chat without mentions, read on another device, leaves the mentions as they are', async () => {
  const { mentions } = store.data
  store.apply('MESSAGE_ACK', { channel_id: '81', message_id: store.last('81'), manual: false })
  expect(store.data.seen['81']).toBe(store.last('81'))
  expect(store.data.mentions).toBe(mentions)
})
