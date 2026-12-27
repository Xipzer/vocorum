// A strip whose pieces make room for each other (a message's reactions, the buttons over it): one comes or goes and the
// others go to their new place, in the next line too, where they stood there at once.
import { useEffect, useLayoutEffect, useRef } from 'react'
import { asSeen, motionAt } from './motion.ts'

type Place = { x: number; y: number; out: boolean }
type Stood = { strip: HTMLElement; wide: number; at: Map<HTMLElement, Place> }
const HERE = { opacity: 1, clipPath: 'inset(0 0 0 0)' }, GONE = { opacity: 0, clipPath: 'inset(0 100% 0 0)' }
/** How far in it is laid out: what holds it is another offsetParent while it moves. */
const across = (e: HTMLElement): number => { const on = e.offsetParent as HTMLElement | null; return e.offsetLeft + (on ? on.clientLeft + across(on) : 0) }

/** For the strip that holds what `of` tells: read only when that changes. A strip that came since then has not been read:
 *  whoever changes it calls the second before. `room`: what it stands in, by whose width it knows a window resized. `fit`
 *  marks what has no room in it (data-out): asked each time before it is read. */
export function useSlides<T extends HTMLElement>(of: unknown, room = (strip: T): HTMLElement => strip.parentElement!, fit?: (strip: T) => void) {
  const strip = useRef<T>(null)
  const stood = useRef<Stood | null>(null)
  const runs = useRef(new WeakMap<HTMLElement, Animation>())
  const note = (): Stood | null => {
    const el = strip.current
    if (!el) return stood.current = null
    fit?.(el)
    // Where they are laid out, not drawn. Across against the room, for a strip that hangs from its right end; down against
    // the strip, which moves in its row by itself, or against its foot where its lines go up.
    const within = room(el), left = across(el) - across(within), foot = getComputedStyle(el).flexWrap === 'wrap-reverse' ? el.offsetHeight : 0
    const place = (e: HTMLElement): Place => {
      const own = e.offsetParent === el
      return { x: left + e.offsetLeft - (own ? 0 : el.offsetLeft), y: e.offsetTop - foot - (own ? 0 : el.offsetTop), out: 'out' in e.dataset }
    }
    return stood.current = { strip: el, wide: within.clientWidth, at: new Map(([...el.children] as HTMLElement[]).map((e) => [e, place(e)])) }
  }
  const slide = (was: Stood, { strip: el, at }: Stood) => {
    const { ms, ease } = motionAt(el, '--move', '--ease-out')
    if (!ms || document.hidden) return
    const clock = { duration: ms, easing: ease }
    for (const [e, now] of at) {
      const old = was.at.get(e)
      if (!old) { e.animate([{ opacity: 0 }, {}], clock); continue }
      // The one after it wipes it off as it comes, and uncovers it as it goes.
      if (old.out !== now.out) { e.animate(now.out ? [HERE, GONE] : [GONE, HERE], clock); continue }
      if (Math.abs(old.x - now.x) < 1 && Math.abs(old.y - now.y) < 1) continue
      const [x, y] = asSeen(e, (style) => style.translate).split(' ').map((v) => parseFloat(v) || 0)
      runs.current.get(e)?.cancel()
      runs.current.set(e, e.animate([{ translate: `${old.x - now.x + (x ?? 0)}px ${old.y - now.y + (y ?? 0)}px` }, { translate: '0 0' }], clock))
    }
  }
  useLayoutEffect(() => {
    const was = stood.current, now = note()
    if (was && was.strip === now?.strip && was.wide === now.wide) slide(was, now)
  }, [of])
  // A window or a panel beside it gave the room another width, or a piece took one by itself (its font came): from there on
  // it stood where it stands in that, and only what has room again, or none any more, moves the others.
  useEffect(() => {
    if (!strip.current) return
    const sizes = new ResizeObserver(() => {
      const was = stood.current, now = note()
      if (was?.wide && now?.wide && [...now.at].some(([e, { out }]) => was.at.get(e)?.out === !out)) slide(was, now)
    })
    for (const one of [room(strip.current), ...strip.current.children]) sizes.observe(one)
    return () => sizes.disconnect()
  }, [of])
  return [strip, note] as const
}
