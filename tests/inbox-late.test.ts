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
  vi.spyOn(api, 'services').mockResolvedValue({ available: true, ...list('running') })
  vi.spyOn(api, 'state').mockResolvedValue(structuredClone(state))
  store.setOnline(true)
  await store.loadState()
})

afterEach(() => {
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
