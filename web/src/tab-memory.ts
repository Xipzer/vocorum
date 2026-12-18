// A drawer closed by accident and opened again soon comes back on the tab it was on.
// Kept in memory only, per drawer and per viewer, and only while that tab is still offered.
import { useEffect } from 'react'
import { store } from './store.ts'

export const TAB_MEMORY_MS = 5 * 60_000

// The page's own steady clock: a wall clock set back or forward (a resume, a time sync) neither
// stretches nor cuts the window. The memory lives only as long as the page.
const clock = () => performance.now()

const kept = new Map<string, { tab: string; at: number }>()
// A viewer handoff, even back to the same account. Permission refreshes do not move it.
let handoffs = 0
store.onViewerChange(() => { handoffs++; kept.clear() })

// Owner rights are part of the viewer: a tab kept as owner is not offered back after they go.
const key = (drawer: string) => `${drawer}\n${store.settingsViewer()}\n${store.data.state?.hub_owner === true}`

/** The drawer's last tab when it was left less than TAB_MEMORY_MS ago and `offered` still has it. */
export function keptTab<T extends string>(drawer: string, offered: readonly T[]): T | undefined {
  const k = key(drawer), last = kept.get(k)
  if (!last) return undefined
  if (clock() - last.at >= TAB_MEMORY_MS || !offered.includes(last.tab as T)) {
    kept.delete(k)
    return undefined
  }
  return last.tab as T
}

/** Notes the open drawer's tab, and again when it closes, so the time runs from when it was left.
 *  `keep: false` for a tab the app picked for the viewer (an entry point, something waiting), not one they chose.
 *  The close is noted only for the same viewer, owner rights and session it was opened in: a drawer closed by a
 *  handoff never leaves its tab for what follows, and an ordinary permission refresh does not cut the window short. */
export function useKeepTab(drawer: string, tab: string, keep = true) {
  useEffect(() => {
    if (!keep) return
    const k = key(drawer), session = handoffs
    kept.set(k, { tab, at: clock() })
    return () => { if (handoffs === session && key(drawer) === k) kept.set(k, { tab, at: clock() }) }
  }, [drawer, tab, keep])
}
