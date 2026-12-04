// The ways a message reaches a thread's agent, offered from the send button (SendWay.tsx has the
// ways). Touch: a tap on Send sends the usual way; a hold pops the ways up from it, slide to one and
// let go to send that way, let go anywhere else to cancel. A hint says so once, and screen readers
// get the ways as buttons of their own. A computer with a mouse has no send button: the ways are
// three icons at the box's right end, after the emoji, one click each.
// Keys: Enter the usual way, Alt+Enter queue, Ctrl+Shift+Enter (Cmd on a Mac) fork.

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { isMac } from './columns.ts'
import { Icon } from './icons.tsx'
import { waysFor, type Way } from './SendWay.tsx'

/** A computer with a mouse: no send button, the ways in the box (as the composer's own rule). */
export { DESKTOP as DESK } from './viewport.ts'
// iOS's long press is 500 ms; a send is a quick thing, so a touch sooner.
export const HOLD_MS = 420
export const KEYS: Record<Way, string> = isMac
  ? { interrupt: 'Enter', queue: '⌥Enter', fork: '⌘⇧Enter' }
  : { interrupt: 'Enter', queue: 'Alt+Enter', fork: 'Ctrl+Shift+Enter' }
const HINT_KEY = 'vocorum:hint:hold-send'
const HINT_MS = 4000

/** The send button's hold, on touch: the ways pop up from it, the usual one nearest the thumb. */
export function useHoldWays(on: boolean, busy: boolean, pick: (way: Way) => void) {
  const [open, setOpen] = useState<DOMRect | null>(null)
  const [over, setOver] = useState<Way | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const start = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  // The row under the finger: its height, and some way left of it, so a thumb that drifts
  // sideways still has it.
  const under = (x: number, y: number): Way | null => {
    for (const el of menu.current?.querySelectorAll<HTMLElement>('.hold-way') ?? []) {
      const r = el.getBoundingClientRect()
      if (y >= r.top - 3 && y <= r.bottom + 3 && x >= r.left - 48 && el.getAttribute('aria-disabled') !== 'true') return el.dataset['way'] as Way
    }
    return null
  }
  const close = () => {
    window.clearTimeout(timer.current)
    start.current = null
    setOpen(null)
    setOver(null)
  }
  const props = on
    ? {
        onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
          fired.current = false
          if (e.pointerType === 'mouse') return
          // The box keeps the caret, and the keyboard stays up.
          e.preventDefault()
          start.current = { x: e.clientX, y: e.clientY }
          const rect = e.currentTarget.getBoundingClientRect()
          timer.current = window.setTimeout(() => {
            fired.current = true
            navigator.vibrate?.(8)
            learnt()
            setOpen(rect)
          }, HOLD_MS)
        },
        onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => {
          if (fired.current) return setOver(under(e.clientX, e.clientY))
          if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) window.clearTimeout(timer.current)
        },
        onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
          if (!fired.current) return window.clearTimeout(timer.current)
          const way = under(e.clientX, e.clientY)
          close()
          if (way) pick(way)
        },
        onPointerCancel: close,
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
      }
    : null
  // The click after a hold is the hold's, not a send.
  const swallow = () => {
    const was = fired.current
    fired.current = false
    return was
  }
  const ways = waysFor(busy)
  const shown = open && createPortal(
    <>
      <div className="hold-scrim" aria-hidden="true" />
      <div ref={menu} className="hold-ways" role="menu" aria-label="Send as" style={{ right: window.innerWidth - open.right, bottom: window.innerHeight - open.top + 10 }}>
        <span className="hold-hint">{over ? 'Let go to send' : 'Slide to a way'}</span>
        {[...ways].reverse().map((w, i) => (
          <div key={w.way} role="menuitem" className="hold-way" data-way={w.way} data-over={over === w.way || undefined} aria-disabled={w.off || undefined} style={{ '--i': ways.length - 1 - i } as React.CSSProperties}>
            <span className="hold-way-text">
              <span className="hold-way-label">{w.label}</span>
              <span className="hold-way-sub">{w.says}</span>
            </span>
            <span className="hold-way-icon"><Icon name={w.icon} size={20} /></span>
          </div>
        ))}
      </div>
    </>,
    document.body,
  )
  return { props, swallow, menu: shown, open: Boolean(open) }
}

const seen = () => { try { return localStorage.getItem(HINT_KEY) === '1' } catch { return true } }
const learnt = () => { try { localStorage.setItem(HINT_KEY, '1') } catch { /* private mode: it shows again */ } }

/** "Hold Send for more ways", over the send button the first time it shows where the hold works. */
export function HoldHint({ on }: { on: boolean }) {
  // When it showed: it is seen once it has had its time, or the hold was used first.
  const [since, setSince] = useState(0)
  useEffect(() => {
    if (!on || seen()) return
    const at = since || Date.now()
    setSince(at)
    const id = window.setTimeout(() => { learnt(); setSince(0) }, Math.max(0, at + HINT_MS - Date.now()))
    return () => window.clearTimeout(id)
  }, [on, since])
  return since && on && !seen() ? <span className="hold-tip" aria-hidden="true">Hold Send for more ways</span> : null
}

/** For screen readers (and a keyboard): the other ways as buttons beside Send, unseen until focused. */
export function SpokenWays({ busy, send }: { busy: boolean; send: (way: Way) => void }) {
  return (
    <span className="spoken-ways">
      {waysFor(busy).slice(1).filter((w) => !w.off).map((w) => (
        <button key={w.way} type="button" className="spoken-way" data-way={w.way} aria-label={w.way === 'queue' ? 'Send, queued until this run ends' : 'Send to a fork'} onMouseDown={(e) => e.preventDefault()} onClick={() => send(w.way)}>
          <Icon name={w.icon} size={16} />{w.label}
        </button>
      ))}
    </span>
  )
}

/** A computer: the ways as icon buttons at the box's right end, beside the emoji. A click sends that way. */
export function InlineWays({ busy, ready, send }: { busy: boolean; ready: boolean; send: (way: Way) => void }) {
  const ways = waysFor(busy)
  return (
    <div className="inline-ways" role="group" aria-label="Send as">
      {ways.map((w, i) => (
        <button key={w.way} type="button" className="icon-button inline-way" data-way={w.way} data-first={i === 0 || undefined} data-ready={ready || undefined}
          aria-disabled={w.off || !ready || undefined} aria-label={w.label} title={`${w.label} (${KEYS[w.way]}): ${w.says}`}
          onMouseDown={(e) => e.preventDefault()} onClick={() => !w.off && ready && send(w.way)}>
          <Icon name={w.icon} size={20} />
        </button>
      ))}
    </div>
  )
}
