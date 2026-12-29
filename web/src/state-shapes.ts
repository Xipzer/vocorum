import { useSyncExternalStore } from 'react'
import { fits } from './window-fits.ts'
import { fromOtherWindow } from './other-window.ts'
// A state is told by its colour, and for eyes that mix colours up by a shape as well: html[data-shapes] for the stylesheet
// (state-shapes.css), set here and before the first paint by public/theme.js. Asked for by the switch in Accessibility (kept on
// this device), or by a system that is asked for more contrast.

const KEY = 'state-shapes'
const QUERY = '(prefers-contrast: more), (forced-colors: active)'
const listeners = new Set<() => void>()

export const shapesChosen = () => localStorage.getItem(KEY) === 'on'
const shapes = () => shapesChosen() || fits(QUERY)
const heard = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l) }
export const useShapes = () => useSyncExternalStore(heard, shapes)

export function setShapes(on: boolean) {
  if (on) localStorage.setItem(KEY, 'on')
  else localStorage.removeItem(KEY)
  apply()
}

function apply() {
  document.documentElement.toggleAttribute('data-shapes', shapes())
  for (const l of listeners) l()
}

if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia(QUERY).addEventListener('change', apply)
  fromOtherWindow([KEY], apply)
  apply()
}
