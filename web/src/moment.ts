// Another chat as it stood when something was written here: the link beside what an agent of another thread wrote leads
// there. Its address is a message's (#/c/<chat>/<id>), with an id that is a time alone: every bit under the time is set, as
// no message has them. A jump to it lands on the message written nearest to that time (Chat.tsx).
import { snowflakeGt } from './store.ts'

const UNDER = (1n << 22n) - 1n
const ms = (id: string) => Number(BigInt(id) >> 22n)
/** When the message with this id was written. */
export const momentOf = (id: string) => String(BigInt(id) | UNDER)
export const isMoment = (id: string) => (BigInt(id) & UNDER) === UNDER

/** The one written nearest to the moment; of two as near, the earlier. The list is in its order. */
export function nearestTo<M extends { id: string }>(moment: string, list: readonly M[]): M | undefined {
  const later = list.findIndex((m) => snowflakeGt(m.id, moment)), at = later < 0 ? list.length : later
  const before = list[at - 1], after = list[at]
  return before && after && ms(after.id) - ms(moment) < ms(moment) - ms(before.id) ? after : before ?? after
}
