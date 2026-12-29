// A code or text file as it is read in the Workspace: its lines with their numbers, wrapped, in their colours. Only what is
// near is drawn line by line: a log of twenty thousand lines opens as fast as one of twenty. The rest stands there as its words,
// as high as they will be, so it can be found, selected and copied like any other.

import { cloneElement, isValidElement, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { COVERED, coveredNumber, coverFile } from '../../src/hidden-words.ts'
import { LINE_ASKED, takeLine } from './board-route.ts'
import { diffLines, partsOf, type DiffLine } from './code-lines.ts'
import { DiffName, DiffRaw } from './highlight.tsx'
import { copyWords, justText } from './clipboard.tsx'
import { Icon } from './icons.tsx'
import { drawnCode, Values } from './markdown.tsx'
import { typeIntoBox } from './message-box.ts'
import { listen } from './perf.ts'
import { Sheet, type SheetSpec } from './Sheet.tsx'

const END = -1, LINE = 20, /** Parts drawn at most, a few screens each way. */ DRAWN = 16

/** What is drawn, cut at its line ends: a comment or a string over several lines is there once for each. */
function linesOf(node: ReactNode): ReactNode[][] {
  if (typeof node === 'string') return node.split('\n').map((words) => (words ? [words] : []))
  if (Array.isArray(node)) {
    const out: ReactNode[][] = [[]]
    for (const one of node) for (const [i, words] of linesOf(one).entries()) i ? out.push(words) : out.at(-1)!.push(...words)
    return out
  }
  if (!isValidElement<{ children?: ReactNode }>(node) || node.props.children === undefined) return [[node]]
  const inner = linesOf(node.props.children)
  return inner.length === 1 ? [[node]] : inner.map((words, i) => (words.length ? [cloneElement(node, { key: `${node.key}-${i}` }, words)] : []))
}

const COUNTS = new RegExp(COVERED, 'gu')

type PartProps = { lines: readonly string[]; from: number; to: number; lang: string; numbers: readonly (number | undefined)[]; diff: DiffLine[] | null; near: boolean; high: number; /** The line he was led to. */ led: number | null }
const Part = memo(function Part({ lines, from, to, lang, numbers, diff, near, high, led }: PartProps) {
  const own = lines.slice(from, to)
  const words = useMemo(() => (near ? linesOf(drawnCode(diff ? '' : lang, own.join('\n'))) : null), [near, lines, from, to, lang, diff])
  return (
    <div className="code-part" data-part={from} style={{ containIntrinsicBlockSize: `auto ${high}px` }}>
      {!words ? `${own.join('\n')}\n` : words.map((line, i) => {
        const at = diff?.[from + i]
        if (at?.kind === 'head') return <DiffRaw key={i}>{`${own[i]}\n`}</DiffRaw>
        if (at?.kind === 'file') return <div key={i} className="code-file" data-line={from + i}><DiffRaw>{`${own[i]}\n`}</DiffRaw><DiffName at={at} /></div>
        return <div key={i} className={`code-line${at ? ` diff-${at.kind}` : ''}`} data-line={from + i} data-n={numbers[from + i] ?? ''} data-led={led === from + i || undefined}>{line}{'\n'}</div>
      })}
    </div>
  )
})

export type CodeFind = { open: boolean; close: () => void }

export const CodeText = memo(function CodeText({ file, name, lang, text, find, place, onAsk }: { /** Its attachment. */ file: string; name: string; lang: string; text: string; find: CodeFind; /** The line he was at, or its end. */ place: { get: () => number | undefined; set: (line: number) => void }; onAsk?: () => void }) {
  const box = useRef<HTMLPreElement>(null)
  const { lines, values, numbers, diff, starts } = useMemo(() => {
    const covered = coverFile(lang, text.replace(/\n$/, '')), lines = covered.text.split('\n')
    const diff = lang === 'diff' ? diffLines(lines) : null
    // A key of several lines is behind one row of dots: the lines after it keep their numbers.
    let n = 1
    const numbers = lines.map((line, i) => {
      if (diff) return diff[i]!.n
      const own = n++
      if (covered.values.length) for (const m of line.matchAll(COUNTS)) n += (covered.values[coveredNumber(m[1]!)]?.split('\n').length ?? 1) - 1
      return own
    })
    return { lines, values: covered.values, numbers, diff, starts: partsOf(lines, lang) }
  }, [lang, text])
  const digits = Math.max(2, `${numbers.reduce<number>((most, n) => Math.max(most, n ?? 0), 0)}`.length)
  const [near, setNear] = useState<ReadonlySet<number>>(() => new Set([0, starts[1] ?? 0]))
  const [cols, setCols] = useState(48)
  useLayoutEffect(() => {
    const el = box.current!
    const read = () => {
      const style = getComputedStyle(el), room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 12
      const letter = el.querySelector<HTMLElement>('.code-letter')!.getBoundingClientRect().width / 10
      if (room > 0 && letter > 0) setCols(Math.max(8, Math.floor(room / letter) - digits - 2))
    }
    read()
    const sizes = new ResizeObserver(read)
    sizes.observe(el)
    return () => sizes.disconnect()
  }, [digits])
  useEffect(() => {
    const el = box.current!
    const around = new Set<number>()
    const seen = new IntersectionObserver((all) => {
      for (const { target, isIntersecting } of all) around[isIntersecting ? 'add' : 'delete'](Number((target as HTMLElement).dataset['part']))
      setNear((was) => {
        const come = [...around].filter((one) => !was.has(one))
        if (!come.length) return was
        // A long file read to its end is not all kept drawn: what is far goes back to its words, but not from under a selection.
        const lit = getSelection(), held = was.size + come.length <= DRAWN || (lit && !lit.isCollapsed && el.contains(lit.anchorNode))
        return new Set([...(held ? was : [...was].filter((one) => around.has(one)).concat([...was].filter((one) => !around.has(one)).slice(-DRAWN / 2))), ...come])
      })
    }, { root: el.closest('.look-body'), rootMargin: '1200px 0px' })
    for (const part of el.querySelectorAll('.code-part')) seen.observe(part)
    return () => seen.disconnect()
  }, [starts])

  // What is not drawn yet stands there at a height reckoned from its letters: as it is drawn on the way, the line is put in its
  // place again, until it stays there.
  const putting = useRef(() => {})
  const show = (at: number, where: 'middle' | 'top' = 'middle') => {
    const el = box.current, body = el?.closest('.look-body'), part = starts.findLast((start) => start <= at) ?? 0
    if (!el || !body) return
    setNear((was) => (was.has(part) ? was : new Set([...was, part])))
    let frames = 30, still = 0
    // His own hand on it ends it, and so does the next line asked for.
    putting.current()
    const done = () => { frames = 0; for (const off of offs) off() }
    const offs = (['wheel', 'touchstart'] as const).map((hand) => listen(body, hand, done, { passive: true }))
    putting.current = done
    const put = () => {
      if (!frames) return done()
      const row = el.querySelector(`[data-line="${at}"]`) ?? el.querySelector(`[data-part="${part}"]`)!, r = row.getBoundingClientRect(), b = body.getBoundingClientRect(), from = body.scrollTop
      body.scrollTop += where === 'top' ? r.top - b.top : (r.top + r.bottom - b.top - b.bottom) / 2
      still = row.matches('[data-line]') && Math.abs(body.scrollTop - from) < 2 ? still + 1 : 0
      if (still < 4 && frames > 0 && el.isConnected) frames--, requestAnimationFrame(put)
      else done()
    }
    put()
  }
  const [led, setLed] = useState<number | null>(null)
  // Where he was in it, by the line at the top, as he comes back to it.
  useLayoutEffect(() => {
    const el = box.current!, body = el.closest('.look-body')
    if (!body) return
    const lead = () => {
      const line = takeLine(file), at = line === undefined ? -1 : numbers.indexOf(line)
      if (at < 0) return false
      setLed(at)
      show(at)
      return true
    }
    const at = place.get()
    if (!lead() && at) at === END ? show(lines.length - 1) : show(at, 'top')
    window.addEventListener(LINE_ASKED, lead)
    const off = listen(body, 'scroll', () => {
      if (body.scrollHeight - body.clientHeight - body.scrollTop < LINE) return place.set(END)
      const top = body.getBoundingClientRect().top + 1
      const part = [...el.querySelectorAll<HTMLElement>('.code-part')].find((one) => one.getBoundingClientRect().bottom > top)
      if (!part) return
      const row = [...part.querySelectorAll<HTMLElement>('[data-line]')].find((one) => one.getBoundingClientRect().bottom > top)
      // Not drawn yet, after a leap: as far into its lines as into its height.
      const from = Number(part.dataset['part']), r = part.getBoundingClientRect(), long = (starts[starts.indexOf(from) + 1] ?? lines.length) - from
      place.set(row ? Number(row.dataset['line']) : from + Math.floor(long * Math.max(0, top - r.top) / r.height))
    }, { passive: true })
    return () => { off(); window.removeEventListener(LINE_ASKED, lead) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place])

  // Finding: the lines that hold the words, one after the other.
  const [words, setWords] = useState(''), [step, setStep] = useState(0)
  const hits = useMemo(() => {
    const wanted = find.open ? words.trim().toLowerCase() : ''
    return wanted ? lines.flatMap((line, i) => ((diff?.[i]?.name ?? (diff?.[i]?.kind === 'head' ? '' : line)).toLowerCase().includes(wanted) ? [i] : [])) : []
  }, [words, lines, find.open])
  const here = hits.length ? hits[((step % hits.length) + hits.length) % hits.length]! : null
  useEffect(() => { if (here !== null) show(here) }, [here])
  useEffect(() => {
    const lit = typeof Highlight === 'undefined' ? undefined : CSS.highlights, wanted = words.trim().toLowerCase()
    if (!lit) return
    const all: Range[] = [], now: Range[] = []
    if (hits.length) for (const part of near) for (const row of box.current!.querySelectorAll<HTMLElement>(`[data-part="${part}"] > [data-line]`)) {
      const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) for (let i = n.textContent!.toLowerCase().indexOf(wanted); i >= 0; i = n.textContent!.toLowerCase().indexOf(wanted, i + wanted.length)) {
        const range = new Range()
        range.setStart(n, i)
        range.setEnd(n, i + wanted.length)
        ;(Number(row.dataset['line']) === here ? now : all).push(range)
      }
    }
    lit.set('code-find', new Highlight(...all))
    lit.set('code-found', new Highlight(...now))
    return () => { lit.delete('code-find'); lit.delete('code-found') }
  }, [hits, here, near])

  // A press on a number: what can be done with that line.
  const [menu, setMenu] = useState<SheetSpec | null>(null)
  const press = (e: MouseEvent<HTMLElement>) => {
    const row = (e.target as Element).closest<HTMLElement>('.code-line')
    if (!row?.dataset['n'] || e.clientX > row.getBoundingClientRect().left + parseFloat(getComputedStyle(row).paddingLeft)) return
    const i = Number(row.dataset['line']), n = row.dataset['n'], file = diff ? (diff.slice(0, i).findLast((one) => one.kind === 'file')?.name ?? name) : name
    const line = diff ? lines[i]!.slice(1) : lines[i]!, place = `${file}:${n}`
    setMenu({ at: { x: e.clientX, y: e.clientY }, title: place, groups: [[
      ...(onAsk ? [{ label: 'Ask About This Line', icon: 'reply' as const, run: () => { if (typeIntoBox(`\`${place}\` \`${line.trim().slice(0, 200).replaceAll('`', "'")}\` `)) onAsk() } }] : []),
      { label: 'Copy Line', icon: 'copy' as const, duringTap: true, run: () => void copyWords(justText(line)) },
      { label: 'Copy Place', icon: 'link' as const, duringTap: true, run: () => void copyWords(justText(place)) },
    ]] })
  }
  const go = (by: number) => setStep((was) => was + by)
  return (
    <Values.Provider value={values}>
      {find.open && (
        <div className="look-filter code-find">
          <label><Icon name="search" size={16} /><input dir="auto" type="search" autoFocus enterKeyHint="search" aria-label="Find in this file" placeholder="Find" value={words} onChange={(e) => { setWords(e.target.value); setStep(0) }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1) } else if (e.key === 'Escape') { e.stopPropagation(); find.close() } }} /></label>
          <span className="ws-meta num" role="status">{!words.trim() ? '' : hits.length ? `${hits.indexOf(here!) + 1} of ${hits.length}` : 'None'}</span>
          <button className="icon-button" disabled={hits.length < 2} onClick={() => go(-1)} aria-label="Previous" title="Previous"><Icon name="down" className="upside" /></button>
          <button className="icon-button" disabled={hits.length < 2} onClick={() => go(1)} aria-label="Next" title="Next"><Icon name="down" /></button>
        </div>
      )}
      <pre ref={box} className="look-code code-text" style={{ '--digits': digits } as CSSProperties} onClick={press}>
        <i className="code-letter" aria-hidden="true">0000000000</i>
        <code>
          {starts.map((from, i) => {
            const to = starts[i + 1] ?? lines.length
            let rows = 0
            for (let at = from; at < to; at++) rows += diff?.[at]?.kind === 'head' ? 0 : Math.max(1, Math.ceil(lines[at]!.length / cols))
            return <Part key={from} lines={lines} from={from} to={to} lang={lang} numbers={numbers} diff={diff} near={near.has(from)} high={rows * LINE} led={led !== null && led >= from && led < to ? led : null} />
          })}
        </code>
      </pre>
      {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
    </Values.Provider>
  )
})
