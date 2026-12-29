// What failed in the text chat and stays until something is done about it (a message not sent, a file, a command, a vote):
// the round x and what failed in soft red, and its buttons, with a red edge at the very start of the row that fades out into it
// (error-row.css). No box, no outline. Under a message the whole row carries it; over the text of a message box, and in place of
// one, a strip that begins at the box's own edge. What just failed and is simply done again pops up instead: the red pill, by
// store.fail over the box, by ErrorPill.tsx on a page. tests/red-bar.test.ts knows these two and no third.
//
// The words: what failed in a few words ("Message not sent"), one sentence without its full stop. Detail only when it changes what he
// would do; a raw reason (an HTTP status, a server's sentence) is not that, and stays out of the line (it is the row's title, for a
// pointer resting on it).
import { Children, useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { saidAlone } from './failure.ts'
import { Icon } from './icons.tsx'
import { redNote } from './red-notes.ts'
import { Waits } from './WaitRing.tsx'

export type ErrorAction = { label: string; run: (e: MouseEvent<HTMLElement>) => void; danger?: boolean; href?: string; download?: string; disabled?: boolean }

export function ErrorRow({ children, retry, actions = [], detail, strip, className, role = 'alert', busy, onDismiss }: {
  /** What failed, in a few words. */
  children: ReactNode
  /** Tries it again: the first button, "Retry". */
  retry?: () => void
  /** What else can be done (Save audio, Delete), after Retry. */
  actions?: ErrorAction[]
  /** A raw reason, for a pointer resting on the row only. */
  detail?: string
  /** In a message box, or in its place: across it, from its edge. */
  strip?: boolean
  className?: string
  /** 'status' where the row is a state he did not cause and the app works on by itself. */
  role?: 'alert' | 'status'
  /** Retry is under way: the button waits. */
  busy?: boolean
  /** One he can put away: its X. */
  onDismiss?: () => void
}) {
  const text = useRef<HTMLSpanElement>(null), noted = useRef('')
  const parts = Children.toArray(children), plain = parts.every((part) => typeof part === 'string' || typeof part === 'number') ? parts.join('') : null
  useEffect(() => {
    const words = plain ?? text.current!.textContent
    if (words === noted.current) return
    noted.current = words
    if (text.current!.offsetHeight) redNote(words)
  })
  const all: ErrorAction[] = [...(retry ? [{ label: 'Retry', run: retry, disabled: busy }] : []), ...actions]
  return (
    <div className={`error-row${strip ? ' strip' : ''}${className ? ` ${className}` : ''}`} data-edge={strip ? 'failed' : undefined} data-acts={all.length || undefined} data-many={all.length > 2 || undefined} role={role} title={detail}>
      <Icon name="error" size={16} />
      <span ref={text} className="error-row-text">{plain === null ? children : saidAlone(plain)}</span>
      {all.length > 0 && (
        <span className="error-row-acts">
          {all.map((a) => a.href
            ? <a key={a.label} className="button" href={a.href} download={a.download} onClick={(e) => a.run(e)}>{a.label}</a>
            : <button key={a.label} type="button" className={`button${a.danger ? ' soft-danger' : ''}`} disabled={a.disabled} onClick={(e) => a.run(e)}>{a.label === 'Retry' ? <Waits on={!!a.disabled} failed={null}>{a.label}</Waits> : a.label}</button>)}
        </span>
      )}
      {onDismiss && <button type="button" className="icon-button error-row-close" aria-label="Dismiss" onClick={onDismiss}><Icon name="close" /></button>}
    </div>
  )
}
