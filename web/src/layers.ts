// Everything that opens over the app is a layer on one stack: a menu, a sheet, a dialog, the
// image viewer, the emoji picker, settings, a popout. One window listener gives Escape, and
// the other keys a layer asks for, to the top layer only.

import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { dropKeyboard } from './viewport.ts'

type Entry = { escape: () => void; key?: (e: KeyboardEvent) => void; late: boolean }
const stack: Entry[] = []

// A side panel or popout is `late`: it sits under every other layer whenever it opened, and
// hears Escape on the way back up, after a focused field (a message edit, a reply) had it.
const top = () => stack.findLast((l) => !l.late) ?? stack.at(-1)

/** A menu, dialog, viewer or picker is open over the app (side panels and popouts do not count). */
export const layerOpen = () => stack.some((l) => !l.late)

export type Layer = { /** Nothing is open above this layer. */ top: () => boolean; close: () => void }

export function openLayer(escape: () => void, options: { key?: (e: KeyboardEvent) => void; late?: boolean } = {}): Layer {
  const entry: Entry = { escape, key: options.key, late: Boolean(options.late) }
  stack.push(entry)
  // A phone's keyboard goes down under a menu, sheet, dialog, settings or panel.
  dropKeyboard()
  return {
    top: () => top() === entry,
    close: () => {
      const at = stack.indexOf(entry)
      if (at >= 0) stack.splice(at, 1)
    },
  }
}

if (typeof window !== 'undefined') {
  // Capture, and registered before any component mounts: the top layer hears a key before
  // the focused element and before every other window listener, and Escape stops with it.
  window.addEventListener('keydown', (e) => {
    const layer = top()
    if (!layer || layer.late) return
    if (e.key !== 'Escape') return layer.key?.(e)
    // Escape while composing text (an IME) ends the composition, nothing more.
    if (e.isComposing) return
    e.preventDefault()
    e.stopImmediatePropagation()
    layer.escape()
  }, true)
  window.addEventListener('keydown', (e) => {
    const layer = top()
    if (e.key !== 'Escape' || e.isComposing || !layer?.late) return
    e.preventDefault()
    layer.escape()
  })
}

// --- focus

const TABBABLE = 'a[href], button, input, select, textarea, [tabindex]'
/** What Tab reaches inside `root`, in order. */
export function tabbable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => {
    if (el.tabIndex < 0 || (el as HTMLButtonElement).disabled || !el.getClientRects().length || el.closest('[inert]')) return false
    // Tab stops once on a radio group: at its checked radio.
    return !(el instanceof HTMLInputElement && el.type === 'radio' && !el.checked && root.querySelector(`input[type=radio][name="${CSS.escape(el.name)}"]:checked`))
  })
}

/** Tab stays inside `root`: it wraps at either end, and from outside it comes in. */
export function keepTab(e: KeyboardEvent, root: HTMLElement | null) {
  if (e.key !== 'Tab' || !root) return
  const items = tabbable(root)
  const active = document.activeElement
  // Something further on in that direction: the browser's own step stays inside.
  const side = e.shiftKey ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING
  if (active && root.contains(active) && items.some((el) => el !== active && el.compareDocumentPosition(active) & side)) return
  e.preventDefault()
  ;((e.shiftKey ? items.at(-1) : items[0]) ?? root).focus({ preventScroll: true })
}

// --- the app behind a modal

let holds = 0
/** The app behind a modal takes no focus, clicks or reading until every holder lets go. */
export function holdApp(): () => void {
  const root = document.getElementById('root')
  if (++holds === 1) root?.setAttribute('inert', '')
  let held = true
  return () => {
    if (!held) return
    held = false
    if (--holds === 0) root?.removeAttribute('inert')
  }
}

const coarse = () => window.matchMedia('(pointer: coarse)').matches

// What opened a layer is what has focus as it opens. A control that is disabled while it
// works (a bot's button, until the modal it asked for arrives) loses focus for that alone:
// it is remembered here, and is still the opener.
let last: HTMLElement | null = null
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => (last = e.target as HTMLElement), true)
  document.addEventListener('focusout', (e) => (last = e.relatedTarget || (e.target as HTMLElement).matches(':disabled') ? last : null), true)
}
function focusNow(): HTMLElement | null {
  const active = document.activeElement as HTMLElement | null
  return active && active !== document.body ? active : last?.isConnected ? last : active
}

/** A layer for as long as `open`: Escape (and `key`) while it is the top one. */
export function useLayer(open: boolean, escape: () => void, options: { key?: (e: KeyboardEvent) => void; late?: boolean } = {}) {
  const live = useRef({ escape, key: options.key })
  live.current = { escape, key: options.key }
  const layer = useRef<Layer | null>(null)
  const late = Boolean(options.late)
  useLayoutEffect(() => {
    if (!open) return
    const mine = (layer.current = openLayer(() => live.current.escape(), { key: (e) => live.current.key?.(e), late }))
    return () => {
      mine.close()
      layer.current = null
    }
  }, [open, late])
  return { top: () => Boolean(layer.current?.top()), /** Off the stack before it unmounts: a layer on its way out. */ drop: () => layer.current?.close() }
}

/** A modal layer over `root`: on the stack, Tab kept inside, and focus back to what opened it
 *  when it goes. `hold` makes the app behind inert. `release()` does the going early, for a
 *  layer that animates out: from then the keys are no longer its own. */
export function useModal(root: RefObject<HTMLElement | null>, escape: () => void, options: { key?: (e: KeyboardEvent) => void; hold?: boolean; opener?: HTMLElement | null } = {}) {
  const [opener] = useState(() => options.opener ?? focusNow())
  const letGo = useRef<(() => void) | null>(null)
  const layer = useLayer(true, escape, {
    key: (e) => {
      keepTab(e, root.current)
      options.key?.(e)
    },
  })
  const hold = Boolean(options.hold)
  useLayoutEffect(() => {
    const free = hold ? holdApp() : undefined
    let done = false
    const release = (letGo.current = () => {
      layer.drop()
      free?.()
      if (done) return
      done = true
      const active = document.activeElement
      // Only when focus was left in the layer (or nowhere): a close that already moved it keeps its choice.
      if (!opener?.isConnected || (active && active !== document.body && !root.current?.contains(active))) return
      // A phone keeps its keyboard down: focus does not go back into a text field by itself.
      if (coarse() && opener.matches('input, textarea, [contenteditable]')) return
      opener.focus({ preventScroll: true })
    })
    return release
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hold])
  return { ...layer, release: () => letGo.current?.() }
}
