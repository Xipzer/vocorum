// Where he left each thing of a thread's Workspace, whatever its kind: how large it stood, and his place in it, said by what
// is there and not in pixels, so that it holds on another width and in the next version its agent writes. Each reader keeps
// its own part (`words`, `line`, `table`, `pdf`, `time`, `page`). Kept on this device for its person, over a start of the app; it goes with
// the item, with the chat he may no longer read, and when he signs out.

import { forgetPlaces, onlyPlaces } from './site-places.ts'

/** How large the Workspace stood around it: the sheet's stop on a phone, the panel's mode elsewhere. */
type Stood = { stop: number; mode: 'panel' | 'cover' | 'full' }
type Kept = { at: number; stood?: Stood; parts: Record<string, unknown> }
export type ItemPlace = { read: <T>(part: string) => T | undefined; write: (part: string, is: unknown) => void }

const KEY = 'ws-places'
const MOST = 200
/** One that says more than this is not worth its room: a page he wrote a book in keeps the rest of its place. */
const MOST_ONE = 100_000
const MOST_ALL = 1_500_000

let owner: string | null = null
let places = new Map<string, Kept>()
/** Changed here since they were written down. Another window writes the same list. */
const due = new Set<string>()
/** Closed, or no longer his to read. What draws one goes a moment later, and its last word is not kept. */
const closed = new Set<string>()
let timer = 0

const stored = (): Map<string, Kept> => {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { owner: string; places: Array<[string, Kept]> } | null
    return new Map(all?.owner === owner && Array.isArray(all.places) ? all.places : [])
  } catch { return new Map() }
}
function writeDown() {
  window.clearTimeout(timer)
  timer = 0
  if (!owner || !due.size) return
  const all = stored()
  for (const key of due) {
    const place = places.get(key)
    if (place) all.set(key, place)
    else all.delete(key)
  }
  due.clear()
  let sum = 0
  const list = [...all].sort((a, b) => b[1].at - a[1].at).slice(0, MOST).filter(([, place]) => (sum += JSON.stringify(place).length) <= MOST_ALL)
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify({ owner, places: list }))
    else localStorage.removeItem(KEY)
  } catch { /* No room for them: kept as long as the app runs. */ }
}
const changed = (key: string) => {
  due.add(key)
  timer ||= window.setTimeout(writeDown, 250)
}
if (typeof window !== 'undefined') {
  addEventListener('pagehide', writeDown)
  document.addEventListener('visibilitychange', () => { if (document.hidden) writeDown() })
}

/** Kept for `who` from now on. Anybody else's go. */
export function openPlaces(who: string) {
  if (owner === who) return
  writeDown()
  owner = who
  places = new Map([...stored(), ...(due.size ? places : [])])
}
/** Only of the chats he may still read. */
export function keepPlacesOf(who: string, readable: (thread: string) => boolean) {
  if (owner === who) drop((thread) => !readable(thread))
}
/** Signed out, or no longer allowed in. */
export function forgetItemPlaces() {
  window.clearTimeout(timer)
  timer = 0
  owner = null
  places.clear()
  closed.clear()
  due.clear()
  forgetPlaces()
  try { localStorage.removeItem(KEY) } catch { /* Nothing is kept there. */ }
}
function drop(which: (thread: string, item: string) => boolean) {
  for (const key of places.keys()) {
    const cut = key.indexOf('/')
    if (which(key.slice(0, cut), key.slice(cut + 1))) { places.delete(key); closed.add(key); changed(key) }
  }
}

/** What an agent published and a file of the chat can have the same name. */
export const itemKey = (id: string, published: boolean) => `${published ? 'item' : 'file'}:${id}`

/** A thread's published items as they are now, none when it is gone: the places of the others are forgotten. */
export function onlyItems(thread: string, items: ReadonlyArray<{ id: string }> | null) {
  onlyPlaces(thread, items ?? [])
  const there = new Set(items?.map((i) => itemKey(i.id, true)))
  if (items) for (const key of closed) if (key.startsWith(`${thread}/`) && (key.startsWith(`${thread}/file:`) || there.has(key.slice(thread.length + 1)))) closed.delete(key)
  drop((of, item) => of === thread && (!items || (item.startsWith('item:') && !there.has(item))))
}

const change = (key: string, by: (was: Kept) => Kept) => {
  if (closed.has(key)) return
  places.set(key, { ...by(places.get(key) ?? { at: 0, parts: {} }), at: Date.now() })
  changed(key)
}
export function placeIn(thread: string, item: string): ItemPlace {
  const key = `${thread}/${item}`
  // Whose it is: a reader that closes late has nothing to say in the list of the next one.
  let whose = owner
  const his = () => (whose ??= owner) === owner
  return {
    read: <T>(part: string) => (his() ? places.get(key)?.parts[part] : undefined) as T | undefined,
    write: (part, is) => {
      if (!his()) return
      const was = places.get(key)?.parts[part], says = JSON.stringify(is)
      if (says === JSON.stringify(was)) return
      change(key, ({ parts: { [part]: _, ...rest }, ...place }) => ({ ...place, parts: { ...rest, ...(is !== undefined && says.length <= MOST_ONE && { [part]: is }) } }))
    },
  }
}
export const stoodAt = (thread: string, item: string) => places.get(`${thread}/${item}`)?.stood
export function standsAt(thread: string, item: string, stood: Stood) {
  const was = stoodAt(thread, item)
  if (was?.stop !== stood.stop || was.mode !== stood.mode) change(`${thread}/${item}`, (place) => ({ ...place, stood }))
}
