// A field of one line that takes a code, a link or a key. While it is empty, a touch screen has Paste at its right end:
// otherwise a finger holds the field and looks for Paste in the menu that comes. A computer has its keys for it.
// None of what it takes is a word of a language, so its spelling is not checked.

import { useRef, type InputHTMLAttributes, type ReactNode, type RefObject } from 'react'
import { copiedText } from './clipboard.tsx'
import { Icon } from './icons.tsx'
import { typeAtCaret } from './message-box.ts'
import { keepCaret, useMediaQuery } from './viewport.ts'
import { Waits } from './WaitRing.tsx'
import { AS_TYPED } from './keyboard-asks.ts'

/** An input and its attributes. `children`: what has that end of the field whenever Paste is not there. `asks`: what stands in
 *  it goes to the hub by itself, and whether it is on its way now: that end has the ring until the answer. */
export function PasteField({ children, asks, ...field }: InputHTMLAttributes<HTMLInputElement> & { value: string; children?: ReactNode; asks?: boolean }) {
  const box = useRef<HTMLInputElement>(null)
  const pastes = useCanPaste() && !field.value
  return (
    <span className={`paste-field${pastes ? ' pastes' : ''}${asks === undefined ? '' : ' asks'}`}>
      <input dir="auto" {...AS_TYPED} ref={box} {...field} />
      {pastes ? <PasteButton into={box} disabled={field.disabled} /> : asks === undefined ? children : <Waits on={asks} failed={null} />}
    </span>
  )
}

const useCanPaste = () => useMediaQuery('(pointer: coarse)') && Boolean(navigator.clipboard?.readText)

/** Paste, for a finger: what is on the clipboard takes the place of what stands in the field. */
export function PasteButton({ into, disabled }: { into: RefObject<HTMLInputElement | null>; disabled?: boolean | undefined }) {
  if (!useCanPaste()) return null
  return (
    <button type="button" className="icon-button" aria-label="Paste" disabled={disabled} onMouseDown={keepCaret} onClick={() => void copiedText().then((text) => text && into.current && pasteInto(into.current, text))}>
      <Icon name="paste" />
    </button>
  )
}

// The field's own rule for a paste comes first, as with one by hand (several keys at once, SecretAsk.tsx).
function pasteInto(field: HTMLInputElement, text: string) {
  field.focus()
  field.select()
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', text)
  if (!field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))) return
  const line = text.replace(/[\r\n]+/g, '').trim()
  typeAtCaret(field, field.maxLength < 0 ? line : line.slice(0, field.maxLength))
  // Typing keeps the caret in sight; an edit by the page does not.
  field.scrollLeft = field.scrollWidth
}
