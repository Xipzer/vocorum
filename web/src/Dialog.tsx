// The one dialog shell. A dimmed overlay and a card with a name: focus moves in when it
// opens, Tab stays inside, the app behind is inert, Escape (through the layer stack) or a
// press on the overlay closes it with Discord's exit, and focus goes back to what opened it.
// What happens inside stays inside: a dialog opened from a message never scrolls, keys or
// right-clicks the chat behind it (React hands a portal's events to the component that drew it).
// Back closes it too, as it closes every layer that takes Back. On a phone, where it is a sheet
// with a grab bar and no X, a pull down puts it away as every phone sheet's (sheet-move.ts).

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { SheetDismiss } from './SheetDismiss.tsx'
import { cardGrows } from './card-grows.ts'
import { swallowRelease } from './gesture.ts'
import { tabbable, useBackEntry, useModal } from './layers.ts'
import { answersWith, pressOnce } from './own-press.ts'
import { pullsAway } from './sheet-move.ts'
import { leave } from './text.ts'
import { isPhone } from './viewport.ts'
import { fits } from './window-fits.ts'

const contain = (e: SyntheticEvent) => e.stopPropagation()
// The app's own chords (Ctrl+K, Ctrl+/) still pass: they open and close dialogs. A held Enter sends no
// form (own-press.ts): the key that opened the dialog, still down when the focus is in its first field,
// never sends it as it stands. (Its buttons, as every control, take no repeat at all.)
const containKey = (e: React.KeyboardEvent) => { pressOnce(e); if (!(e.ctrlKey || e.metaKey)) e.stopPropagation() }
const contained = { onKeyDown: containKey, onWheel: contain, onTouchStart: contain, onTouchMove: contain, onPointerDown: contain, onClick: contain, onContextMenu: contain }

// One dialog in the place of another, in the same moment (what a list brought, what a form led to): to him it is one whose
// words change. Made anew, the first went in one frame and the next came in again, the dark behind it too. So the next goes on
// from where that stands, also on its way in, and from its height.
let stood: { way: string; height: number; /** When what still brought it in began. */ began: Map<string, Animation['startTime']> } | null = null
const waysIn = (card: HTMLElement) => card.parentElement!.getAnimations({ subtree: true }).filter((run): run is CSSAnimation => 'animationName' in run && [card, card.parentElement].includes((run.effect as KeyframeEffect).target as HTMLElement))
function makesWay(card: HTMLElement) {
  if (card.closest('[data-leaving]')) return
  stood = { way: getComputedStyle(card).animationName, height: card.offsetHeight, began: new Map(waysIn(card).map((run) => [run.animationName, run.startTime])) }
  queueMicrotask(() => { stood = null })
}
/** In another one's place: the height that had. */
function goesOn(card: HTMLElement) {
  if (!stood || stood.way !== getComputedStyle(card).animationName) return
  for (const run of waysIn(card)) {
    const began = stood.began.get(run.animationName)
    if (began === undefined) run.finish()
    else if (began !== null) run.startTime = began
  }
  return stood.height
}

type Part = ReactNode | ((close: () => void) => ReactNode)
const part = (p: Part, close: () => void) => (typeof p === 'function' ? p(close) : p)

// A form and a plain card are two elements, and what a dialog does with its card (its height, a pull, the focus) begins with it.
/** One dialog: a card over the app, and with `onSubmit` a form. */
export const Dialog = (props: Parameters<typeof OneDialog>[0]) => <OneDialog key={props.onSubmit ? 'form' : 'card'} {...props} />

function OneDialog({ title, heading, sub, className, layer, bare, grab = true, exit = 100, gone = false, light, onClose, onSubmit, onEnter, footer, children }: {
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
  /** The phone sheet's grab bar. */
  grab?: boolean
  /** How long the exit runs, in ms; 0 closes on the same frame. */
  exit?: number
  /** Nothing in it is lost with it: it goes for what a shortcut opens (layers.ts pastMenus). */
  light?: boolean
  /** What it asks or shows is over, answered on another device say: it goes by itself, with its exit. */
  gone?: boolean
  /** `away`: left by Escape, Back, a pull down, a press beside it or its cross, which happens by mistake too, and not by a
   *  button of its own: a form keeps what was typed for the next time (kept.ts). */
  onClose: (away: boolean) => void
  /** Makes the card a form. `close` leaves with the exit; `onClose` itself is at once. */
  onSubmit?: (close: () => void) => void
  /** A question: the focus starts on the card, and a new Enter there answers it. */
  onEnter?: (card: HTMLElement) => void
  footer?: Part
  children: Part
}) {
  const [since] = useState(() => performance.now())
  const overlay = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLElement>(null)
  // Opened from a sheet that stays, it stands over it, and one opened from there over that, whether the sheet is
  // still there or not. A list it opens itself comes later and is over both.
  const [over] = useState(() => Boolean(document.querySelector(':is(.sheet-layer, .overlay.over-sheet):not([data-leaving])')))
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const shut = (away: boolean) => {
    if (!exit) return onClose(away)
    // The app behind is usable, and focus back in it, as soon as the dialog starts to leave.
    modal.release()
    leave(overlay.current, () => onClose(away), exit, isPhone(), modal.again, modal.waits)
  }
  const close = () => shut(false), goAway = () => shut(true)
  useEffect(() => { if (gone) close() }, [gone])
  const modal = useModal(card, goAway, { hold: true, layer: overlay, ...(light && { light: (then) => { goAway(); window.setTimeout(then, exit) } }) })
  // Back closes it, and it alone when it is over another layer (layers.ts).
  useBackEntry(true, goAway)
  // Its grab bar is a promise: a pull down takes it away.
  const pulls = grab && !bare
  useEffect(() => {
    const el = card.current
    if (!pulls || !el) return
    return pullsAway(el, {
      may: () => isPhone() && modal.top(),
      dim: () => overlay.current && { el: overlay.current, part: '::before' },
      layer: () => overlay.current,
      goes: () => modal.release(),
      gone: () => onCloseRef.current(true),
      stays: modal.again,
      waits: modal.waits,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pulls])
  useLayoutEffect(() => {
    const el = card.current
    if (!el) return
    const from = goesOn(el), still = bare ? undefined : cardGrows(el, undefined, from)
    return () => { makesWay(el); still?.() }
  }, [bare])
  // Focus starts inside: a field that asked for it, else the first control (a phone gets the
  // card itself, so the keyboard stays down until a field is tapped).
  useLayoutEffect(() => {
    const el = card.current
    if (!el || el.contains(document.activeElement)) return
    const first = tabbable(el).find((c) => !c.closest('.modal-header'))
    const field = first?.matches('input, textarea, select')
    ;(first && !(field ? fits('(pointer: coarse)') : onEnter) ? first : el).focus({ preventScroll: true })
  }, [])
  const Card = onSubmit ? 'form' : 'div'
  return createPortal(
    <div ref={overlay} className={`overlay${over ? ' over-sheet' : ''}${layer ? ` ${layer}` : ''}`} {...contained} onMouseDown={(e) => (e.stopPropagation(), e.target === e.currentTarget && (swallowRelease(), goAway()))}>
      <Card
        ref={card as React.RefObject<HTMLFormElement & HTMLDivElement>}
        className={bare ? className : `modal${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={onEnter && ((e: ReactKeyboardEvent<HTMLElement>) => { if (answersWith(e, since)) { e.preventDefault(); onEnter(e.currentTarget) } })}
        onSubmit={onSubmit && ((e) => (e.preventDefault(), onSubmit(close)))}
      >
        {bare ? part(children, close) : (
          <>
            {grab && <div className="grab" />}
            <div className="modal-header">
              <h2 dir="auto">{heading ?? title}</h2>
              <SheetDismiss mode="modal" onClick={goAway} label="Close" />
            </div>
            {sub && <p className="modal-sub">{sub}</p>}
            <div className="modal-body">{part(children, close)}</div>
            {footer && <div className="modal-footer">{part(footer, close)}</div>}
          </>
        )}
      </Card>
    </div>,
    document.body,
  )
}
