// A sheet that scrolls keeps what he was reading in place when its width changes (a phone turned, a
// window resized): the row at its top, as far into it. Its rows wrap anew at another width, and on
// its side a phone draws the sheet another way, so the same scrollTop showed other rows, or the top
// (his profile came back at its top after a turn and back).

import { listen } from './perf.ts'
import { offTop } from './scroller.ts'

// What is laid out apart from the rows (a head that stays at the top, the close for a screen reader)
// is not a place in what he reads.
const pinned = (row: Element, sheet: HTMLElement) => {
  for (let at: Element | null = row; at && at !== sheet; at = at.parentElement) {
    const position = getComputedStyle(at).position
    if (position === 'sticky' || position === 'fixed' || position === 'absolute') return true
  }
  return false
}

/** Keeps `el`'s place by row across width changes; returns its stop. */
export function keepPlace(el: HTMLElement): () => void {
  let size = [el.clientWidth, el.clientHeight]
  let held: { row: Element; share: number } | null = null
  // A scroll the keeping made (or the browser clamped it to) is not his: it notes nothing.
  let placed: number | null = null
  // What is at its top edge: the innermost box there, across the sheet (a gap between two columns
  // is no place), not what stays in place over the rows.
  const note = () => {
    held = null
    if (!offTop(el)) return
    const box = el.getBoundingClientRect()
    for (const x of [0.5, 0.25, 0.75]) {
      const row = document.elementsFromPoint(box.left + box.width * x, box.top + 1).find((at) => at !== el && el.contains(at) && !pinned(at, el))
      const r = row?.getBoundingClientRect()
      if (row && r && r.height > 0) return void (held = { row, share: (box.top - r.top) / r.height })
    }
  }
  const resized = () => {
    const now = [el.clientWidth, el.clientHeight]
    if (now[0] === size[0] && now[1] === size[1]) return false
    const across = now[0] !== size[0]
    size = now
    if (!now[0] || !now[1] || !across || !held?.row.isConnected || !el.contains(held.row)) return true
    const r = held.row.getBoundingClientRect()
    el.scrollTop += r.top + held.share * r.height - el.getBoundingClientRect().top
    placed = el.scrollTop
    return true
  }
  // Noted once a frame, however many scroll events it brings.
  let frame = 0
  const scrolled = () => {
    if (resized()) return
    if (placed !== null && Math.abs(el.scrollTop - placed) < 1) return
    placed = null
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; note() })
  }
  note()
  const observer = new ResizeObserver(() => { resized() })
  observer.observe(el)
  const unlisten = listen(el, 'scroll', scrolled, { passive: true })
  return () => {
    cancelAnimationFrame(frame)
    observer.disconnect()
    unlisten()
  }
}
