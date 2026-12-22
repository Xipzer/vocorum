// Undo beside what was just removed: it stays 8 seconds, and as long as the pointer is on it or the focus in it,
// as the app's notices do (notices.tsx): it never goes from under his hand.

import { useEffect, useRef, useState, type FocusEvent, type PointerEvent } from 'react'

export const OFFER_MS = 8000

/** `offer`: what is offered now, a new one starting its time again. The result goes on the element that shows it. */
export function useOffer(offer: unknown, end: () => void) {
  const on = useRef({ pointer: false, focus: false })
  const [held, setHeld] = useState(false)
  const holds = (by: 'pointer' | 'focus', now: boolean) => { on.current[by] = now; setHeld(on.current.pointer || on.current.focus) }
  useEffect(() => {
    // Gone from under the pointer (pressed), it says no goodbye.
    if (!offer) { on.current = { pointer: false, focus: false }; return setHeld(false) }
    if (held) return
    const timer = window.setTimeout(end, OFFER_MS)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer, held])
  return {
    onPointerEnter: (e: PointerEvent) => { if (e.pointerType === 'mouse') holds('pointer', true) },
    onPointerLeave: () => holds('pointer', false),
    onFocus: () => holds('focus', true),
    onBlur: (e: FocusEvent) => { if (!e.currentTarget.contains(e.relatedTarget)) holds('focus', false) },
  }
}
