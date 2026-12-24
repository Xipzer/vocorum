import { useState, type ReactNode } from 'react'
import { ModelBadge, type footerModel } from './ModelBadge.tsx'

/** What a run leaves under its answer: "folder ⋅ branch ⋅ 12m 59s ⋅ 71% ⋅ model ⋅ 2 bg shells". On a phone it is kept to one
 *  row (run-footer.css): all of its words are here, and those a phone leaves out or cuts are marked. A press shows them. */
export function RunFooter({ items, model, say, mention }: { items: string[]; model: NonNullable<ReturnType<typeof footerModel>>; say: (item: string, at: number) => ReactNode; mention?: ReactNode }) {
  const [whole, setWhole] = useState(false)
  const time = model.at - (items[model.at - 1]!.endsWith('%') ? 2 : 1)
  return (
    <div className="meta-line run-footer" data-whole={whole || undefined} onClick={(e) => { if (!(e.target as Element).closest('button, a')) setWhole(!whole) }}>
      {items.map((item, j) => {
        const name = j < time, spent = j === time && /^(.*[hm])(\s*\d+s)$/.exec(item)
        return (
          <span key={j} className={name ? (item === 'main' || item === 'master' ? 'run-place usual' : 'run-place') : undefined}>
            {j > 0 && <span className="meta-sep"> ⋅ </span>}
            {j === model.at ? <ModelBadge {...model.model} /> : spent ? <>{spent[1]}<span className="run-seconds">{spent[2]}</span></> : say(item, j)}
          </span>
        )
      })}
      {mention}
    </div>
  )
}
