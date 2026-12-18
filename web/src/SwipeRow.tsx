import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { followTouch, SLOP } from './gesture.ts'
import { Icon } from './icons.tsx'
import { useLayer } from './layers.ts'
import { handling } from './perf.ts'
import { useDesktop } from './viewport.ts'

type SwipeRowProps = { children: ReactNode; actions: ReactNode; label: string; disabled?: boolean; className?: string; reveal?: boolean }

// One copy of the caller's controls. Disabled means no slide (e.g. an editor
// with inline Save/Cancel). Mark custom drag handles with data-swipe="off".
export function SwipeRow({ children, actions, label, disabled, className, reveal }: SwipeRowProps) {
  const desktop = useDesktop()
  const slide = !desktop && !disabled && Boolean(actions)
  const id = useId()
  const row = useRef<HTMLDivElement>(null)
  const rail = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const cancel = useRef<() => void>(undefined)
  const moved = useRef(false)
  const [shown, setShown] = useState(false)
  const open = slide && shown
  const close = () => {
    cancel.current?.()
    if (rail.current?.contains(document.activeElement)) toggle.current?.focus({ preventScroll: true })
    setShown(false)
  }
  useLayer(open, close)
  useLayoutEffect(() => {
    if (!slide) setShown(false)
    return () => cancel.current?.()
  }, [slide])
  useLayoutEffect(() => {
    if (!open) return
    const el = row.current!, buttons = rail.current!
    const size = () => el.style.setProperty('--swipe-width', `${buttons.offsetWidth}px`)
    size()
    const resize = new ResizeObserver(size)
    resize.observe(buttons)
    const outside = (e: Event) => { if (!el.contains(e.target as Node)) close() }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('click', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      resize.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('click', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [open])

  const start = (e: React.TouchEvent<HTMLDivElement>) => {
    const el = e.currentTarget, target = e.target as Element
    if (!slide || e.touches.length !== 1 || !el.contains(target) || target.closest('.swipe-row') !== el) return
    const first = e.touches[0]!
    // Give both screen edges to navigation. Inputs, reordering and native
    // scrolling keep their gestures. A tappable row itself may still slide.
    if (first.clientX < 24 || first.clientX > innerWidth - 24) return
    const own = target.closest('input,textarea,select,[contenteditable],[draggable=true],[role=slider],[data-swipe=off],[data-drag-handle]')
    if (own && el.contains(own)) return
    if (rail.current!.contains(target) && rail.current!.scrollWidth > rail.current!.clientWidth) return
    e.stopPropagation()
    const width = rail.current!.offsetWidth
    let distance = 0, horizontal = false
    const clear = () => {
      delete el.dataset.dragging
      el.style.removeProperty('--swipe-offset')
      cancel.current = undefined
    }
    const stop = followTouch(e.nativeEvent, {
      move(m) {
        const t = m.touches[0]!
        const x = first.clientX - t.clientX, y = first.clientY - t.clientY
        if (!horizontal) {
          if (Math.hypot(x, y) < SLOP) return
          if (Math.abs(x) < 1.4 * Math.abs(y)) return open && reveal ? close() : cancel.current?.()
          if (!open && x < 0) return cancel.current?.()
          horizontal = moved.current = true
          el.dataset.dragging = ''
        }
        if (m.cancelable) m.preventDefault()
        distance = x
        el.style.setProperty('--swipe-offset', `${Math.max(0, Math.min(width, (open ? width : 0) + x))}px`)
      },
      end(at) {
        clear()
        // Only a lift commits. A pinch, interruption or cancellation rolls back.
        if (!horizontal || !('type' in at) || at.type !== 'touchend') return
        const threshold = Math.min(44, Math.max(22, width * 0.4))
        if (distance >= threshold) setShown(true)
        else if (distance <= -threshold) close()
      },
    })
    cancel.current = () => { stop(); clear() }
  }

  return <div ref={row} className={`swipe-row${className ? ` ${className}` : ''}`} data-slide={slide || undefined} data-open={open || undefined} data-reveal={slide && reveal || undefined}
    onTouchStart={handling('touchstart', start)} onPointerDownCapture={() => { moved.current = false }} onClickCapture={e => {
      // The compatibility click following a drag is never a tap on the row
      // or the button now under the finger. A fresh press is usable at once.
      if (moved.current && e.detail) { e.preventDefault(); e.stopPropagation(); return }
      if (open && reveal && (e.target as Element).closest('.swipe-row-content')) {
        e.preventDefault(); e.stopPropagation(); close()
      }
    }}>
    <div className="swipe-row-face">
      <div className="swipe-row-content">{children}</div>
      {slide && <button ref={toggle} type="button" className="icon-button swipe-row-toggle" aria-label={`Actions for ${label}`} aria-expanded={open} aria-controls={id}
        onClick={e => { e.stopPropagation(); if (open) close(); else setShown(true) }}>
        <Icon name={open ? 'chevron' : 'more'} size={20} />
      </button>}
    </div>
    {/* Closing a reveal also retires any outstanding confirmation. */}
    <div id={id} ref={rail} className="swipe-row-actions" role="group" aria-label={label} inert={slide && !open} aria-hidden={slide && !open || undefined}>
      <Fragment key={reveal && open ? 'shown' : 'rest'}>{actions}</Fragment>
    </div>
  </div>
}
