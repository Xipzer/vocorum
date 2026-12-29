import { useEffect, useLayoutEffect, useRef } from 'react'
import { Outlines, type OutlineOf } from './Outlines.tsx'
import { scrollerOf } from './scroller.ts'

/** The foot of a list that goes on. The next page is asked for a pane before the list's end comes into view, and the outlines
 *  of its rows stand there meanwhile: he reads on, and presses nothing. `page`: what is here so far. */
export function ReadsOn({ go, busy, page, of, rows = 3 }: { go: () => void; busy: boolean; page: unknown; of: OutlineOf; rows?: number }) {
  const edge = useRef<HTMLDivElement>(null), next = useRef(go)
  useLayoutEffect(() => { next.current = go })
  useEffect(() => {
    const el = edge.current
    if (!el || busy) return
    const near = new IntersectionObserver((seen) => {
      if (!seen.some((e) => e.isIntersecting)) return
      near.disconnect()
      next.current()
    }, { root: scrollerOf(el.parentElement!), rootMargin: '0px 0px 100% 0px' })
    near.observe(el)
    return () => near.disconnect()
  }, [busy, page])
  return <div ref={edge}><Outlines of={of} rows={rows} label="Loading more" /></div>
}
