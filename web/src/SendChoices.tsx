// The ways a message reaches a thread's agent, offered from the send button (SendWay.tsx has the
// ways). Touch: a tap on Send sends the usual way; a hold pops the ways up from it, slide to one and
// let go to send that way, let go anywhere else to cancel. A hint says so once, and screen readers
// get the ways as buttons of their own. A computer with a mouse has no send button: the ways are
// icons at the box's right end, after the emoji, one click each.
// Keys: Enter the usual way, Alt+Enter queue, Alt+Shift+Enter add, Ctrl+Shift+Enter (Cmd on a Mac) fork.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { isMac } from './columns.ts'
import { Icon } from './icons.tsx'
import { isDelivery } from './busy-contract.ts'
import { waysFor, type Way } from './SendWay.tsx'
import { haptic, prepareHaptic } from './haptics.ts'
import { longPress, SLOP } from './gesture.ts'
import { useFades } from './LineParts.tsx'

/** A computer with a mouse: no send button, the ways in the box (as the composer's own rule). */
export { DESKTOP as DESK } from './viewport.ts'
// Leave room for a normal tap. A locked recording already has the thumb on Send.
export const HOLD_MS = 240
const LOCKED_HOLD_MS = 180
// A thumb rolls as it leaves the glass. One that kept its place this long, to a few pixels, had
// settled there; what it did in its last moment, if it is no more than the app calls still (SLOP),
// is not a choice. A thumb that lifts on its way had not settled.
const SETTLED_MS = 100
const SETTLED_PX = 4
const ROLL_MS = 60
// A hold with no word from its finger this long is over, however its end was lost.
const HOLD_IDLE_MS = 8000
export const KEYS: Record<Way, string> = isMac
  ? { interrupt: 'Enter', add: '⌥⇧Enter', queue: '⌥Enter', fork: '⌘⇧Enter' }
  : { interrupt: 'Enter', add: 'Alt+Shift+Enter', queue: 'Alt+Enter', fork: 'Ctrl+Shift+Enter' }
/** The way the keys held with Enter ask for. */
export const wayOf = (e: Pick<KeyboardEvent, 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>): Exclude<Way, 'interrupt'> | undefined =>
  e.altKey ? (e.shiftKey ? 'add' : 'queue') : (e.ctrlKey || e.metaKey) && e.shiftKey ? 'fork' : undefined
const HINT_KEY = 'vocorum:hint:hold-send'
const HINT_MS = 4000
const HINT_AFTER_MS = 600

/** The send button's hold, on touch: the ways pop up from it, the usual one nearest the thumb.
 *  From the press on, the hold listens on the whole page, not only on the button: it ends on the
 *  finger's release wherever it is, on a cancelled touch (iOS cancels one for a call banner, a
 *  system gesture or a scroll taking over), on a scroll, when the page is hidden or loses focus,
 *  on a change of view, and after a while with no word from the finger at all. A second finger
 *  is not a new hold. Only a release over a way sends. */
export function useHoldWays(on: boolean, busy: boolean, adds: boolean, pick: (way: Way) => void, locked = false, body?: object) {
  const [open, setOpen] = useState<DOMRect | null>(null)
  const [over, setOver] = useState<Way | null>(null)
  const consumed = useRef(false)
  const menu = useRef<HTMLDivElement>(null)
  const press = useRef<{ end: () => void; highlight: () => void } | null>(null)
  const picked = useRef(pick)
  picked.current = pick
  // Stable rows, with real gaps. In particular Fork cannot grow down over Queue.
  const under = (x: number, y: number): Way | null => {
    for (const el of menu.current?.querySelectorAll<HTMLElement>('.hold-way') ?? []) {
      const r = el.getBoundingClientRect()
      if (y >= r.top && y < r.bottom && x >= r.left && x < r.right && el.getAttribute('aria-disabled') !== 'true') return el.dataset['way'] as Way
    }
    return null
  }
  // The press is over: everything it listened to goes, and the menu with it.
  const stop = () => {
    consumed.current = true
    press.current?.end()
    press.current = null
    setOpen(null)
    setOver(null)
  }
  useEffect(() => () => press.current?.end(), [])
  // A changed offer or a different body must never turn the old choice into a plain send.
  useLayoutEffect(() => { if (press.current) stop() }, [on, busy, adds, locked, body])
  // A thumb can arrive before the portal does. Resolve its latest position
  // against the mounted rows, without requiring a second movement.
  useLayoutEffect(() => { if (open) press.current?.highlight() }, [open])
  const begin = (e: React.PointerEvent<HTMLButtonElement>) => {
    const id = e.pointerId
    const button = e.currentTarget
    const x0 = e.clientX, y0 = e.clientY
    let x = x0, y = y0
    let opened = false, moved = false, heard = performance.now()
    let selected: Way | null = null
    const lit = () => menu.current?.querySelector<HTMLElement>('[data-over]')?.dataset['way']
    // The last of the thumb's way, and what was lit under it as it went on from each place.
    const trail = [{ x, y, t: e.timeStamp, lit: lit() }]
    const note = (x: number, y: number, t: number) => {
      trail.push({ x, y, t, lit: lit() })
      while (t - trail[1]!.t >= SETTLED_MS + ROLL_MS) trail.shift()
    }
    prepareHaptic('medium')
    const mine = (ev: Event) => !('pointerId' in ev) || (ev as PointerEvent).pointerId === id
    const release = (x: number, y: number, t: number) => {
      if (!button.isConnected) return stop()
      // The way the thumb had settled on, whatever it rolled onto as it left: the row beside it, or
      // the gap between them. Else the one it is on: a lift can report another place than the last
      // move, and a jump at the end is a cancel, never a new choice. Either way only one that was
      // seen lit is sent.
      note(x, y, t)
      const rest = trail.findLast((p) => t - p.t >= ROLL_MS)
      const settled = opened && rest && trail.every((p) => Math.hypot(p.x - rest.x, p.y - rest.y) <= (p.t > rest.t ? SLOP : SETTLED_PX))
      const on = settled ? under(rest.x, rest.y) : under(x, y) === selected ? selected : null
      const seen = settled ? trail.some((p) => p.t > rest.t && p.lit === on) : lit() === on
      const way = seen ? on : null
      const tap = !opened && !moved && Math.hypot(x - x0, y - y0) <= SLOP
      stop()
      consumed.current = !tap
      if (way) picked.current(way)
    }
    const highlight = () => {
      const now = under(x, y)
      if (now === selected) return
      selected = now
      setOver(now)
      if (now) haptic('selection')
    }
    const onMove = (ev: PointerEvent) => {
      if (!mine(ev) || !press.current) return
      heard = performance.now()
      x = ev.clientX
      y = ev.clientY
      note(x, y, ev.timeStamp)
      if (opened) return highlight()
      const dx = x - x0, dy = y - y0
      if (Math.hypot(dx, dy) > SLOP) moved = true
      // The thumb can already be on its way up as the hold takes. Down and sideways
      // still cancel. An early slide without a visible choice never counts as a tap.
      if (dy > 24 || Math.abs(dx) > Math.max(36, -dy)) stop()
    }
    const onUp = (ev: PointerEvent) => { if (mine(ev)) release(ev.clientX, ev.clientY, ev.timeStamp) }
    // A touch that ends without a pointer event of its own (an old WebKit, a lost capture).
    const onTouchEnd = (ev: TouchEvent) => {
      if (ev.touches.length) return
      const t = ev.changedTouches[0]
      release(t?.clientX ?? -1, t?.clientY ?? -1, ev.timeStamp)
    }
    const cancel = (ev: Event) => { if (mine(ev)) stop() }
    const second = (ev: Event) => { if (!mine(ev)) stop() }
    const scroll = (ev: Event) => {
      // Incoming output pins the list to the bottom behind a stationary Send.
      // A scroll away from the tail or one that moves the control still cancels.
      const at = ev.target
      if (at instanceof Node && at.contains(button)) return stop()
      if (!locked && at instanceof Element && at.matches('.messages') && at.scrollHeight - at.clientHeight - at.scrollTop > 1) stop()
    }
    const hidden = () => { if (document.visibilityState === 'hidden') stop() }
    const listen: Array<[EventTarget, string, EventListener]> = [
      [document, 'pointerdown', second],
      [document, 'pointermove', onMove as EventListener],
      [document, 'pointerup', onUp as EventListener],
      [document, 'pointercancel', cancel],
      [document, 'touchend', onTouchEnd as EventListener],
      [document, 'touchcancel', stop],
      [document, 'scroll', scroll],
      [document, 'visibilitychange', hidden],
      [window, 'blur', stop],
      [window, 'pagehide', stop],
      [window, 'vocorum:resumed', stop],
      [window, 'hashchange', stop],
      [window, 'popstate', stop],
    ]
    for (const [target, type, fn] of listen) target.addEventListener(type, fn, { capture: true, passive: true })
    // No word from the finger for this long: whatever ended the touch was not heard.
    const watchdog = window.setInterval(() => { if (performance.now() - heard > HOLD_IDLE_MS) stop() }, 1000)
    // The app's one wait for a hold (gesture.ts): the touch is the hold's from when it fires, and
    // the wait ends when another gesture has it first (a second finger, a move).
    const waited = longPress(() => {
      if (!button.isConnected) return stop()
      opened = consumed.current = true
      heard = performance.now()
      haptic('medium')
      if (!seen()) learnt()
      setOpen(button.getBoundingClientRect())
    }, { ms: locked ? LOCKED_HOLD_MS : HOLD_MS, slideFrom: button, lost: stop })
    press.current = {
      highlight,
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
          if (e.pointerType === 'mouse') { consumed.current = false; return }
          // The box keeps the caret, and the keyboard stays up.
          e.preventDefault()
          // A second finger is not a new hold.
          if (press.current || !e.isPrimary) return
          consumed.current = false
          begin(e)
        },
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
      }
    : null
  // The click after a hold is the hold's, not a send.
  const swallow = () => {
    const was = consumed.current
    consumed.current = false
    return was
  }
  // On their way out they stand as they stood: what was sent can already have changed what is offered.
  const stood = useRef<{ at: DOMRect; over: Way | null; ways: ReturnType<typeof waysFor> } | null>(null)
  if (open) stood.current = { at: open, over, ways: waysFor(busy, adds) }
  const drawn = useFades(Boolean(open), menu) && stood.current
  const gone = !open || undefined
  const shown = drawn && createPortal(
    <>
      <div className="hold-scrim" data-gone={gone} aria-hidden="true" />
      <div ref={menu} className="hold-ways" data-gone={gone} aria-hidden={gone} role="menu" aria-label="Send as" style={{ right: window.innerWidth - drawn.at.right, bottom: window.innerHeight - drawn.at.top + 10 }}>
        <span className="hold-hint">{drawn.over ? 'Let go to send' : 'Slide to choose'}</span>
        {[...drawn.ways].reverse().map((w) => (
          <div key={w.way} role="menuitem" className="hold-way" data-way={w.way} data-over={drawn.over === w.way || undefined} aria-disabled={w.off || undefined}>
            <span className="hold-way-face">
              <span className="hold-way-text">
                <span className="hold-way-label">{w.label}</span>
                <span className="hold-way-sub">{w.says}</span>
              </span>
              <span className="hold-way-icon"><Icon name={w.icon} size={20} /></span>
            </span>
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
  const tip = useRef<HTMLSpanElement>(null)
  // Send has stood there for a moment, and no finger is down: it came up during the very press of Send.
  useEffect(() => {
    if (!on || since || seen()) return
    const wait = () => window.setTimeout(() => setSince(performance.now()), HINT_AFTER_MS)
    let id = wait()
    const heard = new AbortController(), options = { capture: true, passive: true, signal: heard.signal }
    const lifted = () => { window.clearTimeout(id); id = wait() }
    window.addEventListener('pointerdown', () => window.clearTimeout(id), options)
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, lifted, options)
    return () => { window.clearTimeout(id); heard.abort() }
  }, [on, since])
  useEffect(() => {
    if (!on || !since) return
    // On performance.now(): a time sync stepping the wall clock does not cut the hint short or keep it.
    const id = window.setTimeout(() => { learnt(); setSince(0) }, Math.max(0, since + HINT_MS - performance.now()))
    return () => window.clearTimeout(id)
  }, [on, since])
  const shown = Boolean(since && on && !seen())
  return useFades(shown, tip) ? <span ref={tip} className="hold-tip" data-gone={!shown || undefined} aria-hidden="true">Hold Send for more ways</span> : null
}

/** For screen readers (and a keyboard): the other ways as buttons beside Send, unseen until focused. */
export function SpokenWays({ busy, adds, send }: { busy: boolean; adds: boolean; send: (way: Way) => void }) {
  return (
    <span className="spoken-ways">
      {waysFor(busy, adds).slice(1).filter((w) => !w.off).map((w) => (
        <button key={w.way} type="button" className="spoken-way" data-way={w.way} aria-label={w.spoken} onMouseDown={(e) => e.preventDefault()} onClick={() => send(w.way)}>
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
  return isDelivery(way) ? way : null
}
export function pickWay(channelId: string, way: Way | null) {
  if (way) localStorage.setItem(PICKED(channelId), way)
  else localStorage.removeItem(PICKED(channelId))
}

/** A computer: the ways as icon buttons at the box's right end, beside the emoji. A click sends that
 *  way. With nothing to send, a click picks the way for the thread (pressed); a click on the pressed
 *  one unpicks it. */
export function InlineWays({ busy, adds, ready, send, mode, choose }: { busy: boolean; adds: boolean; ready: boolean; send: (way: Way) => void; mode?: Way | null; choose?: (way: Way) => void }) {
  const ways = waysFor(busy, adds)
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
