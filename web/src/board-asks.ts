// What an agent's request to show its board (a version published with `open: true`) does on this
// device: it marks the thread's Workspace button until the Workspace is opened there (the
// default), or, chosen in Settings, opens the Workspace beside the chat as before.

import { useSyncExternalStore } from 'react'
import { store } from './store.ts'

export type BoardAsks = 'mark' | 'open'

const KEY = 'boardAsks'
const listeners = new Set<() => void>()
const tell = () => {
  for (const fn of listeners) fn()
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

export const boardAsks = (): BoardAsks => (localStorage.getItem(KEY) === 'open' ? 'open' : 'mark')
export function saveBoardAsks(value: BoardAsks) {
  if (value === 'open') localStorage.setItem(KEY, 'open')
  else localStorage.removeItem(KEY)
  tell()
}
export const useBoardAsks = () => useSyncExternalStore(subscribe, boardAsks)

// Threads whose agent asked to show a board version that has not been opened since, this page.
let asked = new Set<string>()
store.onViewerChange(() => {
  asked.clear()
  tell()
})
export function markAsked(thread: string) {
  if (asked.has(thread)) return
  asked = new Set(asked).add(thread)
  tell()
}
export function clearAsked(thread: string) {
  if (!asked.has(thread)) return
  asked = new Set(asked)
  asked.delete(thread)
  tell()
}
export const useAsked = (thread: string) => useSyncExternalStore(subscribe, () => asked.has(thread))
