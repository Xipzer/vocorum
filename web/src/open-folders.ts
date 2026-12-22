// Which of his server folders stand open in the rail: this device's own, as on Discord. A folder starts closed.

import { useSyncExternalStore } from 'react'

const KEY = 'open-folders'
const read = (): readonly string[] => {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : []
  } catch { return [] }
}
let open = read()
const listeners = new Set<() => void>()
function keep(next: readonly string[]) {
  open = next
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* storage unavailable */ }
  for (const tell of listeners) tell()
}

export const openFolders = () => open
export const useOpenFolders = () => useSyncExternalStore((tell) => { listeners.add(tell); return () => void listeners.delete(tell) }, openFolders)
/** `there`: the folders there are, so one that has gone is forgotten. */
export const toggleFolder = (id: string, there: readonly string[]) => keep(open.includes(id) ? open.filter((x) => x !== id) : [...open.filter((x) => there.includes(x)), id])
export const closeFolders = () => keep([])
