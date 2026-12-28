import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ModelBadge, type footerModel } from './ModelBadge.tsx'

let pen: CanvasRenderingContext2D | undefined
/** A name cut by an ellipsis is as wide as its letters, so the gap after it is as wide as the others: the browser cuts at a
 *  whole letter and leaves the rest of its room empty. */
function snug(name: HTMLElement) {
  name.style.removeProperty('--cut')
  const text = document.createTreeWalker(name, NodeFilter.SHOW_TEXT, (n) => n.parentElement!.closest('.meta-sep') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT).nextNode()
  if (!text) return
  const look = getComputedStyle(name), box = name.getBoundingClientRect(), lean = parseFloat(look.paddingRight), room = box.width - lean
  pen ??= document.createElement('canvas').getContext('2d')!
  pen.font = look.font
  if (parseFloat(look.paddingLeft) + pen.measureText(text.textContent!).width <= room + 0.5) return
  const dots = pen.measureText('…').width, letters = document.createRange()
  letters.setStart(text, 0)
  let wide = 0
  for (let i = 1; i <= text.textContent!.length; i++) {
    letters.setEnd(text, i)
    const to = letters.getBoundingClientRect().right - box.left + dots
    if (to > room) break
    wide = to
  }
  if (wide) name.style.setProperty('--cut', `${Math.ceil(wide * 2) / 2 + lean}px`)
}

/** What a run leaves under its answer: "folder ⋅ branch ⋅ 12m 59s ⋅ 71% ⋅ model ⋅ 2 bg shells". On a phone it is kept to one
 *  row (run-footer.css): all of its words are here, and those a phone leaves out or cuts are marked. A press shows them. */
export function RunFooter({ items, model, say, mention }: { items: string[]; model: NonNullable<ReturnType<typeof footerModel>>; say: (item: string, at: number) => ReactNode; mention?: ReactNode }) {
  const [whole, setWhole] = useState(false)
  const time = model.at - (items[model.at - 1]!.endsWith('%') ? 2 : 1)
  const line = useRef<HTMLDivElement>(null)
  const long = items.slice(0, time).some((name) => name.length > 9)
  useLayoutEffect(() => {
    if (!long) return
    const fit = () => line.current?.querySelectorAll<HTMLElement>('.run-place').forEach(snug)
    const again = new ResizeObserver(fit)
    if (document.fonts.status === 'loading') void document.fonts.ready.then(fit)
    again.observe(line.current!)
    return () => again.disconnect()
  }, [long])
  return (
    <div ref={line} className="meta-line run-footer" data-whole={whole || undefined} onClick={(e) => { if (!(e.target as Element).closest('button, a')) setWhole(!whole) }}>
      {items.map((item, j) => {
        const name = j < time, spent = j === time && /^(.*[hm])(\s*\d+s)$/.exec(item)
        return (
          <span key={j} className={name ? (item === 'main' || item === 'master' ? 'run-place usual' : 'run-place') : undefined}>
            {j > 0 && <span className="meta-sep run-dot"> ⋅ </span>}
            {j === model.at ? <ModelBadge {...model.model} /> : spent ? <>{spent[1]}<span className="run-seconds">{spent[2]}</span></> : say(item, j)}
          </span>
        )
      })}
      {mention}
    </div>
  )
}
