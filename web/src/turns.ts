// One order for what he sends in a chat. Typed messages (outbox.ts) and voice notes (voice-outbox.ts) keep their own
// lists and go by their own requests, so a photo sent after a note reached the hub before it, and an agent read it
// first. Each list says what it still has on its way; what he sent first in a chat goes first. Not on its
// way: what failed, what waits for his press, and what the hub, though in reach, did not take. Nothing waits for those.
//
// One the hub was told of before its files are up (when-uploaded.ts) is sent there by itself, so what he sends after it
// can be told to the hub too, to stay behind it there: else that would wait for a page he has put away.
import { snowflakeGt, store } from './store.ts'
import { IN_ORDER } from './when-uploaded.ts'

type Kind = 'typed' | 'note'
const lists: Partial<Record<Kind, (channelId: string) => string[]>> = {}
/** `going`: the nonces of what this list has on its way to a chat. A nonce is a snowflake of when it was sent. */
export const takesTurns = (kind: Kind, going: (channelId: string) => string[]) => void (lists[kind] = going)
/** Before all: what a list says until it has read what it keeps. */
export const UNREAD = '0'
const before = (kinds: Kind[], channelId: string, nonce: string) => kinds.flatMap((kind) => lists[kind]?.(channelId) ?? []).filter((n) => snowflakeGt(nonce, n))
/** Whether something he sent before this one is still on its way there. Typed ones go one after another as it is. */
export const waitsTurn = (kind: Kind, channelId: string, nonce: string) => before(kind === 'typed' ? ['note'] : ['typed', 'note'], channelId, nonce).length > 0
/** The last one he sent there before this, of those still on their way. */
export const sentBefore = (channelId: string, nonce: string) => {
  const all = before(['typed', 'note'], channelId, nonce)
  return all.includes(UNREAD) ? UNREAD : all.reduce<string | undefined>((last, n) => (last === undefined || snowflakeGt(n, last) ? n : last), undefined)
}

// What the hub waits with now, by its own word in this page's life, and in which chat.
const atHub = new Map<string, string>()
export const hubHas = (nonce: string) => atHub.has(nonce)
export const hubTook = (nonce: string, channelId: string) => {
  atHub.set(nonce, channelId)
  turnsMoved()
}
/** Whether there is any, without those that are on neither list any more. */
export const hubWaits = (typed: (nonce: string) => boolean) => {
  for (const [nonce, channelId] of atHub) if (!typed(nonce) && !lists.note?.(channelId).includes(nonce)) atHub.delete(nonce)
  return atHub.size > 0
}
/** Whether the hub can be told to keep one behind another. */
export const keepsOrder = () => Boolean(store.data.state?.features?.includes(IN_ORDER))
/** What this one is to stay behind there. Undefined: it cannot be told of this one yet. */
export function placeAtHub(channelId: string, nonce: string): { after?: string } | undefined {
  const last = sentBefore(channelId, nonce)
  return last === undefined ? {} : hubHas(last) && keepsOrder() ? { after: last } : undefined
}

const waiting = new Set<() => void>()
/** One left its list or changed there: whoever waits for its turn looks again. */
export const turnsMoved = () => { for (const look of [...waiting]) look() }
export const onTurns = (look: () => void) => {
  waiting.add(look)
  return () => void waiting.delete(look)
}
