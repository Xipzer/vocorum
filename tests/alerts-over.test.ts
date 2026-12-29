// Which of the alerts that stand on a device are over (notify.ts): one whose cause still stands never is.
import { afterEach, expect, test, vi } from 'vitest'
import type { HubState } from '../web/src/api.ts'
import { alertsOver, overWithGone, type ShownAlert } from '../web/src/notify.ts'
import { store } from '../web/src/store.ts'

const chat = '100', me = '7'
const at = (more: Partial<ShownAlert>): ShownAlert => ({ tag: chat, channel_id: chat, message_id: '50', kind: 'mention', ...more })
const known = (more: object = {}) => ({ ...store.data, state: { me: { id: me }, dm_calls: [] } as unknown as HubState, seen: { [chat]: '50' }, sessions: {}, sessionsRead: true, reminders: [], inboxReads: { reminders: 'ready' as const }, ...more })
const over = (alert: ShownAlert, d: object = {}) => alertsOver([alert], known(d)).length === 1
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
afterEach(() => vi.unstubAllGlobals())

test('a message, read up to it and not beyond', () => {
  const [read, next] = [at({}), at({ message_id: '51' })]
  expect(alertsOver([read, next], known())).toEqual([read])
  expect(over(at({ channel_id: '101' }))).toBe(false)
  expect(over({ tag: 'terminal:desk', channel_id: '', message_id: null, kind: 'security' })).toBe(false)
})

test('one that names no message, once he is in its chat', () => {
  const met = at({ message_id: null }), ask = at({ message_id: null, kind: 'needs_you' })
  expect(alertsOver([met, ask], known())).toEqual([])
  expect(alertsOver([met, ask], known(), undefined, '101')).toEqual([])
  expect(alertsOver([met, ask], known(), undefined, chat)).toEqual([met])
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

test('a form beside its thread, once it waits no more, whatever he read in the chat', () => {
  const alert = at({ kind: 'needs_you', tag: `form ${chat} plan`, message_id: null }), forms = (...ids: string[]) => ({ state: { me: { id: me }, dm_calls: [], threads: [], forms: ids.map((id) => ({ thread_id: chat, id })) }, sessions: { [chat]: { state: 'done' } } })
  expect(over(alert, forms('plan', 'other'))).toBe(false)
  expect(over(alert, forms('other'))).toBe(true)
  // A hub that does not say which wait.
  expect(over(alert)).toBe(false)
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

test('the alert of a chat that was deleted, or that he may no longer see, is over by the hub\'s own word and by nothing less', async () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const was = { ...store.data }
  const asked: string[] = [], unknown = () => json(404, { error: 'Unknown channel' })
  let answer: (id: string) => Response | Promise<Response> = unknown
  vi.stubGlobal('fetch', async (path: string) => {
    const id = String(path).split('/').at(-1)!
    asked.push(id)
    return answer(id)
  })
  const state = { me: { id: me }, dm_calls: [], channels: [{ id: chat, type: 0 }], threads: [{ id: '102', type: 11 }] } as unknown as HubState
  const page = (more: object = {}) => Object.assign(store.data, known({ state, online: true, presencePending: false, keptAt: undefined, pendingAccess: undefined, opened: {}, accessVersion: 1, ...more }))
  const next = { message_id: '51' }, gone = at({ ...next, channel_id: '101', tag: '101' }), listed = at(next), thread = at({ ...next, channel_id: '102', tag: '102' })
  const [reminder, call] = [{ ...gone, kind: 'reminder', tag: 'reminder-r1' }, { ...gone, kind: 'call' }]
  try {
    page({ reminders: [{ id: 'r1', due: true, at: 1 }], state: { ...state, dm_calls: [{ channel_id: '101', ringing: [me] }] } })
    const over = overWithGone()
    // One that names no message too. A reminder and a call have their own cause, and a page of the app is no chat.
    const nameless = { ...gone, message_id: null }, usage = { tag: 'login:a', channel_id: 'x:usage', kind: 'needs_you' }
    expect(await over([gone, nameless, listed, thread, reminder, call, usage])).toEqual([gone, nameless])
    // Asked once, until his rights change.
    expect(await over([gone, listed])).toEqual([gone])
    expect(asked).toEqual(['101'])

    // Let in again, and the next alert is there before the page hears of it.
    answer = (id) => json(200, { id, type: 11 })
    expect(await over([{ ...gone, message_id: '52' }])).toEqual([])
    expect(asked).toEqual(['101', '101'])
    asked.length = 1

    // The list lacks it, and the hub has it: he was let into it a moment ago, or it is not listed yet.
    answer = (id) => json(200, { id, type: 11 })
    page({ accessVersion: 2 })
    expect(await over([gone])).toEqual([])
    expect(asked).toEqual(['101', '101'])
    // Then it is taken from him.
    answer = unknown
    page({ accessVersion: 3 })
    expect(await over([gone])).toEqual([gone])

    // Before its first list, on what the device kept, with the line cut and while his rights are read, nothing is even asked.
    asked.length = 0
    for (const not of [{ state: null }, { keptAt: 1 }, { online: false }, { presencePending: true }, { pendingAccess: new Set(['*']) }]) {
      page({ accessVersion: 4, ...not })
      expect(await over([gone])).toEqual([])
    }
    expect(asked).toEqual([])

    // A guest's page has no such question, and does not ask in vain at each change.
    page({ accessVersion: 4, state: { ...state, guest: true } })
    expect(await over([gone])).toEqual([])
    expect(asked).toEqual([])

    // No answer, another one, and one from before his rights changed again say nothing. It is asked again.
    page({ accessVersion: 5 })
    for (const other of [() => json(404, { error: 'Not found' }), () => json(502, { error: 'Bad gateway' }), () => Promise.reject(new TypeError('Failed to fetch')), () => { store.data.accessVersion!++; return unknown() }]) {
      answer = other
      expect(await over([gone])).toEqual([])
    }
    // The line was cut while the hub was asked, or the chat was listed by then.
    answer = () => { store.data.online = false; return unknown() }
    page({ accessVersion: 8 })
    expect(await over([gone])).toEqual([])
    answer = () => { store.data.state = { ...state, threads: [{ id: '101', type: 11 }] } as unknown as HubState; return unknown() }
    page({ accessVersion: 9 })
    expect(await over([gone])).toEqual([])
    answer = unknown
    page({ accessVersion: 10 })
    expect(await over([gone])).toEqual([gone])
  } finally {
    Object.assign(store.data, was)
  }
})

test('a message newer than all that is left of its chat: only the hub can say that it was deleted', async () => {
  const was = { ...store.data }, last = vi.spyOn(store, 'last'), asked: string[] = []
  let answer = () => json(404, { error: 'Unknown message' })
  vi.stubGlobal('fetch', async (path: string) => { asked.push(String(path).split('/').at(-1)!); return answer() })
  const state = { me: { id: me }, dm_calls: [], channels: [{ id: chat, type: 1 }], threads: [] } as unknown as HubState
  const page = (more: object = {}) => Object.assign(store.data, known({ state, online: true, presencePending: false, keptAt: undefined, pendingAccess: undefined, accessVersion: 1, ...more }))
  page()
  const alert = at({ message_id: '51' }), over = overWithGone()
  try {
    // Its news has not come yet: he slept, and the line looks open.
    last.mockReturnValue('50')
    answer = () => json(200, { id: '51' })
    expect(await over([alert])).toEqual([])
    answer = () => { throw new TypeError('Failed to fetch') }
    expect(await over([alert])).toEqual([])
    expect(asked).toEqual(['51', '51'])

    // Not asked while something there is unread, once it is there, or for a question.
    asked.length = 0
    page({ seen: { [chat]: '49' } })
    expect(await over([alert])).toEqual([])
    page({ seen: { [chat]: '50' } })
    last.mockReturnValue('51')
    expect(await over([alert])).toEqual([])
    last.mockReturnValue('50')
    page({ sessions: { [chat]: { state: 'waiting' } } })
    expect(await over([{ ...alert, kind: 'needs_you' }])).toEqual([])
    expect(asked).toEqual([])

    answer = () => json(404, { error: 'Unknown message' })
    expect(await over([alert])).toEqual([alert])
    expect(await over([alert])).toEqual([alert])
    expect(asked).toEqual(['51'])
  } finally { last.mockRestore(); Object.assign(store.data, was) }
})
