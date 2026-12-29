// A word still under way (Japanese, Chinese, Korean) is his too when he presses Send or Run: it is taken as it stands, and
// goes with the rest.

import { useLayoutEffect, useState } from 'react'

/** `act` with the word in the draft. What comes back is asked first: whether a word was under way, and the act now waits for it. */
export function useWordFirst<A extends unknown[]>(act: (...args: A) => unknown) {
  const [waits, setWaits] = useState<A | null>(null)
  useLayoutEffect(() => {
    if (!waits) return
    setWaits(null)
    void act(...waits)
  }, [waits])
  return (...args: A): boolean => {
    const el = document.activeElement
    if (!(el instanceof HTMLTextAreaElement)) return false
    const under = () => el.dataset['composing'] !== undefined
    if (!under()) return false
    // The browser ends a composition as its field is left. Taken up again at once, the keyboard stays where it is.
    el.blur()
    el.focus({ preventScroll: true })
    if (!under()) setWaits(args)
    return true
  }
}
