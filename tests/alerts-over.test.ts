// Which of the alerts that stand on a device are over (notify.ts): one whose cause still stands never is.
import { afterEach, expect, test, vi } from 'vitest'
import type { HubState } from '../web/src/api.ts'
import { alertsOver, type ShownAlert } from '../web/src/notify.ts'
import { store } from '../web/src/store.ts'

const chat = '100', me = '7'
const at = (more: Partial<ShownAlert>): ShownAlert => ({ tag: chat, channel_id: chat, message_id: '50', kind: 'mention', ...more })
const known = (more: object = {}) => ({ ...store.data, state: { me: { id: me }, dm_calls: [] } as unknown as HubState, seen: { [chat]: '50' }, sessions: {}, sessionsRead: true, reminders: [], inboxReads: { reminders: 'ready' as const }, ...more })
const over = (alert: ShownAlert, d: object = {}) => alertsOver([alert], known(d)).length === 1
afterEach(() => vi.unstubAllGlobals())

test('a message, read up to it and not beyond', () => {
  const [read, next] = [at({}), at({ message_id: '51' })]
  expect(alertsOver([read, next], known())).toEqual([read])
  expect(over(at({ channel_id: '101' }))).toBe(false)
  expect(over({ tag: 'terminal:desk', channel_id: '', message_id: null, kind: 'security' })).toBe(false)
})

test('a question, while its session waits', () => {
  const ask = at({ kind: 'needs_you', message_id: '51' })
  expect(over(ask, { sessions: { [chat]: { state: 'waiting' } } })).toBe(false)
  expect(over(ask, { sessions: { [chat]: { state: 'running' } } })).toBe(true)
  expect(over(ask, { sessionsRead: false })).toBe(false)
  // What the hub says of a pass there is no question of the session.
  expect(over({ ...ask, message_id: null })).toBe(false)
  // Nor is what stands at a page: an iPhone names that in the chat's place (place.rs).
  expect(over({ tag: 'login:a', channel_id: 'x:usage', kind: 'needs_you' })).toBe(false)
})

test('a reminder about a message he read long ago stands until it is done or put off', () => {
  const due = at({ kind: 'reminder', tag: 'reminder-r1', message_id: '3' }), now = Date.now()
  expect(over(due, { reminders: [{ id: 'r1', due: true, at: now - 1000 }] })).toBe(false)
  // Its alert comes just before the hub counts it as due.
  expect(over(due, { reminders: [{ id: 'r1', due: false, at: now + 1000 }] })).toBe(false)
  expect(over(due, { reminders: [], inboxReads: { reminders: 'loading' } })).toBe(false)
  expect(over({ ...due, tag: chat }, { reminders: [] })).toBe(false)
  expect(over(due, { reminders: [{ id: 'r2', due: true, at: now }] })).toBe(true)
  expect(over(due, { reminders: [{ id: 'r1', due: false, at: now + 3_600_000 }] })).toBe(true)
})

test('a call, while it rings for him, whatever he has read', () => {
  const ring = at({ kind: 'call' }), calls = (ringing: string[], channel_id = chat) => ({ state: { me: { id: me }, dm_calls: [{ channel_id, ringing }] } })
  expect(over(ring, calls([me]))).toBe(false)
  expect(over(ring, calls(['8']))).toBe(true)
  expect(over(ring, calls([me], '101'))).toBe(true)
  expect(over(ring)).toBe(true)
})

test('nothing is judged by what the page knew before the line was cut, until all of it is read again', async () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const s = new (store.constructor as new () => typeof store)()
  Object.assign(s.data, { online: true, presencePending: false, sessionsRead: true })
  expect(s.upToDate()).toBe(true)
  s.setOnline(false)
  expect(s.upToDate()).toBe(false)
  s.setOnline(true)
  expect(s.upToDate()).toBe(false)
  Object.assign(s.data, { presencePending: false })
  expect(s.upToDate()).toBe(true)
  Object.assign(s.data, { keptAt: 1 })
  expect(s.upToDate()).toBe(false)
  Object.assign(s.data, { keptAt: undefined })
  // The sessions are asked for apart, and come later.
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  void s.loadOverview()
  expect(s.upToDate()).toBe(false)
})
