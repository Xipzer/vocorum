// A thread's queue as its agent's bot last reported it to the hub: the messages and prompts
// waiting for the agent's current work to end. The session summary carries only a count; the
// items are read here when a thread is open, and kept apart from the app's store so the sidebar
// and the Overview are never drawn again for a change in a list. Names: busy-contract.ts.

import { useCallback, useSyncExternalStore } from 'react'
import { ApiError, type Message } from './api.ts'
import { authorName, store, writerThread } from './store.ts'
import { deliveryOf, fetchQueue, forkThreadOf, mergedOf, outcomeOf, readQueueEvent, sendQueueAction, type QueueAction, type QueueFrom, type QueueItem, type QueueMerge, type QueueResult, type ThreadQueue } from './busy-contract.ts'
import { sideBySide } from './direction.ts'

const queues = new Map<string, ThreadQueue>()
const listeners = new Map<string, Set<() => void>>()
const reading = new Map<string, symbol>()
const denied = new Set<string>()
// What went from each list lately: the message that says an item started and the report that it left
// the list come in either order.
const LEFT_MS = 5000
const left = new Map<string, Array<{ item: QueueItem; at: number }>>()
const set = (threadId: string, queue: ThreadQueue | null) => {
  const now = Date.now(), gone = queues.get(threadId)?.items.filter((i) => !queue?.items.some((j) => j.id === i.id)) ?? []
  const kept = [...(left.get(threadId) ?? []), ...gone.map((item) => ({ item, at: now }))].filter((l) => now - l.at < LEFT_MS)
  if (kept.length) left.set(threadId, kept)
  else left.delete(threadId)
  if (queue) queues.set(threadId, queue)
  else queues.delete(threadId)
  for (const listener of listeners.get(threadId) ?? []) listener()
}

const keep = (threadId: string, queue: ThreadQueue | null) => {
  if (queue && (queues.get(threadId)?.reportedAt ?? 0) <= queue.reportedAt) set(threadId, queue)
}
/** The hub's change event: the whole list again. An older report never replaces a newer one. */
export function receiveQueue(event: unknown) {
  const read = readQueueEvent(event)
  if (!read || awaitingState === 'access' || denied.has(read.threadId) || !store.channel(read.threadId)) return
  connect()
  keep(read.threadId, read.queue)
}

/** Read the thread's queue again (after the hub said the list had changed under an action). */
export async function rereadQueue(threadId: string) {
  if (!listeners.has(threadId) || awaitingState || !store.channel(threadId)) return
  const key = Symbol()
  const previous = queues.get(threadId)
  reading.set(threadId, key)
  const queue = await fetchQueue(threadId).catch(error =>
    error instanceof ApiError && [401, 403, 404].includes(error.status) ? 'denied' as const : undefined)
  if (reading.get(threadId) !== key) return
  reading.delete(threadId)
  if (queue === undefined) return
  // A denial, unlike an interruption, withdraws the last good list. Only a
  // successful read can authorise it again, not a queued socket frame.
  if (queue === 'denied') {
    denied.add(threadId)
    return set(threadId, null)
  }
  denied.delete(threadId)
  const now = queues.get(threadId)
  // A successful read with no report falls back to the session summary.
  // Never erase a report that arrived during the read, even in the same ms.
  if (!queue) {
    if (now && now === previous) set(threadId, null)
    return
  }
  if (now !== previous && now && now.reportedAt >= queue.reportedAt) return
  keep(threadId, queue)
}

function forget(threadId: string) {
  reading.delete(threadId)
  denied.delete(threadId)
  if (queues.has(threadId)) set(threadId, null)
}

function clearQueues() {
  reading.clear()
  denied.clear()
  queues.clear()
  left.clear()
  for (const list of listeners.values()) for (const tell of list) tell()
}

// The queue is used by the store's dispatch path. Bind its lifecycle only
// on first use, after both modules have initialised.
let connected = false
let awaitingState: 'access' | 'resync' | undefined
function connect() {
  if (connected) return
  connected = true
  store.onViewerChange(clearQueues)
  store.onEvent((type, data) => {
    if (type === 'THREAD_DELETE' || type === 'CHANNEL_DELETE') return forget(data.id)
    if (type === 'ACCESS_CHANGED' || type === 'CHANNEL_PERMISSIONS_UPDATE') {
      awaitingState = 'access'
      clearQueues()
    } else if (type === 'RESYNC') {
      awaitingState ??= 'resync'
      reading.clear()
    }
  })
  // Every authorised snapshot. A revocation can have been missed offline,
  // including for a previously visited thread.
  store.onSnapshot(() => {
    for (const id of queues.keys()) if (!store.channel(id)) forget(id)
    for (const id of reading.keys()) if (!store.channel(id)) forget(id)
    if (!awaitingState) return
    awaitingState = undefined
    for (const id of listeners.keys()) void rereadQueue(id)
  })
}

/** The open thread's queue: fetched when `on` (the hub offers queued sends), then kept by events. */
export function useThreadQueue(threadId: string, on: boolean): ThreadQueue | undefined {
  const subscribe = useCallback((tell: () => void) => {
    if (!on) return () => {}
    connect()
    const list = listeners.get(threadId) ?? new Set<() => void>()
    listeners.set(threadId, list.add(tell))
    // The strip, its panel and every queued message share one reader.
    if (list.size === 1) void rereadQueue(threadId)
    return () => {
      list.delete(tell)
      if (list.size) return
      listeners.delete(threadId)
      reading.delete(threadId)
    }
  }, [threadId, on])
  return useSyncExternalStore(subscribe, () => (on ? queues.get(threadId) : undefined))
}

// A queue revision can change just because a neighbour moved. An edit belongs
// to the original top-level item, never its replacement or a merged part.
export function queueEditKey(threadId: string, messageId: string, queue = queues.get(threadId)) {
  const item = queue?.items.find(i => i.messageId === messageId && !i.parts?.length)
  return item && JSON.stringify([item.id, item.queuedAt])
}

export function queueEditLive(threadId: string, messageId: string, key: string, queue = queues.get(threadId)) {
  return !!queue?.vouched && queueEditKey(threadId, messageId, queue) === key
}

// How long the app waits for the bot's answer before it says there was none.
const ANSWER_MS = 3000
/** The one way an action on a queued item leaves the app: the item's id and what to do with it.
 *  Answers what happened; no answer in time is an answer too. A refusal throws with its reason. */
/** Merge what waits into one message now, or have the thread do it by itself from now on (or not). */
export const queueMerge = (threadId: string, what: QueueMerge, revision?: string) => queueAct(threadId, what, 'merge', revision)

export async function queueAct(threadId: string, itemId: string, action: QueueAction | 'merge', revision?: string): Promise<QueueResult> {
  let timer = 0
  const late = new Promise<QueueResult>((resolve) => (timer = window.setTimeout(() => resolve('unanswered'), ANSWER_MS + 500)))
  try {
    return await Promise.race([sendQueueAction(threadId, itemId, action, revision), late])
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
  // On performance.now(): a stepped wall clock must not end or stretch the follow.
  forks.set(messageId, { channelId, at: performance.now() })
}
export function forkTyped(channelId: string) {
  for (const [id, f] of forks) if (f.channelId === channelId) forks.delete(id)
}
/** The fork of this message has its thread: whether to open it now. Asked once. */
export function forkToOpen(channelId: string, messageId: string, here: string | null) {
  const f = forks.get(messageId)
  forks.delete(messageId)
  return Boolean(f && f.channelId === channelId && here === channelId && performance.now() - f.at <= FORK_FOLLOW_MS)
}

/** Who an entry of the list is from: another agent by its computer, and its thread where it is not the chat's own. */
export function queueName(from: QueueFrom | undefined): string | undefined {
  if (!from?.writer) return from?.name
  const { state } = store.data, thread = writerThread(state, from.writer)
  return sideBySide([authorName(state?.machine_bots, { bot: true, username: from.name, writer: from.writer }, null), thread])
}

const flat = (text: string) => text.replace(/^-# /gm, '').replace(/[*_`~\s]+/g, ' ').trim()
/** Whether the agent took up a waiting message with this one: its bot's line that a queued message was
 *  sent, or the prompt itself, said where it starts when it was no message of the chat (Kimaki's queue.ts). */
export function startsQueued(message: Message): boolean {
  if (!message.author.bot) return false
  if (/^-# (Queued message sent$|» Merged \d+ queued messages)/.test(message.content)) return true
  if (!message.content.startsWith('-# » ') || /^-# Queued at position /m.test(message.content)) return false
  const said = flat(message.content), items = [...(queues.get(message.channel_id)?.items ?? []), ...(left.get(message.channel_id) ?? []).filter((l) => Date.now() - l.at < LEFT_MS).map((l) => l.item)]
  // The list keeps a text cut short, with an ellipsis for the rest.
  return items.some((i) => Boolean(i.text && said.includes(flat(i.text.replace(/…$/, '')))))
}

/** The message whose head says already what this line of its bot says of it ("Queued at position 1", as Discord needs it):
 *  such a line has no row. An answer that came next to it read as the answer to the message it quoted. '': he deleted that message. */
export function saidByTag(m: Message, list: readonly Message[]): string | undefined {
  const of = m.author.bot && m.message_reference?.message_id
  if (!of || !/^-# (Queued|Queued at position \d+\. .*|Merged into one queued message|Removed from queue|No longer queued)$/.test(m.content)) return undefined
  const sent = list.find((s) => s.id === of)
  if (!sent) return m.content === '-# Removed from queue' ? '' : undefined
  return deliveryOf(sent) === 'queue' ? of : undefined
}

/** A message that says where it stands after its time keeps its own head (does not group). An added one belongs to
 *  what he sent before it: it groups, and the line under it says where it stands (Chat.tsx, InboxState). */
export const keepsHead = (message: Message) => Boolean(deliveryOf(message) && deliveryOf(message) !== 'add' && (outcomeOf(message) !== 'delivered' || forkThreadOf(message)))

export type { QueueItem }
