// A drawer closed by accident and opened again soon comes back on the tab it was on.
// Kept in memory only, per drawer and per viewer, and only while that tab is still offered. Machines is opened for one
// thing again and again, so it keeps the tab he chose on the device, for as long as his chats are kept there.
import { useEffect, useRef } from 'react'
import { lastRead } from './last-read.ts'
import { store } from './store.ts'

export const TAB_MEMORY_MS = 5 * 60_000

// Two clocks, and the window ends when either says it has: the page's steady clock, which a wall
// clock set back (a time sync) cannot stretch, and the wall clock, which still runs while the
// machine sleeps (the steady clock stops there). A wall clock that went back counts as no time.
type Stamp = { steady: number; wall: number }
const stamp = (): Stamp => ({ steady: performance.now(), wall: Date.now() })
const since = (at: Stamp) => { const now = stamp(); return Math.max(now.steady - at.steady, now.wall - at.wall) }

// `seen`: what the drawer showed as needing him when it was last open (the ids waiting in Agents).
type Kept = { tab: string; /** None: kept on the device, whenever it was. */ at?: Stamp; seen: readonly string[] }
const kept = new Map<string, Kept>()
const lasting = new Map([['machines', lastRead<Kept>('tab-machines')]])
// A viewer handoff, even back to the same account. Permission refreshes do not move it.
let handoffs = 0
store.onViewerChange(() => { handoffs++; kept.clear() })

// Owner rights are part of the viewer: a tab kept as owner is not offered back after they go.
const key = (drawer: string) => `${drawer}\n${store.settingsViewer()}\n${store.data.state?.hub_owner === true}`

/** The drawer's last tab when it was left less than TAB_MEMORY_MS ago (Machines: whenever) and `offered` still has it.
 *  With `needs` (what needs him now, by id), it gives way, without being forgotten, only while
 *  something there was not shown to him when he last had the drawer open. */
export function keptTab<T extends string>(drawer: string, offered: readonly T[], needs: readonly string[] = []): T | undefined {
  const k = key(drawer), device = lasting.get(drawer), last: Kept | undefined = device ? device.get()?.value : kept.get(k)
  if (!last) return undefined
  if ((last.at && since(last.at) >= TAB_MEMORY_MS) || !offered.includes(last.tab as T)) {
    kept.delete(k)
    return undefined
  }
  if (needs.some(id => !last.seen.includes(id))) return undefined
  return last.tab as T
}

/** Notes the open drawer's tab, and again when it closes, so the time runs from when it was left.
 *  `keep: false` for a tab the app picked for the viewer (an entry point, something waiting), not one
 *  they chose: his earlier tab stays, and only what the drawer showed him is noted (`seen`).
 *  The close is noted only for the same viewer, owner rights and session it was opened in: a drawer closed by a
 *  handoff never leaves its tab for what follows, and an ordinary permission refresh does not cut the window short. */
export function useKeepTab(drawer: string, tab: string, keep = true, seen: readonly string[] = []) {
  const shown = useRef(seen)
  shown.current = seen
  useEffect(() => {
    const k = key(drawer), session = handoffs, device = lasting.get(drawer)
    const note = () => {
      if (handoffs !== session || key(drawer) !== k) return
      if (device) {
        const last = keep ? { tab } : device.get()?.value
        if (last) device.set({ tab: last.tab, seen: shown.current })
      } else if (keep) kept.set(k, { tab, at: stamp(), seen: shown.current })
      else { const last = kept.get(k); if (last) kept.set(k, { ...last, seen: shown.current }) }
    }
    note()
    return note
  }, [drawer, tab, keep])
}
