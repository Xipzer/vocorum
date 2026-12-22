import { useLayoutEffect, useRef } from 'react'
import { motionAt, reducedMotion } from './motion.ts'

/** A figure that rolls to its new value, up for more and down for less (motion index, idea 5). Not as it
 *  is first drawn, nor while the window is hidden or motion is reduced. */
export function Roll({ value }: { value: number }) {
  const box = useRef<HTMLSpanElement>(null), was = useRef(value)
  useLayoutEffect(() => {
    const el = box.current, from = was.current
    was.current = value
    if (!el || from === value || document.hidden || reducedMotion()) return
    const { ms, ease: easing } = motionAt(el, '--move', '--ease-out'), way = value > from ? 100 : -100
    const old = document.createElement('span')
    old.className = 'roll-old'
    old.setAttribute('aria-hidden', 'true')
    old.textContent = String(from)
    el.append(old)
    const runs = [
      el.firstElementChild!.animate([{ transform: `translateY(${way}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: ms, easing }),
      old.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${-way}%)`, opacity: 0 }], { duration: ms, easing, fill: 'forwards' }),
    ]
    runs[1]!.onfinish = () => old.remove()
    return () => { for (const run of runs) run.cancel(); old.remove() }
  }, [value])
  return <span ref={box} className="roll"><span>{value}</span></span>
}
