// What the window is like: one hook for a media query, and the phone layout's breakpoint.

import { useEffect, useState } from 'react'

export const PHONE = '(max-width: 767px)'
export const isPhone = () => window.matchMedia(PHONE).matches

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
