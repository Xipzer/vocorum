// What his agents did last, kept on the device for a start that has not heard it yet (kept-fleet.ts). The real store, the
// api held by hand; each start is a page of its own, over the same device.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { HubStateIn, SessionSummary } from '../web/src/api.ts'

const me = { id: '31', username: 'Owner' }
const chat = (id: string, more = {}) => ({ id, guild_id: '12', parent_id: '71', type: 11, name: `Thread ${id}`, permissions: '68608', ...more })
const state = (more = {}) => ({ input_guild_id: '12', bot: { id: '20' }, me, device: { id: '54' }, users: [me], guilds: [{ id: '12' }], guild: { id: '12' }, hub_owner: true, machines: ['studio'],
  channels: [{ id: '71', guild_id: '12', type: 0 }], threads: [chat('81'), chat('82'), chat('83'), chat('84')], features: [], roles: {}, read: {}, mentions: {}, lasts: {}, ...more }) as unknown as HubStateIn
const session = (id: string, state: string, more = {}) => ({ id, state, title: `Thread ${id}`, machine: 'studio', project: 'light', projectId: 'light', since: '2030-01-01T00:00:00Z', lastMessageId: null, ...more }) as unknown as SessionSummary
const rests = { source: 'agent', working: false, workers: false }
const BUSY = session('81', 'busy', { runStartedAt: 1_000, activity: { ...rests, working: true } })
const BESIDE = session('82', 'idle', { activity: { ...rests, background: 2 } })
const ASKS = session('83', 'waiting', { activity: rests, ask: { text: 'Which one?', messageId: '9001' } })
const IDLE = session('84', 'idle', { activity: rests })
const machine = { name: 'studio', online: true, waiting: 1, running: 1, failed: 0 }

function device() {
  class StorageCopy {
    [key: string]: unknown
    getItem(key: string) { return Object.hasOwn(this, key) ? String(this[key]) : null }
    setItem(key: string, value: string) { this[key] = String(value) }
    removeItem(key: string) { delete this[key] }
  }
  return new StorageCopy()
}
const kept = () => JSON.parse(localStorage.getItem('lastRead:fleet') ?? 'null') as { owner: string; at: number; value: { sessions: Record<string, SessionSummary>; machines: unknown[] } } | null

/** A page opened anew on this device: the hub says `now`, and its second answer comes with `answer`. */
async function start(now = state(), sessions = [BUSY, BESIDE, ASKS, IDLE]) {
  vi.resetModules()
  vi.stubGlobal('window', undefined)
  const { api } = await import('../web/src/api.ts')
  const all = { ...await import('../web/src/store.ts'), ...await import('../web/src/kept-fleet.ts') }
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const quiet = api as unknown as Record<string, () => Promise<unknown>>
  for (const name of ['inbox', 'markUnread', 'schedules', 'routines', 'bookmarks', 'requests', 'markRead', 'services']) if (typeof quiet[name] === 'function') vi.spyOn(quiet, name).mockResolvedValue({})
  const gate = Promise.withResolvers<unknown>()
  vi.spyOn(api, 'overview').mockImplementation(() => gate.promise as never)
  vi.spyOn(api, 'state').mockImplementation(async () => structuredClone(now))
  all.store.setOnline(true)
  // Whose this device is, as message-cache.ts writes it where it has a database.
  localStorage.setItem('messagesOwner', `20:${now.me.id}`)
  await all.store.loadState()
  return { ...all, api, answer: async (of = sessions) => { gate.resolve({ machines: [machine], sessions: structuredClone(of), server_time_ms: Date.now() }); await vi.advanceTimersByTimeAsync(1) } }
}
/** A page that heard the hub, and is gone. */
async function before(now?: HubStateIn, sessions?: SessionSummary[]) {
  const page = await start(now, sessions)
  await page.answer()
  await vi.advanceTimersByTimeAsync(5000)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', device())
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('a start has what each did last until the hub says it, and says itself that it is only that', async () => {
  await before()
  // Those that rest are not kept, and it is there without the app having been put away.
  expect(Object.keys(kept()!.value.sessions)).toEqual(['81', '82', '83'])
  const { store, toldSession, answer } = await start()
  expect(store.data).toMatchObject({ sessionsRead: false, sessionsKept: true, machines: [] })
  expect(Object.values(store.data.sessions).map((s) => [s.id, s.state, s.activity?.background, s.asOf !== undefined, s.runStartedAt, s.runWas])).toEqual([
    ['81', 'busy', undefined, true, null, 1_000], ['82', 'idle', 2, true, undefined, undefined],
    // A question still waits.
    ['83', 'waiting', undefined, false, undefined, undefined]])
  for (const id of ['81', '82', '83']) expect(toldSession(store.data, id)).toBe(undefined)
  const seen: string[] = []
  store.subscribe(() => { seen.push(Object.values(store.data.sessions).map((s) => s.state).join()) })
  await answer()
  expect(store.data).toMatchObject({ sessionsRead: true, sessionsKept: undefined })
  expect(toldSession(store.data, '81')).toMatchObject({ state: 'busy', runStartedAt: 1_000 })
  expect(Object.values(store.data.sessions).filter((s) => s.kept || s.asOf !== undefined)).toEqual([])
  expect(new Set(seen)).toEqual(new Set(['busy,idle,waiting,idle']))
})

test('once the app says that the hub is away, those that worked are nobody\'s word any more, until the hub speaks of them', async () => {
  const page = await start()
  await page.answer()
  const { shownState, placedAs } = await import('../web/src/background.ts'), { unheardWords } = await import('../web/src/unheard.ts')
  const shown = () => ['81', '82', '83', '84'].map((id) => shownState(page.store.data.sessions[id]))
  expect(shown()).toEqual(['busy', 'background', 'waiting', 'idle'])
  const heard = Date.now()
  page.store.setOnline(false)
  await vi.advanceTimersByTimeAsync(120_000)
  page.store.unheard()
  expect(shown()).toEqual(['unheard', 'unheard', 'waiting', 'idle'])
  // A filter and an order have them where they were, and the words are of the hub's last word.
  expect(['81', '82', '83', '84'].map((id) => placedAs(page.store.data.sessions[id]))).toEqual(['busy', 'background', 'waiting', 'idle'])
  const at = page.store.data.sessions['81']!.asOf!
  expect(Math.abs(at - heard)).toBeLessThan(5000)
  expect(unheardWords(page.store.data.sessions['82']!)).toMatch(/^Was working in the background, last heard of /)
  // It is of now, and not of the next start.
  page.store.saveFleet(true)
  expect(Object.values(kept()!.value.sessions).filter((s) => s.unheard)).toEqual([])
  expect(Object.keys(kept()!.value.sessions)).toEqual(['81', '82', '83'])
  page.store.setOnline(true)
  expect(shown()[0]).toBe('unheard')
  ;(page.store as unknown as { applyEvent: (type: string, d: unknown) => void }).applyEvent('SESSION_STATE', session('81', 'idle', { activity: rests }))
  expect(shown()).toEqual(['idle', 'unheard', 'waiting', 'idle'])
})

test('what the hub says of one meanwhile stands over what was kept of it', async () => {
  await before()
  const { store, toldSession } = await start()
  ;(store as unknown as { applyEvent: (type: string, d: unknown) => void }).applyEvent('SESSION_STATE', session('81', 'idle', { activity: rests }))
  expect(toldSession(store.data, '81')?.state).toBe('idle')
  await store.loadState()
  expect(store.data.sessions['81']!.state).toBe('idle')
  expect(store.data.sessions['82']!.kept).toBe(true)
})

test('of a chat he may no longer read nothing is shown, nor anything to another person', async () => {
  await before()
  const fewer = await start(state({ threads: [chat('82'), chat('83')] }))
  expect(Object.keys(fewer.store.data.sessions)).toEqual(['82', '83'])
  const other = await start(state({ me: { id: '32', username: 'Sam' } }))
  expect([other.store.data.sessions, other.store.data.sessionsKept]).toEqual([{}, undefined])
})

test('a chat he may no longer read goes from the device with that word, though the list of the agents does not come', async () => {
  await before()
  await start(state({ threads: [chat('82'), chat('83', { permissions: '0' })] }))
  expect(Object.keys(kept()!.value.sessions)).toEqual(['82'])
  // Nor is one written that the hub's list names all the same.
  await before(state({ threads: [chat('81'), chat('82'), chat('83', { permissions: '0' })] }))
  expect(Object.keys(kept()!.value.sessions)).toEqual(['81', '82'])
})

test('an agent the hub says is gone does not come back from what was kept, though the list is still to come', async () => {
  await before()
  const { store } = await start()
  ;(store as unknown as { updateSession: (id: string) => void }).updateSession('81')
  await store.loadState()
  expect(Object.keys(store.data.sessions)).toEqual(['82', '83'])
})

test('signed out in another window, a page still open does not write it again', async () => {
  await before()
  const page = await start()
  localStorage.removeItem('lastRead:fleet')
  localStorage.removeItem('messagesOwner')
  vi.spyOn(page.api, 'state').mockImplementation(async () => structuredClone(state({ threads: [chat('82')] })))
  await page.store.loadState()
  expect(kept()).toBe(null)
})

test('it goes with a sign-out, and is not written again by the page that did it', async () => {
  await before()
  const page = await start()
  await page.answer()
  const { forgetMessages } = await import('../web/src/message-cache.ts')
  await forgetMessages().catch(() => {})
  expect(kept()).toBe(null)
  page.store.saveFleet(true)
  expect(kept()).toBe(null)
})

test('it is as old as the hub\'s last word, and not kept for longer than his chats are', async () => {
  await before()
  const at = kept()!.at
  vi.setSystemTime(at + 20 * 60_000)
  expect((await start()).store.data.sessions['81']!.asOf).toBe(at)
  vi.setSystemTime(at + 400 * 86_400_000)
  expect((await start()).store.data.sessions).toEqual({})
})
