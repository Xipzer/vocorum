// What could not be loaded, wherever it would have stood. A whole empty place (a panel, a tab, a document) gets the
// quiet middle of the empty states: a sign, one short sentence, Retry. Among other things (a list that goes on, a page
// of Settings, a menu) it is one quiet line. Never red: nothing of his is lost and nothing he did failed; what he did
// that failed is an ErrorNote. tests/not-loaded.test.ts keeps the two apart.

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { LitIcon } from './Empty.tsx'
import type { ErrorAction } from './ErrorNote.tsx'
import { useHubGone, useWhenBack } from './hub-away.ts'
import { errorSeen } from './load-record.ts'
import { Waits, WaitsLink } from './WaitRing.tsx'

// A try that is over sooner than this was not seen: the place showed what stands there while it loads for a frame, and
// then the same note, and the press looked as if nothing had come of it. Its button says it: the ring, then the cross.
// Most of what holds a note takes it away for the try and brings a new one, so what was pressed is kept here.
const SEEN_MS = 500, SAME_PLACE_PX = 40
let tried: { words: ReactNode; at: number; x: number; y: number; focused: boolean } | null = null

export function NotLoaded({ children, line = false, reads, retry = reads, meanwhile, actions = [], detail, className = '' }: {
  /** What, in one short sentence. The button says that it can be tried again. */
  children: ReactNode
  /** Something else stands beside it: one line, in place of the middle of an empty panel. */
  line?: boolean
  /** Reads it again, by Retry and by itself once the hub or he is back. The ring runs until what it gives back is over. */
  reads?: () => unknown
  /** By Retry alone, where what holds it reads it again by itself. */
  retry?: () => unknown
  /** What stands here while it loads (null: nothing, where there is something beside it). With the hub out of reach it stands
   *  here too: nothing failed, it is read by itself as the hub is back, and the note at the top says why it waits. */
  meanwhile?: ReactNode
  /** What else can be done (Download), after Retry. */
  actions?: ErrorAction[]
  /** A raw reason, for a pointer resting on it only. */
  detail?: string
  className?: string
}) {
  useWhenBack(Boolean(reads), () => reads?.())
  const waits = useHubGone() && meanwhile !== undefined
  const again: ErrorAction | undefined = retry && { label: 'Retry', run: () => retry() }
  const all: ErrorAction[] = [...(again ? [again] : []), ...actions]
  const button = line ? 'link-button' : 'button'
  const pressed = useRef<HTMLButtonElement>(null), asked = useRef<Promise<unknown>>(undefined)
  // `failed`: null for a note that stands through a try, which does not know how it ends.
  const [trying, setTrying] = useState(false), [failed, setFailed] = useState<true | null>(null)
  useLayoutEffect(() => {
    const button = pressed.current
    if (!button || !tried || tried.words !== children || performance.now() - tried.at >= SEEN_MS) return
    const { left, top } = button.getBoundingClientRect()
    if (Math.hypot(left - tried.x, top - tried.y) > SAME_PLACE_PX) return
    setTrying(true)
    setFailed(true)
    // The focus went to the page, or to the list it was in, with the button before it.
    if (tried.focused && (document.activeElement?.contains(button) ?? true)) button.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (!trying) return
    let here = true
    const seen = new Promise((done) => window.setTimeout(done, Math.max(0, tried!.at + SEEN_MS - performance.now())))
    void Promise.allSettled([asked.current, seen]).then(() => {
      if (!here) return
      // It still stands, so that failed too.
      if (asked.current) setFailed(true)
      setTrying(false)
    })
    return () => { here = false }
  }, [trying])
  const press = (a: ErrorAction) => (e: MouseEvent<HTMLElement>) => {
    if (a === again) {
      if (trying) return
      const button = e.currentTarget, { left, top } = button.getBoundingClientRect()
      tried = { words: children, at: performance.now(), x: left, y: top, focused: document.activeElement === button }
      setTrying(true)
      setFailed(null)
    }
    const answer: unknown = a.run(e)
    if (a === again) asked.current = answer instanceof Promise ? answer : undefined
  }
  if (waits) return <>{meanwhile}</>
  const Ring = line ? WaitsLink : Waits
  return (
    <div className={`not-loaded ${line ? 'line' : 'empty'} ${className}`.trim()} role="alert" title={detail} ref={errorSeen} data-row-action="">
      {!line && <LitIcon icon="warn" quiet />}
      {line ? <span>{children}</span> : <b>{children}</b>}
      {all.length > 0 && <div className="not-loaded-acts">
        {all.map((a) => a.href
          ? <a key={a.label} className={button} href={a.href} download={a.download} onClick={press(a)}>{a.label}</a>
          : <button key={a.label} ref={a === again ? pressed : undefined} type="button" className={`${button}${a.danger ? ' soft-danger' : ''}`} disabled={a.disabled} onClick={press(a)}>{a === again ? <Ring on={trying} failed={failed}>{a.label}</Ring> : a.label}</button>)}
      </div>}
    </div>
  )
}
