// How long a chat takes to open, read from the device itself: from his press to its messages on the screen, and once
// for each page load, from the page's own beginning to the place he left. Numbers only: never which chat.
//
// The end of both is the second frame after the commit that put the messages in their place (its scroll place set, the
// message he goes to come to rest): by then the first frame with them has been painted. What still moves over them, a
// phone's slide or the fade in place of the outlines, is not waited for.

import { listen } from './perf.ts'
import type { ChannelMessages } from './store.ts'
import { writes } from './shortcut-keys.ts'

/** Where the messages came from: in memory as he pressed (`here`), kept on the device (`kept`), or asked for (`hub`).
 *  `left`: he went away before they stood. */
export const OPEN_STATES = ['here', 'kept', 'hub', 'left'] as const
/** Whether the lists and the messages were the device's own, or the hub was waited for. */
export const START_STATES = ['kept', 'hub'] as const
/** `at`: the page's clock at the press, 0 for a start. `ms`: from there until they stood, or he left. `c`: messages drawn.
 *  `chat-newest`: until the newest message was among them too, which what the device kept does not have, or he left first.
 *  Of a start `c` is ms: from the same beginning until the page's program had been read and run. */
export type OpenRecord =
  | { k: 'chat-open'; at: number; s: (typeof OPEN_STATES)[number]; ms: number; c?: number }
  | { k: 'chat-newest'; at: number; s: (typeof OPEN_STATES)[number]; ms: number }
  | { k: 'app-start'; at: 0; s: (typeof START_STATES)[number]; ms: number; c: number }

const listeners = new Set<(r: OpenRecord) => void>()
// A start can be over before the hub has said that it is recorded.
let start: OpenRecord | undefined
export function onOpened(fn: (r: OpenRecord) => void) {
  listeners.add(fn)
  if (start) fn(start)
  start = undefined
  return () => { listeners.delete(fn) }
}
/** This start is not to be told: nothing is recorded here, or he had to sign in first. */
export const forgetStart = () => { start = undefined; starting = false }
const tell = (r: OpenRecord) => {
  if (r.k === 'app-start' && !listeners.size) start = r
  for (const fn of listeners) fn(r)
}

// A change of place this long after his last lift or key is still his: a swipe back runs on, a step through history takes
// a task or two. Each press leads to one place.
const PRESS_MS = 1500
let pressed = -Infinity
const lately = () => performance.now() - pressed <= PRESS_MS
const press = (e: Event) => { pressed = e.timeStamp }
// Letters are what he writes, and a key held with another leads nowhere by itself.
const key = (e: KeyboardEvent) => {
  if (!writes(e) ? !['Shift', 'Control', 'Alt', 'Meta'].includes(e.key) : e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) press(e)
}
/** He pressed something that is not in the page: an alert, a link in another app. `unless`: it can have been a link in
 *  the page as well, if he has just pressed there. */
export const pressedOutside = (unless = false) => { if (!unless || !lately()) pressed = performance.now() }
/** The place changes by itself: what he pressed last did not lead to it. */
export const notPressed = () => { pressed = -Infinity }

type Opening = { id: string; at: number; here: boolean; view?: object; stands?: true }
let opening: Opening | undefined
// The messages stand, and the newest is not known to be among them yet.
let newestOf: { id: string; at: number; view: object; s: (typeof OPEN_STATES)[number] } | undefined
let starting = typeof document !== 'undefined' && document.visibilityState === 'visible'
const since = (at: number) => Math.max(0, Math.round(performance.now() - at))

let ran = 0
/** Every part of the program has been read and run: main.tsx has its turn. */
export const programRan = () => { ran = since(0) }

function leftNewest() {
  const was = newestOf
  newestOf = undefined
  if (was) tell({ k: 'chat-newest', at: was.at, s: 'left', ms: since(was.at) })
}
function left() {
  leftNewest()
  const was = opening
  opening = undefined
  if (was) tell({ k: 'chat-open', at: was.at, s: 'left', ms: since(was.at) })
}

/** The place changes to this chat, or to one that is none. `page`: what is in memory of it. Asked again on the way
 *  there (a phone waits a moment for the messages, history for its step) it is the same press. */
export function chatAsked(id: string | null, page?: ChannelMessages) {
  if (id !== null && opening?.id === id) return
  const at = pressed, his = lately()
  notPressed()
  starting = false
  if (his) left()
  opening = his && id !== null ? { id, at, here: Boolean(page && !page.kept && !page.initialPending && (page.list.length || !page.loading)) } : undefined
}

/** After each commit of a chat. `view`: which one, as a chat can be drawn twice. `from`: whose messages stand in their
 *  place now; none (undefined) while the hub is waited for, null while they are only on their way to that place. `lists`:
 *  whether the lists around it are the device's own. `newest`: whether the chat's newest message is among them.
 *  What stands while nobody sees the page is not told. A hidden page has no frame that would end the wait for it either, and
 *  each chat opened there was held by its own until the page was seen again. */
export function chatDrawn(view: object, id: string, from: 'kept' | 'hub' | null | undefined, lists: 'kept' | 'hub', count: () => number, newest: boolean) {
  if (starting && from) {
    starting = false
    const s = from === 'kept' ? lists : 'hub'
    shown(() => { if (!hidden) tell({ k: 'app-start', at: 0, s, ms: since(0), c: ran }) })
  }
  const unseen = document.visibilityState === 'hidden', late = newestOf
  if (late?.id === id && late.view === view && from && newest) {
    newestOf = undefined
    if (!unseen) shown(() => tell({ k: 'chat-newest', at: late.at, s: late.s, ms: since(late.at) }))
  }
  const now = opening
  if (now?.id !== id || (now.view && now.view !== view)) return
  now.view = view
  if (from === undefined) now.here = false
  if (!from || now.stands) return
  if (unseen) return void (opening = undefined)
  now.stands = true
  const s = from === 'hub' && now.here ? 'here' : from
  if (!newest) newestOf = { id, at: now.at, view, s }
  shown(() => {
    if (opening !== now) return
    opening = undefined
    const ms = since(now.at)
    tell({ k: 'chat-open', at: now.at, s, ms, c: count() })
    if (newest) tell({ k: 'chat-newest', at: now.at, s, ms })
  })
}
const shown = (then: () => void) => requestAnimationFrame(() => requestAnimationFrame(then))

/** That chat is off the screen, or did not come to it (no `view`). */
export function chatGone(id: string, view?: object) {
  if (opening?.id === id && opening.view === view) left()
  else if (newestOf?.id === id && newestOf.view === view) leftNewest()
}
/** Something else than a list of messages stands at that address: a call, a forum. */
export function noChat(id: string) {
  if (opening?.id === id) opening = undefined
}

let hidden = !starting
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const heard = { capture: true, passive: true }
  window.addEventListener('pointerup', press, heard)
  window.addEventListener('keydown', key, heard)
  // A finger that moved the page has no lift as a pointer.
  listen(window, 'touchend', press, heard)
  // Before the recorder's own, which sends what it has as the app is put away.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return
    hidden = true
    starting = false
    left()
  }, heard)
}
