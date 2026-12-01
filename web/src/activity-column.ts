// On a screen 2400px wide and up, the Activity column can stand beside every conversation. Closed
// until opened with its header button; open or closed, the choice is saved on this device.

import { useSyncExternalStore } from 'react'

const KEY = 'activityColumn'
const listeners = new Set<() => void>()

export function saveActivityColumn(on: boolean) {
  if (on) localStorage.setItem(KEY, 'on')
  else localStorage.removeItem(KEY)
  for (const fn of listeners) fn()
}

export function useActivityColumn() {
  return useSyncExternalStore((fn) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }, () => localStorage.getItem(KEY) === 'on')
}
