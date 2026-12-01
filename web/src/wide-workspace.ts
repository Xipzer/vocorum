// On a screen 3200px wide and up, the Workspace can stand as a column beside every session
// thread. Off unless chosen in Settings; closing the column turns it off again. Saved on this device.

import { useSyncExternalStore } from 'react'

const KEY = 'wideWorkspace'
const listeners = new Set<() => void>()

export function saveWideWorkspace(on: boolean) {
  if (on) localStorage.setItem(KEY, 'on')
  else localStorage.removeItem(KEY)
  for (const fn of listeners) fn()
}

export function useWideWorkspace() {
  return useSyncExternalStore((fn) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }, () => localStorage.getItem(KEY) === 'on')
}
