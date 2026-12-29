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

test('a page nobody sees is told when it is seen again, or after a minute; what its icon counts at once', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.stubGlobal('document', { hidden: true, visibilityState: 'hidden' })
  try {
    store.apply('MESSAGE_CREATE', message('970'))
    await lineRun()
    store.apply('SESSION_STATE', state('busy'))
    await lineRun()
    expect(store.last('81')).toBe('970')
    expect(told).toEqual([])
    vi.advanceTimersByTime(60_000)
    expect(told).toContain('last')
    expect(told.filter((x) => x === 'session')).toHaveLength(1)
    // The next is held anew, and shown as he comes back.
    told.length = 0
    store.apply('MESSAGE_CREATE', message('971'))
    await lineRun()
    expect(told).toEqual([])
    store.endBurst()
    expect(told).toContain('last')
    // Whoever waits for an event itself (a Stop that waits for its run: run-actions.tsx) hears it at once, and finds it applied.
    let heard: string | undefined
    const deaf = store.onEvent(() => { heard = store.data.sessions['81']?.state })
    store.apply('SESSION_STATE', state('done'))
    deaf()
    expect(heard).toBe('done')
    store.endBurst()
    // An extension's own event is its page's to show: nothing here is told for it.
    told.length = 0
    store.apply('THREAD_COUNT', count(8))
    store.apply('EXTENSION_STEPS', { thread_id: '81' })
    store.apply('MESSAGE_CREATE', message('9715'))
    await lineRun()
    expect(told).toEqual([])
    store.endBurst()
    // Nor for what the machines say of themselves, or a thread that moves on; a new name may be the tab's title.
    told.length = 0
    store.apply('MACHINES_UPDATE', [{ name: 'studio', online: true, projects: [] }])
    store.apply('THREAD_UPDATE', { ...given().threads[0], rate_limit_per_user: 5 })
    await lineRun()
    expect(told).toEqual([])
    store.apply('THREAD_UPDATE', { ...given().threads[0], name: 'Named anew' })
    await lineRun()
    expect(told).toContain('all')
    // What an extension keeps beside the store waits with it, told once.
    told.length = 0
    const beside = () => void told.push('beside')
    for (let i = 0; i < 3; i++) { store.whenSeen(beside); store.apply('EXTENSION_STEPS', { n: i }) }
    await lineRun()
    expect(told).toEqual([])
    vi.advanceTimersByTime(60_000)
    expect(told).toEqual(['beside'])
    vi.stubGlobal('document', { hidden: false, visibilityState: 'visible' })
    store.whenSeen(beside)
    expect(told).toEqual(['beside', 'beside'])
    vi.stubGlobal('document', { hidden: true, visibilityState: 'hidden' })
    // An agent that asks for him is on the icon at once, and so is its end; what he changes himself is told too.
    for (const is of ['waiting', 'busy']) {
      told.length = 0
      store.apply('MESSAGE_CREATE', message(is === 'busy' ? '9730' : '9720'))
      store.apply('SESSION_STATE', state(is))
      await lineRun()
      expect(told).toContain('session')
      expect(told).toContain('last')
    }
    told.length = 0
    store.apply('THREAD_COUNT', count(9))
    store.notice('Copied')
    expect(told).toContain('all')
    // An event not known to be of no hurry waits for nothing.
    told.length = 0
    store.apply('CHANNEL_UPDATE', { id: '71', guild_id: '12', type: 0, name: 'new-name', position: 0 })
    await lineRun()
    expect(told).toContain('all')
    // Nor does a change of his rights, though it is passed on like an extension's own.
    told.length = 0
    store.apply('ACCESS_CHANGED', { guild_id: '12' })
    await lineRun()
    expect(told).toContain('all')
  } finally { vi.useRealTimers() }
})

test('the chats that are unread are known by name: one read, marked unread, or two at once', async () => {
  vi.spyOn(api, 'inbox').mockResolvedValue({ mentions: [] } as never)
  store.apply('MESSAGE_CREATE', message('9970'))
  await lineRun()
  expect(store.unread.has('81')).toBe(true)
  store.apply('MESSAGE_ACK', { channel_id: '81', message_id: '9970', manual: false })
  await lineRun()
  expect(store.unread.has('81')).toBe(false)
  store.apply('MESSAGE_ACK', { channel_id: '81', message_id: '9969', manual: true })
  await lineRun()
  expect(store.unread.has('81')).toBe(true)
  store.markSeen('81')
  expect(store.unread.has('81')).toBe(false)
  // Several at once: each is asked about, though the first has moved the marks already.
  store.apply('MESSAGE_CREATE', { ...message('9980'), channel_id: '71' })
  store.apply('MESSAGE_CREATE', message('9981'))
  await lineRun()
  expect([...store.unread]).toEqual(expect.arrayContaining(['71', '81']))
  store.markAllSeen(['71', '81'])
  expect(['71', '81'].filter((id) => store.unread.has(id))).toEqual([])
  // The hub's own copy names no chat: all are compared.
  store.apply('MESSAGE_CREATE', message('9990'))
  await lineRun()
  vi.spyOn(api, 'state').mockResolvedValue({ ...given(), read: { '71': '9999', '81': '9999' } } as never)
  await store.loadState()
  expect(['71', '81'].filter((id) => store.unread.has(id))).toEqual([])
})

test('a page that has not shown what it drew last draws what comes meanwhile with the next picture, and one that keeps up at once', async () => {
  let picture: Array<() => void> = [], now = 1000
  vi.stubGlobal('requestAnimationFrame', (then: () => void) => picture.push(then))
  vi.stubGlobal('document', { hidden: false, visibilityState: 'visible', hasFocus: () => true })
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const shown = async () => { const all = picture; picture = []; for (const then of all) then(); await lineRun() }
  const all = () => told.filter((what) => what === 'all').length
  store.apply('SESSION_STATE', state('busy'))
  await lineRun()
  expect(all()).toBe(1)
  // Its picture is not due yet.
  now += 10
  store.apply('SESSION_STATE', state('waiting'))
  await lineRun()
  expect(all()).toBe(2)
  now += 50
  store.apply('SESSION_STATE', state('busy'))
  await lineRun()
  store.apply('SESSION_STATE', state('waiting'))
  await lineRun()
  expect(store.data.sessions['81']?.state).toBe('waiting')
  expect(all()).toBe(2)
  await shown()
  expect(all()).toBe(3)
  // What he does himself waits for nothing.
  now += 50
  store.apply('SESSION_STATE', state('busy'))
  await lineRun()
  expect(all()).toBe(3)
  store.setOnline(false)
  expect(all()).toBeGreaterThan(3)
  const before = all()
  await shown()
  expect(all()).toBe(before)
  clock.mockRestore()
})
