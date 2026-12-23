import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { motion } from './text.ts'

// Discord's placeholder for messages on their way (f-09): an avatar, a name, lines of text and now and
// then a picture. A width is in px, or a share of the row where the panel is narrow.
type Line = number | `${number}%` | 'block'
export type OutlineRow = { name: number; lines: readonly Line[] }

/** `label` is what a screen reader hears: it is text, for a label alone is not read out when the
 *  rows arrive. */
export function LoadingRows({ rows, label, className = '' }: { rows: readonly OutlineRow[]; label: string; className?: string }) {
  return (
    <div className={`loading-rows ${className}`.trim()} role="status" aria-label={label}>
      <span className="visually-hidden">{label}</span>
      {rows.map((row, i) => (
        <div key={i} className="skeleton-message" aria-hidden="true">
          <i className="skeleton-avatar" />
          <i className="skeleton-bar name" style={{ width: row.name }} />
          {row.lines.map((w, j) => (w === 'block'
            ? <i key={j} className="skeleton-block" />
            : <i key={j} className="skeleton-bar" style={{ width: w }} />))}
        </div>
      ))}
    </div>
  )
}

/** The rows a list will have, by their shape; the sizes are in outlines.css.
 *  person: a picture and a name. find: a square and two lines. card: a name with lines under it.
 *  notice: a phone's notification, a face and what it says. head: a section's title.
 *  choice: a menu's row, an icon and a name. emoji: the picker's grid. tile: a grid of pictures. setting: two lines. page: a document. line: one line. */
export type OutlineShape = 'person' | 'find' | 'card' | 'tile' | 'setting' | 'page' | 'line' | 'choice' | 'emoji' | 'notice' | 'head'
/** Each row's lines, as a share of its room; the first is the brighter one, a name. */
const LINES: Record<OutlineShape, readonly (readonly number[])[]> = {
  person: [[46], [34], [58], [40]],
  find: [[62, 40], [44, 56], [70, 34], [52, 48]],
  card: [[38, 88, 61], [52, 74], [44, 92, 47]],
  tile: Array.from({ length: 9 }, () => []),
  setting: [[36, 58], [28, 46], [42, 52]],
  page: [[56], [94, 88, 97, 62], [36], [90, 95, 71]],
  line: [[72]],
  choice: [[46], [62], [38], [54]],
  emoji: Array.from({ length: 63 }, () => []),
  notice: [[88, 46, 72], [80, 58], [92, 34, 81], [74, 66]],
  head: [[30]],
}
const MARKED: readonly OutlineShape[] = ['person', 'find', 'tile', 'choice', 'emoji', 'notice']

/** What stands in a list's place while it is read: nothing for a moment, then the outline of its rows, so
 *  that what comes takes its place and nothing moves. An empty list says so only once it was read.
 *  Without a `label` it is part of one that has it. */
export function Outlines({ of, label, rows = LINES[of].length }: { of: OutlineShape; label?: string; rows?: number }) {
  return (
    <div className="loading-rows outlines" data-of={of} {...(label ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true })}>
      {label && <span className="visually-hidden">{label}</span>}
      {Array.from({ length: rows }, (_, i) => LINES[of][i % LINES[of].length]!).map((lines, i) => (
        <div key={i} className="outline" aria-hidden="true">
          {MARKED.includes(of) && <i className="outline-mark" />}
          {lines.length > 0 && <span>{lines.map((w, j) => <i key={j} className={`skeleton-bar${j ? '' : ' name'}`} style={{ width: `${w}%` }} />)}</span>}
        </div>
      ))}
    </div>
  )
}

/** The outline of a part on its way, drawn with Unread; `label` is only heard. */
export const Outline = ({ label, className, children }: { label: string; className?: string; children: ReactNode }) => (
  <div className={className} role="status" aria-label={label}><span className="visually-hidden">{label}</span>{children}</div>
)

/** The place of a number or a word on its way: as large as `of`, which stands for it and is never said. */
export const Unread = ({ of }: { of: string }) => <i className="to-come" data-of={of} aria-hidden="true" />

// The loading mark: Vocorum's V draws itself, then flips left and right. The one sign that something small
// is on its way (tests/loading-words.test.ts): `label` is only heard, as LoadingRows' is. At its full
// size, for a whole page, it has the theme's colour; smaller, inside a menu or a panel, it is grey.
export function LoadingMark({ size = 56, label = 'Loading' }: { size?: number; label?: string }) {
  return (
    <span className={`loading-mark${size < 56 ? ' quiet' : ''}`} role="status" aria-label={label} style={{ width: size, height: size }}>
      <span className="visually-hidden">{label}</span>
      <V />
    </span>
  )
}
const V = () => <svg className="mark" viewBox="0 0 48 48" aria-hidden="true"><path className="mark-v" d="M12 14 24 34 36 14" /></svg>

/** The same V in the room where more of a list is on its way, once he comes to it: in the middle of what he sees of
 *  that room, which it neither makes nor changes (`fetching-room`, 36-loading.css). What is asked for ahead of him
 *  shows nothing and costs nothing. Another `key` as a page lands: it goes where it stood, softly. */
export function Fetching() {
  const box = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const seen = new IntersectionObserver((all) => { el.toggleAttribute('data-seen', all.at(-1)!.isIntersecting) })
    seen.observe(el)
    // Before its room is taken away: where it stands now.
    return () => { seen.disconnect(); leave(el) }
  }, [])
  return <span ref={box} className="fetching" aria-hidden="true"><i className="fetching-mark"><V /></i></span>
}
function leave(el: HTMLElement) {
  const mark = el.hasAttribute('data-seen') ? el.querySelector<HTMLElement>('.fetching-mark') : null
  if (!mark?.offsetParent || motion() === 'auto' || getComputedStyle(mark).visibility !== 'visible') return
  // Beside the list, not in it: the rows are not touched, and it stays put whatever they do.
  let list = el.parentElement
  while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement
  const at = mark.getBoundingClientRect(), turned = getComputedStyle(mark.firstElementChild!).transform
  const ghost = document.createElement('span')
  ghost.className = 'fetching leaving'
  ghost.setAttribute('aria-hidden', 'true')
  ghost.append(mark.cloneNode(true))
  ghost.querySelector<SVGElement>('.mark')!.style.transform = turned
  list?.parentElement?.append(ghost)
  const over = ghost.offsetParent?.getBoundingClientRect()
  if (!over) return ghost.remove()
  ghost.style.cssText = `left: ${at.left - over.left}px; top: ${at.top - over.top}px;`
  ghost.addEventListener('animationend', () => ghost.remove())
}
