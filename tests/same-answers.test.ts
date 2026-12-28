// After each return the app asks for all of its lists again, and mostly hears what it has. What says the same stays the
// object it was, and nobody is told of it: the page was drawn anew for each of the answers.
import { afterEach, expect, test, vi } from 'vitest'
import { api, type HubStateIn } from '../web/src/api.ts'
import { elapsedRun, sampledEnds } from '../web/src/run-clock.ts'
import { onceHeld, store } from '../web/src/store.ts'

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

test('a run of which only a part is new keeps its clock: since when it goes, and how far what it left running is', async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const now = Date.now(), model = { id: 'opus', provider: 'anthropic' }, activity = { source: 'agent', working: true, workers: false, background: 1, endsFrom: now - 60_000, endsAt: now + 60_000 }
  let lastStep = 'Reads the plan'
  vi.spyOn(api, 'state').mockImplementation((async () => structuredClone(given)) as never)
  vi.spyOn(api, 'overview').mockImplementation((async () => structuredClone({ machines: lists.overview.machines, sessions: [{ id: '71', title: 'Pier', state: 'busy', machine: 'one', runStartedAt: now - 300_000, lastStep, model, activity }], server_time_ms: now })) as never)
  const read = async () => {
    await store.loadState()
    for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done))
    const one = store.data.sessions['71']!
    return [one.lastStep, elapsedRun(one) !== null, sampledEnds(one) !== undefined]
  }
  Object.assign(store.data, { online: true })
  expect(await read()).toEqual(['Reads the plan', true, true])
  lastStep = 'Writes the test'
  expect(await read()).toEqual(['Writes the test', true, true])
})

test('what is done once all is read is done with what the last read brought, not with what stood before it', async () => {
  vi.useFakeTimers()
  const tell = () => (store as unknown as { set(some: object): void }).set({ notice: null })
  try {
    const ran: string[] = []
    let read = false
    // As an effect that hangs on the count: drawn anew by what came, it is made again before anything else goes on.
    const effect = (count: number) => onceHeld(() => read, () => ran.push(`counts ${count}`))
    let off = effect(0)
    read = true
    tell()
    off(); off = effect(3)
    vi.runAllTimers()
    expect(ran).toEqual(['counts 3'])
    // Where nothing is drawn for it, it runs all the same, once each time.
    read = false; tell(); read = true; tell(); tell()
    vi.runAllTimers()
    expect(ran).toEqual(['counts 3', 'counts 3'])
    off()
  } finally { vi.useRealTimers() }
})
