// Rows he puts in order where a row has no room for arrows (Settings on a phone: channels, roles): one is held and dragged
// with a finger, dragged with a mouse, or goes one place at a time by its menu or with Control+Shift and an arrow. As in
// the rail (rail-drag.ts) what he drags is under his finger, its place stays as an empty row, and a line shows where it
// would land; nothing else moves until it is let go.

import { useEffect, useLayoutEffect, useRef, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { haptic } from './haptics.ts'
import { useLift, type Carry } from './lift.ts'
import { reducedMotion } from './motion.ts'
import { GLIDE, restTop } from './rows-glide.ts'
import { putRight, scrollerOf } from './scroller.ts'
import { usePress, type SheetAction } from './Sheet.tsx'
import { isMac, modOf } from './shortcut-keys.ts'

/** One it can stand beside. `whole`: with all that is under it (a category); `into`: only first in it. */
export type Stop = { of: string; whole?: boolean; into?: boolean }
/** Where it would land. */
export type Beside = { of: string; side: 'before' | 'after' | 'in' }

// How far the line keeps from the ends of a row, and how far two categories stand apart.
const EDGE = 16, GAP = 16

const rowOf = (list: Element, id: string) => list.querySelector<HTMLElement>(`[data-row="${id}"]`)
const boxOf = (list: Element, { of, whole }: Stop) => (whole ? list.querySelector<HTMLElement>(`[data-rows="${of}"]`) : rowOf(list, of))

/** `stops`: what this one can stand beside, itself among them: over its own place it stays, and with no other it is not taken along. */
export function useRowOrder(list: RefObject<HTMLElement | null>, given: {
  on: boolean; stops: (id: string) => Stop[]; onLift: () => void; onPlace: (id: string, place: Beside) => void; onStep: (id: string, by: -1 | 1) => void
}) {
  const now = useRef(given)
  useLayoutEffect(() => { now.current = given })
  // The list is left while one is on its way: what is drawn of it goes with the list.
  const gone = useRef<(() => void) | null>(null)
  useEffect(() => () => gone.current?.(), [])
  const lift = useLift(() => (list.current ? scrollerOf(list.current) : null), given.on, (id, from): Carry | null => {
    const box = list.current, row = box && rowOf(box, id), layer = row?.closest<HTMLElement>('.settings-layer')
    const stops = now.current.stops(id)
    if (!row || !layer || stops.length < 2) return null
    const stood = row.getBoundingClientRect()
    const copy = row.cloneNode(true) as HTMLElement, ghost = document.createElement('div'), line = document.createElement('i')
    copy.removeAttribute('data-row')
    copy.removeAttribute('data-pressing')
    Object.assign(copy.style, { width: `${stood.width}px`, height: `${stood.height}px` })
    ghost.className = `${row.parentElement!.className} row-ghost`
    ghost.inert = true
    ghost.append(copy)
    line.className = 'row-line'
    line.hidden = true
    layer.append(ghost, line)
    // Counted from where the layer has it, which may itself be on its way.
    const zero = copy.getBoundingClientRect(), x = stood.left - zero.left, up = stood.top - zero.top
    row.dataset['lifted'] = ''
    let place: Beside | null = null
    const end = gone.current = () => {
      gone.current = null
      line.remove()
      ghost.remove()
      if (list.current) rowOf(list.current, id)?.removeAttribute('data-lifted')
      row.removeAttribute('data-lifted')
    }
    now.current.onLift()
    return {
      to: (at) => {
        // It went while he had it.
        if (!list.current || !rowOf(list.current, id)) { end(); return lift.drop() }
        ghost.style.transform = `translate(${x}px, ${up + at.y - from.y}px)`
        let near: { r: DOMRect; stop: Stop } | undefined, far = Infinity
        for (const stop of stops) {
          const r = boxOf(list.current, stop)?.getBoundingClientRect(), by = r ? Math.max(r.top - at.y, at.y - r.bottom, 0) : Infinity
          if (r && by < far) (far = by, near = { r, stop })
        }
        const to: Beside | null = !near || near.stop.of === id ? null
          : { of: near.stop.of, side: near.stop.into ? 'in' : at.y < (near.r.top + near.r.bottom) / 2 ? 'before' : 'after' }
        line.hidden = !to
        if (to) {
          const { r, stop: { whole } } = near!, edge = whole ? 0 : EDGE, gap = whole ? GAP / 2 : 0
          line.style.width = `${r.width - 2 * edge}px`
          line.style.transform = `translate(${r.left + edge - zero.left}px, ${(to.side === 'before' ? r.top - gap : r.bottom + gap) - 1 - zero.top}px)`
        }
        if (to && (to.of !== place?.of || to.side !== place.side)) haptic('selection')
        place = to
      },
      over: (kept) => {
        const to = kept ? place : null
        line.remove()
        if (to) {
          haptic('medium')
          flushSync(() => now.current.onPlace(id, to))
        }
        const here = list.current && rowOf(list.current, id)
        if (!here || reducedMotion()) return end()
        // Drawn anew in another category it is another row: that one's place stays empty as well until it has come down.
        here.dataset['lifted'] = ''
        putRight.get(scrollerOf(list.current!))?.()
        const down = ghost.animate([{}, { transform: `translate(${x}px, ${restTop(here) - zero.top}px)` }], { ...GLIDE, fill: 'forwards' })
        down.finished.then(end, end)
      },
    }
  })

  const step = (id: string, by: -1 | 1) => {
    flushSync(() => now.current.onStep(id, by))
    const row = list.current && rowOf(list.current, id)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }
  return {
    held: lift.held,
    /** What the row hears for it, beside its own press and hold. */
    row: (id: string): HTMLAttributes<HTMLElement> & { 'data-row': string } => ({
      'data-row': id,
      ...(given.on && {
        'aria-keyshortcuts': `${isMac ? 'Meta' : 'Control'}+Shift+ArrowUp ${isMac ? 'Meta' : 'Control'}+Shift+ArrowDown`,
        onPointerDown: (e: PointerEvent<HTMLElement>) => lift.onPointerDown(id, e),
        onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
          if (!modOf(e) || !e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
          e.preventDefault()
          e.stopPropagation()
          step(id, e.key === 'ArrowUp' ? -1 : 1)
        },
      }),
    }),
  }
}

export type RowOrder = ReturnType<typeof useRowOrder>
/** What one of them hears: its menu at a hold (`onHold`), and along it goes with the finger that moves on from there. */
export function useOrderRow(id: string, order: RowOrder, onHold: (at: { x: number; y: number }) => void): HTMLAttributes<HTMLElement> {
  const own = order.row(id), press = usePress((at) => { onHold(at); order.held(id) })
  return { ...own, ...press, onPointerDown: (e) => { press.onPointerDown(e); own.onPointerDown?.(e) } }
}

/** The two lines of its menu, as a pin's: a place up or down, each where there is one. */
export const orderActions = (up: (() => unknown) | null, down: (() => unknown) | null): SheetAction[] => [
  ...(up ? [{ label: 'Move Up', icon: 'arrowUp' as const, run: () => void up() }] : []),
  ...(down ? [{ label: 'Move Down', icon: 'arrowDown' as const, run: () => void down() }] : []),
]
