// Orderings a Playwright wheel cannot guarantee: another layout reading the new
// offset before its scroll event, and a pan continuing after the wheel events stop.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Following } from '../web/src/follow.ts'
import { api, type Message } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  // The list here is no element: nothing is drawn in it, so no row is ever drawn anew.
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} takeRecords() { return [] } })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function list() {
  const el = Object.assign(new EventTarget() as HTMLElement, { scrollHeight: 2000, clientHeight: 800, scrollTop: 1200, toggleAttribute: vi.fn() })
  const follow = new Following()
  const unbind = follow.bind(el)
  follow.settle(el)
  return { el, follow, unbind }
}

test('a live edit before the first scroll notification leaves a fractional wheel step in place', () => {
  const { el, follow } = list()
  follow.nudge(true)
  el.scrollTop -= 0.5
  el.scrollHeight += 22
  follow.keep(el)
  expect(el.scrollTop).toBe(1199.5)
  follow.scrolled(el)
  expect(follow.state).toBe('free')
})

test('layout between a fractional step and its scroll event cannot consume the movement', () => {
  const { el, follow } = list()
  follow.nudge(true)
  el.scrollTop -= 0.5
  follow.keep(el)
  follow.scrolled(el)
  el.scrollHeight += 22
  follow.keep(el)
  expect(el.scrollTop).toBe(1199.5)
  expect(follow.state).toBe('free')
})

test('a reversal that stops short of the end stays free, reaching the end follows again', () => {
  const { el, follow } = list()
  for (const step of [-4, 2, -1, 2, 0.5]) {
    follow.nudge(true)
    el.scrollTop += step
    follow.scrolled(el)
    expect(follow.state).toBe('free')
  }
  follow.nudge(true)
  el.scrollTop += 0.5
  follow.scrolled(el)
  el.scrollHeight += 22
  follow.keep(el)
  expect(el.scrollTop).toBe(1222)
  expect(follow.state).toBe('end')
})

test('a wheel at the limit with no movement still follows later growth', () => {
  const { el, follow } = list()
  follow.nudge(true)
  el.scrollHeight += 22
  follow.keep(el)
  expect(el.scrollTop).toBe(1222)
  expect(follow.state).toBe('end')
})

test('loading history after a wheel settles does not reattach a reader two pixels up', async () => {
  const { el, follow } = list()
  follow.nudge(true)
  el.scrollTop -= 2
  follow.scrolled(el)
  await vi.advanceTimersByTimeAsync(300)
  el.scrollHeight += 500
  follow.scroll(el, el.scrollTop + 500)
  follow.scrolled(el)
  el.scrollHeight += 22
  follow.keep(el)
  expect(el.scrollTop).toBe(1698)
  expect(follow.state).toBe('free')
})

test('a keyboard trading space for scroll after a wheel settles keeps a two pixel gap', async () => {
  const { el, follow } = list()
  follow.nudge(true)
  el.scrollTop -= 2
  follow.scrolled(el)
  await vi.advanceTimersByTimeAsync(300)
  el.scrollHeight += 300
  el.scrollTop += 300
  follow.scrolled(el)
  el.scrollHeight += 24
  follow.keep(el)
  expect(el.scrollTop).toBe(1498)
  expect(follow.state).toBe('free')
})

test('an end event for the previous scroll cannot release rows before a new wheel has moved', async () => {
  const { el, follow } = list()
  follow.nudge(true)
  el.scrollTop -= 30
  follow.scrolled(el)
  const ready = follow.beforePrepend(el)
  const insert = vi.fn()
  void ready!.then(insert)
  follow.nudge(true)
  el.dispatchEvent(new Event('scrollend'))
  await Promise.resolve()
  expect.soft(insert).not.toHaveBeenCalled()
  el.scrollTop -= 1
  follow.scrolled(el)
  el.dispatchEvent(new Event('scrollend'))
  await vi.advanceTimersByTimeAsync(300)
  await ready
  expect(insert).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

test('scrollend on each individual step cannot insert rows between wheel inputs', async () => {
  const { el, follow } = list()
  const insert = vi.fn()
  for (let i = 0; i < 8; i++) {
    follow.nudge(true)
    el.scrollTop -= 2
    follow.scrolled(el)
    if (!i) void follow.beforePrepend(el)!.then(insert)
    el.dispatchEvent(new Event('scrollend'))
    await vi.advanceTimersByTimeAsync(40)
    expect(insert).not.toHaveBeenCalled()
  }
  await vi.advanceTimersByTimeAsync(300)
  expect(insert).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

test('an interrupted wheel that never moves still releases pending rows', async () => {
  const { el, follow } = list()
  follow.nudge(true)
  const insert = vi.fn()
  void follow.beforePrepend(el)!.then(insert)
  await vi.advanceTimersByTimeAsync(300)
  expect(insert).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

for (const moved of [2, 120])
  test(`a ${moved}px touch can request history without changing the list under the finger`, async () => {
    const { el, follow, unbind } = list()
    follow.hold(true, { clientX: 110, clientY: 180 })
    follow.moved(el, { timeStamp: 10, touches: [{ clientX: 110, clientY: 180 + moved }] })
    const insert = vi.fn()
    const ready = follow.beforePrepend(el)
    expect(ready).toBeInstanceOf(Promise)
    void ready!.then(insert)
    await vi.advanceTimersByTimeAsync(400)
    expect(insert).not.toHaveBeenCalled()
    if (moved > 2) {
      el.scrollTop -= 108
      follow.scrolled(el)
    }
    follow.hold(false)
    await Promise.resolve()
    if (moved > 2) {
      expect(insert).not.toHaveBeenCalled()
      el.scrollTop -= 10
      follow.scrolled(el)
      expect(follow.holding(el)).toBe(true)
      el.dispatchEvent(new Event('scrollend'))
      expect(follow.holding(el)).toBe(false)
      await Promise.resolve()
    }
    expect(insert).toHaveBeenCalledTimes(1)
    expect(follow.state).toBe(moved > 2 ? 'free' : 'end')
    // What still listens for the end of his fling goes with the pane.
    unbind()
    expect(vi.getTimerCount()).toBe(0)
  })

for (const end of ['scrollend', 'top', 'quiet', 'jump', 'close'] as const)
  test(`older rows wait for native wheel momentum until ${end}`, async () => {
    const { el, follow, unbind } = list()
    follow.nudge(true)
    el.scrollTop -= 40
    follow.scrolled(el)
    const insert = vi.fn()
    const ready = follow.beforePrepend(el)
    expect(ready).toBeInstanceOf(Promise)
    void ready!.then(insert)
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(100)
      el.scrollTop -= 10
      follow.scrolled(el)
      expect(insert).not.toHaveBeenCalled()
    }
    if (end === 'top') { el.scrollTop = 0; follow.scrolled(el) }
    if (end === 'scrollend') {
      el.dispatchEvent(new Event('scrollend'))
      await Promise.resolve()
      expect(insert).not.toHaveBeenCalled()
    }
    if (end === 'quiet' || end === 'scrollend') await vi.advanceTimersByTimeAsync(300)
    if (end === 'jump') follow.toPresent(el)
    if (end === 'close') unbind()
    await Promise.resolve()
    expect(insert).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

for (const change of ['append', 'jump', 'account'] as const)
  test(`the page still belongs to this reader after waiting for momentum: ${change}`, async () => {
    const s = new (store.constructor as new () => typeof store)()
    const row = (id: string) => ({ id, channel_id: '3', author: { id: '6' }, content: `Row ${id}` } as Message)
    const { el, follow } = list()
    s.data.messages['3'] = { list: [row('51'), row('52')], loading: false, hasMore: true }
    const page = () => s.data.messages['3']!
    const ids = () => page().list.map(m => m.id)
    const read = vi.spyOn(api, 'messages').mockResolvedValueOnce({ messages: [row('50')], hasMore: false })
    follow.nudge(true)
    el.scrollTop -= 30
    follow.scrolled(el)
    s.show('3', () => follow.beforePrepend(el))
    const loading = s.loadMessages('3', { older: true })
    await vi.advanceTimersByTimeAsync(10)
    expect(read).toHaveBeenCalledOnce()
    expect(ids()).toEqual(['51', '52'])
    expect(page().loading).toBe(true)
    if (change === 'append') s['receiveMessage'](row('53'))
    if (change === 'jump') s.data.messages['3'] = { ...page(), list: [row('52')] }
    if (change === 'account') {
      s['accountEpoch']++
      s.data.messages['3'] = { list: [row('51')], hasMore: true, loading: true }
    }
    el.dispatchEvent(new Event('scrollend'))
    await vi.advanceTimersByTimeAsync(300)
    await loading
    expect(ids()).toEqual(change === 'account' ? ['51'] : change === 'jump' ? ['52'] : ['50', '51', '52', '53'])
    expect(page().loading).toBe(change === 'account')
    expect(page().hasMore).toBe(change !== 'append')
  })

for (const result of ['rows', 'offline'] as const)
  test(`history returning during a second pan waits for that pan too: ${result}`, async () => {
    const s = new (store.constructor as new () => typeof store)()
    const row = (id: string) => ({ id, channel_id: '3', author: { id: '6' }, content: `Row ${id}` } as Message)
    const { el, follow } = list()
    s.data.messages['3'] = { list: [row('51')], loading: false, hasMore: true }
    const page = () => s.data.messages['3']!
    const response = Promise.withResolvers<{ messages: Message[]; hasMore: boolean }>()
    vi.spyOn(api, 'messages').mockReturnValueOnce(response.promise)
    follow.nudge(true)
    el.scrollTop -= 30
    follow.scrolled(el)
    const placeholder = follow.beforePrepend(el)
    s.show('3', () => follow.beforePrepend(el))
    const loading = s.loadMessages('3', { older: true }).catch(() => 'offline')
    el.dispatchEvent(new Event('scrollend'))
    await vi.advanceTimersByTimeAsync(400)
    await placeholder
    follow.nudge(true)
    el.scrollTop -= 60
    follow.scrolled(el)
    if (result === 'rows') response.resolve({ messages: [row('50')], hasMore: false })
    else response.reject(new Error('offline'))
    await vi.advanceTimersByTimeAsync(100)
    expect(page().loading).toBe(true)
    expect(page().list).toHaveLength(1)
    el.dispatchEvent(new Event('scrollend'))
    await vi.advanceTimersByTimeAsync(300)
    expect(await loading).toBe(result === 'rows' ? undefined : 'offline')
    expect(page().loading).toBe(false)
    expect(page().list).toHaveLength(result === 'rows' ? 2 : 1)
    expect(vi.getTimerCount()).toBe(0)
  })

test('a missing page above a reader also waits for native scrolling', async () => {
  const s = new (store.constructor as new () => typeof store)()
  const row = (id: string) => ({ id, channel_id: '3', author: { id: '6' }, content: `Row ${id}` } as Message)
  const { el, follow } = list()
  s.data.messages['3'] = { list: [row('49'), row('51')], gaps: [{ after: '49', before: '51' }], loading: false, hasMore: false }
  const page = () => s.data.messages['3']!
  vi.spyOn(api, 'messages').mockResolvedValueOnce({ messages: [row('50')], hasMore: false })
  follow.nudge(true)
  el.scrollTop -= 15
  follow.scrolled(el)
  s.show('3', () => follow.beforePrepend(el))
  const loading = s.fillGap('3', '49', true)
  await vi.advanceTimersByTimeAsync(30)
  expect(page().loading).toBe(true)
  expect(page().list).toHaveLength(2)
  el.dispatchEvent(new Event('scrollend'))
  await vi.advanceTimersByTimeAsync(300)
  await loading
  expect(page().list.map(m => m.id)).toEqual(['49', '50', '51'])
  expect(page().loading).toBe(false)
})

test('a page requested outside chat waits for each open pane and releases a closed one', async () => {
  const s = new (store.constructor as new () => typeof store)()
  const row = (id: string) => ({ id, channel_id: '3', author: { id: '6' }, content: `Row ${id}` } as Message)
  s.data.messages['3'] = { list: [row('51')], loading: false, hasMore: true }
  vi.spyOn(api, 'messages').mockResolvedValueOnce({ messages: [row('50')], hasMore: false })
  const panes = [list(), list()]
  const close = panes.map(({ follow, el }) => {
    follow.nudge(true)
    el.scrollTop -= 20
    follow.scrolled(el)
    return s.show('3', () => follow.beforePrepend(el))
  })
  const loading = s.loadMessages('3', { older: true })
  await vi.advanceTimersByTimeAsync(20)
  expect.soft(s.data.messages['3']!.list).toHaveLength(1)
  panes[0]!.unbind()
  close[0]!()
  await vi.advanceTimersByTimeAsync(20)
  expect.soft(s.data.messages['3']!.list).toHaveLength(1)
  panes[1]!.el.dispatchEvent(new Event('scrollend'))
  await vi.advanceTimersByTimeAsync(300)
  await loading
  expect(s.data.messages['3']!.list.map(m => m.id)).toEqual(['50', '51'])
  panes[1]!.unbind()
  close[1]!()
})

test('a pane can start another pan while the other pane is still moving', async () => {
  const s = new (store.constructor as new () => typeof store)()
  const row = (id: string) => ({ id, channel_id: '3', author: { id: '6' }, content: `Row ${id}` } as Message)
  s.data.messages['3'] = { list: [row('51')], loading: false, hasMore: true }
  vi.spyOn(api, 'messages').mockResolvedValueOnce({ messages: [row('50')], hasMore: false })
  const a = list(), b = list()
  for (const { el, follow } of [a, b]) s.show('3', () => follow.beforePrepend(el))
  b.follow.hold(true, { clientX: 40, clientY: 100 })
  const loading = s.loadMessages('3', { older: true })
  await vi.advanceTimersByTimeAsync(10)
  a.follow.nudge(true)
  a.el.scrollTop -= 2
  a.follow.scrolled(a.el)
  b.follow.hold(false)
  await vi.advanceTimersByTimeAsync(10)
  expect.soft(s.data.messages['3']!.list).toHaveLength(1)
  a.el.dispatchEvent(new Event('scrollend'))
  await vi.advanceTimersByTimeAsync(300)
  await loading
  expect(s.data.messages['3']!.list).toHaveLength(2)
  expect(vi.getTimerCount()).toBe(0)
})
