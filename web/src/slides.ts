// A strip whose pieces make room for each other (a message's reactions, the buttons over it): one comes or goes and the
// others go to their new place, in the next line too, where they stood there at once.
import { useEffect, useLayoutEffect, useRef } from 'react'
import { asSeen, FREE, motionAt } from './motion.ts'

type Place = { x: number; y: number; out: boolean }
type Stood = { strip: HTMLElement; wide: number; at: Map<HTMLElement, Place> }
/** How far in it is laid out: what holds it is another offsetParent while it moves. */
const across = (e: HTMLElement): number => { const on = e.offsetParent as HTMLElement | null; return e.offsetLeft + (on ? on.clientLeft + across(on) : 0) }

/** For the strip that holds what `of` tells: read only when that changes. A strip that came since then has not been read:
 *  whoever changes it calls the second before. `room`: what it stands in, by whose width it knows a window resized. `fit`
 *  marks what has no room in it (data-out): asked each time before it is read. Such a piece cuts what leaves it, and has all it
 *  says in one element. */
export function useSlides<T extends HTMLElement>(of: unknown, room = (strip: T): HTMLElement => strip.parentElement!, fit?: (strip: T) => void) {
  const strip = useRef<T>(null)
  const stood = useRef<Stood | null>(null)
  const runs = useRef(new WeakMap<Element, Animation>())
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
    const clock = { duration: ms, easing: ease, fill: 'backwards' as const }
    const go = (e: Element, from: Keyframe, to: Keyframe) => {
      runs.current.get(e)?.cancel()
      runs.current.set(e, e.animate([from, to], clock))
    }
    const seen = (e: Element) => asSeen(e, ({ translate, opacity }) => ({ at: translate.split(' ').map((v) => parseFloat(v) || 0), opacity: Number(opacity) }))
    const all = [...at]
    for (const [i, [e, now]] of all.entries()) {
      const old = was.at.get(e)
      if (!old) { e.animate([{ opacity: 0 }, { opacity: 0, offset: FREE }, {}], clock); continue }
      if (old.out !== now.out) {
        // The one after it wipes it off as it comes, and uncovers it as it goes: its edge goes that way with it, and what it
        // says as far against it and stays. Both are moves, as the other's is, and all go on together while the page is busy.
        // A clip-path is drawn by the page: late, and one lay over the other.
        const [after, stands] = all[i + 1] ?? [], stood = after && was.at.get(after)
        const far = Math.max(e.offsetWidth, stood && stands ? Math.abs(stood.x - stands.x) : 0), turned = runs.current.get(e)?.playState === 'running' && seen(e)
        const from = turned ? turned.at[0]! : old.out ? -far : 0, to = now.out ? -far : 0
        go(e, { translate: `${from}px`, opacity: turned ? turned.opacity : Number(!old.out) }, { translate: `${to}px`, opacity: Number(!now.out) })
        go(e.firstElementChild!, { translate: `${-from}px` }, { translate: `${-to}px` })
        continue
      }
      if (Math.abs(old.x - now.x) < 1 && Math.abs(old.y - now.y) < 1) continue
      const [x, y] = seen(e).at
      go(e, { translate: `${old.x - now.x + (x ?? 0)}px ${old.y - now.y + (y ?? 0)}px` }, { translate: '0 0' })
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
