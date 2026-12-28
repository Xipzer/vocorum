// An agent that worked, or had work going on beside it, when it was last heard of, and of whom nobody can say whether it
// still does: the app has said that the hub is away (hub-away.ts), or the hub says so of the computer it runs on. It may
// have finished since, so it is shown neither as working nor as resting but as this, wherever a state is shown
// (shownState, background.ts). What waits for him, failed or ended changes by nothing it does, and stands as it was.

import type { SessionSummary } from './api.ts'
import { clock, dateTime, nearDay } from './time-format.ts'

export const isUnheard = (s: SessionSummary | undefined): s is SessionSummary => Boolean(s?.unheard || s?.activity?.outOfReach)

// What it did then, and when that was. An older hub says neither of a computer out of its reach.
const last = (s: SessionSummary) => (s.activity?.outOfReach ? s.activity.last : { did: s.state === 'busy' ? 'busy' : 'background', at: s.asOf })
/** It worked then, and had more going on than what it left running. */
export const workedLast = (s: SessionSummary) => last(s)?.did !== 'background'

/** "Was working", in the colours of its mark. */
export const wasDoing = (s: SessionSummary) => (workedLast(s) ? 'Was working' : 'Was working in the background')
/** "last heard of at 23:12"; null where nobody says when. */
export function lastHeard(s: SessionSummary) {
  const at = last(s)?.at
  if (at === undefined) return null
  const day = nearDay(at)
  return `last heard of ${day === 'Today' ? `at ${clock(at)}` : day ? `yesterday at ${clock(at)}` : `on ${dateTime(at)}`}`
}
/** "Was working, last heard of at 23:12" */
export const unheardWords = (s: SessionSummary) => [wasDoing(s), lastHeard(s)].filter(Boolean).join(', ')
