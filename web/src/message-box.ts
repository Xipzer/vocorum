// As Discord: what is typed or pasted with no field focused goes to the open chat's message box.
// With a thread beside its channel (split view) that is the box of the pane last clicked or
// focused, or the thread pane just opened; using the channel list or the server rail goes back
// to the main chat, and so does closing the pane.

import { useEffect, type RefObject } from 'react'
import { layerOpen } from './layers.ts'

let pane: Element | null = null
// A box never focused has no caret of its own yet: typing or a paste goes at the end of its draft.
const placed = new WeakSet<EventTarget>()
if (typeof document !== 'undefined') {
  const touch = (e: Event) => {
    if (e.type === 'focusin' && e.target) placed.add(e.target)
    const el = e.target instanceof Element ? e.target : null
    const chat = el?.closest('.chat')
    if (chat) pane = chat
    else if (el?.closest('.sidebar, .rail')) pane = null
  }
  document.addEventListener('pointerdown', touch, true)
  document.addEventListener('focusin', touch, true)
}

/** While `take`, the pane in `ref` is the last used from when it opens. */
export function usePane(ref: RefObject<HTMLElement | null>, take: boolean) {
  useEffect(() => {
    if (take && ref.current) pane = ref.current
  }, [ref, take])
}

/** The message box that typing or a paste with no field focused goes to, if there is one. */
export function messageBox(): HTMLTextAreaElement | null {
  if (pane?.isConnected) return pane.querySelector<HTMLTextAreaElement>('.composer textarea')
  return document.querySelector<HTMLTextAreaElement>('.chat:not(.split) .composer textarea') ?? document.querySelector<HTMLTextAreaElement>('.chat .composer textarea')
}

/** Focus the box: at the caret it had, or the end of its draft if it never had focus. */
export function focusBox(box: HTMLTextAreaElement) {
  const fresh = !placed.has(box)
  box.focus()
  if (fresh) box.setSelectionRange(box.value.length, box.value.length)
}

// A page's first Tab belongs to its skip link. Only return directly to a
// draft if this specific field already had a caret (including after a lift).
export function resumeBox() {
  const box = messageBox()
  return box && placed.has(box) && !box.disabled && box.getClientRects().length ? box : null
}

/** Recording temporarily replaces the field. Its replacement still has a
 *  deliberate selection, even before Tab or a delegated paste focuses it. */
export function keepSelection(box: HTMLTextAreaElement | null) {
  if (!box || !placed.has(box)) return null
  const { value, selectionStart, selectionEnd, selectionDirection } = box
  return (next: HTMLTextAreaElement) => {
    if (next.value !== value) return
    next.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
    placed.add(next)
  }
}

// A quote or a page's text put into the box is no key he pressed, though WebKit says its input event is trusted.
const inserting = new WeakSet<HTMLTextAreaElement>()
export const insertedInput = (box: HTMLTextAreaElement) => inserting.has(box)

/** Put text into the open chat's message box at its caret, as if typed; false when there is no box to take it. */
export function typeIntoBox(text: string, box = messageBox()): boolean {
  if (!box || box.disabled || box.readOnly) return false
  focusBox(box)
  inserting.add(box)
  try {
    if (!document.execCommand('insertText', false, text)) {
      box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    }
  } finally {
    inserting.delete(box)
  }
  return true
}

/** A field takes its own typing and pastes. */
export const editable = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

if (typeof document !== 'undefined') {
  document.addEventListener('paste', (e) => {
    if (e.defaultPrevented || editable(e.target) || layerOpen() || !e.clipboardData) return
    const box = messageBox()
    if (!box || box.disabled || box.readOnly) return
    e.preventDefault()
    focusBox(box)
    // The box's own paste handling first (files become attachments); then the text at its caret.
    const again = new ClipboardEvent('paste', { clipboardData: e.clipboardData, bubbles: true, cancelable: true })
    if (!box.dispatchEvent(again)) return
    const text = e.clipboardData.getData('text/plain')
    if (text && !document.execCommand('insertText', false, text)) {
      box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
}
