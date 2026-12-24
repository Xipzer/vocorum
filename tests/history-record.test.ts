import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { historyLanded, historyMoved, onHistory, waitSeen, type HistoryRecord } from '../web/src/history-record.ts'

const told: HistoryRecord[] = []
let off = () => {}
const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
const turn = (to: 'visible' | 'hidden') => { page.visibilityState = to; page.dispatchEvent(new Event('visibilitychange')) }
beforeEach(() => { vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] }); vi.stubGlobal('window', globalThis); vi.stubGlobal('document', page); told.length = 0; off = onHistory((r) => told.push(r)) })
afterEach(() => { off(); vi.useRealTimers(); vi.unstubAllGlobals() })
const plain = () => told.map(({ at: _, ...r }) => r)

test('the V is told as it leaves his view, once, less the moment before it is drawn; one he never saw is not', () => {
  const gone = waitSeen('top')
  vi.advanceTimersByTime(1400)
  gone(); gone()
  const short = waitSeen('gap')
  vi.advanceTimersByTime(150)
  short()
  expect(plain()).toEqual([{ k: 'history-wait', s: 'top', ms: 1200 }])
})

test('a landing is told once the list moves again, not by the few px of its rows, and without a time where it stays', () => {
  const el = { scrollTop: 5800 } as HTMLElement
  historyLanded(el, 'edge', 100)
  vi.advanceTimersByTime(200)
  el.scrollTop = 5804; historyMoved(el)
  expect(told).toEqual([])
  vi.advanceTimersByTime(300)
  el.scrollTop = 5700; historyMoved(el); historyMoved(el)
  historyLanded(el, 'rest', 50)
  vi.advanceTimersByTime(6000)
  expect(plain()).toEqual([{ k: 'history-landing', s: 'edge', c: 100, ms: 500 }, { k: 'history-landing', s: 'rest', c: 50 }])
})

test('the time the app is put away is no wait of his, and no landing', () => {
  const gone = waitSeen('top'), el = { scrollTop: 5800 } as HTMLElement
  vi.advanceTimersByTime(700)
  turn('hidden')
  vi.advanceTimersByTime(600_000)
  turn('visible')
  vi.advanceTimersByTime(500)
  gone()
  historyLanded(el, 'rest', 50)
  const now = performance.now()
  const clock = vi.spyOn(performance, 'now').mockReturnValue(now + 600_000)
  el.scrollTop = 5000; historyMoved(el)
  clock.mockRestore()
  expect(plain()).toEqual([{ k: 'history-wait', s: 'top', ms: 1000 }, { k: 'history-landing', s: 'rest', c: 50 }])
})
