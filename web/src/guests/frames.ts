// A guest (R170) may have a thread without its channel. The channel is then a frame: a name to stand under, never a
// place to open. It is kept apart from `channels`, so whatever forgets it shows no name and opens no door. Who asks
// where a thread stands asks here.

import type { Channel, HubState } from '../api.ts'
import { byId, useStore } from '../store.ts'

/** The hub's switch for all of it, the owner's half and the guest's. */
export const GUESTS = 'guests-v1'

/** Why the hub says it (`design.md` 9): this person reads only what is shared with them. */
export const isGuest = (state: HubState | null | undefined) => state?.guest === true && state.features?.includes(GUESTS) === true
export const useGuest = () => useStore((d) => isGuest(d.state))

export const framesOf = (state: HubState | null | undefined) => (isGuest(state) && state?.frames) || []
export const frameOf = (state: HubState | null | undefined, id: string | null | undefined) => id ? framesOf(state).find((f) => f.id === id) : undefined
/** The name of the channel a thread stands in, with or without the right to open it. */
export const parentName = (state: HubState | null | undefined, thread: Pick<Channel, 'parent_id'>): string | null =>
  (thread.parent_id ? (state && byId(state.channels, thread.parent_id))?.name ?? frameOf(state, thread.parent_id)?.name : null) ?? null
