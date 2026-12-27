// A row that scrolls sideways: the pictures over the box, a command's options.
import { listen } from './perf.ts'

/** The row fades out at an end only while more of it lies past that end (composer.css). `mark` looks again: its content is
 *  another one now. */
export function fadeEnds(row: HTMLElement) {
  const mark = () => {
    const more = [row.scrollLeft > 1 && 'start', row.scrollLeft + row.clientWidth < row.scrollWidth - 1 && 'end'].filter(Boolean).join(' ')
    if (row.dataset['more'] !== more) row.dataset['more'] = more
  }
  mark()
  const watch = new ResizeObserver(mark)
  watch.observe(row)
  const offScroll = listen(row, 'scroll', mark, { passive: true })
  return { mark, stop: () => { watch.disconnect(); offScroll() } }
}

/** A mouse wheel over the row travels along it. Leave horizontal gestures, zoom and both ends to the browser. React's wheel
 *  listener is passive. */
export function wheelAlong(row: HTMLElement | null) {
  if (!row) return
  return listen(row, 'wheel', e => {
    if (!e.cancelable || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.deltaX || e.deltaZ || !e.deltaY) return
    if (row.scrollWidth <= row.clientWidth) return
    const unit = e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? row.clientWidth
      : e.deltaMode === WheelEvent.DOM_DELTA_LINE ? parseFloat(getComputedStyle(row).lineHeight) || 16 : 1
    const before = row.scrollLeft
    row.scrollLeft += e.deltaY * unit
    if (row.scrollLeft !== before) e.preventDefault()
  }, { passive: false })
}
