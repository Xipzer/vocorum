// Give the web store real snapshots of a disposable hub, controlling only when
// they land. Check the result against an independent read for the same viewer.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { snowflake } from '../src/config.ts'
import { P } from '../src/access.ts'
import { api, type ChannelIn, type HubStateIn, type Message } from '../web/src/api.ts'
import { machineOf, onIncoming, shownAuthor, store } from '../web/src/store.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

beforeEach(() => {
  class StorageCopy {
    [key: string]: unknown
    getItem(key: string) { return Object.hasOwn(this,key) ? String(this[key]) : null }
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
  vi.spyOn(api, 'state')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function hold(state: HubStateIn, target = store) {
  let release!: () => void, fail!: () => void
  vi.mocked(api.state).mockReturnValueOnce(new Promise((resolve, reject) => {
    release = () => resolve(structuredClone(state))
    fail = () => reject(new Error('interrupted'))
  }))
  const landing = target.loadState()
  return { land: () => { release(); return landing }, interrupt: () => { fail(); return landing } }
}

const fresh = () => new (store.constructor as new () => typeof store)()
const snapshot = (user = '1', at?: string) => ({
  bot: { id: '3' }, me: { id: user }, device: { id: '4' }, hub_owner: true,
  channels: [{ id: '5', type: 0, last_message_id: '80' }, { id: '6', type: 0 }], threads: [],
  read: { '6': '7', ...(at && { '5': at }) }, mentions: {}, guilds: [],
} as unknown as Omit<HubStateIn, 'channels'> & { channels: ChannelIn[] })

const home = (channel_id: string) => ({ ...snapshot(), general_agent: { machine: 'desk', channel_id } })

test('Home refreshes once after discovery and ignores event contents, older state and deleted routes', async () => {
  const s = fresh()
  await hold(snapshot(), s).land()
  s.setOnline(true)
  const older = hold(home('5'), s)
  const read = vi.mocked(api.state).mockClear()
  const current = Promise.withResolvers<HubStateIn>()
  read.mockReturnValueOnce(current.promise)
  s.apply('MACHINES_UPDATE', [{ name: 'desk', online: true, features: ['projects'] }])
  expect(read).not.toHaveBeenCalled()
  s.apply('GENERAL_AGENT_CHANGED', {})
  s.apply('GENERAL_AGENT_CHANGED', { channel_id: '5', machine: 'wrong' })
  await expect.poll(() => read.mock.calls.length, { timeout: 2000 }).toBe(1)
  await older.land()
  expect(s.data.state?.general_agent).toBeFalsy()
  current.resolve(home('6'))
  await current.promise
  expect(s.data.state?.general_agent).toEqual(home('6').general_agent)
  expect(read).toHaveBeenCalledTimes(1)
  s.apply('CHANNEL_DELETE', { id: '6' })
  expect(s.data.state?.general_agent).toBeFalsy()
})

test('the agent of Home #general is its computer', () => {
  const state = { machines: ['desk'], channels: [{ id: '1', type: 0, name: 'general' }, { id: '2', type: 0, name: 'talk' }], threads: [], general_agent: { channel_id: '1', machine: 'desk' } } as unknown as Parameters<typeof machineOf>[0]
  expect(machineOf(state, state!.channels[0])).toBe('desk')
  expect(machineOf(state, state!.channels[1])).toBeNull()
  expect(shownAuthor({ ...state!, general_agent: null }, '1', { id: '9', username: 'Kimaki', bot: true })).toBe('Kimaki')
})

test('the first agent of Home shows together with where it answers, and what comes meanwhile is kept', async () => {
  const s = fresh()
  await hold({ ...snapshot(), agent: 'setup' } as HubStateIn, s).land()
  s.setOnline(true)
  const current = Promise.withResolvers<HubStateIn>()
  const read = vi.mocked(api.state).mockClear().mockReturnValueOnce(current.promise)
  s.apply('GENERAL_AGENT_CHANGED', {})
  s.apply('HOME_AGENT', { agent: 'connected' })
  // Neither the first steps of a hub without an agent nor its #general would show in between.
  expect(s.data.state?.agent).toBe('setup')
  await expect.poll(() => read.mock.calls.length, { timeout: 2000 }).toBe(1)
  s.apply('HOME_AGENT', { agent: 'away' })
  expect(s.data.state?.agent).toBe('setup')
  current.resolve({ ...home('6'), agent: 'connected' } as HubStateIn)
  await expect.poll(() => s.data.state?.general_agent?.channel_id).toBe('6')
  expect(s.data.state?.agent).toBe('away')
  s.apply('HOME_AGENT', { agent: 'connected' })
  expect(s.data.state?.agent).toBe('connected')
})

test.each(['owner', 'device', 'access', 'disconnect', 'newer binding'])('an interrupted Home read cannot restore a stale assignment: %s', async reason => {
  const s = fresh()
  await hold(home('5'), s).land()
  s.setOnline(true)
  const obsolete = Promise.withResolvers<HubStateIn>()
  const read = vi.mocked(api.state).mockClear().mockReturnValueOnce(obsolete.promise)
  s.apply('GENERAL_AGENT_CHANGED', {})
  await expect.poll(() => read.mock.calls.length, { timeout: 2000 }).toBe(1)
  const signal = read.mock.calls[0]?.[1]
  expect(signal?.aborted).toBe(false)
  expect(s.data.state?.general_agent).toBeFalsy()
  if (reason === 'owner') await hold({ ...snapshot(), hub_owner: false }, s).land()
  if (reason === 'device') await hold({ ...snapshot(), device: { ...snapshot().device, id: '9' } }, s).land()
  if (reason === 'disconnect') s.setOnline(false)
  if (reason === 'access') {
    read.mockResolvedValueOnce(snapshot())
    s.apply('ACCESS_CHANGED', { guild_id: 'home' })
  }
  if (reason === 'newer binding') {
    read.mockResolvedValueOnce(home('6'))
    s.apply('GENERAL_AGENT_CHANGED', {})
  }
  expect(signal?.aborted).toBe(true)
  obsolete.resolve(home('5'))
  await obsolete.promise
  expect(s.data.state?.general_agent?.channel_id).not.toBe('5')
  if (reason === 'device') {
    expect(s.data.state?.device.id).toBe('9')
    return
  }
  if (reason === 'owner' || reason === 'disconnect') {
    s.apply('GENERAL_AGENT_CHANGED', {})
    await Promise.resolve()
    expect(read).toHaveBeenCalledTimes(reason === 'owner' ? 2 : 1)
    if (reason === 'owner') expect(s.data.state?.hub_owner).toBe(false)
    else {
      s.setOnline(true)
      read.mockResolvedValueOnce(home('6'))
      await s.resync()
      expect(s.data.state?.general_agent?.channel_id).toBe('6')
    }
  } else {
    await expect.poll(() => read.mock.calls.length).toBe(2)
    expect(s.data.state?.general_agent?.channel_id).toBe(reason === 'access' ? undefined : '6')
  }
})

test('Home shares a scheduled permission check and refreshes again if that check already started', async () => {
  const s = fresh()
  await hold(snapshot(), s).land()
  s.setOnline(true)
  const read = vi.mocked(api.state).mockClear().mockResolvedValueOnce(home('5'))
  s.apply('ACCESS_CHANGED', { guild_id: 'home' })
  s.apply('GENERAL_AGENT_CHANGED', {})
  await expect.poll(() => s.data.pendingAccess).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(1)
  expect(s.data.state?.general_agent?.channel_id).toBe('5')
  const older = Promise.withResolvers<HubStateIn>()
  read.mockReturnValueOnce(older.promise).mockResolvedValueOnce(home('6'))
  s.apply('ACCESS_CHANGED', { guild_id: 'home' })
  await expect.poll(() => read.mock.calls.length).toBe(2)
  s.apply('GENERAL_AGENT_CHANGED', {})
  await expect.poll(() => s.data.state?.general_agent?.channel_id).toBe('6')
  older.resolve(home('5'))
  await older.promise
  expect(s.data.state?.general_agent?.channel_id).toBe('6')
  expect(read).toHaveBeenCalledTimes(3)
})

for (const timing of ['before', 'after'] as const) test.each(['prior text', 'two edits', 'newer text', 'newer attachments', 'different writer', 'hidden preview',
  'new grant', 'other viewer', 'other tip', 'other parent', 'permissions changed'] as const)(
  `an edited replacement during a delayed thread snapshot (${timing} repair): %s`, async kind => {
    const s = fresh()
    const row = (id: string) => ({
      id, channel_id: '8', content: `Row ${id}`, author: { id }, timestamp: new Date(Number(id)).toISOString(),
    } as Message)
    const state = (id: string, count: number, user = '1') => {
      const value = snapshot(user)
      const thread: ChannelIn = {
        id: '8', type: 11, parent_id: '5', permissions: '68608', message_count: count, last_message_id: id, last_author_id: id,
        last_message: { id, author_id: id, content: row(id).content, attachments: 0 },
      }
      return { ...value, threads: [thread] }
    }
    await hold(state('13', 3), s).land()
    const first = row('11'), middle = row('12')
    s.data.messages['8'] = { list: [first, middle, row('13')], loading: false, hasMore: false }
    const page = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
    const history = vi.spyOn(api, 'messages').mockReturnValueOnce(page.promise)
    const checked = s.recheckHistoryRow('8', '13', () => true)
    const id = kind === 'other tip' ? '14' : '12'
    const incoming = state(id, 2, kind === 'other viewer' ? '7' : '1')
    const thread = incoming.threads[0]!
    if (kind === 'newer text') thread.last_message!.content = 'Newer'
    if (kind === 'newer attachments') thread.last_message!.attachments = 1
    if (kind === 'other parent') thread.parent_id = '6'
    if (kind === 'permissions changed') thread.permissions = '1024'
    if (kind === 'different writer') thread.last_author_id = thread.last_message!.author_id = '9'
    if (kind === 'hidden preview') { delete thread.last_message; delete thread.last_author_id }
    const delayed = hold(incoming, s)
    const update = () => {
      s.apply('MESSAGE_UPDATE', { ...middle, content: 'Edited' })
      if (kind === 'two edits') s.apply('MESSAGE_UPDATE', { ...middle, content: 'Edited again' })
    }
    if (timing === 'before') update()
    page.resolve({ messages: [first, middle], hasMore: false, thread_card: { id: '8', message_count: 2, last_message_id: '12' } })
    await checked
    if (timing === 'after') update()
    const edit = kind === 'two edits' ? 'Edited again' : 'Edited'
    expect(s.preview('8')?.content).toBe(edit)
    if (kind === 'new grant') s.data.accessVersion = 2
    await delayed.land()
    expect(s.lasts['8']).toBe(id)
    expect(s.messageCount('8')).toBe(2)
    expect(s.lastWriter('8')).toBe(thread.last_author_id)
    expect(s.preview('8')?.attachments).toBe(thread.last_message?.attachments)
    expect(s.preview('8')?.content).toBe(kind === 'prior text' || kind === 'two edits' ? edit : thread.last_message?.content)
    expect(history).toHaveBeenCalledTimes(1)
  },
)

test.each(['same', 'newer', 'withheld'] as const)('unloaded thread with an edit during state: %s', async kind => {
  const s = fresh()
  const tip = { id: '12', author_id: '7', content: 'Original', attachments: 0 }
  const card = (content: string | undefined) => ({
    ...snapshot(), threads: [{ id: '8', type: 11, parent_id: '5', message_count: 2, last_message_id: '12',
      last_author_id: '7', last_message: content ? { ...tip, content } : undefined }],
  })
  await hold(card(tip.content), s).land()
  const incoming = kind === 'same' ? tip.content : kind === 'newer' ? 'Second edit' : undefined
  const pending = hold(card(incoming), s)
  s.apply('MESSAGE_UPDATE', { channel_id: '8', id: '12', author: { id: '7' }, content: 'First edit' })
  expect(s.preview('8')?.content).toBe('First edit')
  await pending.land()
  expect(s.preview('8')?.content).toBe(kind === 'same' ? 'First edit' : incoming)
  expect(s.lastWriter('8')).toBe('7')
})

test.each(['matching', 'no summary', 'wrong count', 'other tip', 'new grant', 'different parent',
  'identical update', 'uncovered', 'edit after repair', 'edit before repair'] as const)(
  'held intermediate state after newest history arrived first: %s', async kind => {
    const s = fresh()
    const row = (id: string) => ({
      id, channel_id: '8', content: `Row ${id}`, author: { id }, timestamp: new Date(Number(id)).toISOString(),
    } as Message)
    const card = (id: string, count: number, parent = '5') => ({
      ...snapshot(), read: { '8': '11' }, threads: [{ id: '8', type: 11, parent_id: parent, message_count: count,
        last_message_id: id, last_author_id: id, last_message: { id, author_id: id, content: row(id).content, attachments: 0 } }],
    })
    await hold(card('13', 3), s).land()
    const first = row('11'), middle = row('12'), last = row('13')
    s.data.messages['8'] = { list: [first, middle, last], loading: false, hasMore: false }
    const older = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
    const latest = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
    const reads = vi.spyOn(api, 'messages').mockReturnValueOnce(older.promise).mockReturnValueOnce(latest.promise)
    const active = s.viewerGuard()
    const a = s.recheckHistoryRow('8', '12', active)
    const b = s.recheckHistoryRow('8', '13', active)
    const id = kind === 'other tip' ? '14' : '13'
    const count = kind === 'wrong count' ? 7 : 2
    const pending = hold(card(id, count, kind === 'different parent' ? '6' : '5'), s)
    const edit = () => s.apply('MESSAGE_UPDATE', { ...first, content: 'Edited' })
    if (kind === 'edit before repair') edit()
    latest.resolve({ messages: [first], hasMore: false, thread_card: { id: '8', message_count: 1, last_message_id: '11' } })
    await b
    if (kind === 'edit after repair') edit()
    if (kind === 'identical update') s['upsertChannel'](card('11', 1).threads[0]!)
    older.resolve({ messages: kind === 'uncovered' ? [last] : [first, last], hasMore: kind === 'uncovered',
      thread_card: kind === 'no summary' ? undefined : { id: '8', message_count: 2, last_message_id: '13' } })
    await a
    expect(s.messageCount('8')).toBe(1)
    if (kind === 'new grant') s.data.accessVersion = 2
    await pending.land()
    const supported = kind === 'matching' || kind.startsWith('edit ')
    const tip = supported ? '11' : id
    expect(s.messageCount('8')).toBe(supported ? 1 : count)
    expect(s.lasts['8']).toBe(tip)
    expect(s.lastWriter('8')).toBe(tip)
    expect(s.preview('8')?.content).toBe(kind.startsWith('edit ') ? 'Edited' : row(tip).content)
    expect(s.data.seen['8']).toBe('11')
    expect(s.data.messages['8']!.list.map(m => m.id)).toEqual(kind === 'uncovered' ? ['11', '12'] : ['11'])
    expect(reads).toHaveBeenCalledTimes(2)
  },
)

test.each(['overlap', 'disjoint'] as const)('held intermediate count from bounded pages: %s', async coverage => {
  const s = fresh()
  const row = (id: string) => ({
    id, channel_id: '8', content: `Row ${id}`, author: { id }, timestamp: new Date(Number(id)).toISOString(),
  } as Message)
  const state = (count: number) => ({
    ...snapshot(), threads: [{ id: '8', type: 11, parent_id: '5', message_count: count, last_message_id: '18',
      last_author_id: '18', last_message: { id: '18', author_id: '18', content: 'Row 18', attachments: 0 } }],
  })
  await hold(state(8), s).land()
  s.data.messages['8'] = { list: Array.from({ length: 8 }, (_, i) => row(String(i + 11))), loading: false, hasMore: false }
  const older = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
  const latest = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
  const reads = vi.spyOn(api, 'messages').mockReturnValueOnce(older.promise).mockReturnValueOnce(latest.promise)
  const overlap = coverage === 'overlap'
  const a = s.recheckHistoryRow('8', overlap ? '14' : '12', s.viewerGuard())
  const b = s.recheckHistoryRow('8', '15', s.viewerGuard())
  const pending = hold(state(7), s)
  latest.resolve({ messages: [row('13'), row('16')], hasMore: true, thread_card: { id: '8', message_count: 6, last_message_id: '18' } })
  await b
  older.resolve({ messages: overlap ? [row('13'), row('15')] : [row('11'), row('13')], hasMore: true,
    thread_card: { id: '8', message_count: 7, last_message_id: '18' } })
  await a
  expect(reads.mock.calls.map(call => call[1])).toEqual([overlap ? '16' : '14', '17'])
  expect(s.messageCount('8')).toBe(6)
  await pending.land()
  expect(s.messageCount('8')).toBe(overlap ? 6 : 7)
  expect(s.lasts['8']).toBe('18')
  expect(s.lastWriter('8')).toBe('18')
  expect(s.preview('8')?.content).toBe('Row 18')
  expect(s.data.messages['8']!.list).toHaveLength(6)
})

test.each(['older', 'same', 'newer', 'withheld', 'later tip', 'missing thread'] as const)(
  'live thread edit after a new reply during state: %s', async kind => {
    const s = fresh()
    const card = (id: string, content?: string) => ({
      ...snapshot(), threads: [{ id: '8', type: 11, parent_id: '5', last_message_id: id, last_author_id: '7',
        last_message: content ? { id, author_id: '7', content, attachments: 0 } : undefined }],
    })
    await hold(card('12', 'Original'), s).land()
    const incoming = kind === 'older' ? card('12', 'Original') : kind === 'later tip' ? card('14', 'Next')
      : kind === 'missing thread' ? snapshot() : card('13', kind === 'withheld' ? undefined : kind === 'same' ? 'First' : 'Third')
    const pending = hold(incoming, s)
    const reply = { channel_id: '8', id: '13', author: { id: '7' }, content: 'First', timestamp: new Date(13).toISOString() }
    s.apply('MESSAGE_CREATE', reply)
    s.apply('MESSAGE_UPDATE', { ...reply, content: 'Second' })
    expect(s.preview('8')?.content).toBe('Second')
    await pending.land()
    const expected = kind === 'older' || kind === 'same' ? 'Second' : kind === 'later tip' ? 'Next' : kind === 'newer' ? 'Third' : undefined
    expect(s.preview('8')?.content).toBe(expected)
    expect(s.lasts['8']).toBe(kind === 'missing thread' ? undefined : kind === 'later tip' ? '14' : '13')
  },
)

test('a direct message edit still updates a delayed DM preview', async () => {
  const s = fresh()
  const dm = () => ({ ...snapshot(), channels: [{ id: '6', type: 1, last_message_id: '12',
    last_message: { id: '12', author_id: '7', content: 'Prior', attachments: 0 } }] })
  await hold(dm(), s).land()
  const pending = hold(dm(), s)
  s.apply('MESSAGE_UPDATE', { channel_id: '6', id: '12', author: { id: '7' }, content: 'Edited' })
  await pending.land()
  expect(s.preview('6')?.content).toBe('Edited')
})

test.each(['old', 'newer', 'hidden', 'other viewer', 'access changed'] as const)('a state read in flight during thread repair: %s', async kind => {
  const s = fresh()
  const row = (id: string) => ({
    id, channel_id: '8', content: `Row ${id}`, author: { id }, timestamp: new Date(Number(id)).toISOString(),
  } as Message)
  const state = (id: string, count: number, viewer = '1') => {
    const value = snapshot(viewer)
    const thread: ChannelIn = {
      id: '8', type: 11, message_count: count, last_message_id: id, last_author_id: id,
      last_message: { id, author_id: id, content: row(id).content, attachments: 0 },
    }
    value.threads = [thread]
    return value
  }
  await hold(state('12', 2), s).land()
  s.data.messages['8'] = { list: [row('11'), row('12')], loading: false, hasMore: false }
  const delayed = hold(kind === 'hidden' ? snapshot() : kind === 'newer' ? state('13', 3)
    : state('12', 2, kind === 'other viewer' ? '7' : '1'), s)
  const read = vi.spyOn(api, 'messages').mockResolvedValueOnce({
    messages: [row('11')], hasMore: false, thread_card: { id: '8', message_count: 1, last_message_id: '11' },
  })
  await s.recheckHistoryRow('8', '12', () => true)
  expect(s.lasts['8']).toBe('11')
  if (kind === 'access changed') s.data.accessVersion = 1
  await delayed.land()
  const id = kind === 'hidden' ? undefined : kind === 'newer' ? '13' : kind === 'old' ? '11' : '12'
  expect(s.lasts['8']).toBe(id)
  expect(s.lastWriter('8')).toBe(id)
  expect(s.preview('8')?.id).toBe(id)
  expect(s.channel('8') && s.messageCount('8')).toBe(id && Number(id) - 10)
  expect(read).toHaveBeenCalledTimes(1)
})

test.each(['same guild', 'role', 'account', 'device'])('a superseded permission snapshot cannot settle a newer revocation: %s', async kind => {
  const s = fresh()
  // Control the reads directly instead of firing the debounced refresh.
  vi.stubGlobal('window', { setTimeout: vi.fn(), clearTimeout: vi.fn() })
  await hold(snapshot(), s).land()
  const before = s.data.state
  const obsolete = snapshot(kind === 'account' ? '2' : '1')
  if (kind === 'role') obsolete.hub_owner = false
  if (kind === 'device') obsolete.device.id = '90'
  obsolete.channels[0]!.name = 'Superseded'
  s.apply('ACCESS_CHANGED', { guild_id: 'a' })
  const first = hold(obsolete, s)
  const secondGuild = kind === 'same guild' ? 'a' : 'b'
  s.apply('ACCESS_CHANGED', { guild_id: secondGuild })
  const second = hold(snapshot(), s)
  await expect(second.interrupt()).rejects.toThrow('interrupted')
  await first.land()
  s.apply('SERVICES', { services: [{ status: 'failed' }] })
  s.apply('MACHINES_UPDATE', [{ name: 'Restricted' }])
  s.apply('SESSION_STATE', { id: '5', state: 'waiting', machine: 'Restricted' })
  expect.soft(s.data.pendingAccess).toEqual(new Set(['a', secondGuild]))
  expect.soft(s.data.state).toBe(before)
  expect.soft(s.data.sessions).toEqual({})
  expect.soft(s.data.machines).toEqual([])
  expect.soft(s.data.services).toBeNull()
  const current = snapshot()
  current.channels = current.channels.slice(1)
  await hold(current, s).land()
  expect(s.data.pendingAccess).toBeUndefined()
  expect(s.channel('5')).toBeUndefined()
  s.apply('SESSION_STATE', { id: '6', state: 'waiting', machine: 'Shared' })
  expect(s.data.sessions['6']?.state).toBe('waiting')
})

test('a failed permission refresh stays guarded until a fresh retry restores the allowed rows', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  try {
    const s = fresh()
    await hold(snapshot(), s).land()
    s.setOnline(true)
    const current = snapshot()
    current.channels = current.channels.slice(1)
    vi.mocked(api.state).mockRejectedValueOnce(new Error('interrupted')).mockResolvedValueOnce(current)
    s.apply('ACCESS_CHANGED', { guild_id: 'a' })
    await vi.advanceTimersByTimeAsync(150)
    expect(s.data.pendingAccess?.has('a')).toBe(true)
    s.apply('SESSION_STATE', { id: '5', state: 'waiting' })
    expect(s.data.sessions).toEqual({})
    await vi.advanceTimersByTimeAsync(2000)
    expect(s.data.pendingAccess).toBeUndefined()
    expect(s.channel('5')).toBeUndefined()
    expect(s.channel('6')).toBeDefined()
  } finally { vi.useRealTimers() }
})

test('a returning viewer can change output while an older request is still outstanding', async () => {
  const s = fresh(), first = Promise.withResolvers<never>()
  const output = vi.spyOn(api, 'setOutput').mockResolvedValue({}).mockReturnValueOnce(first.promise)
  await hold(snapshot(), s).land()
  const previous = s.setOutput(s.channel('5')!, true)
  await hold(snapshot('2'), s).land()
  await hold(snapshot(), s).land()
  await s.setOutput(s.channel('5')!, false)
  first.reject(new Error('Obsolete output choice'))
  await previous
  expect.soft(output.mock.calls).toEqual([['5', true], ['5', null]])
  expect(s.data.notice).toBeNull()
})

test('scale: gateway confirmations before PUT completes retire the whole pack', async () => {
  const s = fresh(), state = snapshot()
  state.read = {}
  state.channels[1]!.last_message_id = '90'
  const gate = Promise.withResolvers<{}>()
  vi.mocked(api.markRead).mockReturnValueOnce(gate.promise)
  await hold(state,s).land()
  for (const channel of state.channels) s.apply('MESSAGE_ACK',{channel_id:channel.id,message_id:channel.last_message_id,manual:false})
  gate.resolve({}); await Promise.resolve()
  expect(Object.keys(localStorage).filter(k => k.startsWith('pendingReads:'))).toEqual([])
})

test('scale: held unread survives a late automatic acknowledgement while open', async () => {
  const s = fresh()
  await hold(snapshot(),s).land()
  const close = s.show('5')
  s.follow('5', { open: () => true, atEnd: () => true })
  s.markSeen('5','30'); s.saveSeen(); s.markUnread('5','9')
  await Promise.resolve()
  s.apply('MESSAGE_ACK',{channel_id:'5',message_id:'30',manual:false})
  expect(s.data.seen['5']).toBe('8')
  s.release('5'); close()
  s.apply('MESSAGE_ACK',{channel_id:'5',message_id:'40',manual:false})
  expect(s.data.seen['5']).toBe('40')
})

test.each(['before','during'])('scale: access lost %s delivery is not a confirmation', async timing => {
  const s = fresh(), gate = Promise.withResolvers<{}>()
  await hold(snapshot(),s).land()
  s.markSeen('5','30')
  if (timing === 'during') {
    vi.mocked(api.markRead).mockReturnValueOnce(gate.promise)
    s.saveSeen()
  }
  s.apply('CHANNEL_DELETE',{id:'5'})
  s.saveSeen(); gate.resolve({}); await Promise.resolve()
  expect.soft(api.markRead).toHaveBeenCalledTimes(timing === 'during' ? 1 : 0)
  vi.mocked(api.markRead).mockClear()
  const hidden = snapshot(); hidden.channels = hidden.channels.slice(1)
  await hold(hidden,fresh()).land()
  expect(api.markRead).not.toHaveBeenCalled()
  await hold(snapshot(),fresh()).land()
  expect(api.markRead).toHaveBeenCalledWith({'5':'30'},true,'3:1')
})

test('scale: manual unread in another window removes only its own bulk entry', async () => {
  const a = fresh(), b = fresh(), state = snapshot()
  state.channels[1]!.last_message_id = '90'
  await hold(state,a).land(); await hold(state,b).land()
  a.markAllSeen(['5','6']); b.markUnread('5','9'); a.saveSeen()
  expect(api.markRead).toHaveBeenCalledWith({'6':'90'},true,'3:1')
  await hold(snapshot('1','8'),fresh()).land()
  expect(api.markRead).toHaveBeenCalledOnce()
})

test('tabs: two unsent receipts survive both windows closing', async () => {
  const a = fresh(), b = fresh()
  await hold(snapshot(),a).land(); await hold(snapshot(),b).land()
  a.markSeen('5','20'); b.markSeen('6','30')
  await hold(snapshot('2'),a).land(); await hold(snapshot('2'),b).land()
  expect(api.markRead).not.toHaveBeenCalled()
  await hold(snapshot(),fresh()).land()
  expect(api.markRead).toHaveBeenCalledWith({'5':'20','6':'30'},true,'3:1')
  await hold(snapshot(),fresh()).land()
  expect(api.markRead).toHaveBeenCalledOnce()
})

test('tabs: the previous journal recovers once for its original viewer', async () => {
  localStorage.setItem('pendingReads:3:1', JSON.stringify({'5':{at:'20',base:'10'}}))
  await hold(snapshot('2'),fresh()).land()
  expect(api.markRead).not.toHaveBeenCalled()
  await hold(snapshot('1','10'),fresh()).land()
  expect(api.markRead).toHaveBeenCalledWith({'5':'20'},true,'3:1')
  await hold(snapshot('1','10'),fresh()).land()
  expect(api.markRead).toHaveBeenCalledOnce()
})

test.each(['6','5'])('tabs: late success leaves the other window’s channel %s durable', async id => {
  const a = fresh(), b = fresh(), late = Promise.withResolvers<{}>()
  await hold(snapshot(),a).land(); await hold(snapshot(),b).land()
  vi.mocked(api.markRead).mockReturnValueOnce(late.promise)
  a.markSeen('5','20'); a.saveSeen()
  b.markSeen(id,'30')
  late.resolve({}); await Promise.resolve()
  await hold(snapshot('2'),b).land()
  vi.mocked(api.markRead).mockClear()
  await hold(snapshot('2'),fresh()).land()
  expect(api.markRead).not.toHaveBeenCalled()
  await hold(snapshot(),fresh()).land()
  expect(api.markRead).toHaveBeenCalledWith({[id]:'30'},true,'3:1')
})

test('tabs: manual unread in another window fences late failure and reload', async () => {
  const a = fresh(), b = fresh(), late = Promise.withResolvers<never>()
  await hold(snapshot(),a).land(); await hold(snapshot(),b).land()
  vi.mocked(api.markRead).mockReturnValueOnce(late.promise)
  a.markSeen('5','20'); a.saveSeen()
  b.markUnread('5','9')
  late.reject(Error('offline')); await Promise.resolve()
  vi.mocked(api.markRead).mockClear()
  a.saveSeen()
  await hold(snapshot('1','8'),fresh()).land()
  expect(api.markRead).not.toHaveBeenCalled()
})

test('tabs: explicit sign-out sweep fences late success and queued sends', async () => {
  const a = fresh(), late = Promise.withResolvers<{}>()
  await hold(snapshot(),a).land()
  vi.mocked(api.markRead).mockReturnValueOnce(late.promise)
  a.markSeen('5','20'); a.saveSeen(); a.markSeen('6','30')
  // The account storage deletion in signout.ts, without logging out a session.
  for (const key of Object.keys(localStorage)) localStorage.removeItem(key)
  late.resolve({}); await Promise.resolve()
  expect.soft(Object.keys(localStorage)).toEqual([])
  a.saveSeen()
  expect(api.markRead).toHaveBeenCalledOnce()
})

test('tabs: read-all recovers only the failed tail beyond the 5000 entry cap', async () => {
  const s = fresh(), state = snapshot(), accepted = new Set<string>()
  const ids = Array.from({length:5001}, (_, i) => String(i + 100))
  state.channels = ids.map(id => ({id,type:0,last_message_id:'80'})) as HubStateIn['channels']
  await hold(state,s).land()
  vi.mocked(api.markRead).mockImplementation(async (read,_,owner) => {
    if (owner !== '3:1' || Object.keys(read).length === 1) throw Error('interrupted')
    for (const id of Object.keys(read).slice(0,5000)) accepted.add(id)
    return {}
  })
  s.markAllSeen(ids); s.saveSeen(); await Promise.resolve()
  expect(accepted.size).toBe(5000)
  vi.mocked(api.markRead).mockClear().mockResolvedValue({})
  await hold(state,fresh()).land()
  expect(api.markRead).toHaveBeenCalledOnce()
  expect(api.markRead).toHaveBeenCalledWith({'5100':'80'},true,'3:1')
  await hold(state,fresh()).land()
  expect(api.markRead).toHaveBeenCalledOnce()
}, 30000)

test('receipt: unowned legacy data is never displayed or attributed', async () => {
  localStorage.setItem('seen', '{"5":"99"}')
  const s = fresh()
  expect.soft(s.data.seen).toEqual({})
  await hold(snapshot(), s).land()
  expect(s.data.seen).toEqual({ '6': '7' })
  expect(localStorage.getItem('seen')).toBe('{"5":"99"}')
  expect(api.markRead).not.toHaveBeenCalled()
})

test.each(['return', 'reload', 'failed reload'])('receipt: equal saved cursor still needs delivery on %s', async mode => {
  let s = fresh()
  await hold(snapshot(), s).land()
  s.markSeen('5', '22')
  if (mode === 'failed reload') {
    vi.mocked(api.markRead).mockRejectedValueOnce(Error('offline'))
    s.saveSeen()
    await Promise.resolve()
    vi.mocked(api.markRead).mockClear()
  }
  await hold(snapshot('2'), s).land()
  expect(api.markRead).not.toHaveBeenCalled()
  expect(JSON.parse(localStorage.getItem('seen:3:1')!)['5']).toBe('22')
  if (mode !== 'return') s = fresh()
  await hold(snapshot(), s).land()
  expect(api.markRead).toHaveBeenCalledWith({ '5': '22' }, true, '3:1')
  await hold(snapshot(), fresh()).land()
  expect(api.markRead).toHaveBeenCalledOnce()
})

test.each(['manual', 'round trip', 'superseded'])('receipt: delayed failure after %s', async mode => {
  const s = fresh(), old = Promise.withResolvers<never>()
  await hold(snapshot('1','10'), s).land()
  vi.mocked(api.markRead).mockReturnValueOnce(old.promise)
  s.markSeen('5','30'); s.saveSeen()
  if (mode === 'manual') s.markUnread('5','9')
  await hold(snapshot('2'), s).land()
  if (mode !== 'manual') await hold(snapshot('1','10'), s).land()
  if (mode === 'superseded') s.markUnread('5','9')
  old.reject(Error('lost')); await Promise.resolve()
  if (mode !== 'round trip') {
    await hold(snapshot('2'), s).land()
    vi.mocked(api.markRead).mockClear()
    await hold(snapshot('1','8'), s).land()
    expect(s.data.seen['5']).toBe('8')
    expect(api.markRead).not.toHaveBeenCalled()
  } else {
    s.saveSeen()
    expect(api.markRead).toHaveBeenCalledTimes(2)
  }
})

test.each(['8','30','40','event'])('receipt: remote supersession %s cancels retry', async position => {
  const s = fresh()
  await hold(snapshot('1','10'), s).land()
  s.markSeen('5','30')
  if (position === 'event') s.apply('MESSAGE_ACK',{ channel_id:'5', message_id:'40', manual:false })
  else {
    await hold(snapshot('2'), s).land()
    await hold(snapshot('1',position), s).land()
  }
  s.saveSeen()
  expect(s.data.seen['5']).toBe(position === 'event' ? '40' : position)
  expect(api.markRead).not.toHaveBeenCalled()
})

test('receipt: remote unread after partial confirmation survives reload', async () => {
  const s = fresh()
  await hold(snapshot('1','10'), s).land()
  s.markSeen('5','30')
  s.apply('MESSAGE_ACK', { channel_id:'5', message_id:'25', manual:false })
  await hold(snapshot('2'), s).land()
  const reopened = fresh()
  await hold(snapshot('1','20'), reopened).land()
  expect(reopened.data.seen['5']).toBe('20')
  expect(api.markRead).not.toHaveBeenCalled()
})

test.each(['device','role'])('receipt: mounted page reloads after %s change', async kind => {
  const s = fresh(), next = snapshot()
  await hold(snapshot(), s).land()
  const close = s.show('5')
  const pages = vi.spyOn(api,'messages').mockResolvedValue({ messages:[], hasMore:false })
  await s.loadMessages('5')
  if (kind === 'device') next.device.id = '90'
  else next.hub_owner = false
  await hold(next,s).land()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(pages).toHaveBeenCalledTimes(2)
  expect(s.data.messages['5']?.loading).toBe(false)
  close()
})

test('a stale tab cannot move the signed-in viewer read frontier',async()=>{
  const t=await startTestHub({extensions:[]})
  try {
    const device=await pairedDevice(t.hub)
    const state=await device.json<HubStateIn>('/client/state'), id=state.channels[0]!.id
    const send=(viewer:string,read:string)=>device.fetch('/client/read',{method:'PUT',json:{viewer,read:{[id]:read}}})
    expect((await send(`${state.bot.id}:${state.me.id}`,'11')).status).toBe(204)
    expect((await send(`${state.bot.id}:other`,'22')).status).toBe(409)
    expect((await t.hub.store.readState(state.me.id))[id]).toBe('11')
  }finally{await t.cleanup()}
})

test('same conversation: delayed pages, pending reads and private Inbox rows do not move to the next viewer',async()=>{
  const t=await startTestHub({extensions:[]})
  vi.stubGlobal('window',{setTimeout,clearTimeout})
  try {
    const device=await pairedDevice(t.hub)
    const a=await device.json<HubStateIn>('/client/state'), id=a.channels[0]!.id
    a.read={[id]:'10'}
    await hold(a).land()
    const marker='private-first-viewer'
    const message={id:'22',channel_id:id,content:marker,author:a.me} as Message
    const gate=Promise.withResolvers<void>()
    const pages=vi.spyOn(api,'messages').mockResolvedValueOnce({messages:[message],hasMore:true}).mockImplementationOnce(async()=>{await gate.promise;return {messages:[{...message,id:'23'}],hasMore:false}})
    await store.loadMessages(id,{refresh:true})
    const reading=store.loadMessages(id,{refresh:true,inPlace:true})
    const bookmark=vi.spyOn(api,'bookmark').mockImplementationOnce(async()=>{await gate.promise;return {message,channel:{id}} as never})
    const saving=store.toggleBookmark(id,'22')
    store.data.reminders=[{id:marker} as never];store.data.scheduled=[{id:marker} as never];store.data.bookmarks=[{message} as never];store.data.requests=[{id:marker} as never]
    vi.mocked(api.schedules).mockRejectedValue(Error('offline'));vi.mocked(api.bookmarks).mockRejectedValue(Error('offline'));vi.mocked(api.requests).mockRejectedValue(Error('offline'))
    store.markSeen(id,'22')
    const stale=store.viewerGuard()
    let acted=false
    const decision=store.decide('pending',async active=>{await gate.promise;acted=active()})
    const b={...a,me:{...a.me,id: snowflake()},read:{[id]:'11'}}
    await hold(b).land()
    expect.soft(store.data.seen[id]).toBe('11')
    expect.soft(store.data.messages[id]).toBeUndefined()
    expect.soft(store.data.reminders).toBeNull();expect.soft(store.data.bookmarks).toBeNull();expect.soft(store.data.scheduled).toEqual([])
    expect.soft(store.data.requests).toEqual([])
    store.saveSeen()
    expect.soft(vi.mocked(api.markRead).mock.calls.some(([r])=>r[id]==='22')).toBe(false)
    gate.resolve();await Promise.all([reading,saving,decision])
    expect(stale()).toBe(false);expect(acted).toBe(false)
    expect.soft(JSON.stringify(store.data)).not.toContain(marker)
    expect(pages).toHaveBeenCalledTimes(2);expect(bookmark).toHaveBeenCalledOnce()
    await hold(a).land()
    expect(store.data.seen[id]).toBe('22')
    store.saveSeen()
  }finally{await t.cleanup()}
})

test('viewer handoff fences delayed links, routines and dashboard when new reads fail',async()=>{
  const t=await startTestHub({extensions:[]})
  try {
    const viewer=await pairedDevice(t.hub)
    const state=await viewer.json<HubStateIn>('/client/state')
    const id=state.channels[0]!.id
    const later=Promise.withResolvers<void>()
    await hold(state).land()
    const old='only the first viewer'
    const links=vi.spyOn(api,'links').mockImplementation(async()=>({links:[{id,name:old} as never]}))
    await store.loadLinks(id)
    links.mockImplementationOnce(async()=>{await later.promise;return {links:[{id,name:old} as never]}})
    const lookup=store.loadLinks(id)
    vi.mocked(api.services).mockImplementationOnce(async()=>{await later.promise;return {available:true,services:[{unit:old} as never]}}).mockRejectedValue(Error('offline'))
    const service=store.loadServices()
    vi.mocked(api.overview).mockResolvedValueOnce({machines:[{name:old} as never],sessions:[]}).mockRejectedValue(Error('offline'))
    await store.loadOverview()
    expect(store.data.machines[0]?.name).toBe(old)
    await hold({...state,me:{...state.me,id: snowflake()}}).land()
    expect.soft(store.data.linked[id]).toBeUndefined()
    later.resolve();await Promise.all([lookup,service])
    expect.soft(store.data.linked[id]).toBeUndefined()
    expect.soft(store.data.machines).toEqual([])
    expect.soft(JSON.stringify(store.data.services)).not.toContain(old)
  }finally{await t.cleanup()}
})

test('an earlier channel update and a late state response cannot restore a channel the member can no longer see', async () => {
  const t = await startTestHub({ extensions: [] })
  const events: string[] = []
  const off = store.onEvent(type => events.push(type))
  try {
    const owner = await pairedDevice(t.hub)
    const guild = `/client/guilds/${t.config.guildId}`
    const invite = await owner.json(`${guild}/invites`, { method: 'POST', json: { username: 'robin' } })
    const login = 'robin@example.test'
    await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login })
    await t.hub.refreshLogins()
    const member = new TestDevice(t.hub, { 'tailscale-user-login': login })
    await member.pair(invite.code)
    const read = () => member.json<HubStateIn>('/client/state')
    const { id } = await owner.json(`${guild}/channels`, { method: 'POST', json: { name: 'project' } })
    const initial = await read()
    await hold(initial).land()
    expect(store.channel(id)).toBeDefined()
    const old = hold(initial)
    await owner.json(`/client/channels/${id}/settings`, { method: 'PATCH', json: { name: 'renamed' } })
    store.apply('CHANNEL_UPDATE', (await read()).channels.find(c => c.id === id)!)
    await owner.json(`/client/channels/${id}/permissions/${invite.user.id}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
    await hold(await read()).land()
    const fresh = await read()
    expect(fresh.channels.some(c => c.id === id)).toBe(false)
    expect((await owner.json<HubStateIn>('/client/state')).channels.some(c => c.id === id)).toBe(true)
    expect.soft(store.channel(id)).toBeUndefined()
    await old.land()
    expect(store.channel(id)).toBeUndefined()
    expect(store.data.state?.history).toEqual(fresh.history)
    expect(events).toEqual(['CHANNEL_UPDATE'])
  } finally {
    off()
    await t.cleanup()
  }
})

test('overlapping reads preserve every live mention in either order, even when the last read fails', async () => {
  const t = await startTestHub({ extensions: [] })
  const notices: string[] = []
  const off = onIncoming(m => notices.push(m.id))
  try {
    const device = await pairedDevice(t.hub)
    const read = () => device.json<HubStateIn>('/client/state')
    const before = await read()
    const channelId = before.channels.find(c => c.name === 'general')!.id
    await hold(before).land()
    const first = hold(before), second = hold(before)
    for (const text of ['one', 'two']) await t.hub.twin.simulateUserMessage({ channelId, userId: t.config.botUserId, content: `<@${before.me.id}> ${text}` })
    await t.hub.search.flush()
    const { messages } = await device.json<{ messages: Message[] }>(`/client/channels/${channelId}/messages`)
    const [a, b] = messages.slice(-2) as [Message, Message]
    for (const m of [b, a, b]) store.apply('MESSAGE_CREATE', m)
    const fresh = await read()
    expect(fresh.mentions?.[channelId]).toBe(2)
    const compare = () => {
      expect.soft(store.data.mentions).toEqual(fresh.mentions)
      expect.soft(store.lasts[channelId]).toBe(b.id)
      expect.soft(notices).toEqual([b.id, a.id])
    }
    compare()
    await first.land()
    compare()
    await expect(second.interrupt()).rejects.toThrow('interrupted')
    compare()
  } finally {
    off()
    await t.cleanup()
  }
})

test('Talk set up or taken away while an older state is on its way stays as it was said last', async () => {
  const s = fresh()
  await hold({ ...snapshot(), talk: null }, s).land()
  s.setOnline(true)
  const older = hold({ ...snapshot(), talk: null }, s)
  s.apply('TALK_BOT', { user_id: '9' })
  expect(s.data.state?.talk).toBe('9')
  await older.land()
  expect(s.data.state?.talk).toBe('9')
  s.apply('TALK_BOT', { user_id: null })
  expect(s.data.state?.talk).toBeNull()
})
