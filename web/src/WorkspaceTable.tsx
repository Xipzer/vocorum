// A table of the Workspace: its rows with the field that leaves some of them out, sorted by the column he presses. Of a long
// one only the rows near the view are drawn, so it can be read to its end. What he typed, the order and the row at the top of
// the view are kept (item-places.ts), the row by what it says, so that it is found in the next version too.

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Icon } from './icons.tsx'
import type { ItemPlace } from './item-places.ts'
import { listen } from './perf.ts'
import { rowsWith } from './table-text.ts'
import { numberText } from './time-format.ts'
import { FINDS } from './keyboard-asks.ts'

/** `nth`: which of the columns of that name. */
type Sort = { name: string; nth?: number; dir: 1 | -1 }
/** The row at the top, how far into it the view begins, and how far he went to the side. */
type RowAt = { row: string; i: number; by: number; left: number }
type Left = { query: string; sort: Sort | null; at?: RowAt }

// Up to so many are drawn whole; of more, those in the view and so many on either side of it.
const WHOLE = 500, AROUND = 100
const STILL_MS = 150
const number = (cell: string) => Number(cell.replace(/[,%$£]/g, ''))
const says = (row: string[] | undefined) => (row ?? []).join('\t').slice(0, 200)

/** `more`: rows were left out at the end, for the file is too long. */
export function Table({ rows, place, more }: { rows: string[][]; place: ItemPlace; more?: boolean }) {
  const [left] = useState(() => place.read<Left>('table'))
  const [sort, setSort] = useState<Sort | null>(left?.sort ?? null)
  const [query, setQuery] = useState(left?.query ?? '')
  const [from, setFrom] = useState(0)
  const head = rows[0] ?? [], body = useMemo(() => rows.slice(1), [rows])
  const nthOf = (j: number) => head.slice(0, j).filter((h) => h === head[j]).length
  const col = sort ? head.findIndex((h, j) => h === sort.name && nthOf(j) === (sort.nth ?? 0)) : -1, dir = sort?.dir ?? 1
  const numeric = useMemo(() => head.map((_, j) => body.every((r) => !r[j] || Number.isFinite(number(r[j]!)))), [head, body])
  // What each column is as wide as: a row far down must not move them as it comes.
  const widest = useMemo(() => (body.length > WHOLE ? head.map((_, j) => body.reduce((most, r) => ((r[j]?.length ?? 0) > most.length ? r[j]! : most), '')) : null), [head, body])
  const visible = useMemo(() => rowsWith(body, query), [body, query])
  const sorted = useMemo(() => (col < 0 ? visible : [...visible].sort((a, b) => {
    const x = a[col] ?? '', y = b[col] ?? ''
    if (!x || !y) return Number(!x) - Number(!y)
    return (numeric[col] ? number(x) - number(y) : x.localeCompare(y)) * dir
  })), [visible, col, dir, numeric])
  const long = sorted.length > WHOLE, start = long ? Math.min(from, sorted.length) : 0
  const wrap = useRef<HTMLDivElement>(null), tall = useRef(31), [row, setRow] = useState(31), at = useRef(left?.at), known = useRef(0), high = useRef(0), timer = useRef(0)
  const end = long ? Math.min(sorted.length, start + 2 * AROUND + Math.ceil((wrap.current?.clientHeight ?? 900) / row)) : sorted.length

  const keep = (next: Partial<Left> = {}) => {
    window.clearTimeout(timer.current)
    timer.current = 0
    place.write('table', { query, sort, at: at.current, ...next })
  }
  const latest = useRef(keep)
  latest.current = keep
  const near = (i: number) => setFrom(Math.max(0, i - AROUND))
  // Another order, or other rows: from their beginning. The next version of the table: where he was.
  const put = () => {
    const el = wrap.current, was = at.current
    if (!el) return
    high.current = el.clientHeight
    // From one to the next: the lines between them belong to neither.
    const [, one, next] = el.querySelectorAll('tbody tr[data-i]')
    if (one && next && next.clientHeight) setRow(tall.current = next.getBoundingClientRect().top - one.getBoundingClientRect().top)
    if (!was) { el.scrollTop = known.current = 0; near(0); return }
    let to = Math.min(was.i, sorted.length - 1)
    for (let off = 0, first = -1; off < sorted.length; off++) {
      const here = [was.i - off, was.i + off].find((i) => sorted[i] && says(sorted[i]) === was.row)
      if (here !== undefined) { to = here; break }
      // The row was written anew: the nearest one that begins the same.
      const same = first < 0 ? [was.i - off, was.i + off].find((i) => sorted[i]?.[0] && was.row.startsWith(`${sorted[i]![0]}\t`)) : undefined
      if (same !== undefined) first = to = same
    }
    near(to)
    const top = Math.max(0, to) * tall.current + was.by
    if (Math.abs(el.scrollTop - top) >= 1 || el.scrollLeft !== was.left) el.scrollTo({ left: was.left, top, behavior: 'instant' })
    known.current = el.scrollTop
  }
  const shown = useRef<string[][] | null>(null)
  useLayoutEffect(() => {
    shown.current = sorted
    put()
  }, [sorted, row]) // eslint-disable-line react-hooks/exhaustive-deps
  // It has its height a moment after it is drawn: before that there is nothing to scroll.
  const again = useRef(put)
  again.current = put
  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const sizes = new ResizeObserver(() => { high.current = el.clientHeight; if (at.current) again.current() })
    sizes.observe(el)
    const read = () => {
      known.current = el.scrollTop
      const all = shown.current ?? [], i = Math.min(Math.floor(el.scrollTop / tall.current), all.length - 1)
      at.current = i <= 0 && el.scrollTop <= 0 && !el.scrollLeft ? undefined : { row: says(all[i]), i, by: Math.round(el.scrollTop - i * tall.current), left: el.scrollLeft }
    }
    const off = listen(el, 'scroll', () => {
      read()
      const i = at.current?.i ?? 0
      // In steps, so that a scroll does not draw the table at each of its frames.
      setFrom((was) => (Math.abs(was - Math.max(0, i - AROUND)) >= AROUND / 2 || i <= AROUND ? Math.max(0, i - AROUND) : was))
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => latest.current(), STILL_MS)
    }, { passive: true })
    return () => {
      // A move can be told of a frame late: what is kept is where the rows are as they go. Not what the height did to them
      // that they have as the rest of the Workspace goes before them.
      if (el.scrollTop !== known.current && el.clientHeight === high.current) read()
      latest.current()
      sizes.disconnect()
      off()
    }
  }, [])
  const choose = (next: Partial<Left>) => {
    at.current = undefined
    if (next.query !== undefined) setQuery(next.query)
    if (next.sort !== undefined) setSort(next.sort)
    keep(next)
  }
  const gap = (n: number) => n > 0 && <tr aria-hidden="true"><td className="ws-gap" colSpan={head.length || 1} style={{ height: n * row }} /></tr>
  return (
    <>
      <div className="look-filter">
        <label><Icon name="search" size={16} /><input {...FINDS} dir="auto" type="search" aria-label="Filter table rows" placeholder="Filter rows" value={query} onChange={(e) => choose({ query: e.target.value })} /></label>
        <span className="ws-meta num" role="status">{`${numberText(sorted.length)} of ${more ? 'the first ' : ''}${numberText(body.length)} rows`}</span>
      </div>
      <div className="ws-table-wrap" ref={wrap} data-keeps-place="" tabIndex={0} role="region" aria-label="Table rows">
        <table className="ws-table" aria-rowcount={long ? sorted.length + 1 : undefined}>
          <thead>
            <tr>
              {head.map((h, j) => (
                <th key={j} className={numeric[j] ? 'n' : undefined} aria-sort={col === j ? (dir === 1 ? 'ascending' : 'descending') : undefined}>
                  <button onClick={() => choose({ sort: { name: h, nth: nthOf(j), dir: col === j && dir === 1 ? -1 : 1 } })}>
                    {h}
                    {col === j ? (dir === 1 ? ' ↑' : ' ↓') : ''}
                  </button>
                  {widest && <span className="ws-widest" aria-hidden="true">{widest[j]}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!sorted.length && <tr><td colSpan={head.length || 1}>No matching rows.</td></tr>}
            {gap(start)}
            {sorted.slice(start, end).map((r, i) => (
              <tr key={start + i} data-i={start + i} aria-rowindex={long ? start + i + 2 : undefined}>
                {r.map((c, j) => <td key={j} className={numeric[j] ? 'n num' : undefined}>{c}</td>)}
              </tr>
            ))}
            {gap(sorted.length - end)}
          </tbody>
        </table>
      </div>
    </>
  )
}
