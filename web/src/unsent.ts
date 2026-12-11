// What he can do with a row of his own that the hub does not have: one that waits to go again, or
// one the hub refused. Whoever sends it says (outbox.ts for typed messages, voice-outbox.ts for
// voice notes); the row and its sheet ask here and know neither.
import type { Message } from './api.ts'
import type { IconName } from './icons.tsx'

/** `retry` is absent where trying again cannot work (a refusal that stands, such as no permission here). */
export type UnsentActions = { retry?: () => void; discard: () => void; more?: Array<{ label: string; icon: IconName; run: () => void }> }
const owners: Array<(m: Message) => UnsentActions | null> = []
export const ownsUnsent = (owner: (m: Message) => UnsentActions | null) => void owners.push(owner)
export function unsentActions(m: Message): UnsentActions | null {
  for (const owner of owners) {
    const actions = owner(m)
    if (actions) return actions
  }
  return null
}
