// Finding a word in what is read in the Workspace: one bar for a file by its lines (CodeText.tsx), a document and a PDF.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Icon } from './icons.tsx'
import { low, wordsFound } from './found-words.ts'
import { FINDS } from './keyboard-asks.ts'

const NONE: never[] = []
export type Find = { open: boolean; close: () => void }

/** `now`: which of the hits he is at, from none; `many`: how many there are. `says`: instead of that. `more`: it still counts. */
export function FindBar({ words, onWords, now, many, says, more, go, close }: { words: string; onWords: (words: string) => void; now: number; many: number; says?: string; more?: boolean; go: (by: number) => void; close: () => void }) {
  return (
    <div className="look-filter code-find">
      <label><Icon name="search" size={16} /><input dir="auto" {...FINDS} type="search" autoFocus aria-label="Find in this file" placeholder="Find" value={words} onChange={(e) => onWords(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1) } else if (e.key === 'Escape') { e.stopPropagation(); close() } }} /></label>
      <span className="ws-meta num" role="status">{!words.trim() ? '' : many ? `${now + 1} of ${many}${more ? '+' : ''}` : says ?? 'None'}</span>
      <button className="icon-button" disabled={many < 2} onClick={() => go(-1)} aria-label="Previous" title="Previous"><Icon name="down" className="upside" /></button>
      <button className="icon-button" disabled={many < 2} onClick={() => go(1)} aria-label="Next" title="Next"><Icon name="down" /></button>
    </div>
  )
}

/** The hit he is at, of so many, and the way to the next. Other words begin at the first again. */
export function useSteps(many: number) {
  const [words, setWords] = useState(''), [step, setStep] = useState(0)
  return { words, now: many ? ((step % many) + many) % many : 0, setWords: (next: string) => { setWords(next); setStep(0) }, go: (by: number) => { if (many) setStep((((step + by) % many) + many) % many) } }
}

/** Marks what was found, without a change to what is drawn. */
export function lightWords(all: Range[], now: Range[]) {
  const lit = typeof Highlight === 'undefined' ? undefined : CSS.highlights
  lit?.set('code-find', new Highlight(...all))
  lit?.set('code-found', new Highlight(...now))
  return () => { lit?.delete('code-find'); lit?.delete('code-found') }
}

/** Over a document as it is drawn: its words are found over bold, links and line ends, and never under a spoiler. `text`: its own words, for when it changes. */
export function DocumentFind({ body, text, find }: { body: RefObject<HTMLElement | null>; text: string; find: Find }) {
  const [found, setFound] = useState<{ of: string; hits: Range[] }>({ of: '', hits: NONE })
  const { words, setWords, ...steps } = useSteps(found.hits.length)
  const wanted = useMemo(() => low(words.trim()), [words])
  // What was found for other words is not shown for these.
  const hits = found.of === wanted ? found.hits : NONE, now = hits.length ? steps.now : 0
  const shown = useRef(''), hit = hits[now]
  useEffect(() => {
    const el = body.current?.querySelector('.look-doc')
    if (!el || !wanted) return setFound({ of: wanted, hits: NONE })
    const look = () => setFound({ of: wanted, hits: wordsFound(el, wanted) })
    look()
    // A spoiler he opens has its words from then on.
    const opened = () => window.setTimeout(look)
    el.addEventListener('click', opened)
    return () => el.removeEventListener('click', opened)
  }, [body, wanted, text])
  useLayoutEffect(() => {
    if (!hit) { shown.current = ''; return }
    const off = lightWords(hits.filter((one) => one !== hit), [hit]), at = `${wanted}/${now}`
    // Only as he comes to it: what is found anew must not take him back.
    if (shown.current !== at) { shown.current = at; bringIntoSight(hit, body.current!) }
    return off
  }, [hits, hit, now, wanted, body])
  return <FindBar words={words} onWords={setWords} now={now} many={hits.length} says={found.of === wanted ? undefined : ''} go={steps.go} close={find.close} />
}

function bringIntoSight(range: Range, body: HTMLElement) {
  const at = range.getBoundingClientRect(), b = body.getBoundingClientRect()
  body.scrollTop += (at.top + at.bottom - b.top - b.bottom) / 2
  // A wide table in it scrolls to the side by itself.
  for (let el = range.startContainer.parentElement; el && el !== body; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth || !/auto|scroll/.test(getComputedStyle(el).overflowX)) continue
    const r = el.getBoundingClientRect()
    if (at.left < r.left || at.right > r.right) el.scrollLeft += (at.left + at.right - r.left - r.right) / 2
  }
}
