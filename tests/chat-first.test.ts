// The chat he looks at goes before the page's other reads (chat-first.ts): what waits, and what ends the wait.
import { afterEach, expect, test, vi } from 'vitest'
import { call } from '../web/src/api.ts'
import { chatsFirst, itsTurn } from '../web/src/chat-first.ts'
import { bindInput } from '../web/src/input-owner.ts'
import type { HubState } from '../web/src/api.ts'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const open = () => { let end = () => {}; const answer = new Promise<void>((done) => { end = done }); return { answer, end } }

test('the state, the sign-in and the chat go at once, the rest once they are in', async () => {
  const state = open(), page = open(), went: string[] = []
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.stubGlobal('fetch', async (path: string) => { went.push(path); return new Response('{}', { headers: { 'content-type': 'application/json' } }) })
  chatsFirst(['8'], [state.answer, page.answer])
  const asked = ['/client/overview', '/client/state?n=1', '/client/auth/status', '/client/channels/8/messages?limit=50', '/client/channels/80/messages?limit=50',
    '/client/channels/8/links', '/client/threads/8/live', '/client/threads/8/queue', '/client/threads/8/jobs'].map((path) => call(path))
  // What is to say at once whether the hub answers, and a change he makes, wait for nothing.
  asked.push(call('/client/requests', { once: true }), call('/client/read', { method: 'POST' }))
  await vi.waitFor(() => expect(went).toHaveLength(7))
  expect(went).toEqual(['/client/state?n=1', '/client/auth/status', '/client/channels/8/messages?limit=50', '/client/threads/8/live', '/client/threads/8/queue', '/client/requests', '/client/read'])
  state.end()
  await new Promise((done) => setTimeout(done, 20))
  expect(went).toHaveLength(7)
  page.end()
  await Promise.all(asked)
  expect(went.slice(7)).toEqual(['/client/overview', '/client/channels/80/messages?limit=50', '/client/channels/8/links', '/client/threads/8/jobs'])
  expect(itsTurn('/client/overview')).toBeUndefined()
})

test('an answer that fails ends the wait, one that never comes holds nothing for longer than five seconds', async () => {
  vi.useFakeTimers()
  chatsFirst(['8'], [Promise.reject(new Error('no')), Promise.resolve()])
  await vi.advanceTimersByTimeAsync(0)
  expect(itsTurn('/client/overview')).toBeUndefined()
  chatsFirst(['8'], [new Promise(() => {})])
  let over = false
  void itsTurn('/client/overview')!.then(() => { over = true })
  await vi.advanceTimersByTimeAsync(4_900)
  expect(over).toBe(false)
  await vi.advanceTimersByTimeAsync(200)
  expect(over).toBe(true)
  // A second start or return takes the place of the first, and leaves nobody waiting on it.
  chatsFirst(['8'], [new Promise(() => {})])
  const first = itsTurn('/client/overview')!
  chatsFirst(['9'], [Promise.resolve()])
  await first
})

test('what one person asked is not asked for another who signed in while it waited', async () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const went: string[] = [], as = (id: string) => bindInput({ bot: { id: '1' }, me: { id } } as unknown as HubState)
  vi.stubGlobal('fetch', async (path: string) => { went.push(path); return new Response('{}', { headers: { 'content-type': 'application/json' } }) })
  as('2')
  const page = open()
  chatsFirst(['8'], [page.answer])
  const asked = call('/client/overview').then(() => 'answered', () => 'refused')
  as('3')
  page.end()
  expect(await asked).toBe('refused')
  expect(went).toEqual([])
  await call('/client/overview')
  expect(went).toEqual(['/client/overview'])
})

test('asked twice while it waits, it goes once; asked again on its way, it goes again', async () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const went: string[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => { init.signal?.throwIfAborted(); went.push(path); return new Response(`{"n":${went.length}}`, { headers: { 'content-type': 'application/json' } }) })
  const page = open(), stop = new AbortController()
  chatsFirst(['8'], [page.answer])
  const twice = [call('/client/services'), call('/client/services')], given = call('/client/overview', { signal: stop.signal }).catch(() => 'given up')
  stop.abort()
  page.end()
  expect(await Promise.all(twice)).toEqual([{ n: 1 }, { n: 1 }])
  expect(await given).toBe('given up')
  expect(await Promise.all([call('/client/services'), call('/client/services')])).toEqual([{ n: 2 }, { n: 3 }])
  expect(went).toEqual(['/client/services', '/client/services', '/client/services'])
})
