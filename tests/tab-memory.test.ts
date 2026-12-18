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
  keptTab: (drawer: string, offered: readonly string[], now?: number) => string | undefined
  useKeepTab: (drawer: string, tab: string) => void
  TAB_MEMORY_MS: number
} = await import(modulePath)
const close = () => { for (const leave of harness.leave.splice(0)) leave() }

test('a drawer reopened within the window returns to its tab, per drawer, then forgets it', () => {
  vi.useFakeTimers({ now: 1_000_000 })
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
  // A drawer that closes because the viewer changed does not leave its tab for the next one.
  useKeepTab('agents', 'failed')
  harness.data.viewerVersion++
  harness.reset()
  close()
  expect(keptTab('agents', ['busy', 'failed'])).toBeUndefined()
})
