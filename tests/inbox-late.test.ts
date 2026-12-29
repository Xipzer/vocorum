// Inbox actions under late replies (propagation family "authorisation and late replies"): a refusal
// puts back nothing that a newer read has settled. The real store, the api held by hand.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, type Bookmark, type HubStateIn, type Service } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const me = { id: '31', username: 'Owner' }
const state = { input_guild_id: '12', bot: { id: '20' }, me, device: { id: '54' }, users: [me], guilds: [{ id: '12' }], guild: { id: '12' }, hub_owner: true,
  channels: [{ id: '71', guild_id: '12', type: 0 }], threads: [], features: [], roles: {}, read: {}, mentions: {}, lasts: {} } as unknown as HubStateIn
const list = (status: Service['status']) => ({ services: [{ unit: 'web.service', kind: 'service', status, since: 1 }] as unknown as Service[] })
function held<T>() {
  let release!: (value: T) => void, fail!: (error: Error) => void
  const promise = new Promise<T>((resolve, reject) => { release = resolve; fail = reject })
  return { promise, release, fail }
}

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
  vi.spyOn(api, 'inbox').mockReturnValue(new Promise(() => {}))
  vi.spyOn(api, 'bookmarks').mockResolvedValue({ bookmarks: [] })
  vi.spyOn(api, 'services').mockResolvedValue({ available: true, ...list('running') })
  vi.spyOn(api, 'state').mockResolvedValue(structuredClone(state))
  store.setOnline(true)
  await store.loadState()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})


const bookmark = { message: { id: '91', channel_id: '71', content: 'Saved', author: me, timestamp: '2026-12-18T10:00:00.000Z' }, channel: { id: '71', name: 'general' }, saved_at: '2026-12-18T10:01:00.000Z' } as unknown as Bookmark

test('a refused bookmark removal after a newer read does not put back a row that read left out', async () => {
  vi.spyOn(api, 'bookmarks').mockResolvedValueOnce({ bookmarks: [bookmark] })
  await store.loadInboxList('bookmarks')
  const removal = held<Bookmark | undefined>()
  vi.spyOn(api, 'bookmark').mockReturnValueOnce(removal.promise)
  const removing = store.toggleBookmark('71', '91').catch(() => {})
  vi.mocked(api.bookmarks).mockResolvedValue({ bookmarks: [] })
  await store.loadInboxList('bookmarks')
  removal.fail(new Error('The channel is no longer visible'))
  await removing
  await new Promise((r) => setTimeout(r, 10))
  expect(store.data.bookmarks).toEqual([])
})

test('a refused bookmark removal with no newer read puts the row back', async () => {
  vi.spyOn(api, 'bookmarks').mockResolvedValueOnce({ bookmarks: [bookmark] })
  await store.loadInboxList('bookmarks')
  vi.spyOn(api, 'bookmark').mockRejectedValueOnce(new Error('Refused'))
  await expect(store.toggleBookmark('71', '91')).rejects.toThrow('Refused')
  expect(store.data.bookmarks?.map((b) => b.message.id)).toEqual(['91'])
})

test('a refused bookmark removal after a newer read that still had the row shows the row again', async () => {
  vi.spyOn(api, 'bookmarks').mockResolvedValue({ bookmarks: [bookmark] })
  await store.loadInboxList('bookmarks')
  const removal = held<Bookmark | undefined>()
  vi.spyOn(api, 'bookmark').mockReturnValueOnce(removal.promise)
  const removing = store.toggleBookmark('71', '91').catch(() => {})
  await store.loadInboxList('bookmarks')
  expect(store.data.bookmarks).toEqual([])
  removal.fail(new Error('Refused'))
  await removing
  await expect.poll(() => store.data.bookmarks?.map((b) => b.message.id)).toEqual(['91'])
})

// A second server, its thread and a DM. Losing that server leaves the home server and DM alone.
function inboxSnapshot(second = true) {
  return {
    ...structuredClone(state),
    guilds: second ? [{ id: '12' }, { id: '13' }] : [{ id: '12' }],
    channels: [...state.channels, ...(second ? [{ id: '72', guild_id: '13', type: 0 }] : [])],
    threads: second ? [{ id: '73', guild_id: '13', parent_id: '72', type: 11 }] : [],
    private_channels: [{ id: '74', type: 1 }], read: { '71': '1' },
    mentions: { ...(second && { '72': 3, '73': 1 }), '71': 2, '74': 1 },
  } as unknown as HubStateIn
}

async function loadInbox() {
  vi.useFakeTimers()
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.mocked(api.state).mockImplementation(async () => inboxSnapshot())
  await store.loadState()
}

test('only my removal starts the access check, even without a subsequent guild event', async () => {
  await loadInbox()
  store.apply('GUILD_MEMBER_REMOVE', { guild_id: '13', user: { id: '32' } })
  expect(store.data.pendingAccess).toBeUndefined()
  vi.mocked(api.state).mockResolvedValueOnce(inboxSnapshot(false))
  store.apply('GUILD_MEMBER_REMOVE', { guild_id: '13', user: me })
  expect(store.data.pendingAccess?.has('13')).toBe(true)
  await vi.advanceTimersByTimeAsync(150)
  expect(store.data.pendingAccess).toBeUndefined()
  expect(store.data.mentions).toEqual({ '71': 2, '74': 1 })
})

test.each(['MENTIONS_DISMISSED', 'MENTIONS_RESTORED'])('%s cannot bring back withdrawn channels or threads', async type => {
  await loadInbox()
  const late = { mentions: { '72': 8, '73': 5, '71': 4, '74': 1 } }
  store.apply('ACCESS_CHANGED', { guild_id: '13' })
  vi.mocked(api.state).mockResolvedValueOnce(inboxSnapshot(false))
  const read = store.loadState()
  store.apply(type, late)
  await read
  expect(store.data.mentions).toEqual({ '71': 4, '74': 1 })
  store.apply(type, { mentions: { '72': 9, '73': 9, '74': 2 } })
  expect(store.data.mentions).toEqual({ '74': 2 })
  store.apply('ACCESS_CHANGED', { guild_id: '13' })
  const regrant = store.loadState()
  store.apply(type, late)
  await regrant
  expect(store.data.mentions).toEqual({ '72': 3, '73': 1, '71': 4, '74': 1 })
  store.apply(type, late)
  expect(store.data.mentions).toEqual(late.mentions)
})

test('a second access change supersedes the first read and its replay', async () => {
  await loadInbox()
  store.apply('ACCESS_CHANGED', { guild_id: '13' })
  const first = store.loadState()
  store.apply('MENTIONS_RESTORED', { mentions: { '72': 7, '71': 2 } })
  store.apply('ACCESS_CHANGED', { guild_id: '12' })
  vi.mocked(api.state).mockResolvedValueOnce(inboxSnapshot(false))
  const second = store.loadState()
  await Promise.all([first, second])
  expect(store.data.pendingAccess).toBeUndefined()
  expect(store.data.mentions).toEqual({ '71': 2, '74': 1 })
})

const counted = (ids: string[]) => ({ mentions: [], counted: ids }) as never
const soon = () => new Promise((r) => setTimeout(r, 10))

test('a count asked for before a new state is not taken from its answer, also where both numbers are the same', async () => {
  vi.mocked(api.state).mockResolvedValue({ ...structuredClone(state), mentions: { '71': 1 } } as never)
  await store.loadState()
  const early = held<never>()
  vi.mocked(api.inbox).mockReturnValueOnce(early.promise).mockResolvedValue(counted(['95']))
  store.apply('MESSAGE_DELETE', { id: '90', channel_id: '71' })
  // The one there was is gone and another one came: one, as before.
  await store.loadState()
  early.release(counted([]))
  await soon()
  expect(store.data.mentions).toEqual({ '71': 1 })
})

test('a mention edited in while it was read, marked unread and edited out again counts no more', async () => {
  const words = (content: string) => ({ id: '90', channel_id: '71', content, author: { id: '32', username: 'sam' }, mentions: [], timestamp: '2026-12-18T10:00:00.000Z' })
  store.apply('MESSAGE_CREATE', words('The tide is out.'))
  store.apply('MESSAGE_ACK', { channel_id: '71', message_id: '90', manual: false })
  store.apply('MESSAGE_UPDATE', words('The tide is out, <@31>.'))
  vi.mocked(api.inbox).mockResolvedValueOnce(counted(['90'])).mockResolvedValue(counted([]))
  store.apply('MESSAGE_ACK', { channel_id: '71', message_id: '80', manual: true })
  await soon()
  expect(store.data.mentions).toEqual({ '71': 1 })
  store.apply('MESSAGE_UPDATE', words('The tide is out.'))
  await soon()
  expect(store.data.mentions).toEqual({})
})

test('a mention edited out while no line was there, and in again after it, is counted', async () => {
  const words = (content: string) => ({ id: '96', channel_id: '71', content, author: { id: '32', username: 'sam' }, mentions: [], timestamp: '2026-12-18T10:00:00.000Z' })
  store.apply('MESSAGE_CREATE', words('The tide is out, <@31>.'))
  expect(store.data.mentions).toEqual({ '71': 1 })
  // Edited out meanwhile: nothing told it, and the new state counts none.
  await store.loadState()
  expect(store.data.mentions).toEqual({})
  vi.mocked(api.inbox).mockResolvedValue(counted(['96']))
  store.apply('MESSAGE_UPDATE', words('The tide is in, <@31>.'))
  await soon()
  expect(store.data.mentions).toEqual({ '71': 1 })
})
