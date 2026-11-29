// Every dialog's shell: the dimmed layer, the card, its title and its close. A click outside
// or Esc closes the one on top, wherever the focus is. What happens inside stays inside:
// a dialog opened from a message never scrolls, keys or right-clicks the chat behind it.

import { useEffect, useRef, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons.tsx'
import { leave } from './text.ts'

const contain = (e: SyntheticEvent) => e.stopPropagation()
const contained = { onKeyDown: contain, onWheel: contain, onTouchStart: contain, onTouchMove: contain, onPointerDown: contain, onMouseDown: contain, onClick: contain, onContextMenu: contain }

export function Dialog({ title, label, className = '', grab = false, onClose, onSubmit, children }: {
  title: ReactNode
  /** What assistive tech calls it, when the title is not a plain name for it. */
  label?: string
  className?: string
  /** The phone sheet's grab bar. */
  grab?: boolean
  onClose: () => void
  /** With it the card is a form; it is handed the animated close. */
  onSubmit?: (close: () => void) => void
  children: ReactNode | ((close: () => void) => ReactNode)
}) {
  const overlay = useRef<HTMLDivElement>(null)
  const done = useRef(onClose)
  done.current = onClose
  const close = () => leave(overlay.current, () => done.current())
  useEffect(() => {
    const from = document.activeElement
    // Heard first, so Esc works with the focus anywhere; a menu open over the dialog keeps it.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.sheet-layer') || [...document.querySelectorAll('.overlay')].at(-1) !== overlay.current) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const Card = onSubmit ? 'form' : 'div'
  return createPortal(
    <div ref={overlay} className="overlay" {...contained} onMouseDown={(e) => (e.stopPropagation(), e.target === e.currentTarget && close())}>
      <Card className={`modal ${className}`.trimEnd()} role="dialog" aria-modal="true" aria-label={label ?? (typeof title === 'string' ? title : undefined)} onSubmit={onSubmit && ((e) => (e.preventDefault(), onSubmit(close)))}>
        {grab && <div className="grab" />}
        <div className="modal-header">
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={close} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </div>
        {typeof children === 'function' ? children(close) : children}
      </Card>
    </div>,
    document.body,
  )
}
