// The one V of a start. The page draws it in the middle of the window before any script runs (index.html), the app goes on
// with it there (Splash in LoadingRows.tsx), and where a first screen comes next, that takes it on: from its place, as far
// drawn and as far turned as it was.

export type V = { box: DOMRect; /** How much of its line is still to draw. */ ink: number; /** In degrees. */ turn: number; opacity: number }

let left: V | null = null

/** It leaves the middle of the window. `splash` is still in the page, and what comes next is drawn in the same moment. */
export function leaveV(splash: Element) {
  const mark = splash.querySelector('.mark')
  if (!mark) return
  const { transform, opacity, visibility } = getComputedStyle(mark)
  if (visibility === 'hidden') return
  const { m11, m13 } = new DOMMatrix(transform)
  // Each arm is half of the line, and its cut has 30 % of the mark's width to go along it (36-loading.css).
  const ink = [...mark.querySelectorAll('.mark-arm')].reduce((all, arm) => all + 26 * Math.min(1, Math.abs(parseFloat(getComputedStyle(arm).translate) || 0) / 30), 0)
  left = { box: mark.parentElement!.getBoundingClientRect(), ink, turn: ((Math.atan2(-m13, m11) * 180) / Math.PI + 360) % 360, opacity: Number(opacity) }
  queueMicrotask(() => { left = null })
}

/** The V that just left, for the one that takes it on. */
export function takeV() {
  const v = left
  left = null
  return v
}
