// The rainbow of an agent nobody hears of (unheard.ts, unheard.css): through a row's mark and its name, or through the words
// for it. As the truth comes it goes, and what is true comes in its place at the same time.
import { useEffect, useRef, type ReactNode } from 'react'
import type { SessionSummary } from './api.ts'
import { E } from './emoji.tsx'
import { useFades } from './LineParts.tsx'
import type { StateWord } from './state-words.ts'
import { unheardWords } from './unheard.ts'

/** A row's name. The mark at the row's edge and the letters are drawn in one layer over it, turned as one; an emoji in it
 *  keeps its own colours, and to a reader and to who copies it, it is the name and nothing else. */
export function RowName({ name, unheard }: { name: string | null | undefined; unheard: boolean }) {
  const over = useRef<HTMLSpanElement>(null), stood = useRef(false)
  const drawn = useFades(unheard, over)
  useEffect(() => { stood.current = true }, [])
  return (
    <span className="channel-name" dir="auto" data-unheard={drawn ? (unheard ? '' : 'gone') : undefined}>
      <E>{name}</E>
      {drawn && <span ref={over} className="name-rainbow" dir="auto" data-comes={stood.current || undefined} data-gone={!unheard || undefined} aria-hidden="true"><E>{name}</E></span>}
    </span>
  )
}

/** The word for a state, wherever one is written. `dot`: with its dot before it, in the same layer. */
export const Said = ({ state, dot, children }: { state: StateWord | undefined; dot?: boolean; children: ReactNode }) =>
  state === 'unheard' ? <span className="rainbow-words" data-dot={dot || undefined}>{children}</span> : <>{children}</>

/** The dot of a state where no word for it stands beside it: this one says itself what it means. */
export const StateDot = ({ state, session }: { state: StateWord; session: SessionSummary | undefined }) =>
  state === 'unheard' && session ? <i className="st unheard" role="img" aria-label={unheardWords(session)} title={unheardWords(session)} /> : <i className={`st ${state}`} aria-hidden="true" />
