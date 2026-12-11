// A thread's queue as its agent's bot last reported it to the hub: the messages and prompts
// waiting for the agent's current work to end. The session summary carries only a count; the
// items are read here when a thread is open, and kept apart from the app's store so the sidebar
// and the Overview are never drawn again for a change in a list. Names: busy-contract.ts.

import { useEffect, useSyncExternalStore } from 'react'
import type { Message } from './api.ts'
import { deliveryOf, fetchQueue, forkThreadOf, mergedOf, outcomeOf, readQueueEvent, sendQueueAction, type QueueAction, type QueueItem, type QueueMerge, type QueueResult, type ThreadQueue } from './busy-contract.ts'

const queues = new Map<string, ThreadQueue>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const set = (threadId: string, queue: ThreadQueue) => {
  queues.set(threadId, queue)
  for (const listener of listeners) listener()
}

const keep = (threadId: string, queue: ThreadQueue | null) => {
  if (queue && (queues.get(threadId)?.reportedAt ?? 0) <= queue.reportedAt) set(threadId, queue)
}
/** The hub's change event: the whole list again. An older report never replaces a newer one. */
export function receiveQueue(event: unknown) {
  const read = readQueueEvent(event)
  if (read) keep(read.threadId, read.queue)
}

/** Read the thread's queue again (after the hub said the list had changed under an action). */
export const rereadQueue = async (threadId: string) => keep(threadId, await fetchQueue(threadId).catch(() => null))

/** The open thread's queue: fetched when `on` (the hub offers queued sends), then kept by events. */
export function useThreadQueue(threadId: string, on: boolean): ThreadQueue | undefined {
  useEffect(() => {
    if (!on) return
    let live = true
    void fetchQueue(threadId).then((queue) => live && keep(threadId, queue), () => {})
    return () => { live = false }
  }, [threadId, on])
  return useSyncExternalStore(subscribe, () => (on ? queues.get(threadId) : undefined))
}

// How long the app waits for the bot's answer before it says there was none.
const ANSWER_MS = 3000
/** The one way an action on a queued item leaves the app: the item's id and what to do with it.
 *  Answers what happened; no answer in time is an answer too. A refusal throws with its reason. */
/** Merge what waits into one message now, or have the thread do it by itself from now on (or not). */
export const queueMerge = (threadId: string, what: QueueMerge) => queueAct(threadId, what, 'merge')

export async function queueAct(threadId: string, itemId: string, action: QueueAction | 'merge'): Promise<QueueResult> {
  let timer = 0
  const late = new Promise<QueueResult>((resolve) => (timer = window.setTimeout(() => resolve('unanswered'), ANSWER_MS + 500)))
  try {
    return await Promise.race([sendQueueAction(threadId, itemId, action), late])
  } finally {
    window.clearTimeout(timer)
  }
}

// What a message sent to wait (or to a fork) says after its time. `null`: nothing.
export type QueueMark =
  | { kind: 'queued' | 'starting' | 'removed' | 'dropped' | 'unknown' | 'merged' }
  | { kind: 'undelivered'; reason: string }
  | { kind: 'fork'; thread: string }
export function queueMark(message: Message, queue: ThreadQueue | undefined): QueueMark | null {
  const delivery = deliveryOf(message)
  if (!delivery) return null
  const waiting = { kind: delivery === 'fork' ? 'starting' : 'queued' } as const
  if (message.local) return waiting
  const item = queue?.items.find((i) => i.messageId === message.id)
  if (item) return item.undelivered ? { kind: 'undelivered', reason: item.undelivered } : waiting
  const outcome = outcomeOf(message), fork = forkThreadOf(message)
  if (outcome === 'delivered') return fork ? { kind: 'fork', thread: fork } : mergedOf(message) ? { kind: 'merged' } : null
  if (outcome) return { kind: outcome }
  // Not in the list and no outcome. The bot may not have reported since it was sent: until a
  // report that arrived after it says otherwise, it is still waiting; only then is it not known.
  if (!queue || queue.reportedAt <= new Date(message.timestamp).getTime()) return waiting
  return { kind: 'unknown' }
}

// Fork sends waiting for their thread, to open it when it is made (the move to the fork): only
// while he is still in the thread he sent from and has not typed there since, and for at most
// FORK_FOLLOW_MS. Otherwise the app says the fork started, with Open.
export const FORK_FOLLOW_MS = 60_000
const forks = new Map<string, { channelId: string; at: number }>()
export function followFork(channelId: string, messageId: string) {
  forks.set(messageId, { channelId, at: Date.now() })
}
export function forkTyped(channelId: string) {
  for (const [id, f] of forks) if (f.channelId === channelId) forks.delete(id)
}
/** The fork of this message has its thread: whether to open it now. Asked once. */
export function forkToOpen(channelId: string, messageId: string, here: string | null) {
  const f = forks.get(messageId)
  forks.delete(messageId)
  return Boolean(f && f.channelId === channelId && here === channelId && Date.now() - f.at <= FORK_FOLLOW_MS)
}

/** A message that says where it stands after its time keeps its own head (does not group). */
export const keepsHead = (message: Message) => Boolean(deliveryOf(message) && (outcomeOf(message) !== 'delivered' || forkThreadOf(message)))

export type { QueueItem }
