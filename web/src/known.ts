// What a surface read last, so that opening it again shows it at once while it is read anew. Kept while the app
// runs, for this reader and the grant it was read under: another account, a change of access or a lost connection
// leaves nothing of it to show.
import { useEffect, useRef } from 'react'
import type { DeviceInfo, SecretInfo } from './api.ts'
import { onBack } from './hub-away.ts'
import { store } from './store.ts'

type Entry<T> = { value: T; access?: number; viewer?: number }

/** `most`: how many are kept; the one used longest ago goes first. */
export function known<T>(most = 40) {
  const held = new Map<string, Entry<T>>()
  if (typeof window !== 'undefined') store.onViewerChange(() => held.clear())
  return {
    get(key: string): T | undefined {
      const entry = held.get(key)
      if (!entry) return
      if (entry.access === store.data.accessVersion && entry.viewer === store.data.viewerVersion) return entry.value
      held.delete(key)
    },
    set(key: string, value: T) {
      held.delete(key)
      held.set(key, { value, access: store.data.accessVersion, viewer: store.data.viewerVersion })
      if (held.size > most) held.delete(held.keys().next().value!)
    },
    drop(key: string) { held.delete(key) },
    /** What an event changed in what is kept; undefined lets go of it. */
    revise(change: (value: T, key: string) => T | undefined) {
      for (const [key, entry] of held) {
        const value = change(entry.value, key)
        if (value === undefined) held.delete(key)
        else entry.value = value
      }
    },
  }
}

/** Keeps a list as it stands on the page, with what was changed there. */
export function useKnown<T>(kept: ReturnType<typeof known<T>>, key: string, value: T | null) {
  useEffect(() => { if (value) kept.set(key, value) }, [kept, key, value])
}

/** What could not be read is read again by itself once the hub or he is back. */
export function useWhenBack(failed: boolean, again: () => void) {
  const latest = useRef(again)
  latest.current = again
  useEffect(() => (failed ? onBack(() => latest.current()) : undefined), [failed])
}

/** His devices, for each page that lists them. */
export const knownDevices = known<DeviceInfo[]>()
export const knownSecrets = known<SecretInfo[]>()
