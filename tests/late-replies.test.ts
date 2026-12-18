// Late replies (propagation family "authorisation and late replies"): a request's answer that
// arrives after something newer must not stand in for it. The real store, the api held by hand.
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

test('a service list read before a restart, answering after it, does not undo what the restart reported', async () => {
  const read = held<Awaited<ReturnType<typeof api.services>>>()
  vi.mocked(api.services).mockReturnValueOnce(read.promise)
  const reading = store.loadServices()
  vi.spyOn(api, 'serviceControl').mockResolvedValueOnce(list('restarting'))
  await store.controlService('web.service', 'restart')
  expect(store.data.services?.[0]?.status).toBe('restarting')
  read.release({ available: true, ...list('running') })
  await reading
  expect(store.data.services?.[0]?.status).toBe('restarting')
})

test('a restart answering after a reconnect has read the list again does not replace that newer list', async () => {
  const control = held<{ services: Service[] }>()
  vi.spyOn(api, 'serviceControl').mockReturnValueOnce(control.promise)
  const acting = store.controlService('web.service', 'restart')
  store.setOnline(false)
  store.setOnline(true)
  vi.mocked(api.services).mockResolvedValueOnce({ available: true, ...list('running') })
  await store.loadServices()
  control.release(list('restarting'))
  await acting
  expect(store.data.services?.[0]?.status).toBe('running')
})
