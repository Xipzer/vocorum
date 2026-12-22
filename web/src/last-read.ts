// What a panel read last, kept on this device: opened again, also after the app was closed or with no hub in reach, it
// begins with that, drawn as from earlier, until the hub's own answer takes its place. For the person signed in here,
// not older than his chats may be, and gone with them when he signs out or the hub signs this device out.

import { KEEP_DAYS, LAST_READ as PREFIX, lastOwner } from './message-cache.ts'
import { store } from './store.ts'

type Entry = { at: number; value: unknown }
/** By name, of `owner` alone; null: looked for on the device, and there is none. */
const held = new Map<string, Entry | null>()
const fresh = new Set<string>()
const sources = new Map<string, () => unknown>()
const ownersOnly = new Set<string>()
let owner: string | undefined
let failed = false

function whose() {
  const { state } = store.data, now = state ? `${state.bot.id}:${state.me.id}` : undefined
  if (now !== owner) { held.clear(); fresh.clear(); owner = now }
  return now
}

/** `source`: what the store has of it now, taken as the app is put away; without it `set` says each answer.
 *  `everyone`: not the hub owner's alone; the rest goes from the device of a person who no longer is that. */
export function lastRead<T>(name: string, source?: () => T | null | undefined, everyone = false) {
  if (!everyone) ownersOnly.add(name)
  if (source) sources.set(name, source)
  return {
    get(): { value: T; at: number } | undefined {
      if (!whose()) return
      let entry = held.get(name)
      if (entry === undefined) {
        entry = null
        try {
          const kept = JSON.parse(localStorage.getItem(PREFIX + name) ?? 'null') as (Entry & { owner: string }) | null
          if (kept && kept.owner === owner && Date.now() - kept.at <= KEEP_DAYS * 86_400_000) entry = { at: kept.at, value: kept.value }
        } catch { /* nothing usable was kept */ }
        held.set(name, entry)
      }
      return (entry ?? undefined) as { value: T; at: number } | undefined
    },
    /** `at`: when it was said, where that was not now. */
    set(value: T, at = Date.now()) {
      // An answer without it says nothing to begin with.
      if (!whose() || value === undefined || value === null) return
      held.set(name, { at, value })
      fresh.add(name)
    },
    drop() { drop(name) },
  }
}

function drop(name: string) {
  held.set(name, null)
  fresh.delete(name)
  try { localStorage.removeItem(PREFIX + name) } catch { /* nothing is kept there */ }
}

/** After the app could not be drawn: what was kept may be why, and would be so again at each opening. Nor is what this
 *  window has of it written again as he presses Reload: that may be the same. */
export function forgetLastRead() {
  failed = true
  try { for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) drop(key.slice(PREFIX.length)) } catch { /* nothing is kept there */ }
  for (const name of held.keys()) held.set(name, null)
  fresh.clear()
}

/** Written as the app is put away, not at each answer. */
function write() {
  // Signed out meanwhile, here or in another window: nothing of him is written again.
  if (failed || !whose() || lastOwner() !== owner || store.data.pendingAccess) return
  for (const [name, source] of sources) {
    const value = source()
    if (value !== null && value !== undefined) { held.set(name, { at: Date.now(), value }); fresh.add(name) }
  }
  if (store.data.state?.hub_owner === false) for (const name of ownersOnly) drop(name)
  for (const name of fresh) {
    const entry = held.get(name)
    if (entry) try { localStorage.setItem(PREFIX + name, JSON.stringify({ owner, ...entry })) } catch { /* the device is full: it then begins empty */ }
  }
  fresh.clear()
}

if (typeof window !== 'undefined') {
  store.onViewerChange(() => { held.clear(); fresh.clear() })
  document.addEventListener('visibilitychange', () => { if (document.hidden) write() })
  window.addEventListener('pagehide', write)
}
