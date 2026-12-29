// A page that never heard one of the hub's events, though the hub answers it (web/src/line-back.ts): counted once, while it stands so.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

type Told = { s: string; ms: number; took: { answer: number } }
let data: Record<string, unknown>, store: { data: typeof data; onlineAt: number; subscribe: (tell: () => void) => void }
let changed: () => void, answered: (asked: number) => void, seen: () => void, told: Told[], page: { visibilityState: string; addEventListener: (what: string, tell: () => void) => void }

const set = (more: Record<string, unknown>) => {
  Object.assign(data, more)
  if (more['online']) store.onlineAt = performance.now()
  changed()
}
const look = (visible: boolean) => { page.visibilityState = visible ? 'visible' : 'hidden'; seen() }
const never = () => told.filter((one) => one.s === 'never')

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  data = { state: null, online: false }
  told = []
  store = { data, onlineAt: 0, subscribe: (tell) => { changed = tell } }
  page = { visibilityState: 'visible', addEventListener: (_what, tell) => { seen = tell } }
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
  vi.doMock('../web/src/store.ts', () => ({ store }))
  vi.doMock('../web/src/api.ts', () => ({ hubAnswers: () => new Promise(() => {}), lineBack: () => {}, lineHeard: () => {}, reconnectNow: () => {}, onAnswered: (tell: typeof answered) => { answered = tell } }))
  vi.doMock('../web/src/native.ts', () => ({ appCan: () => true, freshHub: () => {}, native: true }))
  vi.doMock('../web/src/why-away.ts', () => ({ seemsAsleep: () => false }))
  vi.doMock('../web/src/load-record.ts', () => ({ tellGap: (_at: number, s: string, ms: number, took: Told['took']) => told.push({ s, ms, took }) }))
  await import('../web/src/line-back.ts' as string)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  for (const name of ['store', 'api', 'native', 'why-away', 'load-record']) vi.doUnmock(`../web/src/${name}.ts`)
})
const mine = { state: { guild: { id: '1' } } }

test('a page with the hub\'s state and none of its events is counted once, while it stands so', () => {
  set(mine)
  vi.advanceTimersByTime(14_000)
  expect(told).toEqual([])
  vi.advanceTimersByTime(2000)
  expect(told).toMatchObject([{ s: 'never', ms: 15_000, took: { answer: 0, asked: 0, pill: 0, untrue: 0 } }])
  set({ typing: 1 })
  vi.advanceTimersByTime(60_000)
  set({ online: true })
  expect(told).toHaveLength(1)
})

test('a start as ever, one of somebody without a server, and a page that had events are none', () => {
  set({ state: { guild: null } })
  vi.advanceTimersByTime(60_000)
  set(mine)
  vi.advanceTimersByTime(3000)
  set({ online: true })
  vi.advanceTimersByTime(60_000)
  set({ online: false, eventsClosed: true })
  vi.advanceTimersByTime(60_000)
  expect(told).toEqual([])
  set({ online: true })
  expect(told.map((one) => one.s)).toEqual(['seen'])
})

test('only the time in view counts: behind another page the app tells it nothing', () => {
  look(false)
  set(mine)
  vi.advanceTimersByTime(60_000)
  look(true)
  vi.advanceTimersByTime(10_000)
  look(false)
  vi.advanceTimersByTime(60_000)
  look(true)
  vi.advanceTimersByTime(14_000)
  expect(told).toEqual([])
  vi.advanceTimersByTime(2000)
  expect(never()).toHaveLength(1)
})

test('one that opened on what was kept is counted from the hub\'s first answer, and not again as its gap ends', () => {
  set({ ...mine, keptAt: 5 })
  vi.advanceTimersByTime(60_000)
  expect(told).toEqual([])
  answered(performance.now())
  vi.advanceTimersByTime(16_000)
  expect(told).toMatchObject([{ s: 'never', ms: 75_000, took: { answer: 60_000 } }])
  set({ online: true, keptAt: undefined })
  expect(told).toHaveLength(1)
})
