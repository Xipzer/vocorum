// The hubs this app holds (two-hubs-contract.md): each has a page of its own, and this one knows its own hub only.
// What it is told of the others is a name, a count and whether a call runs there (the app's feature "two-hubs").

import { useSyncExternalStore } from 'react'
import { busy, onBusyChange } from '../busy.ts'
import { kept } from '../device-db.ts'
import { writtenIn } from '../fresh.ts'
import { appCan, appReady, invoke } from '../native.ts'

export type HubPlace = { id: string; name: string; /** His own hub, which updates the app. */ own: boolean; /** This page's. */ here: boolean; /** The one he sees. */ front: boolean; /** The last number its page gave, and one for each alert since: about right, never exact. */ unread: number; call: boolean }

let places: readonly HubPlace[] = []
const listeners = new Set<() => void>()
let asks = 0
const read = async () => {
  // Two answers can come in the other order: only the last one asked for says which hub he sees.
  const mine = ++asks, now = await invoke<HubPlace[]>('hubs').catch(() => places)
  if (mine !== asks) return
  places = now
  const seen = places.find((h) => h.here)?.front !== false
  if (seen !== front) {
    front = seen
    stays()
    document.dispatchEvent(new Event('visibilitychange'))
  }
  for (const f of listeners) f()
}

// A page kept in its window for a call, a recording or an upload while he looks at another hub still says 'visible'.
// Everything here that asks whether he sees this page (read marks, alerts, sounds, what it reads again) asks the
// document, so the document tells the truth.
let front = true
/** Whether this page is on the screen or kept in its window behind another hub's. A call goes by this: it runs on there. */
export const inWindow = () => !own('hidden').call(document)
const own = (key: 'visibilityState' | 'hidden') => Object.getOwnPropertyDescriptor(Document.prototype, key)!.get!
function tellTruth() {
  const state = own('visibilityState'), hidden = own('hidden'), focused = document.hasFocus.bind(document)
  Object.defineProperties(document, {
    visibilityState: { configurable: true, get: () => (front ? state.call(document) : 'hidden') },
    hidden: { configurable: true, get: () => !front || hidden.call(document) },
    hasFocus: { configurable: true, value: () => front && focused() },
  })
}

// What the app may do with this page while he is at another hub. 'runs': it stays in its window, at full speed. 'kept': it may
// be put out of sight, but not let go, for text stands in a field. The app knows of a call itself.
let staying: 'runs' | 'kept' | null = null
function stays() {
  const as = (['recording', 'upload', 'shell'] as const).some((kind) => busy.has(kind)) ? 'runs' : !front && writtenIn().length ? 'kept' : null
  if (as !== staying) void invoke('hub_stays', { as: (staying = as) }).catch(() => {})
}
// A window closed while a file goes up stays out of sight until it is there; of a call the app knows itself.
// Said once by each new page too: the one before it may have ended in the middle of a file.
let sending: boolean | null = null
function sends() {
  const now = busy.has('upload')
  if (now !== sending) void invoke('page_sends', { on: (sending = now) }).catch(() => {})
}
export const hubsReady = appReady.then(async () => {
  if (appCan('close-waits')) {
    onBusyChange(sends)
    sends()
  }
  // The app lets go of a page once it has said this; out of sight already, it is sent the same event again (closing.rs).
  if (appCan('close-keeps')) document.addEventListener('visibilitychange', () => { if (document.hidden) void kept().then(() => invoke('page_kept')).catch(() => {}) })
  if (!appCan('two-hubs')) return
  window.addEventListener('vocorum-hubs', () => void read())
  tellTruth()
  onBusyChange(stays)
  await read()
})

export const useHubs = () => useSyncExternalStore((f) => (listeners.add(f), () => void listeners.delete(f)), () => places)
/** The hubs beside this one. */
export const useOtherHubs = () => useHubs().filter((h) => !h.here)
/** Empty until there is a second one: then every hub shows its name. */
export const useHubName = () => { const all = useHubs(); return all.length > 1 ? (all.find((h) => h.here)?.name ?? '') : '' }

export const showHub = (id: string) => invoke('hub_show', { id })
/** A new place with a page of its own, which shows the first screen; with a link it adds this device from it. */
export const addHub = (from: { link: string; name: string } | null = null) => invoke('hub_add', { ...from })
/** Back out of a place nothing was added to yet. */
export const dropNewHub = () => invoke('hub_add_cancel')
export const nameHub = (name: string) => invoke('hub_name', { name })
/** The place that has a link's hub already, by its certificate. `changed`: the same address, but another certificate, so to this app another hub. */
export const hubOfLink = (link: string) => invoke<{ id: string; name: string; changed: boolean } | null>('hub_known', { link })

let ask: ((name: string, join: () => void) => void) | null = null
export const onOtherCall = (host: typeof ask) => { ask = host }
/** One call at a time over all hubs: with one running at another, joining asks to leave it first. True: it asked, and `join` runs on his yes. */
export function asksToLeaveCall(join: () => void) {
  const at = places.find((h) => h.call && !h.here)
  if (at && ask) ask(at.name, join)
  return Boolean(at && ask)
}

const FAILED: Record<string, (rest: string) => string> = {
  NAME_TAKEN: () => 'Another hub in this app has that name.',
  ALREADY: (name) => `${name} is in this app already.`,
  OTHER_HUB: (name) => `That code is for another hub, and this is ${name}. Use “Add another Vocorum” for it.`,
  OTHER_CALL: (name) => `You are in a call at ${name}. Leave it first.`,
}
/** The app's 'WORD: rest' in plain words. */
export const hubFailure = (e: unknown, other: string) => {
  const [, word, rest] = /^([A-Z_]+)(?:: (.*))?$/.exec(e instanceof Error ? e.message : String(e)) ?? []
  return (word && FAILED[word]?.(rest ?? '')) || other
}
