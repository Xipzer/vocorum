// What comes under a row or a heading and goes again: it opens there and folds back into it, and what stands below goes with it.
// It stays drawn while it folds away, then leaves the tree. What only changes in a place that stays: card-grows.ts.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useGrows } from './card-grows.ts'
import { foldEnded } from './text.ts'

export function Fold({ open, id, labelledBy, still, onOpened, onGrows, children }: { open: boolean; id?: string; labelledBy?: string; /** There, or gone, at once. */ still?: boolean; onOpened?: (el: Element) => void; /** Each frame in which it stands taller, on its way open. */ onGrows?: (el: Element) => void; children: ReactNode }) {
  const [leaving, setLeaving] = useState(false)
  // Open, and not on its way there any more (fold.css).
  const [rest, setRest] = useState(open)
  const box = useRef<HTMLDivElement>(null)
  const was = useRef(open)
  const opening = useRef(false)
  if (was.current !== open) {
    was.current = open
    opening.current = open
    const moving = !open && box.current !== null && parseFloat(getComputedStyle(box.current).transitionDuration) > 0
    if (moving !== leaving) setLeaving(moving)
    if (rest) setRest(false)
  }
  // With no motion nothing tells that it has ended.
  useLayoutEffect(() => { if (open && !box.current!.getAnimations().length) setRest(true) }, [open])
  const grows = useRef(onGrows)
  grows.current = onGrows
  useEffect(() => {
    const el = box.current
    if (!el || !grows.current) return
    const observer = new ResizeObserver(() => { if (opening.current) grows.current?.(el) })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const settle = (e: React.TransitionEvent) => {
    if (!foldEnded(e)) return
    opening.current = false
    // (Turned round on its way, the one before ends too.)
    if (open) (setRest(!e.currentTarget.getAnimations().length), onOpened?.(e.currentTarget))
    else setLeaving(false)
  }
  return (
    <div ref={box} id={id} className="fold-box" data-open={open || undefined} data-rest={(open && rest) || undefined} data-still={still || undefined} role={labelledBy && 'group'} aria-labelledby={labelledBy}
      // A fold cut short (the panel put away mid-way) ends without transitionend.
      onTransitionEnd={settle} onTransitionCancel={settle}>
      <div className="fold-clip" inert={!open}>{(open || leaving) && children}</div>
    </div>
  )
}

/** What comes and goes by itself: it folds with what it last showed, and what comes in the place of that glides to its height.
 *  `onGrows`: as it opens, and as it changes. */
export function Folds({ onGrows, children }: { onGrows?: (el: Element) => void; children?: ReactNode }) {
  const last = useRef(children), grows = useGrows<HTMLDivElement>(onGrows)
  if (children) last.current = children
  return <Fold open={Boolean(children)} onGrows={onGrows}><div ref={grows}>{last.current}</div></Fold>
}
