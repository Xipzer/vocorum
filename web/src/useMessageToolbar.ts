// At most one row owns the action bar, including across a split view. Only
// the old and new owner update when a pointer crosses a long list of messages.
// A pointer gives it only where it lights messages (last-input.ts): a phone or an iPad has the
// message's sheet, and a bar there only by the keyboard's focus.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { lights, ringed } from './last-input.ts'

type Source = 'pointer' | 'keyboard'
type Owner = { set: (on: boolean) => void; source: Source }
let owner: Owner | null = null

export function useMessageToolbar() {
  const [hot, set] = useState(false)
  const pointer = useRef('')
  const take = (source: Source) => {
    if (owner?.set !== set) { owner?.set(false); set(true) }
    owner = { set, source }
  }
  const release = () => {
    if (owner?.set === set) { owner = null; set(false) }
  }
  useEffect(() => () => { if (owner?.set === set) owner = null }, [])
  return { hot, warm: {
    onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType !== 'touch' && !e.buttons && lights(e.currentTarget)) take('pointer') },
    // A menu that closed over the row leaves the pointer on it without an enter: moving it there takes the bar.
    onPointerMove: (e: React.PointerEvent) => { if (owner?.set !== set && e.pointerType !== 'touch' && !e.buttons && lights(e.currentTarget)) take('pointer') },
    onPointerDownCapture: (e: React.PointerEvent) => {
      pointer.current = e.pointerType
      if (e.pointerType === 'touch') release()
      else if (lights(e.currentTarget)) take('pointer')
    },
    onPointerLeave: () => {
      pointer.current = ''
      if (owner?.source === 'pointer') release()
    },
    onKeyDownCapture: (e: React.KeyboardEvent) => {
      if ((e.target as Element).closest('[role=dialog]')) return
      pointer.current = ''; take('keyboard')
    },
    onFocus: (e: React.FocusEvent) => {
      if (pointer.current === 'touch' || (e.target as Element).closest('[role=dialog]')) return
      // The message only keeping the keyboard's place for a control of its own that went (live-rows
      // parkOnList: its bar's button, as the pointer took the bar to another message) owns no bar: it
      // would take the bar back from the message under the pointer. A key on it takes the bar.
      if ((e.target as Element).matches('[data-row-focus]')) return
      if (!lights(e.currentTarget) && !ringed(e.target as Element)) return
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
  if (!shiftWatchers.size) {
    addEventListener('keydown', onShiftKey, true)
    addEventListener('keyup', onShiftKey, true)
    addEventListener('blur', offShift)
  }
  shiftWatchers.add(w)
  return () => {
    shiftWatchers.delete(w)
    if (shiftWatchers.size) return
    removeEventListener('keydown', onShiftKey, true)
    removeEventListener('keyup', onShiftKey, true)
    removeEventListener('blur', offShift)
    shift = false
  }
}
function onShiftKey(e: KeyboardEvent) { setShift(e.shiftKey) }
function offShift() { setShift(false) }
/** Shift held while `on` (the row owns the bar); false otherwise, with nothing listening. */
export function useShiftHeld(on: boolean) {
  return useSyncExternalStore(on ? watchShift : noWatch, () => on && shift)
}
const noWatch = () => () => {}
