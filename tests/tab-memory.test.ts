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
vi.mock('../web/src/last-read.ts', () => ({ lastRead: () => {
  const of = new Map<string, unknown>(), who = () => `${harness.viewer} ${harness.data.state?.hub_owner}`
  return { get: () => of.has(who()) ? { value: of.get(who()), at: 0 } : undefined, set: (value: unknown) => { of.set(who(), value) } }
} }))
vi.mock('react', () => ({
  useEffect: (start: () => (() => void) | undefined) => { harness.leave.push(start() ?? (() => {})) },
  useRef: <T,>(value: T) => ({ current: value }),
}))

const modulePath = '../web/src/tab-memory.ts'
const { keptTab, useKeepTab, TAB_MEMORY_MS }: {
  keptTab: (drawer: string, offered: readonly string[], needs?: readonly string[]) => string | undefined
  useKeepTab: (drawer: string, tab: string, keep?: boolean, seen?: readonly string[]) => void
  TAB_MEMORY_MS: number
} = await import(modulePath)
const close = () => { for (const leave of harness.leave.splice(0)) leave() }
const clocks = () => vi.useFakeTimers({ now: 1_000_000, toFake: ['Date', 'performance', 'setTimeout'] })

test('a drawer reopened within the window returns to its tab, per drawer, then forgets it', () => {
  clocks()
  try {
    useKeepTab('agents', 'failed'); close()
    useKeepTab('voices', 'logs'); close()
    expect(keptTab('agents', ['busy', 'failed'])).toBe('failed')
    expect(keptTab('voices', ['stats', 'logs'])).toBe('logs')
    expect(keptTab('inbox', ['you'])).toBeUndefined()
    // The time runs from when the drawer was left, not from when the tab was picked.
    useKeepTab('agents', 'done')
    vi.advanceTimersByTime(TAB_MEMORY_MS)
    close()
    vi.advanceTimersByTime(TAB_MEMORY_MS - 1)
    expect(keptTab('agents', ['busy', 'done'])).toBe('done')
    vi.advanceTimersByTime(1)
    expect(keptTab('agents', ['busy', 'done'])).toBeUndefined()
    expect(keptTab('voices', ['stats', 'logs'])).toBeUndefined()
    // A tab the app picked is not kept.
    useKeepTab('agents', 'waiting', false); close()
    expect(keptTab('agents', ['busy', 'waiting'])).toBeUndefined()
  } finally { vi.useRealTimers() }
})

test('a wall clock set back does not stretch the window; a machine asleep ends it', () => {
  clocks()
  try {
    useKeepTab('voices', 'logs'); close()
    // Set back ten minutes (a time sync): five steady minutes still end it.
    vi.setSystemTime(Date.now() - 10 * 60_000)
    vi.advanceTimersByTime(TAB_MEMORY_MS - 1)
    expect(keptTab('voices', ['stats', 'logs'])).toBe('logs')
    vi.advanceTimersByTime(1)
    expect(keptTab('voices', ['stats', 'logs'])).toBeUndefined()
    // A night asleep: the wall clock runs on, the page's steady clock stood still.
    useKeepTab('voices', 'usage'); close()
    vi.setSystemTime(Date.now() + 10 * 60 * 60_000)
    expect(keptTab('voices', ['stats', 'usage'])).toBeUndefined()
    // A short sleep inside the window keeps it.
    useKeepTab('voices', 'usage'); close()
    vi.setSystemTime(Date.now() + 2 * 60_000)
    vi.advanceTimersByTime(2 * 60_000)
    expect(keptTab('voices', ['stats', 'usage'])).toBe('usage')
    vi.setSystemTime(Date.now() + 60_000)
    expect(keptTab('voices', ['stats', 'usage'])).toBeUndefined()
  } finally { vi.useRealTimers() }
})

test('his tab gives way only to a wait begun since he left, and comes back once he has seen it', () => {
  clocks()
  try {
    // A long-standing wait: he leaves Agents on Done with it in view.
    useKeepTab('agents', 'done', true, ['a@1']); close()
    expect(keptTab('agents', ['busy', 'waiting', 'done'], ['a@1'])).toBe('done')
    // Another agent begins waiting: Waiting wins, and his Done is not forgotten.
    expect(keptTab('agents', ['busy', 'waiting', 'done'], ['a@1', 'b@2'])).toBeUndefined()
    // The drawer opens on Waiting for him (not his choice) and is closed: what it showed is noted.
    useKeepTab('agents', 'waiting', false, ['a@1', 'b@2']); close()
    expect(keptTab('agents', ['busy', 'waiting', 'done'], ['a@1', 'b@2'])).toBe('done')
    // The same thread waiting again later is a new wait.
    expect(keptTab('agents', ['busy', 'waiting', 'done'], ['a@1', 'b@3'])).toBeUndefined()
    // Waits that end change nothing.
    expect(keptTab('agents', ['busy', 'waiting', 'done'], [])).toBe('done')
    // A wait that began while the drawer was open counts as seen when it is closed.
    useKeepTab('agents', 'failed', true, ['a@1'])
    harness.leave.length = 0
    useKeepTab('agents', 'failed', true, ['a@1', 'c@4'])
    close()
    expect(keptTab('agents', ['busy', 'waiting', 'failed'], ['a@1', 'c@4'])).toBe('failed')
  } finally { vi.useRealTimers() }
})

test('a permission refresh while open still dates the memory from the close', () => {
  clocks()
  try {
    useKeepTab('voices', 'logs')
    vi.advanceTimersByTime(4 * 60_000)
    // ACCESS_CHANGED: the viewer version moves, the viewer does not.
    harness.data.viewerVersion++
    close()
    vi.advanceTimersByTime(TAB_MEMORY_MS - 1)
    expect(keptTab('voices', ['stats', 'logs'])).toBe('logs')
  } finally { vi.useRealTimers() }
})

test('a tab is never offered back to another viewer, after lost owner rights, or once it is gone', () => {
  harness.viewer = 'a'; harness.data.state = { hub_owner: true }
  useKeepTab('voices', 'usage'); close()
  harness.viewer = 'b'
  expect(keptTab('voices', ['stats', 'usage'])).toBeUndefined()
  harness.viewer = 'a'; harness.data.state = { hub_owner: false }
  expect(keptTab('voices', ['stats', 'usage'])).toBeUndefined()
  harness.data.state = { hub_owner: true }
  expect(keptTab('voices', ['stats'])).toBeUndefined()
  // Dropped, not only hidden: the tab does not come back when it is offered again.
  expect(keptTab('voices', ['stats', 'usage'])).toBeUndefined()
  useKeepTab('inbox', 'unreads'); close()
  harness.reset()
  expect(keptTab('inbox', ['you', 'unreads'])).toBeUndefined()
  // A drawer that closes because of a handoff leaves nothing, even back to the same viewer.
  useKeepTab('agents', 'failed')
  harness.reset()
  close()
  expect(keptTab('agents', ['busy', 'failed'])).toBeUndefined()
})

test('Machines opens on the tab he chose last however long ago, and on what broke since', () => {
  clocks()
  try {
    useKeepTab('machines', 'usage', true, ['old copy']); close()
    vi.advanceTimersByTime(TAB_MEMORY_MS * 1000)
    const tabs = ['stats', 'services', 'logs', 'usage']
    expect(keptTab('machines', tabs, ['old copy'])).toBe('usage')
    expect(keptTab('machines', tabs, ['old copy', 'a service'])).toBeUndefined()
    // The app opened it on what broke: once seen, his own tab is back.
    useKeepTab('machines', 'services', false, ['old copy', 'a service']); close()
    expect(keptTab('machines', tabs, ['old copy', 'a service'])).toBe('usage')
    expect(keptTab('machines', ['stats'])).toBeUndefined()
  } finally { vi.useRealTimers() }
})
