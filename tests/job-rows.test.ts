import { expect, test, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  event: (_type: string, _data: unknown) => {},
  changed: vi.fn(),
  off: [] as (() => void)[],
}))
vi.mock('../web/src/store.ts', () => ({ store: {
  onEvent: (fn: typeof harness.event) => { harness.event = fn },
  subscribe: () => () => {}, data: {},
} }))
vi.mock('../web/src/api.ts', () => ({ call: vi.fn() }))
vi.mock('react', () => ({
  useEffect: () => {}, useCallback: (fn: unknown) => fn,
  useSyncExternalStore: (subscribe: (fn: () => void) => () => void, snapshot: () => unknown) => {
    harness.off.push(subscribe(harness.changed))
    return snapshot()
  },
}))

test('job progress only wakes its card, including moves, replacement and deletion', async () => {
  vi.stubGlobal('window', {})
  try {
    // The browser module is typechecked by the web project, which has DOM types.
    const modulePath = '../web/src/jobs.ts'
    const { useJobFor }: { useJobFor: (thread: string, id: string) => { id: string } | null } = await import(modulePath)
    const watch = (thread: string, id: string) => {
      const listener = harness.changed = vi.fn()
      useJobFor(thread, id)
      harness.changed = vi.fn()
      return listener
    }
    const one = watch('here', 'one'), two = watch('here', 'two'), other = watch('there', 'one')
    const put = (id: string, message_id: string, updated_at: number) => harness.event('THREAD_JOB', { thread_id: 'here', job: { id, message_id, updated_at } })
    put('a', 'one', 1)
    expect(one).toHaveBeenCalledTimes(1)
    expect(two).not.toHaveBeenCalled()
    put('a', 'two', 2)
    expect(one).toHaveBeenCalledTimes(2)
    expect(two).toHaveBeenCalledTimes(1)
    put('b', 'two', 3)
    expect(useJobFor('here', 'two')?.id).toBe('b')
    harness.event('THREAD_JOB', { thread_id: 'here', deleted: true, id: 'b' })
    expect(useJobFor('here', 'two')?.id).toBe('a')
    expect(two).toHaveBeenCalledTimes(3)
    expect(other).not.toHaveBeenCalled()
    for (const off of harness.off.splice(0)) off()
    put('a', 'two', 4)
    expect(two).toHaveBeenCalledTimes(3)
  } finally {
    vi.unstubAllGlobals()
  }
})
