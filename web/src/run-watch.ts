// Whether a run's mark ever leaves while the run goes on ("the is working area can also sometimes randomly disappear" and
// reset, Xipz, 4 and 12 Dec). Every state of a thread the app is given passes here (store.ts): one that stops working and works
// again on the same run's clock was away without cause. How often, for how long and what the hub said meanwhile is kept in the
// device's own log (perf.ts, `runs`), so weeks of real use tell it, not one test. Counts and times only, no ids.

import type { SessionSummary } from './api.ts'
import { runLog } from './perf.ts'

type Seen = Pick<SessionSummary, 'state' | 'runStartedAt' | 'activity'>
/** A run on its clock, and since when, and by whose word, it does not show as going. */
type Run = { clock: number; away?: { at: number; by: string } }
const runs = new Map<string, Run>()

export function watchRun(id: string, s: Seen | undefined, now = Date.now()) {
  const run = runs.get(id)
  if (!s) return void runs.delete(id)
  const clock = s.runStartedAt ?? null
  // An agent that asks him something shows that instead.
  if (s.state === 'waiting') return
  if (s.state !== 'busy') {
    if (run && !run.away) run.away = { at: now, by: s.activity?.source ?? 'none' }
    return
  }
  if (clock === null) {
    // Still working, but its time would start again from nothing.
    if (run && !run.away && !s.activity?.workers) { runLog.clockLost++; runs.delete(id) }
    return
  }
  if (run?.clock === clock) {
    if (!run.away) return
    const kind = (runLog.away[run.away.by] ??= { n: 0, ms: 0, max: 0 }), ms = Math.max(0, now - run.away.at)
    kind.n++
    kind.ms += ms
    kind.max = Math.max(kind.max, ms)
    delete run.away
    return
  }
  runLog.seen++
  runs.set(id, { clock })
}

export const forgetRuns = () => runs.clear()
