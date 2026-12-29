// An answer pressed in a list (Agents, the Inbox, Threads) can ask for more first: a file, or words of his own. Its form opens
// over the chat it belongs to, so it is left here while that chat opens.
import { useSyncExternalStore } from 'react'
import type { OpenModal } from './Modal.tsx'

let left: OpenModal | null = null
const watched = new Set<() => void>()
const watch = (told: () => void) => { watched.add(told); return () => { watched.delete(told) } }

export function leaveForm(form: OpenModal | null) {
  left = form
  for (const told of watched) told()
}
/** The form that waits for this chat to be on the screen. */
export const useLeftForm = (channelId: string | undefined) => useSyncExternalStore(watch, () => (left && left.channelId === channelId ? left : null))
