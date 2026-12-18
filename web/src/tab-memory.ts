// A drawer closed by accident and opened again soon comes back on the tab it was on.
// Kept in memory only, per drawer and per viewer, and only while that tab is still offered.
import { useEffect } from 'react'
import { store } from './store.ts'

export const TAB_MEMORY_MS = 5 * 60_000

const kept = new Map<string, { tab: string; at: number }>()
store.onViewerChange(() => kept.clear())

// Owner rights are part of the viewer: a tab kept as owner is not offered back after they go.
const key = (drawer: string) => `${drawer}\n${store.settingsViewer()}\n${store.data.state?.hub_owner === true}`

/** The drawer's last tab when it was left less than TAB_MEMORY_MS ago and `offered` still has it. */
export function keptTab<T extends string>(drawer: string, offered: readonly T[], now = Date.now()): T | undefined {
  const k = key(drawer), last = kept.get(k)
  if (!last) return undefined
  if (now - last.at >= TAB_MEMORY_MS || !offered.includes(last.tab as T)) {
    kept.delete(k)
    return undefined
  }
  return last.tab as T
}

/** Notes the open drawer's tab, and again when it closes, so the time runs from when it was left.
 *  `keep: false` for a tab the app picked for the viewer, not one they opened.
 *  The viewer is read when the tab is shown: a drawer closed by a viewer change never keeps its tab for the next viewer. */
export function useKeepTab(drawer: string, tab: string, keep = true) {
  useEffect(() => {
    if (!keep) return
    const k = key(drawer), viewer = store.data.viewerVersion
    kept.set(k, { tab, at: Date.now() })
    return () => { if (store.data.viewerVersion === viewer) kept.set(k, { tab, at: Date.now() }) }
  }, [drawer, tab, keep])
}
