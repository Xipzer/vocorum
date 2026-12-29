// What he can do with a row of his own that the hub does not have: one that waits to go again, or
// one the hub refused. Whoever sends it says (outbox.ts for typed messages, voice-outbox.ts for
// voice notes); the row and its sheet ask here and know neither.
import { useSyncExternalStore } from 'react'
import type { Message } from './api.ts'
import type { IconName } from './icons.tsx'
import { fromOtherWindow } from './other-window.ts'

/** `retry` is absent where trying again cannot work (a refusal that stands, such as no permission here). */
export type UnsentActions = { retry?: () => void; discard: () => void; more?: Array<{ label: string; icon: IconName; run: () => void }> }
const owners: Array<(m: Message) => UnsentActions | null> = []
export const ownsUnsent = (owner: (m: Message) => UnsentActions | null) => void owners.push(owner)
export function unsentActions(m: Message): UnsentActions | null {
  for (const owner of owners) {
    const actions = owner(m)
    if (actions) return m.local_waiting && heldCount() > 1 ? { ...actions, more: [{ label: 'Send All', icon: 'send', run: sendHeld }, ...(actions.more ?? [])] } : actions
  }
  return null
}

// What could not reach the hub goes again by itself, or, if he chose so in Settings, waits on this
// device until he sends it.
// A send is first tried for a few seconds either way: a phone just opened has no connection yet.
const HOLD = 'send:hold'
export const HOLD_AFTER = 3
export const holdsUnsent = () => localStorage.getItem(HOLD) === '1'
/** Each kind of send: how many of its own wait for him, to send them, and to hold what waits now. */
type Holder = { count: () => number; send: () => void; hold: () => void }
const holders: Holder[] = []
const watchers = new Set<() => void>()
export const holdsSends = (holder: Holder) => void holders.push(holder)
export const heldChanged = () => watchers.forEach((tell) => tell())
export const onHeld = (tell: () => void) => {
  watchers.add(tell)
  return () => void watchers.delete(tell)
}
export const heldCount = () => (holdsUnsent() ? holders.reduce((sum, h) => sum + h.count(), 0) : 0)
export const sendHeld = () => holders.forEach((h) => h.send())
export function setHoldsUnsent(on: boolean) {
  if (on) localStorage.setItem(HOLD, '1')
  else localStorage.removeItem(HOLD)
  for (const h of holders) if (on) h.hold(); else h.send()
  heldChanged()
}
fromOtherWindow([HOLD], () => setHoldsUnsent(holdsUnsent()))
export const useHeldCount = () => useSyncExternalStore(onHeld, heldCount)
