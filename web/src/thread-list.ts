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

/** The ids of those that wait for him, or that failed: a handful, of which a folded row counts its own. */
const needy = new WeakMap<Record<string, SessionSummary>, { waiting: string[]; failed: string[] }>()
export function needyThreads(sessions: Record<string, SessionSummary>) {
  let ids = needy.get(sessions)
  if (!ids) {
    const all = Object.keys(sessions), of = (state: SessionSummary['state']) => all.filter((id) => sessions[id]!.state === state)
    needy.set(sessions, ids = { waiting: of('waiting'), failed: of('failed') })
  }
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
  const { byParent, open } = placed(threads)
  const visible = new Set<string>()
  let nextExpiry = Infinity
  for (const thread of open) {
    const until = recentUntil(thread, lasts[thread.id])
    if (until > now) nextExpiry = Math.min(nextExpiry, until)
    if (until > now || listed(thread)) visible.add(thread.id)
  }
  return { byParent, visible, nextExpiry }
}
/** Whether a thread has a row under its channel: `visible` as above, pinned by him, or closed while something in it waits for him. */
export const inList = (t: Channel, visible: ReadonlySet<string>, pinned: { has(id: string): boolean }, waits: (thread: Channel) => boolean) =>
  pinned.has(t.id) || visible.has(t.id) || Boolean(t.thread_metadata?.archived && waits(t))
/** Each channel's threads, and those not archived. A message or a read changes none of it: worked out once for each list. */
const places = new WeakMap<Channel[], { byParent: Map<string, Channel[]>; open: Channel[] }>()
function placed(threads: Channel[]) {
  let found = places.get(threads)
  if (found) return found
  places.set(threads, found = { byParent: new Map(), open: [] })
  for (const thread of threads) {
    if (!thread.parent_id) continue
    const siblings = found.byParent.get(thread.parent_id)
    if (siblings) siblings.push(thread)
    else found.byParent.set(thread.parent_id, [thread])
    if (!thread.thread_metadata?.archived) found.open.push(thread)
  }
  for (const siblings of found.byParent.values()) siblings.sort(newestThreadFirst)
  return found
}
