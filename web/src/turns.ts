// One order for what he sends in a chat. Typed messages (outbox.ts) and voice notes (voice-outbox.ts) keep their own
// lists and go by their own requests, so a photo sent after a note reached the hub before it, and an agent read it
// first. Each list says what it still has on its way; of the two, what he sent first in a chat goes first. Not on its
// way: what failed, what waits for his press, and what the hub, though in reach, did not take. Nothing waits for those.
import { snowflakeGt } from './store.ts'

type Kind = 'typed' | 'note'
const lists: Partial<Record<Kind, (channelId: string) => string[]>> = {}
/** `going`: the nonces of what this list has on its way to a chat. A nonce is a snowflake of when it was sent. */
export const takesTurns = (kind: Kind, going: (channelId: string) => string[]) => void (lists[kind] = going)
/** Whether something of the other kind he sent before this one is still on its way there. */
export const waitsTurn = (kind: Kind, channelId: string, nonce: string) =>
  Boolean(lists[kind === 'typed' ? 'note' : 'typed']?.(channelId).some((n) => snowflakeGt(nonce, n)))

const waiting = new Set<() => void>()
/** One left its list or changed there: whoever waits for its turn looks again. */
export const turnsMoved = () => { for (const look of [...waiting]) look() }
export const onTurns = (look: () => void) => {
  waiting.add(look)
  return () => void waiting.delete(look)
}
