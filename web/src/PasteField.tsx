// A field of one line that takes a code, a link or a key. While it is empty, a touch screen has Paste at its right end:
// otherwise a finger holds the field and looks for Paste in the menu that comes. A computer has its keys for it.
// None of what it takes is a word of a language, so its spelling is not checked.

import { useRef, type InputHTMLAttributes, type ReactNode } from 'react'
import { copiedText } from './clipboard.tsx'
import { Icon } from './icons.tsx'
import { typeAtCaret } from './message-box.ts'
import { keepCaret, useMediaQuery } from './viewport.ts'

/** An input and its attributes. `children`: what has that end of the field whenever Paste is not there. */
export function PasteField({ children, ...field }: InputHTMLAttributes<HTMLInputElement> & { value: string; children?: ReactNode }) {
  const box = useRef<HTMLInputElement>(null)
  const touch = useMediaQuery('(pointer: coarse)')
  const pastes = touch && !field.value && Boolean(navigator.clipboard?.readText)
  return (
    <span className={`paste-field${pastes ? ' pastes' : ''}`}>
      <input ref={box} spellCheck={false} {...field} />
      {pastes ? (
        <button type="button" className="icon-button" aria-label="Paste" disabled={field.disabled} onMouseDown={keepCaret} onClick={() => void copiedText().then((text) => text && box.current && pasteInto(box.current, text))}>
          <Icon name="paste" size={16} />
        </button>
      ) : children}
    </span>
  )
}

// The field's own rule for a paste comes first, as with one by hand (several keys at once, SecretAsk.tsx).
function pasteInto(field: HTMLInputElement, text: string) {
  field.focus()
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', text)
  if (!field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))) return
  const line = text.replace(/[\r\n]+/g, '').trim()
  typeAtCaret(field, field.maxLength < 0 ? line : line.slice(0, field.maxLength))
  // Typing keeps the caret in sight; an edit by the page does not.
  field.scrollLeft = field.scrollWidth
}
