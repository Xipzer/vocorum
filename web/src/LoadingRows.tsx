import { WaitLine } from './WaitRing.tsx'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { waitSeen } from './history-record.ts'
import { useBare } from './bare.ts'
import { leaveV } from './first/the-v.ts'
import { NotHere, useNotHere } from './NotHere.tsx'
import { V as LINE } from '../../src/first-drawing.ts'

// Discord's placeholder for messages on their way (f-09): an avatar, a name, lines of text and now and
// then a picture. A width is in px, or a share of the row where the panel is narrow.
type Line = number | `${number}%` | 'block'
export type OutlineRow = { name: number; lines: readonly Line[] }

/** `label` is what a screen reader hears: it is text, for a label alone is not read out when the
 *  rows arrive. `what`: what is not here without a connection. */
export function LoadingRows({ rows, label, what, className = '' }: { rows: readonly OutlineRow[]; label: string; what?: string; className?: string }) {
  const empty = useNotHere()
  return (
    <div className={`loading-rows ${className}`.trim()} role="status" aria-label={label} data-not-here={empty}>
      {empty ? <NotHere what={what} /> : <span className="visually-hidden">{label}</span>}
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

/** The outline of a part on its way, drawn with Unread; `label` is only heard. */
export const Outline = ({ label, className, children }: { label: string; className?: string; children: ReactNode }) => {
  const empty = useNotHere()
  return <div className={className} role="status" aria-label={label} data-not-here={empty}>{empty ? <NotHere /> : <span className="visually-hidden">{label}</span>}{children}</div>
}

/** The place of a number or a word on its way: as large as `of`, which stands for it and is never said. */
export const Unread = ({ of }: { of: string }) => <i className="to-come" data-of={of} aria-hidden="true" />

// The loading mark: Vocorum's V draws itself, then flips left and right. The one sign that something small
// is on its way (tests/loading-words.test.ts): `label` is only heard, as LoadingRows' is. At its full
// size, for a whole page, it has the theme's colour; smaller, inside a menu or a panel, and in a list (Fetching) it is grey.
export function LoadingMark({ size = 56, label = 'Loading', rest }: { size?: number; label?: string; rest?: boolean }) {
  return (
    <span className={`loading-mark${size < 56 ? ' quiet' : ''}`} role="status" aria-label={label} style={{ width: size, height: size }}>
      <span className="visually-hidden">{label}</span>
      <V rest={rest} />
    </span>
  )
}
const V = ({ rest }: { rest?: boolean }) => <span className="mark" aria-hidden="true">{rest && <svg className="mark-rest" viewBox="0 0 48 48"><path d={LINE} /></svg>}{['M12 14 24 34', 'M24 34 36 14'].map((arm) => <i key={arm} className="mark-arm"><svg viewBox="0 0 48 48"><path className="mark-v" d={arm} /></svg></i>)}</span>

/** What nobody knows the look of before it is there (a log, a terminal, a web app, an agent's page, a document, a picture): the V in
 *  the middle of the room it will fill, whatever that is. The one way to say so: no word, no ring, no made-up lines. What this app
 *  draws itself, a list, a card or a page, has its own outline in its place instead (Outlines.tsx). `label` is only heard. */
export function PageWaits({ label }: { label: string }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => fillsRoom(box.current!), [])
  return <div ref={box} className="page-waits">{useNotHere() ? <NotHere /> : <LoadingMark label={label} />}</div>
}
/** As high as what is left of the box it scrolls in, or of the window it stands in, from where it begins to the very foot. */
function fillsRoom(el: HTMLElement) {
  // Laid over what comes: that has the room already.
  if (getComputedStyle(el).position === 'absolute') return
  let room = el.parentElement!
  while (room !== document.body && !/auto|scroll|hidden|clip/.test(getComputedStyle(room).overflowY) && !room.matches('[role="dialog"], .side-panel, .workspace-pop, .app > *')) room = room.parentElement!
  // The air under the last row of what comes is part of it. More than that is kept for something that lies over the foot, as the
  // emoji's row of groups does, or is out of the window.
  const under = (up: HTMLElement): number => { const s = getComputedStyle(up), own = parseFloat(s.paddingBottom) + parseFloat(s.borderBottomWidth); return up === room ? own : own + under(up.parentElement!) }
  const fit = () => {
    el.style.height = el.style.marginBottom = ''
    const least = el.offsetHeight, foot = under(el.parentElement!), air = foot > 96 ? 0 : foot, of = room.getBoundingClientRect(), scale = of.height / room.offsetHeight || 1
    const left = Math.floor(room.clientHeight + room.clientTop - (el.getBoundingClientRect().top - of.top) / scale - room.scrollTop) - foot + air
    if (left <= least) return
    el.style.height = `${left}px`
    el.style.marginBottom = `${-air}px`
    // What stands under it keeps its place.
    const over = room.scrollHeight - room.clientHeight
    if (over > 0) el.style.height = `${Math.max(least, left - over)}px`
  }
  fit()
  const seen = new ResizeObserver(fit)
  seen.observe(room)
  return () => seen.disconnect()
}

/** As in 36-loading.css, where the page's own has it from. */
const SPLASH = 180
/** The V of a start. The page has one before any script runs (index.html), and this one takes its place while that still
 *  draws or turns: it goes on where that one was, or the V went and was drawn anew. */
export function Splash() {
  useBare()
  const [since] = useState(() => {
    // The last of its moves that is listed: an arm's until it is drawn, then its turn, which may be held (still.ts).
    const run = document.querySelector('.splash .mark')?.getAnimations({ subtree: true }).at(-1)
    return run ? run.startTime ?? Number(document.timeline.currentTime) - Number(run.currentTime) : null
  })
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const splash = box.current!
    if (since !== null) for (const a of splash.getAnimations({ subtree: true })) a.startTime = since
    // A first screen takes it on.
    return () => leaveV(splash)
  }, [since])
  return <div className="splash" ref={box}><LoadingMark size={SPLASH} rest /></div>
}

/** The same V in the empty room where more of a list is on its way: in the middle of that room, which it neither makes
 *  nor changes (`fetching-room`, 36-loading.css), and never held to a place of the screen. Where outlines stand there
 *  is none: they say it. Another `key` as a page lands: it goes in the frame the rows come. */
export function Fetching() {
  const box = useWait<HTMLSpanElement>()
  return <span ref={box} className="fetching" aria-hidden="true"><i className="fetching-mark loading-mark quiet"><V /></i></span>
}

/** What he waits before in a chat: drawn only while he sees it, and told to the device's record (history-record.ts):
 *  another `page` is another wait, in the same outlines. */
export function useWait<T extends HTMLElement>(page?: string) {
  const box = useRef<T>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    let gone: (() => void) | undefined
    const seen = new IntersectionObserver((all) => {
      const here = all.at(-1)!.isIntersecting
      el.toggleAttribute('data-seen', here)
      if (!here) gone = void gone?.()
      else if (el.closest('.chat-history')) gone ??= waitSeen(el.closest('[data-gap]') ? 'gap' : 'top')
    })
    seen.observe(el)
    return () => { seen.disconnect(); gone?.() }
  }, [page])
  return box
}

/** Over what is still on its way, at its foot: how much of it is here. `what`: of what stands there in part. Where the mark
 *  still stands alone the number is enough. */
export function Coming({ what, share, away }: { what?: string; share: number; away: boolean }) {
  return (
    <div className="wsp-coming" role="status">
      <WaitLine part={share || undefined}>
        <span className="num">{[away ? 'Waiting for connection' : what && `Loading the ${what}`, share > 0 && `${Math.floor(share * 100)}%`].filter(Boolean).join(', ')}</span>
      </WaitLine>
    </div>
  )
}
