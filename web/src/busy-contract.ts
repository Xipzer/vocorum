// What the app reads and sends for messages to a busy agent: add, queue or fork instead of
// interrupting, the agent's queue and its sleep (the hub's protocol: docs/agent-queues.md).
// Every name the hub uses for these is here and nowhere else, so a change on the hub's side is
// a change in this file only. Where the hub sends none of it, every reader answers "nothing",
// and the app is as it was without it.

import { ApiError, call, type HubState, type Message, type SessionSummary, type Writer } from './api.ts'

// --- the hub's names

/** In the hub's own description of itself (`/client/state`): the feature is there. */
const FEATURES = 'features'
const FEATURE = 'delivery'
/** On a thread's session summary: that thread's bot, reached through the hub, takes it. */
const ACCEPTS = 'sendChoice'
/** The same two for handing the agent a message without stopping it; a hub that has it also joins. */
const ADD_FEATURE = 'delivery-add'
const ADDS = 'sendAdd'
const QUEUED = 'queued'
const SLEEP = 'sleep'
/** On a message: how it was sent, how it left the queue, the thread a fork made. */
const DELIVERY = 'delivery'
const OUTCOME = 'delivery_outcome'
const FORK_THREAD = 'fork_thread'
/** Delivered as a part of a merged turn. */
const MERGED = 'delivery_merged'
/** The thread's queue: one read, and an event with the whole list whenever it changes. */
export const QUEUE_EVENT = 'THREAD_QUEUE'
const queuePath = (threadId: string) => `/client/threads/${threadId}/queue`
const actionPath = (threadId: string) => `/client/threads/${threadId}/queue/actions`

// --- what the app works with

/** add: read by the agent after the step it is on; nothing is stopped. */
export type Delivery = 'add' | 'queue' | 'fork'
export const isDelivery = (v: unknown): v is Delivery => v === 'add' || v === 'queue' || v === 'fork'
/** How a send goes: the way he chose, or none, and then the hub may join it to his last message
 *  there. joinAfter: the ms since he last pressed Send in this chat, on this device. */
export type Going = { delivery?: Delivery; join?: true; joinAfter?: number; start?: Start }
/** The model he picked for the thread his message begins. `name`: as the bot's list has it, for this device alone. */
export type Start = { model: string; variant?: string; name?: string }
export type QueueOutcome = 'delivered' | 'removed' | 'dropped'
/** id: the bot's own. messageId: when the item is a message in the hub, which then supplies
 *  its text and author; `from` and `text` (plain, at most 160) only when it is not. */
export type QueueFrom = { kind: 'person' | 'agent' | 'routine' | 'button'; name: string; userId?: string; writer?: Writer }
/** One of the messages a merged item holds, in order: the same fields as an item's. */
export type QueuePart = { id: string; messageId?: string; from?: QueueFrom; text?: string; queuedAt: number }
/** parts: a merged item's messages, in order. add: read after the current step, before what is queued. */
export type QueueItem = { id: string; messageId?: string; from?: QueueFrom; text?: string; queuedAt: number; undelivered?: string; parts?: QueuePart[]; add?: true }
/** items: the first ones only; total counts them all. vouched: the hub can stand behind the
 *  list now; otherwise it is the last report, as of reportedAt, and why says why when it can.
 *  mergeAuto: whether queued messages merge into one by themselves; null when the machine has not said. */
export type ThreadQueue = { items: QueueItem[]; total: number; reportedAt: number; revision?: string; vouched: boolean; why?: 'offline' | 'restarted'; mergeAuto: boolean | null }
export type Sleep = { until: number; reason: string }
export type QueueAction = 'remove' | 'first' | 'retry'
/** Asked of the whole list, not an item: merge what waits now, or merge by themselves from now on or not. */
export type QueueMerge = 'all' | 'auto-on' | 'auto-off'
/** What came back. started: the item had already begun, nothing was done. gone: it was no
 *  longer in the list. unanswered: the bot did not answer in time. changed: the hub refused it
 *  because the list it was asked on is not the current one, or an action on it still waits. */
export type QueueResult = 'done' | 'started' | 'gone' | 'unanswered' | 'changed'

// --- readers

type Raw = Record<string, unknown>
const raw = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {})
/** The most of a sleep's reason the app keeps: a bound against a runaway report, well past what a line or its tooltip shows. */
export const SLEEP_REASON_MAX = 500
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : undefined)
/** A time as epoch ms, from ms or an ISO string. */
const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' ? Date.parse(v) : NaN)

/** The hub offers queued and fork sends at all. */
const offers = (state: HubState | null | undefined, feature: string) => {
  const list = raw(state)[FEATURES]
  return Array.isArray(list) && list.includes(feature)
}
export const deliveryOffered = (state: HubState | null | undefined) => offers(state, FEATURE)
/** The hub can join a message to his last one: asked for with each send, and answered with the way it went. */
export const joiningOffered = (state: HubState | null | undefined) => offers(state, ADD_FEATURE)
/** This thread takes them: the hub offers them and the thread's bot said it understands them. */
export const threadTakesDelivery = (state: HubState | null | undefined, session: SessionSummary | undefined) => deliveryOffered(state) && raw(session)[ACCEPTS] === true
/** This thread's agent can be handed a message without being stopped. */
export const threadTakesAdd = (state: HubState | null | undefined, session: SessionSummary | undefined) => threadTakesDelivery(state, session) && raw(session)[ADDS] === true
/** A voice note can go in one message with the files in the box. */
export const speaksWithFiles = (state: HubState | null | undefined) => offers(state, 'voice-with-files')
/** This chat's agent is told which of those files he tapped while he spoke, and at which word. */
export const threadTakesMarks = (state: HubState | null | undefined, session: SessionSummary | undefined, machine: { features?: string[] } | undefined) =>
  speaksWithFiles(state) && (!session || threadTakesDelivery(state, session)) && Boolean(machine?.features?.includes('voice-marks'))
/** This computer's agent begins a thread on the model its message names. */
export const takesStart = (machine: { features?: string[] } | undefined) => Boolean(machine?.features?.includes('start-model'))
/** How many items wait in the thread's queue (sent only while the hub vouches for it). */
export const queuedOf = (session: SessionSummary | undefined) => {
  const n = raw(session)[QUEUED]
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0
}
/** The agent sleeps until when and why; null without one. Whether it has passed is the caller's. */
export function sleepOf(session: SessionSummary | undefined): Sleep | null {
  const s = raw(raw(session)[SLEEP])
  const until = time(s['until'])
  // The reason is shown as long as the hub sends it: how much of it fits is the line's to decide,
  // by the room it has (SendWay.tsx), not a count of characters here.
  return Number.isFinite(until) ? { until, reason: text(s['reason'], SLEEP_REASON_MAX) ?? '' } : null
}

export const deliveryOf = (m: Message): Delivery | undefined => {
  const d = raw(m)[DELIVERY]
  return isDelivery(d) ? d : undefined
}
export const outcomeOf = (m: Message): QueueOutcome | undefined => {
  const o = raw(m)[OUTCOME]
  return o === 'delivered' || o === 'removed' || o === 'dropped' ? o : undefined
}
export const forkThreadOf = (m: Message): string | undefined => text(raw(m)[FORK_THREAD], 32)
/** It went to the agent as a part of one merged turn. */
export const mergedOf = (m: Message): boolean => raw(m)[MERGED] === true
/** The local copy of a message sent this way, shown until the hub's copy arrives. */
export const withDelivery = (m: Message, delivery: Delivery | undefined): Message => (delivery ? ({ ...m, [DELIVERY]: delivery } as Message) : m)

/** The fields a send or a scheduled message carries for a way other than interrupt. */
export const deliveryFields = ({ delivery, join, joinAfter, start }: Going): Record<string, unknown> => ({
  ...(delivery ? { [DELIVERY]: delivery } : join ? { join: true, ...(joinAfter !== undefined && { join_after: joinAfter }) } : {}),
  ...(start && { start: { model: start.model, ...(start.variant && { variant: start.variant }) } }),
})
/** A kept send's own, read back from the device. */
export const goingOk = (o: Going) => (o.delivery === undefined || isDelivery(o.delivery)) && (o.join === undefined || o.join === true) && (o.joinAfter === undefined || Number.isSafeInteger(o.joinAfter)) &&
  (o.start === undefined || (typeof o.start?.model === 'string' && (o.start.variant === undefined || typeof o.start.variant === 'string')))

// Another agent than the thread's own; what is missing in it is not this reader's to know.
function readWriter(v: unknown): { writer?: Writer } {
  if (!v || typeof v !== 'object') return {}
  const o = raw(v), machine = text(o['machine'], 80), thread = text(o['thread'], 32)
  return { writer: { ...(machine && { machine }), ...(thread && { thread }) } }
}

// One that waits, or a part of a merged one: who and what ride on it (the hub reads them from its message when it has one,
// which this device need not have loaded).
function readPart(v: unknown): QueuePart | null {
  const o = raw(v)
  const id = text(o['id'], 64)
  const queuedAt = time(o['queuedAt'])
  if (!id || !Number.isFinite(queuedAt)) return null
  const messageId = text(o['messageId'], 32)
  const from = raw(o['from'])
  const kind = from['kind']
  const userId = text(from['userId'], 32)
  return {
    id,
    queuedAt,
    ...(messageId && { messageId }),
    ...((kind === 'person' || kind === 'agent' || kind === 'routine' || kind === 'button') && { from: { kind, name: text(from['name'], 80) ?? '', ...(userId && { userId }), ...readWriter(from['writer']) } }),
    text: text(o['text'], 160) ?? '',
  }
}
function readItem(v: unknown): QueueItem | null {
  const o = raw(v), part = readPart(v)
  const undelivered = text(o['undelivered'], 80)
  return part && {
    ...part,
    ...(undelivered && { undelivered }),
    ...(o['add'] === true && { add: true as const }),
    ...(Array.isArray(o['parts']) && { parts: o['parts'].slice(0, 50).map(readPart).filter((p): p is QueuePart => p !== null) }),
  }
}
/** A thread's queue as the hub sends it, in the read or the event; null if it is not one. */
export function readQueue(v: unknown): ThreadQueue | null {
  const o = raw(v)
  const reportedAt = time(o['reportedAt'])
  if (!Array.isArray(o['items']) || !Number.isFinite(reportedAt)) return null
  const items = o['items'].map(readItem).filter((i): i is QueueItem => i !== null)
  const total = typeof o['total'] === 'number' && Number.isInteger(o['total']) && o['total'] >= items.length ? o['total'] : items.length
  const why = o['why'] === 'offline' || o['why'] === 'restarted' ? o['why'] : undefined
  const mergeAuto = typeof o['merge_auto'] === 'boolean' ? o['merge_auto'] : null
  return { items, total, reportedAt, revision: text(o['revision'], 64), vouched: o['vouched'] !== false, ...(why && { why }), mergeAuto }
}
/** The change event: which thread, and its queue. */
export function readQueueEvent(v: unknown): { threadId: string; queue: ThreadQueue } | null {
  const threadId = text(raw(v)['channel_id'], 32)
  const queue = readQueue(v)
  return threadId && queue ? { threadId, queue } : null
}

// --- calls

export const fetchQueue = async (threadId: string) => readQueue(await call<unknown>(queuePath(threadId)))
/** An action on one item; the hub passes it to the thread's bot and says what came back. */
export async function sendQueueAction(threadId: string, itemId: string, action: QueueAction | 'merge', revision?: string): Promise<QueueResult> {
  try {
    // A merge is pressed as the bot's button queue:merge:<all|auto-on|auto-off>: the action, and the word in the item's place.
    const headers = revision ? { 'x-queue-revision': revision } : undefined
    const result = raw(await call<unknown>(actionPath(threadId), { method: 'POST', headers, json: { item: itemId, action } }))['result']
    return result === 'done' || result === 'started' || result === 'gone' ? result : 'unanswered'
  } catch (error) {
    // Refusals name their reason: not on the current list, or one already waiting; or gone.
    if (error instanceof ApiError && error.reason === 'gone') return 'gone'
    if (error instanceof ApiError && (error.reason === 'not-current' || error.reason === 'waiting')) return 'changed'
    throw error
  }
}
