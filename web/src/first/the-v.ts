// The one V of a start. The page draws it in the middle of the window before any script runs (index.html), the app goes on
// with it there (Splash in LoadingRows.tsx), and where a first screen comes next, that takes it on: from its place, as far
// drawn and as far turned as it was.

export type V = { box: DOMRect; /** How much of its line is still to draw. */ ink: number; /** In degrees. */ turn: number; opacity: number }

let left: V | null = null

/** It leaves the middle of the window. `splash` is still in the page, and what comes next is drawn in the same moment. */
export function leaveV(splash: Element) {
  const mark = splash.querySelector('.mark'), line = splash.querySelector('.mark-v')
  if (!mark || !line) return
  const { transform, opacity, visibility } = getComputedStyle(mark)
  if (visibility === 'hidden') return
  const { m11, m13 } = new DOMMatrix(transform)
  left = { box: mark.parentElement!.getBoundingClientRect(), ink: parseFloat(getComputedStyle(line).strokeDashoffset) || 0, turn: ((Math.atan2(-m13, m11) * 180) / Math.PI + 360) % 360, opacity: Number(opacity) }
  queueMicrotask(() => { left = null })
}

/** The V that just left, for the one that takes it on. */
export function takeV() {
  const v = left
  left = null
  return v
}
