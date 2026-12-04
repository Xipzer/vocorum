// What the window is like: one hook for a media query, and the phone layout's breakpoint.

import { useEffect, useState } from 'react'

export const PHONE = '(max-width: 767px)'
export const isPhone = () => window.matchMedia(PHONE).matches
/** A desktop, as Discord's desktop app is one: the wide layout and not a touch-first device. An
 *  iPad is wide but touch-first, so it is not (Discord's iPad app keeps its Send button). The same
 *  rule for CSS is `html[data-desktop]` (markDesktop, from main.tsx). */
export const DESKTOP = '(min-width: 768px) and (pointer: fine)'
export const isDesktop = () => window.matchMedia(DESKTOP).matches
export const useDesktop = () => useMediaQuery(DESKTOP)
/** Keeps `html[data-desktop]` in step with DESKTOP, for stylesheets. */
export function markDesktop() {
  const media = window.matchMedia(DESKTOP)
  const mark = () => document.documentElement.toggleAttribute('data-desktop', media.matches)
  mark()
  media.addEventListener('change', mark)
}

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const change = () => setMatches(media.matches)
    change()
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [query])
  return matches
}
