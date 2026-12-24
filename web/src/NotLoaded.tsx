// What could not be loaded, wherever it would have stood. A whole empty place (a panel, a tab, a document) gets the
// quiet middle of the empty states: a sign, one short sentence, Retry. Among other things (a list that goes on, a page
// of Settings, a menu) it is one quiet line. Never red: nothing of his is lost and nothing he did failed; what he did
// that failed is an ErrorNote. tests/not-loaded.test.ts keeps the two apart.

import type { MouseEvent, ReactNode } from 'react'
import { LitIcon } from './Empty.tsx'
import type { ErrorAction } from './ErrorNote.tsx'
import { useWhenBack } from './hub-away.ts'
import { errorSeen } from './load-record.ts'

export function NotLoaded({ children, line = false, reads, retry = reads, actions = [], detail, className = '' }: {
  /** What, in one short sentence. The button says that it can be tried again. */
  children: ReactNode
  /** Something else stands beside it: one line, in place of the middle of an empty panel. */
  line?: boolean
  /** Reads it again, by Retry and by itself once the hub or he is back. */
  reads?: () => void
  /** By Retry alone, where what holds it reads it again by itself. */
  retry?: () => void
  /** What else can be done (Download), after Retry. */
  actions?: ErrorAction[]
  /** A raw reason, for a pointer resting on it only. */
  detail?: string
  className?: string
}) {
  useWhenBack(Boolean(reads), () => reads?.())
  const all: ErrorAction[] = [...(retry ? [{ label: 'Retry', run: () => retry() }] : []), ...actions]
  const button = line ? 'link-button' : 'button medium'
  const press = (a: ErrorAction) => (e: MouseEvent<HTMLElement>) => a.run(e)
  return (
    <div className={`not-loaded ${line ? 'line' : 'empty'} ${className}`.trim()} role="alert" title={detail} ref={errorSeen} data-row-action="">
      {!line && <LitIcon icon="warn" quiet />}
      {line ? <span>{children}</span> : <b>{children}</b>}
      {all.length > 0 && <div className="not-loaded-acts">
        {all.map((a) => a.href
          ? <a key={a.label} className={button} href={a.href} download={a.download} onClick={press(a)}>{a.label}</a>
          : <button key={a.label} type="button" className={button} disabled={a.disabled} onClick={press(a)}>{a.label}</button>)}
      </div>}
    </div>
  )
}
