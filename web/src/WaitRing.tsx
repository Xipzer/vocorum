import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { Icon, type IconName } from './icons.tsx'
import { SendMark } from './SendMark.tsx'

/** What is over before this shows no ring at all. */
const RING_AFTER = 200
/** How long the tick or the cross stays. */
const MARK_STAYS = 1800

type Wait = 'waiting' | 'done' | 'failed' | null
/** Whether it ended without doing it; null where the button does not know, and then the ring only goes. */
type Failed = boolean | null

function useWait(on: boolean, failed: Failed, soon: boolean): Wait {
  const [mark, setMark] = useState<Wait>(null)
  useLayoutEffect(() => {
    if (!on) return setMark((m) => (m === 'waiting' ? (failed === null ? null : failed ? 'failed' : 'done') : m))
    // Asked again while the last answer still stands: its mark turns into the ring at once.
    setMark((m) => (m || soon ? 'waiting' : null))
    const timer = window.setTimeout(() => setMark('waiting'), RING_AFTER)
    return () => window.clearTimeout(timer)
    // How it ended is read when it ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on])
  // The reason can come a moment after the end.
  useEffect(() => { if (failed) setMark((m) => (m === 'done' ? 'failed' : m)) }, [failed])
  useEffect(() => {
    if (mark !== 'done' && mark !== 'failed') return
    const timer = window.setTimeout(() => setMark(null), MARK_STAYS)
    return () => window.clearTimeout(timer)
  }, [mark])
  return mark
}

/** The words of a button that waits (Xipz, 22 Dec): they stay, with a ring beside them that becomes the tick,
    or the red cross. It is drawn over the button's own padding, or in place of its icon: the button never
    changes width. */
export function Waits({ on, failed, soon = false, part, icon, size = 16, children }: { on: boolean; failed: Failed; /** Its ring shows from the press on, however soon it is over. */ soon?: boolean; /** 0 to 1, when that is known. */ part?: number; icon?: IconName; size?: number; children?: ReactNode }) {
  const mark = useWait(on, failed, soon)
  return (
    <><span className="waits" data-mark={mark ?? undefined} data-on={on || undefined} data-icon={icon}>
      {icon ? <span className="waits-icon">{mark ? <SendMark size={size} done={mark === 'done'} failed={mark === 'failed'} progress={mark === 'waiting' ? part : undefined} /> : <Icon name={icon} size={size} />}</span>
        : mark && <span className="waits-ring"><SendMark size={14} done={mark === 'done'} failed={mark === 'failed'} progress={mark === 'waiting' ? part : undefined} /></span>}
      {children}
    </span>{on && <span className="visually-hidden">, waiting</span>}</>
  )
}

/** A line that says what is under way, with the ring before its words; `done` or `failed`, with how it ended. */
export function WaitLine({ done = false, failed = false, part, children }: { done?: boolean; failed?: boolean; part?: number; children?: ReactNode }) {
  return <span className="wait-line"><span className={`wait-line-ring${children ? ' worded' : ''}`}><SendMark size={14} done={done} failed={failed} progress={part} /></span>{children}</span>
}
