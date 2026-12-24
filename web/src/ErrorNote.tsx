// Every error in the app, drawn one way: as Kimaki's own errors in the chat, a
// container with a red bar inside its outline (card-edges.css, data-edge="failed") on a faint red tint,
// one short line saying what failed, and what can be done about it as buttons, Retry first. It stands on
// the thing that failed (a row, a strip, a page), never as loose red text under it.
//
// The words: what failed in a few words ("Couldn't connect to the hub."), one line on a phone. Detail only
// when it changes what he would do; a raw reason (an HTTP status, a server's sentence) is not that, and
// stays out of the line (it is the note's title, for a pointer resting on it).

import type { MouseEvent, ReactNode } from 'react'
import { useWhenBack } from './hub-away.ts'
import { Icon } from './icons.tsx'
import { Waits } from './WaitRing.tsx'
import { errorSeen } from './load-record.ts'

export { reasonFor } from './failure.ts'

export type ErrorAction = { label: string; run: (e: MouseEvent<HTMLElement>) => void; danger?: boolean; href?: string; download?: string; disabled?: boolean }

export function ErrorNote({ children, reads, retry = reads, actions = [], detail, className, role = 'alert', busy, onDismiss }: {
  /** What failed, in a few words. */
  children: ReactNode
  /** It could not be read: reads it again, by Retry and by itself once the hub or he is back. */
  reads?: () => void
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
  useWhenBack(Boolean(reads), () => reads?.())
  const all: ErrorAction[] = [...(retry ? [{ label: 'Retry', run: retry, disabled: busy }] : []), ...actions]
  return (
    <div className={`error-note${className ? ` ${className}` : ''}`} data-edge="failed" role={role === 'none' ? undefined : role} title={detail} ref={reads || retry ? errorSeen : undefined}>
      <Icon name="warn" size={16} className="error-note-icon" />
      <span className="error-note-text">{children}</span>
      {all.length > 0 && (
        <span className="error-note-acts">
          {all.map((a) => a.href
            ? <a key={a.label} className="button error-note-act" href={a.href} download={a.download} onClick={(e) => a.run(e)}>{a.label}</a>
            : <button key={a.label} type="button" className={`button error-note-act${a.danger ? ' soft-danger' : ''}`} disabled={a.disabled} onClick={(e) => a.run(e)}>{a.label === 'Retry' ? <Waits on={!!a.disabled} failed={null}>{a.label}</Waits> : a.label}</button>)}
        </span>
      )}
      {onDismiss && <button type="button" className="icon-button error-note-close" aria-label="Dismiss" onClick={onDismiss}><Icon name="close" size={16} /></button>}
    </div>
  )
}

/** Under the fields of a dialog or a form: why it was not done, in full. The form's own button tries it again. */
export const FormError = ({ children, className = '', ...note }: Omit<Parameters<typeof ErrorNote>[0], 'role'>) => children ? <ErrorNote className={`in-full ${className}`.trim()} {...note}>{children}</ErrorNote> : null

/** In a panel's place: what could not be read. */
export const PanelError = ({ className = '', ...note }: Parameters<typeof FormError>[0]) => (
  <div className={`panel-pad ${className}`.trim()} data-row-action=""><FormError {...note} /></div>
)
