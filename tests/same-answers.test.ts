// After each return the app asks for all of its lists again, and mostly hears what it has. What says the same stays the
// object it was, and nobody is told of it: the page was drawn anew for each of the answers.
import { afterEach, expect, test, vi } from 'vitest'
import { api, type HubStateIn } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const me = { id: '31', username: 'Owner' }
const given = { input_guild_id: '12', bot: { id: '20' }, me, device: { id: '54', name: 'Phone' }, users: [me], guilds: [{ id: '12', name: 'Home' }], guild: { id: '12', name: 'Home' }, hub_owner: true,
  channels: [{ id: '71', guild_id: '12', type: 0, name: 'general', position: 0, last_message_id: '900' }], threads: [],
  private_channels: [], features: [], roles: {}, members: {}, voice_states: [], presence: {}, notifications: { settings: {} }, favourites: ['71'], closed_dms: { 72: '5' }, links: { 71: { liaison: 1 } }, output: {}, read: { 71: '900' }, mentions: {},
} as unknown as HubStateIn
const lists = {
  overview: { machines: [{ id: 'one', name: 'One', online: true }], sessions: [{ channel_id: '71', status: 'idle' }] },
  reminders: { reminders: [{ id: '1', at: 5, text: 'Later' }] },
  schedules: { schedules: [{ id: '2', at: 6 }] },
  bookmarks: { bookmarks: [] },
  requests: { requests: [{ id: '3', created_at: 7, status: 'pending' }] },
  routines: { machines: [{ id: 'one', routines: [] }] },
  services: { services: [{ id: 'a', name: 'A', state: 'running' }], host: null },
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test('a return on which nothing is new tells the page of the state alone', async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  let round = structuredClone(lists)
  for (const name of Object.keys(lists) as (keyof typeof lists)[]) if (name in api) vi.spyOn(api, name as 'requests').mockImplementation(async () => structuredClone(round[name]) as never)
  const state = vi.spyOn(api, 'state').mockImplementation((async () => structuredClone(given)) as never)
  const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done)) }
  await store.loadState()
  await settled()
  const told: string[][] = []
  let was = store.data
  const off = store.subscribe(() => {
    told.push(Object.keys(store.data).filter((key) => store.data[key as keyof typeof was] !== was[key as keyof typeof was]))
    was = store.data
  })
  await store.loadState()
  await settled()
  expect(state).toHaveBeenCalledTimes(2)
  expect(told.flat().filter((key) => ['seen', 'favourites', 'closedDms', 'links', 'machines', 'sessions', 'reminders', 'scheduled', 'bookmarks', 'requests', 'routines', 'services'].includes(key))).toEqual([])
  // One that does say something new is told.
  round = { ...round, overview: { ...round.overview, machines: [{ id: 'one', name: 'One', online: false }] } }
  told.length = 0
  await store.loadState()
  await settled()
  expect(told.flat()).toContain('machines')
  off()
})
