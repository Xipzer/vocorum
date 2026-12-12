import { afterEach, expect, test, vi } from 'vitest'
import type { ThreadLive } from '../web/src/api.ts'
import { applyLive, askLive, useLiveRun } from '../web/src/live-run.ts'

const { read, subscriptions } = vi.hoisted(() => ({
  read: vi.fn<(thread: string) => Promise<ThreadLive>>(),
  subscriptions: [] as Array<() => void>,
}))
vi.mock('../web/src/api.ts', () => ({ api: { threadLive: read }, reportLive: vi.fn() }))
vi.mock('../web/src/store.ts', () => ({ store: { data: { sessions: {} }, onEvent: vi.fn(), subscribe: vi.fn(), whenTold: (tell: () => void) => tell() } }))
vi.mock('react', () => ({
  useSyncExternalStore(subscribe: (listener: () => void) => () => void, snapshot: () => unknown) {
    subscriptions.push(subscribe(() => {}))
    return snapshot()
  },
}))

afterEach(() => {
  for (const off of subscriptions.splice(0)) off()
  read.mockReset()
})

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
