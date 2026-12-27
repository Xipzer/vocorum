// Another chat as it stood when something was written here: the link beside what an agent of another thread wrote leads
// there. Its address is a message's (#/c/<chat>/<id>), with an id that is a time alone: every bit under the time is set, as
// no message has them. A jump to it lands on the message written nearest to that time (Chat.tsx).
import { snowflakeGt } from './store.ts'

const UNDER = (1n << 22n) - 1n
const ms = (id: string) => Number(BigInt(id) >> 22n)
/** When the message with this id was written. */
export const momentOf = (id: string) => String(BigInt(id) | UNDER)
export const isMoment = (id: string) => (BigInt(id) & UNDER) === UNDER

/** The last time before the message `id` that the clock (UTC) stood at `clock`, "14:47", which is all that several messages taken
 *  together say of each: the middle of that minute. The clock of the computer that says it can be a little ahead of the hub's. */
export function momentAt(clock: string, id: string) {
  const [hours, minutes] = clock.split(':').map(Number) as [number, number], written = ms(id), last = written + 60_000
  const at = last - (last - (hours * 60 + minutes + 0.5) * 60_000) % 86_400_000
  return momentOf(String(BigInt(Math.min(at, written)) << 22n))
}

/** The one written nearest to the moment; of two as near, the earlier. The list is in its order. */
export function nearestTo<M extends { id: string }>(moment: string, list: readonly M[]): M | undefined {
  const later = list.findIndex((m) => snowflakeGt(m.id, moment)), at = later < 0 ? list.length : later
  const before = list[at - 1], after = list[at]
  return before && after && ms(after.id) - ms(moment) < ms(moment) - ms(before.id) ? after : before ?? after
}
