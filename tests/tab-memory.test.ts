import { expect, test, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  viewer: 'a',
  data: { viewerVersion: 0, state: { hub_owner: true } as { hub_owner: boolean } | null },
  reset: () => {},
  leave: [] as (() => void)[],
}))
vi.mock('../web/src/store.ts', () => ({ store: {
  onViewerChange: (fn: () => void) => { harness.reset = fn },
  settingsViewer: () => harness.viewer,
  data: harness.data,
} }))
vi.mock('react', () => ({ useEffect: (start: () => (() => void) | undefined) => { harness.leave.push(start() ?? (() => {})) } }))

const modulePath = '../web/src/tab-memory.ts'
const { keptTab, useKeepTab, TAB_MEMORY_MS }: {
  keptTab: (drawer: string, offered: readonly string[]) => string | undefined
  useKeepTab: (drawer: string, tab: string, keep?: boolean) => void
  TAB_MEMORY_MS: number
} = await import(modulePath)
const close = () => { for (const leave of harness.leave.splice(0)) leave() }
const clocks = () => vi.useFakeTimers({ now: 1_000_000, toFake: ['Date', 'performance', 'setTimeout'] })

test('a drawer reopened within the window returns to its tab, per drawer, then forgets it', () => {
  clocks()
  try {
    useKeepTab('agents', 'failed'); close()
    useKeepTab('machines', 'logs'); close()
    expect(keptTab('agents', ['busy', 'failed'])).toBe('failed')
    expect(keptTab('machines', ['stats', 'logs'])).toBe('logs')
    expect(keptTab('inbox', ['you'])).toBeUndefined()
    // The time runs from when the drawer was left, not from when the tab was picked.
    useKeepTab('agents', 'done')
    vi.advanceTimersByTime(TAB_MEMORY_MS)
    close()
    vi.advanceTimersByTime(TAB_MEMORY_MS - 1)
    expect(keptTab('agents', ['busy', 'done'])).toBe('done')
    vi.advanceTimersByTime(1)
    expect(keptTab('agents', ['busy', 'done'])).toBeUndefined()
    expect(keptTab('machines', ['stats', 'logs'])).toBeUndefined()
    // A tab the app picked is not kept.
    useKeepTab('agents', 'waiting', false); close()
    expect(keptTab('agents', ['busy', 'waiting'])).toBeUndefined()
  } finally { vi.useRealTimers() }
})

test('the wall clock moving does not stretch or cut the window', () => {
  clocks()
  try {
    useKeepTab('machines', 'logs'); close()
    // Set back ten minutes (a resume, a time sync): five steady minutes still end it.
    vi.setSystemTime(Date.now() - 10 * 60_000)
    vi.advanceTimersByTime(TAB_MEMORY_MS - 1)
    expect(keptTab('machines', ['stats', 'logs'])).toBe('logs')
    vi.advanceTimersByTime(1)
    expect(keptTab('machines', ['stats', 'logs'])).toBeUndefined()
    // Set forward an hour: it is still there.
    useKeepTab('machines', 'usage'); close()
    vi.setSystemTime(Date.now() + 60 * 60_000)
    expect(keptTab('machines', ['stats', 'usage'])).toBe('usage')
  } finally { vi.useRealTimers() }
})

test('a permission refresh while open still dates the memory from the close', () => {
  clocks()
  try {
    useKeepTab('machines', 'logs')
    vi.advanceTimersByTime(4 * 60_000)
    // ACCESS_CHANGED: the viewer version moves, the viewer does not.
    harness.data.viewerVersion++
    close()
    vi.advanceTimersByTime(TAB_MEMORY_MS - 1)
    expect(keptTab('machines', ['stats', 'logs'])).toBe('logs')
  } finally { vi.useRealTimers() }
})

test('a tab is never offered back to another viewer, after lost owner rights, or once it is gone', () => {
  harness.viewer = 'a'; harness.data.state = { hub_owner: true }
  useKeepTab('machines', 'usage'); close()
  harness.viewer = 'b'
  expect(keptTab('machines', ['stats', 'usage'])).toBeUndefined()
  harness.viewer = 'a'; harness.data.state = { hub_owner: false }
  expect(keptTab('machines', ['stats', 'usage'])).toBeUndefined()
  harness.data.state = { hub_owner: true }
  expect(keptTab('machines', ['stats'])).toBeUndefined()
  // Dropped, not only hidden: the tab does not come back when it is offered again.
  expect(keptTab('machines', ['stats', 'usage'])).toBeUndefined()
  useKeepTab('inbox', 'unreads'); close()
  harness.reset()
  expect(keptTab('inbox', ['you', 'unreads'])).toBeUndefined()
  // A drawer that closes because of a handoff leaves nothing, even back to the same viewer.
  useKeepTab('agents', 'failed')
  harness.reset()
  close()
  expect(keptTab('agents', ['busy', 'failed'])).toBeUndefined()
})
