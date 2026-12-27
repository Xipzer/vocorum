import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { haptic } from './haptics.ts'
import { Icon, type IconName } from './icons.tsx'
import { motionAt, reducedMotion } from './motion.ts'
import { SendMark } from './SendMark.tsx'
import { shove } from './shove.ts'

/** What is over before this shows no ring at all. */
const RING_AFTER = 200
/** Where an agent answers: most do in 250 to 330 ms, and their answer takes the button away in the middle of the shove. */
export const ANSWER_AFTER = 400
/** The least a ring shows once it comes: it reaches its place and is seen there before it goes or becomes a mark. */
const RING_STAYS = 450
/** How long the tick or the cross stays before the words come back; a refusal that came before any ring only flashes. */
const MARK_STAYS = { done: 1200, failed: 600, refused: 400 }

type Wait = 'waiting' | 'done' | 'failed' | 'refused' | null
/** Whether it ended without doing it; null where the button does not know, and then the ring only goes. */
type Failed = boolean | null

function useWait(on: boolean, failed: Failed, soon: boolean, after: number, stays: number): Wait {
  const [mark, setMark] = useState<Wait>(null)
  const since = useRef(-Infinity), how = useRef(failed), was = useRef(false), ended = useRef(-Infinity)
  useLayoutEffect(() => { how.current = failed })
  useLayoutEffect(() => {
    if (on) {
      was.current = true
      // Asked again while the last answer still stands: its mark turns into the ring at once.
      setMark((m) => (m || soon ? 'waiting' : null))
      if (soon) since.current = performance.now()
      const timer = window.setTimeout(() => { if (!soon) since.current = performance.now(); setMark('waiting') }, after)
      return () => window.clearTimeout(timer)
    }
    if (!was.current) return
    was.current = false
    const end = () => {
      ended.current = performance.now()
      setMark((m) => (m === 'waiting' ? (how.current === null ? null : how.current ? 'failed' : 'done') : how.current ? 'refused' : m))
    }
    const left = since.current + stays - performance.now()
    if (left <= 0) return end()
    const timer = window.setTimeout(end, left)
    return () => window.clearTimeout(timer)
  }, [on, soon, after, stays])
  // The reason can come a moment after the end.
  useEffect(() => { if (failed) setMark((m) => (m === 'done' ? 'failed' : m ?? (performance.now() - ended.current < 100 ? 'refused' : null))) }, [failed])
  useEffect(() => {
    if (!mark || mark === 'waiting') return
    const timer = window.setTimeout(() => setMark(null), MARK_STAYS[mark])
    return () => window.clearTimeout(timer)
  }, [mark])
  return mark
}

type Part = { on: boolean; failed: Failed; /** 0 to 1, when that is known. */ part?: number; size?: number }
const Mark = ({ mark, part, size }: { mark: Wait; part?: number; size: number }) => <SendMark size={size} done={mark === 'done'} failed={mark === 'failed'} progress={mark === 'waiting' ? part : undefined} />

/** What a button says while it works: the ring comes in from the left edge and shoves the words, with
    their icon, out at the right, until it stands in the middle; there it becomes the tick, or the red cross. Then the words
    come back the opposite way. Where it failed the button flashes red meanwhile, also when that came too soon for a ring.
    One that is an icon alone has the ring in its place. The button never changes width.
    `says`: what he must read meanwhile, in place of the ring. */
export function Waits({ on, failed, soon = false, after = RING_AFTER, says, part, icon, size = 16, children }: Part & { /** Its ring shows from the press on, however soon it is over. */ soon?: boolean; after?: number; says?: string | false; icon?: IconName; children?: ReactNode }) {
  const mark = useWait(on && !says, says ? null : failed, soon, after, children === undefined ? 0 : RING_STAYS)
  return <>
    {children === undefined ? <span className="waits" data-mark={mark ?? undefined} data-on={on || undefined}><span className="waits-icon">{mark && mark !== 'refused' ? <Mark mark={mark} part={part} size={size} /> : <Icon name={icon!} size={size} />}</span></span>
      : <Shoved on={on} mark={mark} part={part} says={says}>{says || <>{icon && <Icon name={icon} size={size} />}{children}</>}</Shoved>}
    {on && <span className="visually-hidden">, waiting</span>}
  </>
}

/** A link in a line of text: its words stay, with the ring before them as in every line that waits (WaitLine). */
export function WaitsLink({ on, failed, children }: Part & { children: ReactNode }) {
  const mark = useWait(on, failed, false, RING_AFTER, 0)
  return <span className="wait-line" data-mark={mark ?? undefined}>{mark && mark !== 'refused' && <span className="wait-line-ring worded"><Mark mark={mark} size={14} /></span>}{children}{on && <span className="visually-hidden">, waiting</span>}</span>
}

function Shoved({ on, mark, part, says, children }: { on: boolean; mark: Wait; part?: number; says?: string | false; children: ReactNode }) {
  // The ring is drawn until it is out again; the words it shoved out stay as they were until they come back.
  const [drawn, setDrawn] = useState<Wait>(null), kept = useRef({ children, says })
  const refused = mark === 'refused', out = mark !== null && !refused, shown = drawn !== null
  if (out && mark !== drawn) setDrawn(mark)
  useLayoutEffect(() => { if (!out) kept.current = { children, says } })
  // What the app asked by itself ends without a flash or a tap in the hand.
  const [pressed, setPressed] = useState(false)
  useLayoutEffect(() => { if (on) setPressed(navigator.userActivation?.isActive ?? true) }, [on])
  const bad = pressed && (refused || mark === 'failed')
  useEffect(() => { if (bad) haptic('error') }, [bad])
  const words = useRef<HTMLSpanElement>(null), ring = useRef<HTMLSpanElement>(null)
  // Other words are wider or narrower: what stands beside the button goes along with it in one move.
  const wide = useRef(0), told = (out ? kept.current.says : says) || ''
  useLayoutEffect(() => {
    const button = words.current?.closest('button')
    if (!button || (!on && !wide.current)) return
    const from = wide.current, to = wide.current = button.offsetWidth, { ms, ease } = motionAt(button, '--move', '--ease-out')
    if (from && from !== to && !reducedMotion()) button.animate({ width: [`${from}px`, `${to}px`], minWidth: ['0px', '0px'] }, { duration: ms, easing: ease })
  }, [on, told])
  const moves = useRef<Animation[]>([]), way = useRef(true)
  useLayoutEffect(() => {
    const button = words.current?.closest('button')
    // Only once the ring is off the page: let go of before, it stood in the middle for a frame, over the words.
    if (!shown) for (const a of moves.current.splice(0)) a.cancel()
    if (!shown || !button || !words.current || !ring.current) return
    // On its way it turns round where it is.
    if (!moves.current.some((a) => a.playState === 'running')) {
      for (const a of moves.current) a.cancel()
      moves.current = shove(button, words.current, ring.current)
      way.current = true
      if (!out) for (const a of moves.current) a.finish()
    }
    if (way.current !== out) for (const a of moves.current) a.reverse()
    way.current = out
    const last = moves.current[0]!
    last.onfinish = out ? null : () => { if (last.playState === 'finished') setDrawn(null) }
  }, [out, shown])
  return (
    <span className="waits" data-mark={mark ?? undefined} data-on={on || undefined} data-shoved={shown || undefined} data-bad={bad || undefined}>
      <i className="waits-red" />
      <span ref={words} className="waits-words" dir="auto">{out ? kept.current.children : children}</span>
      {drawn && <span ref={ring} className="waits-ring" data-hit={(pressed && drawn === 'failed') || undefined}><Mark mark={drawn} part={part} size={18} /></span>}
    </span>
  )
}

/** A line that says what is under way, with the ring before its words; `done` or `failed`, with how it ended. */
export function WaitLine({ done = false, failed = false, part, children }: { done?: boolean; failed?: boolean; part?: number; children?: ReactNode }) {
  return <span className="wait-line"><span className={`wait-line-ring${children ? ' worded' : ''}`}><SendMark size={14} done={done} failed={failed} progress={part} /></span>{children}</span>
}
