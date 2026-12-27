// A part of the list over a thread's message box (send-way.css): the queue, the jobs, the subagents, the background
// shells, and any later one. Each has the same line over it, the same heading, and the same air round it, so none of
// them places itself. The whole heading folds and opens it; what is chosen there is his, on all his devices (open-lists.ts).
import { useId, useState, type ReactNode } from 'react'
import { OPEN_AT_FIRST, type OpenList } from '../../src/open-lists.ts'
import { Fold } from './Fold.tsx'
import { Icon } from './icons.tsx'
import { Outline, Unread } from './LoadingRows.tsx'
import { store, useStore } from './store.ts'

/** Its rows come into sight as they open, the heading never leaving at the top. */
const inSight = (fold: Element) => {
  const section = fold.closest('.wait-section'), list = fold.closest('.wait-sections')
  if (!section || !list) return
  const s = section.getBoundingClientRect(), l = list.getBoundingClientRect()
  const below = Math.min(s.bottom - l.bottom, s.top - l.top)
  if (below > 0) list.scrollTop += below
}

export function WaitSection({ list, title, total, alone, trouble, says, aside, className, children }: {
  list: OpenList
  title: string
  total: number
  /** The only one there is stands open, with nothing to fold. */
  alone: boolean
  /** What failed in it, said in its heading while it is folded. */
  trouble?: { text: string; tone: 'bad' | 'warn' } | undefined
  /** In the title's place, for as long as there is something to say there. */
  says?: ReactNode
  /** At the heading's end while it is open. */
  aside?: ReactNode
  className: string
  children: ReactNode
}) {
  const chosen = useStore((d) => d.state?.open_lists?.[list]) ?? OPEN_AT_FIRST[list]
  // One he reads because it was the only one does not fold when another comes beside it.
  const [read, setRead] = useState(alone)
  if (alone && !read) setRead(true)
  const open = alone || read || chosen
  const id = useId(), titleId = `${id}-title`
  const name = <>
    <span className="queue-title" id={titleId}>{title}</span>{' '}
    <span className="queue-total num">{total}</span>
  </>
  return (
    <section className={`wait-section ${className}`} aria-labelledby={titleId}>
      <div className="queue-head" data-row-action="">
        {says ?? <h3 className="wait-heading">
          {alone ? <span className="wait-name">{name}</span>
            : <button type="button" className="wait-name" aria-expanded={open} aria-controls={id} onClick={() => { setRead(false); store.setOpenList(list, !open) }}>
                {name}
                <Icon name="down" size={14} />
                {!open && trouble && <>{' '}<span className={`wait-trouble num ${trouble.tone}`}>{trouble.text}</span></>}
              </button>}
        </h3>}
        {open && aside}
      </div>
      <Fold open={open} id={id} labelledBy={titleId} onGrows={inSight}><div className="wait-rows">{children}</div></Fold>
    </section>
  )
}

/** A part that is not told yet, in the boxes it will have: what comes takes its place. No rows where it comes folded. */
export function WaitUnread({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <Outline label={label} className="wait-section wait-pending">
      <div className="queue-head" aria-hidden="true">
        <span className="wait-name"><span className="queue-title"><Unread of="Background shells" /></span>{' '}<span className="queue-total num"><Unread of="4" /></span></span>
      </div>
      {children && <div className="wait-rows" aria-hidden="true">{children}</div>}
    </Outline>
  )
}
