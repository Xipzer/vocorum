// A strip whose pieces make room for each other (a message's reactions, the buttons over it): one comes or goes and the
// others go to their new place, in the next line too, where they stood there at once.
import { useLayoutEffect, useRef } from 'react'
import { motionAt } from './motion.ts'

type Place = { x: number; y: number }

/** For the strip that holds what `of` tells: read only when that changes. A strip that came since then has not been read:
 *  whoever changes it calls the second before. `room`: what it stands in, by whose width it knows a window resized. */
export function useSlides<T extends HTMLElement>(of: unknown, room = (strip: T): Element => strip.parentElement!) {
  const strip = useRef<T>(null)
  const stood = useRef<{ strip: T; wide: number; at: Map<HTMLElement, Place> } | null>(null)
  const runs = useRef(new WeakMap<HTMLElement, Animation>())
  const note = () => {
    const el = strip.current
    if (!el) return void (stood.current = null)
    // Where they are laid out, not drawn. Across against the row, for a strip that hangs from its right end; down against
    // the strip, which moves in its row by itself, or against its foot where its lines go up.
    const foot = getComputedStyle(el).flexWrap === 'wrap-reverse' ? el.offsetHeight : 0
    const place = (e: HTMLElement): Place => (e.offsetParent === el ? { x: el.offsetLeft + e.offsetLeft, y: e.offsetTop - foot } : { x: e.offsetLeft, y: e.offsetTop - el.offsetTop - foot })
    const at = new Map(([...el.children] as HTMLElement[]).map((e) => [e, place(e)])), wide = room(el).clientWidth
    return stood.current = { strip: el, wide, at }
  }
  useLayoutEffect(() => {
    const was = stood.current, now = note()
    if (!now) return
    const { strip: el, wide, at } = now
    if (was?.strip !== el || was.wide !== wide) return
    const { ms, ease } = motionAt(el, '--move', '--ease-out')
    if (!ms || document.hidden) return
    for (const [e, now] of at) {
      const old = was.at.get(e), clock = { duration: ms, easing: ease }
      if (!old) { e.animate([{ opacity: 0 }, {}], clock); continue }
      if (Math.abs(old.x - now.x) < 1 && Math.abs(old.y - now.y) < 1) continue
      const [x, y] = getComputedStyle(e).translate.split(' ').map((v) => parseFloat(v) || 0)
      runs.current.get(e)?.cancel()
      runs.current.set(e, e.animate([{ translate: `${old.x - now.x + (x ?? 0)}px ${old.y - now.y + (y ?? 0)}px` }, { translate: '0 0' }], clock))
    }
  }, [of])
  return [strip, note] as const
}
