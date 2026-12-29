// A pairing code, letter by letter: six places over the one field that takes them, so a paste, a code the system offers and
// a screen reader have an ordinary field. What is no such code (a link, a longer one) stands in it as it is.

import { useEffect, useRef, useState, type CSSProperties, type InputHTMLAttributes, type SyntheticEvent } from 'react'
import { PasteButton } from '../PasteField.tsx'
import { AS_TYPED } from '../keyboard-asks.ts'

export const PLACES = 6

export function CodeField({ code, bad, ...field }: { /** What is typed of it, without its gap. */ code: string; /** It was refused. */ bad?: boolean } & InputHTMLAttributes<HTMLInputElement> & { value: string }) {
  const box = useRef<HTMLInputElement>(null)
  const plain = field.value !== '' && (!code || code.length > PLACES), at = Math.min(code.length, PLACES - 1)
  const had = useRef(0)
  useEffect(() => { had.current = code.length })
  // No caret stands between two places: it is at the end, where the open place is, or he has picked all of it.
  const atEnd = ({ currentTarget: el }: SyntheticEvent<HTMLInputElement>) => {
    const all = el.selectionStart === 0 && el.selectionEnd === el.value.length
    if (!plain && !all && el.selectionStart !== el.value.length) el.setSelectionRange(el.value.length, el.value.length)
  }
  return (
    <div className="code-field" data-plain={plain ? (code ? 'code' : 'link') : undefined} data-bad={bad || undefined} data-full={code.length >= PLACES || undefined}>
      <div className="code-places" aria-hidden="true">
        {Array.from({ length: PLACES }, (_, i) => (
          <span key={i} className="code-place">{!plain && code[i] && <Letter key={code[i]} late={i - had.current}>{code[i]}</Letter>}</span>
        ))}
        <i className="code-ring" style={{ '--at': at, '--half': Math.floor((at * 2) / PLACES) } as CSSProperties} />
      </div>
      <input {...AS_TYPED} ref={box} aria-invalid={bad || undefined} onSelect={atEnd} {...field} />
      <PasteButton into={box} disabled={field.readOnly} />
    </div>
  )
}

/** Those that came in one go, pasted, come in one after another. */
function Letter({ late, children }: { late: number; children: string }) {
  const [nth] = useState(Math.max(0, late))
  return <b style={{ '--nth': nth } as CSSProperties}>{children}</b>
}
