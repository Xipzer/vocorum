// What Settings keeps on this device is one for all of its windows. A window hears here that another one changed a choice, and
// shows it at once, as its own Settings would.
import { useLayoutEffect, useRef, useState } from 'react'

const heard = new Map<string, Set<() => void>>()
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => {
  if (e.storageArea !== localStorage) return
  // Logging out empties all of it, and that page starts anew by itself.
  for (const look of (e.key === null ? [] : [...(heard.get(e.key) ?? [])])) look()
})

/** `look` runs as another window of this device changes one of `keys` in localStorage. */
export function fromOtherWindow(keys: readonly string[], look: () => void): () => void {
  for (const key of keys) heard.set(key, (heard.get(key) ?? new Set()).add(look))
  return () => { for (const key of keys) heard.get(key)?.delete(look) }
}

/** A choice kept on this device, on the page that sets it: `read` again as another window changes one of `keys`. */
export function useDeviceChoice<T>(read: () => T, ...keys: string[]) {
  const [value, set] = useState(read), latest = useRef(read)
  latest.current = read
  useLayoutEffect(() => fromOtherWindow(keys, () => set(() => latest.current())), [keys.join()])
  return [value, set] as const
}
