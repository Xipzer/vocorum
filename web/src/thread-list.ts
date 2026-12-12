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

// A channel's threads, newest first, and those listed under it, as Discord lists them: a thread
// whose agent works or waits for him, or that is unread (`listed` says which). The rest wait
// behind the channel's "N older" row. Whether a thread is listed never decides where it appears.
export function indexThreads(threads: Channel[], listed: (thread: Channel) => boolean) {
  const byParent = new Map<string, Channel[]>()
  const visible = new Set<string>()
  for (const thread of threads) {
    if (!thread.parent_id) continue
    let siblings = byParent.get(thread.parent_id)
    if (!siblings) byParent.set(thread.parent_id, siblings = [])
    siblings.push(thread)
    if (!thread.thread_metadata?.archived && listed(thread)) visible.add(thread.id)
  }
  for (const siblings of byParent.values()) siblings.sort(newestThreadFirst)
  return { byParent, visible }
}
