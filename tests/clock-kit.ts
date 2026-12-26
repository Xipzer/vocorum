import { idsAfter } from 'discord-digital-twin/src/snowflake'
import { vi } from 'vitest'

/** A clock of the test's own (vi.setSystemTime), for what was said before now by a hub that runs already. Ids never run backwards, so
 *  they go on from that clock only once the newest one made is forgotten. vi.useRealTimers gives the clock back. */
export function ownClock() {
  vi.useFakeTimers({ toFake: ['Date'] })
  idsAfter(null)
}
