import type { Channel, SessionSummary } from './api.ts'
import { activityState, isWorking } from './activity.ts'

// Thread IDs carry their creation order, including ties in the same millisecond.
export function newestThreadFirst(a: { id: string }, b: { id: string }) {
  return b.id.length - a.id.length || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
}

export const snowflakeTime = (id: string | null | undefined) => id ? Number((BigInt(id) >> 22n) + 1420070400000n) : 0

// A thread whose agent works or waits for him, read the way its row reads it (activity.ts): the
// hub's activity where it reports one, else the summary's state without its guess of busy for a
// message still unanswered.
export function isActiveThread(session: SessionSummary | undefined) {
  const state = activityState(session?.state, isWorking(session))
  return state === 'busy' || state === 'waiting'
}
/** The ids of those, as one string. Asked at every change of the store: worked out once for each map of sessions. */
const active = new WeakMap<Record<string, SessionSummary>, string>()
export function activeThreads(sessions: Record<string, SessionSummary>) {
  let ids = active.get(sessions)
  if (ids === undefined) active.set(sessions, ids = Object.keys(sessions).filter((id) => isActiveThread(sessions[id])).sort().join(' '))
  return ids
}

// How long a thread stays listed after its last activity when it names no window of its own: a day,
// Discord's default auto-archive duration. Discord keeps a thread in its list until it archives,
// whether he has read it or not.
export const RECENT_MINUTES = 1440

// Until when a thread is recent: its last activity (made, newest message, or reopened) plus its own
// auto-archive window. `newest` is the id of its newest message (the store keeps those apart).
export function recentUntil(thread: Channel, newest: string | undefined) {
  const meta = thread.thread_metadata
  const last = Math.max(snowflakeTime(thread.id), snowflakeTime(newest), Date.parse(meta?.archive_timestamp ?? '') || 0)
  return last + (meta?.auto_archive_duration ?? RECENT_MINUTES) * 60_000
}

// A channel's threads, newest first, and those listed under it, as Discord lists them: a thread not
// archived that is recent (its last activity within its auto-archive window, read or not), or whose
// agent works or waits for him, or that is unread (`listed` says those). The rest wait behind the
// channel's "N older" row. Whether a thread is listed never decides where it appears. `nextExpiry`
// is when the first recent thread stops being recent, so the list is drawn again then.
export function indexThreads(threads: Channel[], lasts: Record<string, string>, now: number, listed: (thread: Channel) => boolean) {
  const byParent = new Map<string, Channel[]>()
  const visible = new Set<string>()
  let nextExpiry = Infinity
  for (const thread of threads) {
    if (!thread.parent_id) continue
    let siblings = byParent.get(thread.parent_id)
    if (!siblings) byParent.set(thread.parent_id, siblings = [])
    siblings.push(thread)
    if (thread.thread_metadata?.archived) continue
    const until = recentUntil(thread, lasts[thread.id])
    if (until > now) nextExpiry = Math.min(nextExpiry, until)
    if (until > now || listed(thread)) visible.add(thread.id)
  }
  for (const siblings of byParent.values()) siblings.sort(newestThreadFirst)
  return { byParent, visible, nextExpiry }
}
