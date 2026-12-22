import { afterEach, expect, test, vi } from 'vitest'
import { ApiError, type ThreadLive } from '../web/src/api.ts'
import { applyLive, askLive, keepReasoning, keptReasoning, useLiveRun } from '../web/src/live-run.ts'
import { receiveQueue, rereadQueue, useThreadQueue } from '../web/src/queue.ts'

const { read, call, subscriptions, events, viewers, changes, snapshots, data, hidden } = vi.hoisted(() => ({
  read: vi.fn<(thread: string) => Promise<ThreadLive>>(),
  call: vi.fn(),
  events: new Set<(type: string, data: unknown) => void>(),
  viewers: new Set<() => void>(), changes: new Set<() => void>(), snapshots: new Set<() => void>(),
  data: { sessions: {}, state: { device: { id: 'one' } }, pendingAccess: undefined as Set<string> | undefined }, hidden: new Set<string>(),
  subscriptions: [] as Array<() => void>,
}))
vi.mock('../web/src/api.ts', () => ({ api: { threadLive: read }, reportLive: vi.fn(), call,
  ApiError: class extends Error { constructor(readonly status: number) { super() } },
}))
vi.mock('../web/src/store.ts', () => ({ store: {
  data, channel: (id: string) => hidden.has(id) ? undefined : { id },
  onEvent: (fn: (type: string, data: unknown) => void) => events.add(fn),
  onViewerChange: (fn: () => void) => viewers.add(fn),
  subscribe: (fn: () => void) => { changes.add(fn); return () => changes.delete(fn) },
  onSnapshot: (fn: () => void) => snapshots.add(fn),
  whenTold: (tell: () => void) => tell(),
} }))
vi.mock('react', () => ({
  useCallback: (fn: unknown) => fn,
  useSyncExternalStore(subscribe: (listener: () => void) => () => void, snapshot: () => unknown) {
    subscriptions.push(subscribe(() => {}))
    return snapshot()
  },
}))

afterEach(() => {
  for (const off of subscriptions.splice(0)) off()
  for (const reset of viewers) reset()
  hidden.clear()
  data.pendingAccess = undefined
  snapshot()
  call.mockReset()
  read.mockReset()
})

function event(type: string, body: unknown = null) { for (const fn of events) fn(type, body) }
function snapshot() {
  data.state = structuredClone(data.state)
  for (const tell of [...snapshots, ...changes]) tell()
}

const view = (thread_id: string, run: string, seq: number, text: string, offset = 0): ThreadLive => ({
  thread_id, run, seq, reasoning: { block: 'text', offset, text }, tools: [],
})

test.each(['empty', 'previous'])('a slow %s reconnect read cannot replace newer socket progress', async (id) => {
  useLiveRun(id)
  read.mockResolvedValueOnce(id === 'empty' ? { thread_id: id, run: null } : view(id, 'previous', 99, 'stale'))
  askLive(id)
  applyLive(id, view(id, 'current', 1, 'fresh'))
  await Promise.resolve()
  expect(useLiveRun(id)).toMatchObject({ run: 'current', text: 'fresh' })
})

test('a missed prefix still recovers if an older read was pending when the gap arrived', async () => {
  const id = 'gap'
  useLiveRun(id)
  read.mockResolvedValueOnce({ thread_id: id, run: null }).mockResolvedValueOnce(view(id, 'current', 2, 'read this'))
  askLive(id)
  applyLive(id, view(id, 'current', 2, 'this', 5))
  await vi.waitFor(() => expect(useLiveRun(id)).toMatchObject({ run: 'current', text: 'read this' }), { timeout: 500 })
})

test('a reconnect without a focus reply needs its own live snapshot, even with a read pending', async () => {
  const id = 'open', old = Promise.withResolvers<ThreadLive>()
  useLiveRun(id)
  read.mockReturnValueOnce(old.promise).mockResolvedValueOnce(view(id, 'new', 1, 'started offline'))
  askLive(id)
  event('RESYNC')
  await Promise.resolve()
  old.resolve({ thread_id: id, run: null })
  await old.promise
  expect(useLiveRun(id)?.text).toBe('started offline')
  expect(read).toHaveBeenCalledTimes(2)
})

test('a new connection takes the live run from its focus reply, never a second read or a pre-gap answer', async () => {
  const id = 'focused', old = Promise.withResolvers<ThreadLive>()
  useLiveRun(id)
  read.mockReturnValueOnce(old.promise)
  askLive(id)
  event('RESYNC', { focus: true })
  applyLive(id, view(id, 'new', 1, 'from the focus reply'))
  old.resolve(view(id, 'old', 9, 'from before the gap'))
  await old.promise
  await Promise.resolve()
  expect(useLiveRun(id)?.text).toBe('from the focus reply')
  expect(read).toHaveBeenCalledTimes(1)
})

test('a focus reconnect whose reply never comes reads the run once after a short wait; a reply in time costs no read', async () => {
  vi.useFakeTimers()
  try {
    const id = 'withheld'
    useLiveRun(id)
    applyLive(id, view(id, 'r1', 1, 'thinking'))
    read.mockResolvedValueOnce({ thread_id: id, run: null })
    event('RESYNC', { focus: true })
    await vi.advanceTimersByTimeAsync(1900)
    expect(read).not.toHaveBeenCalled()
    expect(useLiveRun(id)?.text).toBe('thinking')
    await vi.advanceTimersByTimeAsync(200)
    expect(read).toHaveBeenCalledTimes(1)
    expect(useLiveRun(id)).toBeNull()
    // The hub answers in time: nothing is read.
    const other = 'answered'
    useLiveRun(other)
    event('RESYNC', { focus: true })
    // The hub answers every watched thread.
    applyLive(id, { thread_id: id, run: null })
    applyLive(other, { thread_id: other, run: null })
    await vi.advanceTimersByTimeAsync(5000)
    expect(read).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})

test('a reused thread and message never inherit folded or pending progress across viewers', async () => {
  const id = 'reuse', late = Promise.withResolvers<ThreadLive>()
  useLiveRun(id)
  keepReasoning('card', 'former viewer')
  read.mockReturnValueOnce(late.promise).mockResolvedValueOnce(view(id, 'new', 1, 'current'))
  askLive(id)
  for (const reset of viewers) reset()
  event('RESYNC')
  await Promise.resolve()
  late.resolve(view(id, 'old', 90, 'previous'))
  await late.promise
  expect(useLiveRun(id)?.text).toBe('current')
  expect(keptReasoning('card')).toBeNull()
})

test('permission refresh retires active progress, ignores late data and restores only an authorised run', async () => {
  const id = 'permissions', late = Promise.withResolvers<ThreadLive>()
  useLiveRun(id)
  applyLive(id, view(id, 'active', 1, 'private'))
  read.mockReturnValueOnce(late.promise).mockResolvedValueOnce(view(id, 'new', 2, 'back'))
  askLive(id)
  data.pendingAccess = new Set(['guild'])
  event('ACCESS_CHANGED')
  applyLive(id, view(id, 'active', 4, 'late frame'))
  late.resolve(view(id, 'old', 5, 'obsolete'))
  await late.promise
  expect(useLiveRun(id)).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
  data.pendingAccess = undefined
  snapshot()
  await Promise.resolve()
  expect(useLiveRun(id)?.text).toBe('back')
  read.mockRejectedValueOnce(new ApiError(403, 'denied'))
  askLive(id)
  await Promise.resolve()
  expect(useLiveRun(id)).toBeNull()
})

const report = (total: number, reportedAt = 10) => ({ channel_id: 'here', items: [], total, reportedAt, vouched: true })
const visible = () => useThreadQueue('here', true)?.total

test('the strip and tags share one refresh after the new state, skipping chats closed during resync', async () => {
  call.mockResolvedValue(report(2))
  visible(); visible()
  expect(call).toHaveBeenCalledTimes(1)
  useThreadQueue('elsewhere', true)
  call.mockClear().mockResolvedValue(report(7))
  event('RESYNC')
  subscriptions.pop()!()
  for (const tell of changes) tell()
  expect(call).not.toHaveBeenCalled()
  snapshot()
  await vi.waitFor(() => expect(visible()).toBe(7))
  expect(call.mock.calls.map(([url]) => url)).toEqual(['/client/threads/here/queue'])
})

test('a queue report received during a stale read wins even in the same millisecond', async () => {
  call.mockResolvedValue(report(1))
  visible()
  await vi.waitFor(() => expect(visible()).toBe(1))
  const late = Promise.withResolvers<unknown>()
  call.mockReturnValueOnce(late.promise)
  const reading = rereadQueue('here')
  receiveQueue(report(8, 11))
  late.resolve(report(3, 11))
  await reading
  expect(visible()).toBe(8)
})

test('a viewer change retires a pending queue even when the same thread stays mounted', async () => {
  call.mockResolvedValue(report(2))
  visible()
  receiveQueue(report(5))
  const late = Promise.withResolvers<unknown>()
  call.mockReturnValueOnce(late.promise)
  const reading = rereadQueue('here')
  for (const reset of viewers) reset()
  expect(visible()).toBeUndefined()
  await rereadQueue('here')
  late.resolve(report(9, 13))
  await reading
  expect(visible()).toBe(2)
})

test.each(['ACCESS_CHANGED', 'CHANNEL_PERMISSIONS_UPDATE', 'THREAD_DELETE', 'CHANNEL_DELETE', 'RESYNC'])('%s removes a revoked queue and fences a late response', async type => {
  const late = Promise.withResolvers<unknown>()
  call.mockResolvedValue(report(2))
  visible()
  receiveQueue(report(5))
  call.mockReturnValueOnce(late.promise)
  const reading = rereadQueue('here')
  if (type.endsWith('DELETE')) hidden.add('here')
  event(type, { id: 'here', channel_id: 'here' })
  if (type !== 'RESYNC') expect(visible()).toBeUndefined()
  hidden.add('here')
  snapshot()
  receiveQueue(report(8, 12))
  late.resolve(report(9, 13))
  await reading
  expect(visible()).toBeUndefined()
  expect(call).toHaveBeenCalledTimes(2)
  hidden.clear()
  event('ACCESS_CHANGED')
  snapshot()
  await vi.waitFor(() => expect(visible()).toBe(2))
})

test.each([401, 403, 404])('a denied queue read (%i) clears private data; an interruption preserves it', async status => {
  call.mockResolvedValue(report(1))
  visible()
  receiveQueue(report(5))
  call.mockRejectedValueOnce(new ApiError(0, 'offline')).mockRejectedValueOnce(new ApiError(status, 'denied'))
  await rereadQueue('here')
  expect(visible()).toBe(5)
  await rereadQueue('here')
  expect(visible()).toBeUndefined()
  receiveQueue(report(7, 12))
  expect(visible()).toBeUndefined()
  await rereadQueue('here')
  expect(visible()).toBe(1)
})
