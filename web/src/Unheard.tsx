// The pearl of an agent nobody hears of (unheard.ts, unheard.css): over a row's mark and its name, or over the words
// for it. As the truth comes it goes, and what is true comes in its place at the same time.
import { useEffect, useRef, type ReactNode } from 'react'
import type { SessionSummary } from './api.ts'
import { E } from './emoji.tsx'
import { useFades } from './LineParts.tsx'
import type { StateWord } from './state-words.ts'
import { unheardWords } from './unheard.ts'

type Named = { name: string | null | undefined; unheard: boolean }
/** A row's name. A list has hundreds of rows and hardly one of them is ever so: what makes the pearl come and go is there
 *  from the first time on, and no other row carries it. */
export function RowName({ name, unheard }: Named) {
  const had = useRef<'at first' | 'later' | null>(unheard ? 'at first' : null)
  if (unheard) had.current ??= 'later'
  return had.current ? <PearlName name={name} unheard={unheard} comes={had.current === 'later'} /> : <span className="channel-name" dir="auto"><E>{name}</E></span>
}

/** The mark at the row's edge and the letters are drawn in one layer over it, turned as one; an emoji in it keeps its own
 *  colours, and to a reader and to who copies it, it is the name and nothing else. */
function PearlName({ name, unheard, comes }: Named & { comes: boolean }) {
  const over = useRef<HTMLSpanElement>(null), stood = useRef(comes)
  const drawn = useFades(unheard, over)
  useEffect(() => { stood.current = true }, [])
  return (
    <span className="channel-name" dir="auto" data-unheard={drawn ? (unheard ? '' : 'gone') : undefined}>
      <E>{name}</E>
      {drawn && <span ref={over} className="name-pearl" dir="auto" data-comes={stood.current || undefined} data-gone={!unheard || undefined} aria-hidden="true"><E>{name}</E></span>}
    </span>
  )
}

/** The word for a state, wherever one is written. `dot`: with its dot before it, in the same layer. */
export const Said = ({ state, dot, children }: { state: StateWord | undefined; dot?: boolean; children: ReactNode }) =>
  state === 'unheard' ? <span className="pearl-words" data-dot={dot || undefined}>{children}</span> : <>{children}</>

/** The dot of a state where no word for it stands beside it: this one says itself what it means. */
export const StateDot = ({ state, session }: { state: StateWord; session: SessionSummary | undefined }) =>
  state === 'unheard' && session ? <i className="st unheard" role="img" aria-label={unheardWords(session)} title={unheardWords(session)} /> : <i className={`st ${state}`} aria-hidden="true" />
