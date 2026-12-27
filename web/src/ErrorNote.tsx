// An error in the text chat (a message not sent, a file, a command, a vote), drawn as Kimaki's own errors there: a
// container with a red bar inside its outline (card-edges.css, data-edge="failed") on a faint red tint,
// one short line saying what failed, and what can be done about it as buttons, Retry first. It stands on
// the thing that failed (a row, a strip, a page), never as loose red text under it.
//
// The words: what failed in a few words ("Couldn't connect to the hub."), one line on a phone. Detail only
// when it changes what he would do; a raw reason (an HTTP status, a server's sentence) is not that, and
// stays out of the line (it is the note's title, for a pointer resting on it).

import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { ErrorPill } from './ErrorPill.tsx'
import { Icon } from './icons.tsx'
import { redNote } from './red-notes.ts'
import { Waits } from './WaitRing.tsx'

export { reasonFor } from './failure.ts'

export type ErrorAction = { label: string; run: (e: MouseEvent<HTMLElement>) => void; danger?: boolean; href?: string; download?: string; disabled?: boolean }

export function ErrorNote({ children, retry, actions = [], detail, className, role = 'alert', busy, onDismiss }: {
  /** What failed, in a few words. */
  children: ReactNode
  /** Tries it again: the note's first button, "Retry". */
  retry?: () => void
  /** What else can be done (Save audio, Delete), after Retry. */
  actions?: ErrorAction[]
  /** A raw reason, for a pointer resting on the note only. */
  detail?: string
  className?: string
  /** 'status' where the note is a state he did not cause and the app works on by itself. */
  role?: 'alert' | 'status' | 'none'
  /** Retry is under way: the button waits. */
  busy?: boolean
  /** A note he can put away: its X. */
  onDismiss?: () => void
}) {
  const text = useRef<HTMLSpanElement>(null), noted = useRef('')
  useEffect(() => {
    const words = text.current!.textContent
    if (words === noted.current) return
    noted.current = words
    // Under a message on a phone the mark stands alone.
    if (text.current!.offsetHeight) redNote(words)
  })
  const all: ErrorAction[] = [...(retry ? [{ label: 'Retry', run: retry, disabled: busy }] : []), ...actions]
  return (
    <div className={`error-note${className ? ` ${className}` : ''}`} data-edge="failed" role={role === 'none' ? undefined : role} title={detail}>
      <Icon name="warn" size={16} className="error-note-icon" />
      <span ref={text} className="error-note-text">{children}</span>
      {all.length > 0 && (
        <span className="error-note-acts">
          {all.map((a) => a.href
            ? <a key={a.label} className="button error-note-act" href={a.href} download={a.download} onClick={(e) => a.run(e)}>{a.label}</a>
            : <button key={a.label} type="button" className={`button error-note-act${a.danger ? ' soft-danger' : ''}`} disabled={a.disabled} onClick={(e) => a.run(e)}>{a.label === 'Retry' ? <Waits on={!!a.disabled} failed={null}>{a.label}</Waits> : a.label}</button>)}
        </span>
      )}
      {onDismiss && <button type="button" className="icon-button error-note-close" aria-label="Dismiss" onClick={onDismiss}><Icon name="close" /></button>}
    </div>
  )
}

/** Why what he asked for on a page, in a dialog or a form was not done: the pill (ErrorPill.tsx). */
export const FormError = ({ children, ...pill }: Parameters<typeof ErrorPill>[0]) => children ? <ErrorPill {...pill}>{children}</ErrorPill> : null
