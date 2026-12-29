// The state a read brought is the base of the next resume (state-reader.ts) and is not copied for
// the store: copying megabytes held a phone's start. So the store never writes into it. Here every
// part of it is frozen, and an event that wrote into one would throw.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, type HubStateIn } from '../web/src/api.ts'
import { StateReader } from '../web/src/state-reader.ts'
import { afterThoseInLine } from '../web/src/in-line.ts'
import { store } from '../web/src/store.ts'
import { stateLine } from './state-line.ts'

const me = { id: '31', username: 'Owner' }, other = { id: '32', username: 'Other' }
const wire = () => ({ input_guild_id: '12', bot: { id: '20' }, me, device: { id: '54', name: 'Phone' }, users: [me, other], guilds: [{ id: '12', name: 'Home' }], guild: { id: '12', name: 'Home' }, hub_owner: true,
  channels: [{ id: '71', guild_id: '12', type: 0, name: 'general', position: 0, last_message_id: '900' }],
  threads: [{ id: '81', guild_id: '12', parent_id: '71', type: 11, name: 'one', message_count: 3, count_epoch: 'a', count_revision: 1, last_message_id: '901', thread_metadata: { archived: false } }, { id: '82', guild_id: '12', parent_id: '71', type: 11, name: 'two' }],
  private_channels: [{ id: '91', type: 1, recipients: [other] }], features: [], roles: { 12: [{ id: '12', name: 'everyone', position: 0 }] },
  members: { 12: [{ user_id: '31', roles: [], nick: null }, { user_id: '32', roles: ['5'], nick: null }] }, voice_states: [], presence: {},
  notifications: { settings: { 71: { level: 'all', muted_until: null } } }, favourites: ['81'], closed_dms: {}, links: {}, output: { 81: true }, read: { 81: '800' }, mentions: { 71: 1, 99: 2 } }) as unknown as HubStateIn

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) Object.values(Object.freeze(value)).forEach(freeze)
  return value
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const quiet = api as unknown as Record<string, () => Promise<unknown>>
  for (const name of ['inbox', 'markUnread', 'schedules', 'routines', 'bookmarks', 'requests', 'markRead', 'services'])
    if (typeof quiet[name] === 'function') vi.spyOn(quiet, name).mockResolvedValue({})
  vi.spyOn(api, 'overview').mockResolvedValue({ machines: [], sessions: [] } as never)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('a read hands over the rows it was given, without copying them', async () => {
  const reader = new StateReader(), given = wire()
  const hub = stateLine('31', '54')
  let sent: any
  const state = await reader.read(false, async since => (sent = freeze(hub.answer(given, since))))
  expect(state.threads[0]).toBe(sent.checkpoint.pieces.threads[0][1][0])
  expect(state).toEqual(given)
  expect((await reader.read(true, async since => freeze(hub.answer(given, since)))).threads[0]).toBe(state.threads[0])
})

test('the store writes into nothing it was given, at a load and at what happens after it', async () => {
  const reader = new StateReader(), given = freeze(wire()), hub = stateLine('31', '54')
  vi.spyOn(api, 'state').mockImplementation(resume => reader.read(Boolean(resume), async since => freeze(hub.answer(given, since))))
  store.setOnline(true)
  await store.loadState()
  const role = { id: '5', name: 'Crew', position: 2 }
  const events: Array<[string, unknown]> = [
    ['THREAD_UPDATE', { id: '81', guild_id: '12', parent_id: '71', type: 11, name: 'renamed', thread_metadata: { archived: true } }],
    ['THREAD_COUNT', { id: '81', message_count: 4, count_epoch: 'a', count_revision: 2 }],
    ['THREAD_CREATE', { id: '83', guild_id: '12', parent_id: '71', type: 11, name: 'three' }],
    ['CHANNEL_UPDATE', { id: '71', guild_id: '12', type: 0, name: 'lobby', position: 1 }],
    ['CHANNEL_PERMISSIONS_UPDATE', { channel_id: '71', permission_overwrites: [] }],
    ['GUILD_UPDATE', { id: '12', name: 'House' }],
    ['GUILD_ROLE_CREATE', { guild_id: '12', role }],
    ['GUILD_ROLE_DELETE', { guild_id: '12', role_id: '5' }],
    ['GUILD_MEMBER_UPDATE', { guild_id: '12', user: { ...other, username: 'Renamed' }, roles: [] }],
    ['USER_UPDATE', { ...me, username: 'Me' }],
    ['VOICE_STATE_UPDATE', { user_id: '32', channel_id: '71' }],
    ['PRESENCE_UPDATE', { user_id: '32', status: 'online' }],
    ['NOTIFICATION_SETTINGS_UPDATE', { scope_id: '71', level: 'nothing', muted_until: null }],
    ['THREAD_MEMBER_UPDATE', { id: '82', joined: true }],
    ['OUTPUT_VIEW', { id: '81', output: null }],
    ['OPEN_LISTS', { open_lists: { shells: true } }],
    ['TIPS', { tips: { record: 1 } }],
    ['STATE_UPDATE', { help_in_bar: false }],
    ['FAVOURITES_UPDATE', { favourites: [] }],
    ['MESSAGE_CREATE', { id: '902', channel_id: '81', author: other, content: 'hello', timestamp: '2026-12-22T00:00:00.000Z', mentions: [], attachments: [], embeds: [], type: 0 }],
    ['MESSAGE_ACK', { channel_id: '81', message_id: '902' }],
    ['THREAD_DELETE', { id: '82' }],
  ]
  for (const [type, data] of events) store.apply(type, freeze(data))
  expect(store.data.state!.threads.map(row => row.name)).toEqual(expect.arrayContaining(['renamed', 'three']))
  expect(store.data.state!.threads.some(row => row.id === '82')).toBe(false)

  await store.loadState(true)
  expect(store.data.state!.threads.map(row => [row.id, row.name])).toEqual([['81', 'one'], ['82', 'two']])
  expect(store.data.output).toEqual({ 81: true })
  // The object around them is the store's own each time: it adds the direct messages to the
  // channels and takes presence out, which the next resume must still find as they came.
  await store.loadState(true)
  expect(store.data.state!.channels.map(row => row.id)).toEqual(['71', '91'])
  const read = await reader.read(true, async since => freeze(hub.answer(given, since)))
  expect(read.channels).toEqual(given.channels)
  expect(read.presence).toEqual(given.presence)
})

test('a return in which nothing changed reads again only the chat on screen; one that brought no answer reads them all', async () => {
  const reader = new StateReader(), hub = stateLine('31', '54'), given = { ...wire(), history: { instance: 'a', versions: { 81: 4, 82: 7 } } } as HubStateIn
  let down = false
  vi.spyOn(api, 'state').mockImplementation(resume => down ? Promise.reject(new Error('no hub')) : reader.read(Boolean(resume), async since => freeze(hub.answer(given, since))))
  store.setOnline(true)
  await store.loadState()
  const read = vi.spyOn(store, 'loadMessages').mockResolvedValue(undefined as never)
  const page = (version: number) => ({ list: [], hasMore: false, loading: false, staleFrom: '900', readAt: `31:a:${version}` })
  store.data.messages = { 81: page(4), 82: page(7), 71: page(1) }
  const hide = store.show('81')
  try {
    await store.resync()
    expect(read.mock.calls.map(call => call[0])).toEqual(['81', '71'])
    read.mockClear()
    down = true
    await store.resync()
    expect(read.mock.calls.map(call => call[0]).sort()).toEqual(['71', '81', '82'])
  } finally { hide(); store.data.messages = {} }
})

test('an answer asked for before the gap does not say that nothing came in it', async () => {
  const given = { ...wire(), history: { instance: 'a', versions: { 81: 4, 82: 7 } } } as HubStateIn
  const asked: Array<{ land: (state: HubStateIn) => void; fail: (error: Error) => void }> = []
  store.setOnline(true)
  vi.spyOn(api, 'state').mockResolvedValueOnce({ ...given })
  await store.loadState()
  vi.spyOn(api, 'state').mockImplementation(() => new Promise((land, fail) => asked.push({ land, fail })))
  const read = vi.spyOn(store, 'loadMessages').mockResolvedValue(undefined as never)
  const page = (version: number) => ({ list: [], hasMore: false, loading: false, staleFrom: '900', readAt: `31:a:${version}` })
  store.data.messages = { 82: page(7) }
  try {
    const before = store.loadState(), back = store.resync()
    asked[0]!.land({ ...given, history: { instance: 'a', versions: { 81: 4, 82: 7 } } } as HubStateIn)
    await before
    asked[1]!.fail(new Error('no hub'))
    await back
    expect(read.mock.calls.map(call => call[0])).toEqual(['82'])
  } finally { store.data.messages = {} }
})

test('an answer that says the same leaves every row the object it was; a new message alone changes none', async () => {
  const seen: HubStateIn[] = []
  vi.spyOn(api, 'state').mockImplementation(async () => { const state = { ...wire(), history: { instance: 'a', versions: {} }, ...seen.pop() } as unknown as HubStateIn; return state })
  store.setOnline(true)
  await store.loadState()
  const before = store.data.state!
  await store.loadState(true)
  const again = store.data.state!
  expect(again.threads).toBe(before.threads)
  expect(again.channels).toBe(before.channels)
  expect(again.members).toBe(before.members)

  const moved = wire()
  Object.assign(moved.threads[0]!, { last_message_id: '950' })
  moved.threads[1]!.name = 'renamed'
  seen.push({ threads: moved.threads } as HubStateIn)
  await store.loadState(true)
  expect(store.data.state!.threads[0]).toBe(before.threads[0])
  expect(store.lasts['81']).toBe('950')
  expect(store.data.state!.threads[1]).not.toBe(before.threads[1])
  expect(store.data.state!.threads[1]!.name).toBe('renamed')
})

test('a status the hub already answered with is not taken back when its request fails after it', async () => {
  let status: unknown = { status: 'online', custom_status: null }
  vi.spyOn(api, 'state').mockImplementation(async () => ({ ...wire(), user_status: structuredClone(status) }) as HubStateIn)
  store.setOnline(true)
  await store.loadState()
  let fail!: (error: Error) => void
  vi.spyOn(api, 'patchMe').mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  const choosing = store.setUserStatus({ status: 'dnd' }).catch(() => {})
  expect(store.data.state!.user_status?.status).toBe('dnd')
  status = { status: 'dnd', custom_status: null }
  await store.loadState(true)
  fail(new Error('The connection was lost'))
  await choosing
  expect(store.data.state!.user_status?.status).toBe('dnd')
})

test('a thread told again with nothing new in it draws nothing', async () => {
  const reader = new StateReader(), given = wire(), hub = stateLine('31', '54')
  vi.spyOn(api, 'state').mockImplementation(resume => reader.read(Boolean(resume), async since => hub.answer(given, since)))
  store.setOnline(true)
  await store.loadState()
  const drawn = () => new Promise<void>(afterThoseInLine)
  await drawn() // what the load asked for besides
  let told = 0
  const off = store.subscribe(() => void told++), row = store.data.state!.threads[0]!
  store.apply('THREAD_UPDATE', structuredClone(row))
  await drawn()
  expect(told).toBe(0)
  store.apply('THREAD_UPDATE', { ...structuredClone(row), name: 'renamed' })
  await drawn()
  expect(told).toBe(1)
  expect(store.data.state!.threads.find(t => t.id === row.id)!.name).toBe('renamed')
  off()
})
