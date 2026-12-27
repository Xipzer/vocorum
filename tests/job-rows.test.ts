import { expect, test, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  data: { online: true, viewerVersion: 0, accessVersion: 0, state: { features: ['jobs', 'job-cancel'], hub_owner: true }, pendingAccess: undefined as Set<string> | undefined },
  event: (_type: string, _data: unknown) => {},
  snapshot: () => {},
  held: undefined as Set<() => void> | undefined,
  reset: () => {},
  cards: (_thread: string): { land: (jobs?: unknown[]) => void; drop: () => void } | undefined => undefined,
  kept: undefined as Record<string, unknown[]> | undefined,
  keeps: (): unknown => undefined,
  call: vi.fn(),
  leave: () => {},
  changed: vi.fn(),
  off: [] as (() => void)[],
}))
vi.mock('../web/src/store.ts', () => ({ store: {
  onEvent: (fn: typeof harness.event) => { harness.event = fn },
  onSnapshot: (fn: () => void) => { harness.snapshot = fn },
  whenTold: (fn: () => void) => harness.held ? harness.held.add(fn) : fn(),
  onViewerChange: (fn: () => void) => { harness.reset = fn },
  onPageCards: (fn: typeof harness.cards) => { harness.cards = fn },
  subscribe: () => () => {}, data: harness.data, channel: (id: string) => ({ id }),
}, useGrant: () => '', grantGuard: () => { const { viewerVersion, accessVersion } = harness.data; return () => viewerVersion === harness.data.viewerVersion && accessVersion === harness.data.accessVersion } }))
// What the device keeps of them has a test of its own; it needs a real window.
vi.mock('../web/src/last-read.ts', () => ({ lastRead: (_: string, now: () => unknown) => { harness.keeps = now; return { get: () => harness.kept && { value: harness.kept }, set: (kept: typeof harness.kept) => { harness.kept = kept }, drop: () => {} } } }))
vi.mock('../web/src/api.ts', () => ({ call: harness.call, ApiError: class extends Error {} }))
// How a press waits for the hub is told in job-cancel.browser.test.ts; here it is in reach.
vi.mock('../web/src/hub-away.ts', () => ({ STOP_WAIT_MS: 0, whenHubAnswers: (act: () => unknown) => act() }))
vi.mock('react', () => ({
  useEffect: (start: () => (() => void) | undefined) => { harness.leave = start() ?? (() => {}) }, useCallback: (fn: unknown) => fn,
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
    const { useJobFor, useReadJobs }: { useJobFor: (thread: string, id: string) => { id: string } | null; useReadJobs: (id: string) => void } = await import(modulePath)
    harness.call.mockResolvedValue({ jobs: [] })
    useReadJobs('here')
    await Promise.resolve()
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
    harness.leave()
    harness.reset()
    vi.unstubAllGlobals()
  }
})

test('reconnect refreshes mounted chats once each; hidden cards cannot return from a pre-gap read', async () => {
  vi.stubGlobal('window', globalThis)
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobFor } = await import(modulePath)
    const mount = (key: string) => { useReadJobs(key); return harness.leave }
    const job = { thread_id: 'old', id: 'work', message_id: 'card', updated_at: 1 }
    const late = Promise.withResolvers<{ jobs: typeof job[] }>()
    harness.call.mockReset().mockResolvedValue({ jobs: [] }).mockReturnValueOnce(late.promise)
    mount('old')()
    for (let i = 0; i < 333; i++) mount(String(i))()
    const one = mount('open'), two = mount('open'), other = mount('split')
    one()
    await Promise.resolve()
    harness.call.mockClear()
    harness.event('RESYNC', null)
    expect(harness.call.mock.calls.map(([path]) => path)).toEqual(['/client/threads/open/jobs', '/client/threads/split/jobs'])
    late.resolve({ jobs: [job] })
    await Promise.resolve()
    expect(useJobFor('old', 'card')).toBeNull()
    two(); other()
    harness.call.mockClear()
    harness.event('RESYNC', null)
    expect(harness.call).not.toHaveBeenCalled()
    harness.call.mockResolvedValueOnce({ jobs: [job] })
    const off = mount('old')
    expect(harness.call).toHaveBeenCalledTimes(1)
    harness.event('THREAD_JOB', { thread_id: 'old', id: 'work', deleted: true })
    await Promise.resolve()
    expect(useJobFor('old', 'card')).toBeNull()
    off()
  } finally {
    harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
  }
})

test('a hidden retry waits for entry, and an old viewer cannot clear a new subscription', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobFor } = await import(modulePath)
    const late = Promise.withResolvers<unknown>()
    harness.call.mockReset().mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(late.promise).mockResolvedValue({ jobs: [] })
    useReadJobs('a')
    await Promise.resolve()
    harness.leave()
    await vi.advanceTimersByTimeAsync(1600)
    expect(harness.call).toHaveBeenCalledTimes(1)
    useReadJobs('a')
    expect(harness.call).toHaveBeenCalledTimes(2)
    const old = harness.leave
    harness.reset()
    useReadJobs('a')
    old()
    harness.event('RESYNC', null)
    expect(harness.call).toHaveBeenCalledTimes(4)
    late.resolve({ jobs: [{ thread_id: 'a', id: 'old', message_id: 'card' }] })
    await Promise.resolve()
    expect(useJobFor('a', 'card')).toBeNull()
  } finally {
    harness.leave(); harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

for (const tagged of [false, true]) for (const terminal of ['done', 'failed']) {
  test(`late job progress: ${terminal}, ${tagged ? 'run id' : 'legacy'} keeps its result and the same-label retry`, async () => {
    vi.stubGlobal('window', globalThis)
    try {
      const modulePath = '../web/src/jobs.ts'
      const { useReadJobs, useJobFor, useJobs } = await import(modulePath)
      const old = { thread_id: 'here', id: 'copy', label: 'Packing', message_id: 'one', state: 'running', started_at: 10, updated_at: 11,
        ...(tagged && { run_id: 'first' }) }
      const end = { ...old, state: terminal, updated_at: 13, ended_at: 13 }
      const retry = { ...old, message_id: 'two', started_at: 15, updated_at: 16, ...(tagged && { run_id: 'second' }) }
      const sibling = { ...retry, id: 'other', message_id: 'three' }
      const send = (job: typeof old) => harness.event('THREAD_JOB', { thread_id: 'here', job })
      harness.call.mockReset().mockResolvedValueOnce({ jobs: [end, sibling] })
      useReadJobs('here')
      await Promise.resolve()
      send(old)
      expect.soft(useJobFor('here', 'one')).toEqual(end)
      send(retry)
      send({ ...old, state: 'stalled' })
      expect.soft(useJobFor('here', 'two')).toEqual(retry)
      expect.soft(useJobFor('here', 'one')).toBeNull()
      expect(useJobFor('here', 'three')).toEqual(sibling)
      expect(useJobs('here')).toHaveLength(2)
      expect(harness.call).toHaveBeenCalledTimes(1)
    } finally {
      harness.leave(); harness.reset()
      for (const off of harness.off.splice(0)) off()
      vi.unstubAllGlobals()
    }
  })
}

for (const tagged of [false, true]) test(`late job progress: a reconnect can overtake the last event (${tagged ? 'run id' : 'legacy'})`, async () => {
  vi.stubGlobal('window', globalThis)
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobFor, useJobs } = await import(modulePath)
    const job = { thread_id: 'here', id: 'copy', label: 'Packing', message_id: 'one', state: 'running', started_at: 10, updated_at: 11,
      ...(tagged && { run_id: 'first' }) }
    const retry = { ...job, message_id: 'two', started_at: 20, updated_at: 21, ...(tagged && { run_id: 'second' }) }
    const done = { ...job, state: 'done', updated_at: 13, ended_at: 13 }
    const late = Promise.withResolvers<unknown>()
    harness.call.mockReset().mockResolvedValueOnce({ jobs: [job] }).mockReturnValueOnce(late.promise)
    useReadJobs('here')
    await Promise.resolve()
    harness.event('RESYNC', null)
    // This is newer than the page, but older than the committed read.
    harness.event('THREAD_JOB', { thread_id: 'here', job: { ...job, updated_at: 12 } })
    late.resolve({ jobs: [retry, { ...done, id: '@one' }] })
    await Promise.resolve()
    expect.soft(useJobFor('here', 'two')).toEqual(retry)
    expect.soft(useJobFor('here', 'one')?.state).toBe('done')
    // The inverse race: a read caught the old run before the new event.
    harness.call.mockResolvedValueOnce({ jobs: [done] })
    harness.event('RESYNC', null)
    harness.event('THREAD_JOB', { thread_id: 'here', job: { ...retry, updated_at: 22 } })
    await Promise.resolve()
    expect(useJobs('here')).toEqual([{ ...retry, updated_at: 22 }])
  } finally {
    harness.leave(); harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
  }
})

test('a same-tick change of run needs a read begun after the reconnect frame', async () => {
  vi.stubGlobal('window', globalThis)
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobs } = await import(modulePath)
    const old = { thread_id: 'here', id: 'copy', run_id: 'one', label: 'Packing', state: 'done', started_at: 10, updated_at: 10 }
    const next = { ...old, state: 'running', run_id: 'two' }
    const earlier = Promise.withResolvers<unknown>()
    harness.call.mockReset().mockResolvedValueOnce({ jobs: [old] }).mockReturnValueOnce(earlier.promise).mockResolvedValueOnce({ jobs: [next] })
    useReadJobs('here')
    await Promise.resolve()
    harness.event('RESYNC', null)
    harness.event('THREAD_JOB', { thread_id: 'here', job: next })
    earlier.resolve({ jobs: [old] })
    await Promise.resolve()
    expect(useJobs('here')).toEqual([next])
    expect(harness.call).toHaveBeenCalledTimes(3)
  } finally {
    harness.leave(); harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
  }
})

test('pending permissions do not read or repopulate a mounted activity card', async () => {
  vi.stubGlobal('window', globalThis)
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobFor } = await import(modulePath)
    const job = { thread_id: 'here', id: 'job', message_id: 'card', updated_at: 2 }
    harness.call.mockReset().mockResolvedValue({ jobs: [job] })
    harness.data.pendingAccess = new Set(['guild'])
    harness.event('CHANNEL_PERMISSIONS_UPDATE', {})
    useReadJobs('here')
    harness.event('THREAD_JOB', { thread_id: 'here', job })
    await Promise.resolve()
    expect(harness.call).not.toHaveBeenCalled()
    expect(useJobFor('here', 'card')).toBeNull()
    harness.data.pendingAccess = undefined
    useReadJobs('here')
    await Promise.resolve()
    expect(useJobFor('here', 'card')).toEqual(job)
  } finally {
    harness.data.pendingAccess = undefined
    harness.leave(); harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
  }
})

test('leaving and reconnecting during cancellation never repeats the action and reconciles on return', async () => {
  vi.stubGlobal('window', globalThis)
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobFor, useJobCancel } = await import(modulePath)
    const job = { thread_id: 'a', id: 'work', message_id: 'card', run_id: 'first', state: 'running', cancellable: true }
    const receipt = Promise.withResolvers<unknown>()
    harness.call.mockReset().mockResolvedValueOnce({ jobs: [job] }).mockReturnValueOnce(receipt.promise)
      .mockResolvedValue({ jobs: [{ ...job, cancel: { id: 'request', state: 'requested' } }] })
    useReadJobs('a')
    await Promise.resolve()
    const sending = useJobCancel(job).send()
    harness.leave()
    harness.event('RESYNC', null)
    expect(harness.call).toHaveBeenCalledTimes(2)
    useReadJobs('a')
    await useJobCancel(job).send()
    receipt.reject(new Error('missing receipt'))
    await sending
    expect(harness.call.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
    expect(useJobFor('a', 'card').cancel.state).toBe('requested')
  } finally {
    harness.leave(); harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
  }
})

const work = { thread_id: 'here', id: 'copy', message_id: 'card', run_id: 'one', state: 'running', cancellable: true }
test('the jobs that come with a page of messages: never older than what the line said, and only until the thread itself is read', async () => {
  vi.stubGlobal('window', globalThis)
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobFor } = await import(modulePath)
    const of = (id: string, value: number, more = {}) => ({ ...work, id, message_id: `of-${id}`, value, updated_at: value, ...more })
    const says = (job: ReturnType<typeof of>) => harness.event('THREAD_JOB', { thread_id: 'here', job })
    const whole = Promise.withResolvers<unknown>()
    harness.call.mockReset().mockReturnValueOnce(whole.promise)
    // Not open yet: one moves on and one goes while the page is on its way.
    const page = harness.cards('here')!
    says(of('a', 5))
    harness.event('THREAD_JOB', { thread_id: 'here', deleted: true, id: 'b' })
    page.land([of('a', 3), of('b', 3), of('c', 3), of('d', 3, { thread_id: 'there' })])
    page.drop()
    const shows = () => ['a', 'b', 'c', 'd'].map((id) => useJobFor('here', `of-${id}`)?.value)
    expect(shows()).toEqual([5, undefined, 3, undefined])
    // It opens, and reads them all; a second page meanwhile changes nothing that was said since.
    useReadJobs('here')
    expect(harness.call).toHaveBeenCalledTimes(1)
    says(of('c', 7))
    expect(harness.cards('here')).toBeUndefined()
    whole.resolve({ jobs: [of('a', 6)] })
    await Promise.resolve()
    await Promise.resolve()
    expect(shows()).toEqual([6, undefined, 7, undefined])
    // A page asked for before the thread was read, and later than that.
    harness.leave(); harness.reset()
    const late = harness.cards('here')!
    harness.call.mockResolvedValue({ jobs: [] })
    useReadJobs('here')
    await Promise.resolve()
    await Promise.resolve()
    late.land([of('a', 6)])
    expect(shows()).toEqual([undefined, undefined, undefined, undefined])
    // Nobody who may not see them asks.
    harness.leave(); harness.reset()
    const { features } = harness.data.state
    harness.data.state.features = []
    expect(harness.cards('here')).toBeUndefined()
    harness.data.state.features = features
  } finally {
    harness.leave(); harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
  }
})

test('a card the device kept stands while only the jobs of a page are here, and is kept on', async () => {
  vi.stubGlobal('window', globalThis)
  const of = (id: string) => ({ ...work, id, message_id: `of-${id}`, value: 1, updated_at: 1 })
  harness.kept = { here: [of('far'), of('gone')] }
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobFor } = await import(modulePath)
    const shows = () => ['near', 'far', 'gone'].filter((id) => useJobFor('here', `of-${id}`))
    expect(shows()).toEqual(['far', 'gone'])
    const page = harness.cards('here')!
    page.land([of('near')])
    page.drop()
    expect(shows()).toEqual(['near', 'far', 'gone'])
    expect(harness.keeps()).toEqual(harness.kept)
    // The thread itself is read: that is all there is, and a card that is gone is told so.
    harness.changed = vi.fn()
    useJobFor('here', 'of-gone')
    const told = harness.changed
    harness.call.mockReset().mockResolvedValue({ jobs: [of('near'), of('far')] })
    useReadJobs('here')
    await Promise.resolve()
    await Promise.resolve()
    expect(told).toHaveBeenCalled()
    expect(shows()).toEqual(['near', 'far'])
    expect(harness.keeps()).toEqual({ here: [of('near'), of('far')] })
  } finally {
    harness.kept = undefined
    harness.leave(); harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
  }
})

test('a card the device kept stands while the thread is read, also when another job moves on meanwhile', async () => {
  vi.stubGlobal('window', globalThis)
  const of = (id: string) => ({ ...work, id, message_id: `of-${id}`, value: 1, updated_at: 1 })
  harness.kept = { here: [of('far'), of('gone')] }
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobFor } = await import(modulePath)
    const whole = Promise.withResolvers<unknown>()
    harness.call.mockReset().mockReturnValueOnce(whole.promise)
    useReadJobs('here')
    harness.event('THREAD_JOB', { thread_id: 'here', job: of('near') })
    expect(useJobFor('here', 'of-near')).toBeTruthy()
    expect(useJobFor('here', 'of-far')).toBeTruthy()
    expect(useJobFor('here', 'of-gone')).toBeTruthy()
    harness.event('THREAD_JOB', { thread_id: 'here', deleted: true, id: 'gone' })
    expect(useJobFor('here', 'of-gone')).toBeNull()
    whole.resolve({ jobs: [of('near')] })
    await Promise.resolve()
    await Promise.resolve()
    expect(useJobFor('here', 'of-far')).toBeNull()
  } finally {
    harness.kept = undefined
    harness.leave(); harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
  }
})

test('a held snapshot retires even the first pending job list and resumes shared readers once', async () => {
  vi.stubGlobal('window', globalThis)
  const features = harness.data.state.features
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobFor } = await import(modulePath)
    const first = Promise.withResolvers<unknown>()
    const fresh = { ...work, label: 'Restored', updated_at: 1 }
    harness.call.mockReset().mockReturnValueOnce(first.promise).mockResolvedValue({ jobs: [fresh] })
    useReadJobs('here')
    const leave = harness.leave
    useReadJobs('here')
    harness.held = new Set()
    harness.data.state.features = []
    harness.snapshot()
    harness.data.state.features = features
    harness.snapshot()
    leave()
    expect(harness.call).toHaveBeenCalledTimes(1)
    const held = harness.held
    harness.held = undefined
    for (const notify of held) notify()
    await Promise.resolve()
    expect(harness.call).toHaveBeenCalledTimes(2)
    first.resolve({ jobs: [{ ...work, label: 'Old', updated_at: 9 }] })
    await Promise.resolve()
    expect(useJobFor('here', 'card')).toEqual(fresh)
  } finally {
    harness.data.state.features = features
    harness.held = undefined
    harness.leave(); harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
  }
})

for (const event of ['ACCESS_CHANGED', 'CHANNEL_PERMISSIONS_UPDATE', 'THREAD_DELETE']) {
  test(`stale job action: ${event} invalidates old card and list controls even when the same job returns`, async () => {
    vi.stubGlobal('window', globalThis)
    try {
      const modulePath = '../web/src/jobs.ts'
      const { useReadJobs, useJobs, useJobFor, useJobCancel } = await import(modulePath)
      harness.call.mockReset().mockImplementation(async (_url, options) => options?.method === 'POST'
        ? { job: { ...work, cancel: { id: 'request', state: 'requested' } } } : { jobs: [{ ...work }] })
      useReadJobs('here')
      await Promise.resolve()
      const card = useJobCancel(useJobFor('here', 'card')), line = useJobCancel(useJobs('here')[0])
      harness.data.accessVersion++
      if (event !== 'THREAD_DELETE') harness.data.viewerVersion++
      harness.event(event, { id: 'here' })
      harness.leave()
      useReadJobs('here')
      await Promise.resolve()
      const posts = () => harness.call.mock.calls.filter(([, options]) => options?.method === 'POST')
      await card.send(); await line.send()
      expect(posts()).toHaveLength(0)
      await useJobCancel(useJobFor('here', 'card')).send()
      expect(posts()).toHaveLength(1)
      expect(useJobFor('here', 'card').cancel.id).toBe('request')
    } finally {
      harness.leave(); harness.reset()
      for (const off of harness.off.splice(0)) off()
      vi.unstubAllGlobals()
    }
  })
}

for (const outcome of ['accepted', 'failed']) test(`stale job action: a removed thread's ${outcome} response cannot settle the replacement request`, async () => {
  vi.stubGlobal('window', globalThis)
  try {
    const modulePath = '../web/src/jobs.ts'
    const { useReadJobs, useJobFor, useJobCancel } = await import(modulePath)
    const old = Promise.withResolvers<unknown>(), fresh = Promise.withResolvers<unknown>()
    const reply = (id: string) => ({ job: { ...work, cancel: { id, state: 'requested' } } })
    harness.call.mockReset().mockResolvedValueOnce({ jobs: [work] }).mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ jobs: [{ ...work }] }).mockReturnValueOnce(fresh.promise).mockResolvedValue({ jobs: [] })
    useReadJobs('here')
    await Promise.resolve()
    const first = useJobCancel(work).send()
    harness.data.accessVersion++
    harness.event('THREAD_DELETE', { id: 'here' })
    harness.leave(); useReadJobs('here')
    await Promise.resolve()
    const second = useJobCancel(useJobFor('here', 'card')).send()
    if (outcome === 'accepted') old.resolve(reply('retired'))
    else old.reject(new Error('interrupted'))
    await first
    expect.soft(useJobCancel(work).request).toBe('sending')
    expect.soft(useJobFor('here', 'card')?.cancel).toBeUndefined()
    fresh.resolve(reply('current'))
    await second
    expect(useJobFor('here', 'card')?.cancel?.id).toBe('current')
    expect(harness.call).toHaveBeenCalledTimes(4)
  } finally {
    harness.leave(); harness.reset()
    for (const off of harness.off.splice(0)) off()
    vi.unstubAllGlobals()
  }
})
