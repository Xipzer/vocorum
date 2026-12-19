// The one dialog shell. A dimmed overlay and a card with a name: focus moves in when it
// opens, Tab stays inside, the app behind is inert, Escape (through the layer stack) or a
// press on the overlay closes it with Discord's exit, and focus goes back to what opened it.
// What happens inside stays inside: a dialog opened from a message never scrolls, keys or
// right-clicks the chat behind it (React hands a portal's events to the component that drew it).
// Back closes it too, as it closes every layer that takes Back. On a phone, where it is a sheet
// with a grab bar and no X, a pull down puts it away as every phone sheet's (drawerPull).

import { useEffect, useLayoutEffect, useRef, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { SheetDismiss } from './SheetDismiss.tsx'
import { completesSwipe, drawerPull } from './gesture.ts'
import { tabbable, useBackEntry, useModal } from './layers.ts'
import { pressOnce } from './own-press.ts'
import { leave, motion } from './text.ts'
import { isPhone } from './viewport.ts'

const contain = (e: SyntheticEvent) => e.stopPropagation()
// The app's own chords (Ctrl+K, Ctrl+/) still pass: they open and close dialogs. A held Enter or Space
// presses nothing in a dialog (own-press.ts): the key that opened it, still down when the focus is in
// its first field, never sends the form as it stands, and no button of it is pressed again and again.
const containKey = (e: React.KeyboardEvent) => { pressOnce(e); if (!(e.ctrlKey || e.metaKey)) e.stopPropagation() }
const contained = { onKeyDown: containKey, onWheel: contain, onTouchStart: contain, onTouchMove: contain, onPointerDown: contain, onClick: contain, onContextMenu: contain }

type Part = ReactNode | ((close: () => void) => ReactNode)
const part = (p: Part, close: () => void) => (typeof p === 'function' ? p(close) : p)

export function Dialog({ title, heading, sub, className, layer, bare, flat, grab = true, exit = 100, onClose, onSubmit, footer, children }: {
  /** The dialog's name, and its heading unless `heading` gives another. */
  title: string
  heading?: ReactNode
  sub?: string
  /** Added to `modal`. With `bare` it is the card's whole class. */
  className?: string
  /** Added to the overlay. */
  layer?: string
  /** The card is the caller's own markup: no header, body or footer. */
  bare?: boolean
  /** The children lay themselves out, in place of the scrolling body. */
  flat?: boolean
  /** The phone sheet's grab bar. */
  grab?: boolean
  /** How long the exit runs, in ms; 0 closes on the same frame. */
  exit?: number
  onClose: () => void
  /** Makes the card a form. `close` leaves with the exit; `onClose` itself is at once. */
  onSubmit?: (close: () => void) => void
  footer?: Part
  children: Part
}) {
  const overlay = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const close = () => {
    if (!exit) return onClose()
    // The app behind is usable, and focus back in it, as soon as the dialog starts to leave.
    modal.release()
    leave(overlay.current, onClose, exit)
  }
  const modal = useModal(card, close, { hold: true, layer: overlay })
  // Back closes it, and it alone when it is over another layer (layers.ts).
  useBackEntry(true, close)
  // Its grab bar is a promise: a pull down far enough, or a flick, takes it away; a short one springs
  // back. With motion reduced it is gone, or back, at once.
  const pulls = grab && !bare
  useEffect(() => {
    const el = card.current
    if (!pulls || !el) return
    let leaving = false
    return drawerPull(el, () => !leaving && isPhone() && modal.top() ? {
      returning: el.getAnimations().find((a) => a.id === 'dialog-return'),
      move(dy) { if (motion() !== 'auto') el.style.transform = `translateY(${Math.max(0, dy)}px)` },
      end(dy, velocity, cancelled) {
        el.style.transform = ''
        const h = el.offsetHeight || 1
        const gone = completesSwipe(cancelled, velocity, dy > h / 4)
        const still = motion() === 'auto'
        const run = el.animate([{ transform: `translateY(${Math.max(0, dy)}px)` }, { transform: gone ? `translateY(${h}px)` : 'translateY(0)' }], { duration: still ? 0 : gone ? Math.max(120, 217 * (1 - dy / h)) : 250, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' })
        if (gone) leaving = true
        else run.id = 'dialog-return'
        void run.finished.then(() => {
          if (!gone) return run.cancel()
          modal.release()
          onCloseRef.current()
        }, () => {})
      },
    } : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pulls])
  // Focus starts inside: a field that asked for it, else the first control (a phone gets the
  // card itself, so the keyboard stays down until a field is tapped).
  useLayoutEffect(() => {
    const el = card.current
    if (!el || el.contains(document.activeElement)) return
    const first = tabbable(el).find((c) => !c.closest('.modal-header'))
    const typing = first?.matches('input, textarea, select') && window.matchMedia('(pointer: coarse)').matches
    ;(first && !typing ? first : el).focus({ preventScroll: true })
  }, [])
  const Card = onSubmit ? 'form' : 'div'
  return createPortal(
    <div ref={overlay} className={`overlay${layer ? ` ${layer}` : ''}`} {...contained} onMouseDown={(e) => (e.stopPropagation(), e.target === e.currentTarget && close())}>
      <Card
        ref={card as React.RefObject<HTMLFormElement & HTMLDivElement>}
        className={bare ? className : `modal${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onSubmit={onSubmit && ((e) => (e.preventDefault(), onSubmit(close)))}
      >
        {bare ? part(children, close) : (
          <>
            {grab && <div className="grab" />}
            <div className="modal-header">
              <h2>{heading ?? title}</h2>
              <SheetDismiss mode="modal" onClick={close} label="Close" />
            </div>
            {sub && <p className="modal-sub">{sub}</p>}
            {flat ? part(children, close) : <div className="modal-body">{part(children, close)}</div>}
            {footer && <div className="modal-footer">{part(footer, close)}</div>}
          </>
        )}
      </Card>
    </div>,
    document.body,
  )
}
