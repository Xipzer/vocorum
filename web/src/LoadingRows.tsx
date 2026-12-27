import { WaitLine } from './WaitRing.tsx'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { waitSeen } from './history-record.ts'
import { leaveV } from './first/the-v.ts'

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

/** The outline of a part on its way, drawn with Unread; `label` is only heard. */
export const Outline = ({ label, className, children }: { label: string; className?: string; children: ReactNode }) => (
  <div className={className} role="status" aria-label={label}><span className="visually-hidden">{label}</span>{children}</div>
)

/** The place of a number or a word on its way: as large as `of`, which stands for it and is never said. */
export const Unread = ({ of }: { of: string }) => <i className="to-come" data-of={of} aria-hidden="true" />

// The loading mark: Vocorum's V draws itself, then flips left and right. The one sign that something small
// is on its way (tests/loading-words.test.ts): `label` is only heard, as LoadingRows' is. At its full
// size, for a whole page, it has the theme's colour; smaller, inside a menu or a panel, and in a list (Fetching) it is grey.
export function LoadingMark({ size = 56, label = 'Loading' }: { size?: number; label?: string }) {
  return (
    <span className={`loading-mark${size < 56 ? ' quiet' : ''}`} role="status" aria-label={label} style={{ width: size, height: size }}>
      <span className="visually-hidden">{label}</span>
      <V />
    </span>
  )
}
const V = () => <svg className="mark" viewBox="0 0 48 48" aria-hidden="true"><path className="mark-v" d="M12 14 24 34 36 14" /></svg>

/** The V of a start. The page has one before any script runs (index.html), and this one takes its place while that still
 *  draws or turns: it goes on where that one was, or the V went and was drawn anew. */
export function Splash() {
  const [since] = useState(() => document.querySelector('.splash .mark-v')?.getAnimations()[0]?.startTime ?? null)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const splash = box.current!
    if (since !== null) for (const a of splash.getAnimations({ subtree: true })) a.startTime = since
    // A first screen takes it on.
    return () => leaveV(splash)
  }, [since])
  return <div className="splash" ref={box}><LoadingMark /></div>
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

/** Over what is still on its way, at its foot: how much of it is here. */
export function Coming({ what, share, away }: { what: string; share: number; away: boolean }) {
  return (
    <div className="wsp-coming" role="status">
      <WaitLine part={share || undefined}>
        <span className="num">{away ? 'Waiting for connection' : `Loading the ${what}`}{share ? `, ${Math.floor(share * 100)}%` : ''}</span>
      </WaitLine>
    </div>
  )
}
