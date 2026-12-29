// At most one row owns the action bar, including across a split view. Only
// the old and new owner update when a pointer crosses a long list of messages.
// A pointer gives it only where it raises messages (last-input.ts): a phone or an iPad has the
// message's sheet, and a bar there only by the keyboard's focus.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { glides } from './follow.ts'
import { raises, ringed } from './last-input.ts'
import { editable } from './message-box.ts'
import { listen } from './perf.ts'
import { fits } from './window-fits.ts'

type Source = 'pointer' | 'keyboard'
type Owner = { set: (on: boolean) => void; source: Source }
let owner: Owner | null = null

// While his wheel moves the list under a resting pointer no message has a bar or a light, as in Discord
// (its computer app, four turns of the wheel): both go as the list sets off, and the message then
// under the pointer has them 200 ms after its last move. Built for every message that passed, they were a
// good part of what a scroll cost. So it is on the way of a jump or a page key, where one blinked on each message that went
// by. A list that moves by itself, as an answer is written, takes no bar away.
const STILL = 200
// Held weakly: a chat he read back in and left would stay in memory with all its rows until the wheel turned over another.
let wheeled: { list?: WeakRef<Element>; at: number } = { at: 0 }
let moving: { list: Element; timer: number; next: Owner['set'] | null } | null = null
function settle() {
  if (!moving) return
  const { list, timer, next } = moving
  moving = null
  window.clearTimeout(timer)
  list.removeAttribute('data-wheeling')
  if (next) give(next, 'pointer')
}
function give(set: Owner['set'], source: Source) {
  if (owner?.set !== set) { owner?.set(false); set(true) }
  owner = { set, source }
}
// An iPad's trackpad raises nothing in a message (last-input.ts): its list is left alone while it moves.
if (typeof document !== 'undefined' && fits('(hover: hover)')) {
  const heard = { capture: true, passive: true }
  listen(document, 'wheel', (e) => {
    if (e.ctrlKey || !e.deltaY) return
    const list = e.target instanceof Element && e.target.closest('.chat-history')
    wheeled = { ...(list && { list: new WeakRef(list) }), at: performance.now() }
  }, heard)
  listen(document, 'scroll', (e) => {
    const list = e.target
    if (!(list instanceof HTMLElement)) return
    const wheel = performance.now() - wheeled.at <= STILL && list === wheeled.list?.deref()
    if (!wheel && !glides(list, moving?.list === list ? 0 : list.clientHeight / 4)) return
    if (moving?.list !== list) {
      settle()
      moving = { list, timer: 0, next: null }
      list.setAttribute('data-wheeling', '')
      if (owner?.source === 'pointer') { moving.next = owner.set; owner.set(false); owner = null }
    }
    window.clearTimeout(moving.timer)
    moving.timer = window.setTimeout(settle, STILL)
  }, heard)
}

export function useMessageToolbar() {
  const [hot, set] = useState(false)
  const pointer = useRef('')
  const take = (source: Source) => give(set, source)
  const enter = (row: Element) => { if (moving?.list.contains(row)) moving.next = set; else take('pointer') }
  const release = () => {
    if (owner?.set === set) { owner = null; set(false) }
  }
  useEffect(() => () => {
    if (owner?.set === set) owner = null
    if (moving?.next === set) moving.next = null
  }, [])
  return { hot, warm: {
    onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType !== 'touch' && !e.buttons && raises(e.currentTarget)) enter(e.currentTarget) },
    // A menu that closed over the row leaves the pointer on it without an enter: moving it there takes the bar.
    onPointerMove: (e: React.PointerEvent) => { if (owner?.set !== set && e.pointerType !== 'touch' && !e.buttons && raises(e.currentTarget)) enter(e.currentTarget) },
    onPointerDownCapture: (e: React.PointerEvent) => {
      pointer.current = e.pointerType
      // A press is on what is under the pointer now: that message has its bar at once.
      settle()
      if (e.pointerType === 'touch') release()
      else if (raises(e.currentTarget)) take('pointer')
    },
    onPointerLeave: () => {
      pointer.current = ''
      if (moving?.next === set) moving.next = null
      if (owner?.source === 'pointer') release()
    },
    onKeyDownCapture: (e: React.KeyboardEvent) => {
      // Typing into a field of the message (a card that asks for something) is not a way to its bar.
      if ((e.target as Element).closest('[role=dialog]') || editable(e.target)) return
      pointer.current = ''; take('keyboard')
    },
    onFocus: (e: React.FocusEvent) => {
      if (pointer.current === 'touch' || (e.target as Element).closest('[role=dialog]') || editable(e.target)) return
      // The message only keeping the keyboard's place for a control of its own that went (live-rows
      // parkOnList: its bar's button, as the pointer took the bar to another message) owns no bar: it
      // would take the bar back from the message under the pointer. A key on it takes the bar.
      if ((e.target as Element).matches('[data-row-focus]')) return
      if (!raises(e.currentTarget) && !ringed(e.target as Element)) return
      take(pointer.current && !ringed(e.target as Element) ? 'pointer' : 'keyboard')
    },
    onBlur: (e: React.FocusEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null) && (owner?.source === 'keyboard' || !e.currentTarget.matches(':hover'))) release()
    },
  } }
}

// Whether Shift is held, for the bar's other set (Discord's: Shift over a message). One listener
// for the window, read by the one row that owns the bar.
let shift = false
const shiftWatchers = new Set<() => void>()
const setShift = (on: boolean) => { if (on !== shift) { shift = on; shiftWatchers.forEach((w) => w()) } }
function watchShift(w: () => void) {
  shiftWatchers.add(w)
  return () => { shiftWatchers.delete(w) }
}
// Heard all the time, not only while a bar stands: held before the pointer came, or as it went on to the next
// message, Shift was missed there on a Mac, whose Shift does not repeat.
if (typeof window !== 'undefined') {
  const onShiftKey = (e: KeyboardEvent) => setShift(e.shiftKey)
  window.addEventListener('keydown', onShiftKey, true)
  window.addEventListener('keyup', onShiftKey, true)
  window.addEventListener('blur', () => setShift(false))
}
/** Shift held while `on` (the row owns the bar); false otherwise. */
export function useShiftHeld(on: boolean) {
  return useSyncExternalStore(on ? watchShift : noWatch, () => on && shift)
}
const noWatch = () => () => {}
