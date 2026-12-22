// His settings under late replies (propagation family "authorisation and late replies"): the hub
// ends on his last click, and a refusal or an answer for a gone account puts back nothing newer. The real store, the api held by hand.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, type HubStateIn, type Service } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const me = { id: '31', username: 'Owner' }
const state = { input_guild_id: '12', bot: { id: '20' }, me, device: { id: '54' }, users: [me], guilds: [{ id: '12' }], guild: { id: '12' }, hub_owner: true,
  channels: [{ id: '71', guild_id: '12', type: 0 }], threads: [], features: [], roles: {}, read: {}, mentions: {}, lasts: {} } as unknown as HubStateIn
const list = (status: Service['status']) => ({ services: [{ unit: 'web.service', kind: 'service', status, since: 1 }] as unknown as Service[] })
function held<T>() {
  let release!: (value: T) => void
  const promise = new Promise<T>((resolve) => { release = resolve })
  // A refusal the store never awaits (a click it dropped) is still settled here: mark it handled.
  promise.catch(() => {})
  return { promise, release }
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
  for (const name of ['inbox', 'markUnread', 'schedules', 'routines', 'bookmarks', 'requests', 'markRead'])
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

test('Leave then Join reach the hub in the order clicked, so the hub ends on the last click', async () => {
  const leave = held<unknown>()
  const sent: boolean[] = []
  // The order is kept where the writes go out (writes.ts), so the hub's answers are held here, not the api's.
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.includes('/thread-members/')) return Response.json({})
    sent.push(init?.method === 'PUT')
    if (init?.method === 'DELETE') await leave.promise
    return Response.json({})
  }))
  const leaving = store.setThreadMember('81', false)
  const joining = store.setThreadMember('81', true)
  await new Promise((r) => setTimeout(r, 10))
  expect(sent).toEqual([false])
  expect(store.data.state?.left_threads ?? []).not.toContain('81')
  leave.release({})
  await Promise.all([leaving, joining])
  expect(sent).toEqual([false, true])
})

test('a refused Leave answering after another account signed in neither changes nor reports to that account', async () => {
  const leave = held<unknown>()
  vi.spyOn(api, 'threadMember').mockReturnValueOnce(leave.promise)
  const leaving = store.setThreadMember('81', false)
  const other = { id: '32', username: 'Other' }
  vi.mocked(api.state).mockResolvedValueOnce({ ...structuredClone(state), me: other, users: [other], left_threads: ['81'] } as HubStateIn)
  await store.loadState()
  leave.release(Promise.reject(new Error('refused')))
  await expect(leaving).resolves.toBeUndefined()
  expect(store.data.state?.left_threads).toEqual(['81'])
})

test('a refused Leave answering after a fresh read leaves that read standing', async () => {
  const leave = held<unknown>()
  vi.spyOn(api, 'threadMember').mockReturnValueOnce(leave.promise)
  const leaving = store.setThreadMember('81', false).catch(() => {})
  vi.mocked(api.state).mockResolvedValueOnce({ ...structuredClone(state), left_threads: ['81'] } as HubStateIn)
  await store.loadState()
  leave.release(Promise.reject(new Error('refused')))
  await leaving
  expect(store.data.state?.left_threads).toEqual(['81'])
})

test('a refused Close DM puts back only its own DM, not one closed while it was out', async () => {
  const first = held<unknown>()
  vi.spyOn(api, 'closeDm').mockReturnValueOnce(first.promise).mockResolvedValueOnce({})
  const closing = store.setDmClosed('a', true).catch(() => {})
  await store.setDmClosed('b', true)
  first.release(Promise.reject(new Error('refused')))
  await closing
  expect(Object.keys(store.data.closedDms)).toEqual(['b'])
})
