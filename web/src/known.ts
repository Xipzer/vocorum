// What a surface read last, so that opening it again shows it at once while it is read anew. Kept while the app
// runs, for this reader and the grant it was read under: another account or a change of access leaves nothing of it
// to show. A lost connection alone does not: what is of one chat stays while he may do there what he could then,
// as the chat's own messages do.
import { useEffect, useRef } from 'react'
import { ApiError, type DeviceInfo, type SecretInfo } from './api.ts'
import { onBack } from './hub-away.ts'
import { store } from './store.ts'

type Entry<T> = { value: T; access?: number; viewer?: number; chat?: string; allowed?: string }

/** The hub said no: what is kept of it goes. Any other failure says nothing about what is there. */
export const refused = (e: unknown) => e instanceof ApiError && [401, 403, 404].includes(e.status)
const allowed = (chat: string | undefined) => (chat ? store.channel(chat)?.permissions : undefined)
/** Not while access is being checked, and only a chat that is still there with the same rights. */
const stands = (entry: Entry<unknown>) => entry.viewer === store.data.viewerVersion && (entry.access === store.data.accessVersion ||
  (!store.data.pendingAccess && entry.allowed !== undefined && allowed(entry.chat) === entry.allowed))

/** `most`: how many are kept; the one used longest ago goes first. */
export function known<T>(most = 40) {
  const held = new Map<string, Entry<T>>()
  if (typeof window !== 'undefined') {
    store.onViewerChange(() => held.clear())
    // As the store lets go of its own lists on these.
    store.onEvent((type, data) => {
      if (type === 'ACCESS_CHANGED' || type === 'CHANNEL_PERMISSIONS_UPDATE' || type === 'GUILD_MEMBER_REMOVE') held.clear()
      else if (type === 'CHANNEL_DELETE' || type === 'THREAD_DELETE') for (const [key, entry] of held) if (entry.chat === data.id) held.delete(key)
    })
  }
  return {
    get(key: string): T | undefined {
      const entry = held.get(key)
      if (!entry) return
      if (stands(entry)) return entry.value
      // A check that is under way may give it back.
      if (!store.data.pendingAccess) held.delete(key)
    },
    /** `chat`: the one it is all of. */
    set(key: string, value: T, chat?: string) {
      held.delete(key)
      held.set(key, { value, access: store.data.accessVersion, viewer: store.data.viewerVersion, chat, allowed: allowed(chat) })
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

/** Whether a read that failed says so over what is kept: while the hub is away the app's own notice already does. */
export const saysFailed = (kept: unknown) => !kept || store.data.online

/** What could not be read is read again by itself once the hub or he is back. */
export function useWhenBack(failed: boolean, again: () => void) {
  const latest = useRef(again)
  latest.current = again
  useEffect(() => (failed ? onBack(() => latest.current()) : undefined), [failed])
}

/** His devices, for each page that lists them. */
export const knownDevices = known<DeviceInfo[]>()
export const knownSecrets = known<SecretInfo[]>()
