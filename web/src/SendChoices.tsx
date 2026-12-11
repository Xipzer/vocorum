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
import { haptic } from './haptics.ts'
import { longPress } from './gesture.ts'

/** A computer with a mouse: no send button, the ways in the box (as the composer's own rule). */
export { DESKTOP as DESK } from './viewport.ts'
// iOS's long press is 500 ms; a send is a quick thing, so a touch sooner.
export const HOLD_MS = 420
// A hold with no word from its finger this long is over, however its end was lost.
const HOLD_IDLE_MS = 8000
export const KEYS: Record<Way, string> = isMac
  ? { interrupt: 'Enter', queue: '⌥Enter', fork: '⌘⇧Enter' }
  : { interrupt: 'Enter', queue: 'Alt+Enter', fork: 'Ctrl+Shift+Enter' }
const HINT_KEY = 'vocorum:hint:hold-send'
const HINT_MS = 4000

/** The send button's hold, on touch: the ways pop up from it, the usual one nearest the thumb.
 *  From the press on, the hold listens on the whole page, not only on the button: it ends on the
 *  finger's release wherever it is, on a cancelled touch (iOS cancels one for a call banner, a
 *  system gesture or a scroll taking over), on a scroll, when the page is hidden or loses focus,
 *  on a change of view, and after a while with no word from the finger at all. A second finger
 *  is not a new hold. Only a release over a way sends. */
export function useHoldWays(on: boolean, busy: boolean, pick: (way: Way) => void) {
  const [open, setOpen] = useState<DOMRect | null>(null)
  const [over, setOver] = useState<Way | null>(null)
  const fired = useRef(false)
  const menu = useRef<HTMLDivElement>(null)
  const press = useRef<{ id: number; x: number; y: number; heard: number; end: () => void } | null>(null)
  const picked = useRef(pick)
  picked.current = pick
  // The row under the finger: its height, and some way left of it, so a thumb that drifts
  // sideways still has it.
  const under = (x: number, y: number): Way | null => {
    for (const el of menu.current?.querySelectorAll<HTMLElement>('.hold-way') ?? []) {
      const r = el.getBoundingClientRect()
      if (y >= r.top - 3 && y <= r.bottom + 3 && x >= r.left - 48 && el.getAttribute('aria-disabled') !== 'true') return el.dataset['way'] as Way
    }
    return null
  }
  // The press is over: everything it listened to goes, and the menu with it.
  const stop = () => {
    press.current?.end()
    press.current = null
    setOpen(null)
    setOver(null)
  }
  useEffect(() => () => press.current?.end(), [])
  const begin = (e: React.PointerEvent<HTMLButtonElement>) => {
    const id = e.pointerId
    const rect = e.currentTarget.getBoundingClientRect()
    const mine = (ev: Event) => !('pointerId' in ev) || (ev as PointerEvent).pointerId === id
    const release = (x: number, y: number) => {
      const way = fired.current ? under(x, y) : null
      stop()
      if (way) picked.current(way)
    }
    const onMove = (ev: PointerEvent) => {
      if (!mine(ev) || !press.current) return
      press.current.heard = performance.now()
      if (fired.current) {
        // A selection tap each time the finger comes onto another way, as iOS's menus.
        const now = under(ev.clientX, ev.clientY)
        setOver((was) => { if (now && now !== was) haptic('selection'); return now })
        return
      }
      if (Math.hypot(ev.clientX - press.current.x, ev.clientY - press.current.y) > 10) stop()
    }
    const onUp = (ev: PointerEvent) => { if (mine(ev)) release(ev.clientX, ev.clientY) }
    // A touch that ends without a pointer event of its own (an old WebKit, a lost capture).
    const onTouchEnd = (ev: TouchEvent) => {
      if (ev.touches.length) return
      const t = ev.changedTouches[0]
      release(t?.clientX ?? -1, t?.clientY ?? -1)
    }
    const cancel = (ev: Event) => { if (mine(ev)) stop() }
    const hidden = () => { if (document.visibilityState === 'hidden') stop() }
    const listen: Array<[EventTarget, string, EventListener]> = [
      [document, 'pointermove', onMove as EventListener],
      [document, 'pointerup', onUp as EventListener],
      [document, 'pointercancel', cancel],
      [document, 'touchend', onTouchEnd as EventListener],
      [document, 'touchcancel', stop],
      [document, 'scroll', stop],
      [document, 'visibilitychange', hidden],
      [window, 'blur', stop],
      [window, 'hashchange', stop],
      [window, 'popstate', stop],
    ]
    for (const [target, type, fn] of listen) target.addEventListener(type, fn, { capture: true, passive: true })
    // No word from the finger for this long: whatever ended the touch was not heard.
    const watchdog = window.setInterval(() => { if (press.current && performance.now() - press.current.heard > HOLD_IDLE_MS) stop() }, 1000)
    // The app's one wait for a hold (gesture.ts): the touch is the hold's from when it fires, and
    // the wait ends when another gesture has it first (a second finger, a move).
    const waited = longPress(() => {
      if (!press.current) return
      fired.current = true
      press.current.heard = performance.now()
      haptic('medium')
      learnt()
      setOpen(rect)
    }, { ms: HOLD_MS, lost: () => stop() })
    press.current = {
      id, x: e.clientX, y: e.clientY, heard: performance.now(),
      end: () => {
        waited()
        window.clearInterval(watchdog)
        for (const [target, type, fn] of listen) target.removeEventListener(type, fn, { capture: true })
      },
    }
  }
  const props = on || open
    ? {
        onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
          if (e.pointerType === 'mouse') return
          // The box keeps the caret, and the keyboard stays up.
          e.preventDefault()
          // A second finger is not a new hold.
          if (press.current) return
          fired.current = false
          begin(e)
        },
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

// The way picked for a thread on this device: every Enter there goes that way until it is unpicked.
const PICKED = (channelId: string) => `sendway:${channelId}`
export function pickedWay(channelId: string): Way | null {
  const way = localStorage.getItem(PICKED(channelId))
  return way === 'queue' || way === 'fork' ? way : null
}
export function pickWay(channelId: string, way: Way | null) {
  if (way) localStorage.setItem(PICKED(channelId), way)
  else localStorage.removeItem(PICKED(channelId))
}

/** A computer: the ways as icon buttons at the box's right end, beside the emoji. A click sends that
 *  way. With nothing to send, a click picks the way for the thread (pressed); a click on the pressed
 *  one unpicks it. */
export function InlineWays({ busy, ready, send, mode, choose }: { busy: boolean; ready: boolean; send: (way: Way) => void; mode?: Way | null; choose?: (way: Way) => void }) {
  const ways = waysFor(busy)
  return (
    <div className="inline-ways" role="group" aria-label="Send as">
      {ways.map((w, i) => (
        <button key={w.way} type="button" className="icon-button inline-way" data-way={w.way} data-first={(i === 0 && !mode) || undefined} data-ready={ready || undefined}
          aria-disabled={w.off || (!ready && w.way === 'interrupt') || undefined} aria-pressed={mode ? mode === w.way : undefined} aria-label={w.label}
          title={`${w.label} (${KEYS[w.way]}): ${w.says}${mode === w.way ? '. Picked for this thread: click to unpick' : ''}`}
          onMouseDown={(e) => e.preventDefault()} onClick={() => !w.off && (ready ? send(w.way) : choose?.(w.way))}>
          <Icon name={w.icon} size={20} />
        </button>
      ))}
    </div>
  )
}
