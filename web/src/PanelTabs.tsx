import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { haptic } from './haptics.ts'
import { useLineGlide } from './line-glide.ts'

// A panel's tabs, as Discord's: the words, and under the chosen one a line that slides to the next
// (on the compositor; at once with reduced motion). Arrow keys, Home and End move between them.
/** Scrolls a strip of tabs (or the scroller it is in) just enough that its chosen tab is wholly in view. */
export function revealTab(strip: HTMLElement) {
  const on = strip.querySelector<HTMLElement>('[aria-selected="true"], .tab.on')
  for (let el = on?.parentElement; on && el && el !== strip.parentElement; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth) continue
    // With the strip's own room beside it: flush at the edge it looks cut off, and as if nothing came after it.
    // Where it stands in the strip, not where it is drawn: it may be on its way there (line-glide.ts).
    let left = 0
    for (let at: Element | null = on; at instanceof HTMLElement && at !== el; at = at.offsetParent) {
      left += at.offsetLeft
      if (at.offsetParent === el.offsetParent) { left -= el.offsetLeft; break }
    }
    const room = parseFloat(getComputedStyle(el).paddingInlineStart) || 0
    if (left - room < el.scrollLeft) el.scrollLeft = left - room
    else if (left + on.offsetWidth + room > el.scrollLeft + el.clientWidth) el.scrollLeft = left + on.offsetWidth + room - el.clientWidth
    return
  }
}

/** One of a few, a word each, the chosen one in the accent over a line that slides to the next: the tabs of a page, and with
 *  `inner` a choice within one, which is smaller and has no rule under its row. `radio` is an inner one that sets something
 *  instead of showing a page. Every such choice is this one (tests/one-choice.test.ts). */
export function PanelTabs<T extends string | number>({ tabs, value, onChange, label, instant = false, radio = false, inner = radio, disabled = false }: { tabs: readonly { id: T; label: ReactNode }[]; value: T; onChange: (id: T) => void; label: string; instant?: boolean; radio?: boolean; inner?: boolean; disabled?: boolean }) {
  const list = useRef<HTMLSpanElement>(null)
  const [placed, setPlaced] = useState(false)
  useLayoutEffect(() => { if (list.current) revealTab(list.current) }, [value, tabs.length])
  // A count that comes or goes, or gets wider, moves the tabs beside it on to their new places.
  useLineGlide(list, '.tab')
  useLayoutEffect(() => {
    if (instant) return
    const el = list.current
    const on = el?.querySelector<HTMLElement>('.tab.on')
    if (!el || !on) return setPlaced(false)
    const place = () => {
      // Measure both before writing either. A layout read between writes starts a
      // slide at the old width, then cancels it to start another at the new width.
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = on, up = el.clientHeight - offsetTop - offsetHeight
      el.style.setProperty('--beam-x', `${offsetLeft}px`)
      el.style.setProperty('--beam-w', `${offsetWidth}`)
      // Up from the foot, where the words take more than one line.
      el.style.setProperty('--beam-y', `${-up}px`)
    }
    place()
    setPlaced(true)
    const observer = new ResizeObserver(place)
    // The row too: its gaps follow the window, and move a tab that keeps its own width.
    for (const part of [el, ...el.querySelectorAll('.tab')]) observer.observe(part)
    return () => observer.disconnect()
  }, [value, tabs.length, instant])
  const key = (e: React.KeyboardEvent, i: number) => {
    const next = e.key === 'ArrowRight' || (radio && e.key === 'ArrowDown') ? i + 1 : e.key === 'ArrowLeft' || (radio && e.key === 'ArrowUp') ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null
    if (next === null) return
    e.preventDefault()
    const t = tabs[(next + tabs.length) % tabs.length]!
    onChange(t.id)
    list.current?.querySelectorAll<HTMLElement>('.tab')[tabs.indexOf(t)]?.focus()
  }
  return (
    <span ref={list} className={`panel-tabs${inner ? ' inner' : ''}`} role={radio ? 'radiogroup' : 'tablist'} aria-label={label} data-instant={instant || undefined} data-placed={(!instant && placed) || undefined}>
      {tabs.map((t, i) => (
        <button key={t.id} type="button" role={radio ? 'radio' : 'tab'} aria-selected={radio ? undefined : value === t.id} aria-checked={radio ? value === t.id : undefined} disabled={disabled} tabIndex={value === t.id || (!i && !tabs.some((o) => o.id === value)) ? 0 : -1} className={`tab${value === t.id ? ' on' : ''}`} onClick={() => { if (radio && value !== t.id) haptic('selection'); onChange(t.id) }} onKeyDown={(e) => key(e, i)}>
          {t.label}
          <i className="reach" aria-hidden="true" />
        </button>
      ))}
      {!instant && <i className="panel-tab-beam" aria-hidden="true" />}
    </span>
  )
}
