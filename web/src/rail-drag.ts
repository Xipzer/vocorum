// Moving a server in the rail, as Discord's: dragged with a mouse, held and dragged with a finger or a pen (the
// hold opens the server's menu, and moving on from it takes the server along), or picked up with Ctrl+D on a
// keyboard. A line shows where it would land; nothing else moves until it is let go.

import { useEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { ServerStep } from '../../src/server-order.ts'
import { dragging, SLOP, swallowRelease } from './gesture.ts'
import { haptic, prepareHaptic } from './haptics.ts'
import { listen } from './perf.ts'

export type Place = { of: string; side: 'before' | 'after' }
/** What is being moved. `landing`: let go, and gliding to where it stands now. */
export type Lift = { id: string; by: 'pointer' | 'key'; place: Place | null; landing?: boolean }

// How far a mouse goes before a press is a drag, how far beside the rail a drop still counts, and how near its ends
// the rail scrolls, by at most so many px a millisecond.
const MOUSE_SLOP = 4, BESIDE = 48, EDGE = 48, SPEED = 0.7

const tiles = (rail: HTMLElement) => [...rail.querySelectorAll<HTMLElement>('[data-server]')]
const tileOf = (rail: HTMLElement, id: string) => tiles(rail).find((el) => el.dataset['server'] === id)
/** The tile itself, without the room round it. */
export const markOf = (rail: HTMLElement, id: string) => tileOf(rail, id)?.querySelector<HTMLElement>('.rail-guild')

function placeAt(rail: HTMLElement, { x, y }: { x: number; y: number }, moving: string): Place | null {
  const box = rail.getBoundingClientRect()
  if (x < box.left - BESIDE || x > box.right + BESIDE) return null
  let place: Place | null = null, near = Infinity
  for (const el of tiles(rail)) {
    const r = el.getBoundingClientRect(), middle = (r.top + r.bottom) / 2
    if (Math.abs(y - middle) >= near) continue
    near = Math.abs(y - middle)
    place = { of: el.dataset['server']!, side: y < middle ? 'before' : 'after' }
  }
  return place?.of === moving ? null : place
}

type Press = { id: string; el: HTMLElement; pointer: number; x: number; y: number; held: boolean }

/** `ids`: the servers in the order shown. `name`: what one is called, for a screen reader. */
export function useRailDrag({ rail, ids, name, on, onLift, onStep }: {
  rail: RefObject<HTMLElement | null>; ids: readonly string[]; name: (id: string) => string; on: boolean; onLift: () => void; onStep: (step: ServerStep) => void
}) {
  const [lift, show] = useState<Lift | null>(null)
  const [said, say] = useState('')
  const ghost = useRef<HTMLDivElement>(null)
  // Where the ghost is drawn: under the pointer, by the point it was taken at.
  const spot = useRef({ x: 0, y: 0 })
  const now = useRef({ ids, name, onLift, onStep, lift })
  useEffect(() => { now.current = { ids, name, onLift, onStep, lift } })
  const press = useRef<Press | null>(null)
  const off = useRef<(() => void) | null>(null)
  useEffect(() => () => off.current?.(), [])
  // It went (removed, or left) while it was being moved.
  const gone = lift && !ids.includes(lift.id)
  useEffect(() => { if (gone) { off.current?.(); show(null) } }, [gone])

  const drop = (moved: Lift) => {
    if (moved.place) now.current.onStep({ move: moved.id, side: moved.place.side, of: moved.place.of, in: null })
  }

  const begin = (p: Press, start: PointerEvent) => {
    const box = rail.current, mark = box && markOf(box, p.id)
    if (!box || !mark) return
    const r = mark.getBoundingClientRect(), grab = { x: r.left - p.x, y: r.top - p.y }
    const foot = parseFloat(getComputedStyle(box).scrollPaddingBottom) || 0
    let at = { x: start.clientX, y: start.clientY }, mine: Lift = { id: p.id, by: 'pointer', place: null }, frame = 0, last = 0
    const look = () => {
      const place = placeAt(box, at, p.id)
      if (place?.of === mine.place?.of && place?.side === mine.place?.side) return
      if (place) haptic('selection')
      show(mine = { ...mine, place })
    }
    const draw = () => {
      spot.current = { x: at.x + grab.x, y: at.y + grab.y }
      if (ghost.current) ghost.current.style.transform = `translate(${spot.current.x}px, ${spot.current.y}px)`
    }
    // Near an end of the rail it scrolls, the faster the nearer, for as long as the pointer stays there.
    const pull = () => {
      const b = box.getBoundingClientRect(), up = b.top + EDGE - at.y, down = at.y - (b.bottom - foot - EDGE)
      return Math.max(-1, Math.min(1, (up > 0 ? -up : Math.max(0, down)) / EDGE)) * SPEED
    }
    const scroll = (time: number) => {
      const by = pull(), top = box.scrollTop
      box.scrollTop = top + by * Math.min(34, last ? time - last : 16)
      last = time
      if (box.scrollTop !== top) look()
      frame = by ? requestAnimationFrame(scroll) : 0
      if (!by) last = 0
    }
    const end = (keep: boolean) => {
      stop()
      if (keep && mine.place) haptic('medium')
      // The new order and the end of the drag in one drawing: the ghost then glides to where the tile is now.
      flushSync(() => {
        if (keep) drop(mine)
        show({ ...mine, place: null, landing: true })
      })
    }
    const letGo = dragging(() => end(false))
    const heard = new AbortController(), options = { capture: true, signal: heard.signal }
    const offMove = listen(window, 'pointermove', (e) => {
      if (e.pointerId !== p.pointer) return
      at = { x: e.clientX, y: e.clientY }
      draw()
      look()
      if (!frame && pull()) frame = requestAnimationFrame(scroll)
    }, { capture: true, passive: true })
    window.addEventListener('pointerup', (e) => { if (e.pointerId === p.pointer) end(true) }, options)
    window.addEventListener('pointercancel', (e) => { if (e.pointerId === p.pointer) end(false) }, options)
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      end(false)
    }, options)
    const stop = () => {
      off.current = null
      cancelAnimationFrame(frame)
      offMove()
      heard.abort()
      letGo()
      delete document.documentElement.dataset['railDrag']
    }
    off.current?.()
    off.current = stop
    // Its moves stay the page's over a Workspace page beside it, and its lift presses nothing.
    try { p.el.setPointerCapture(p.pointer) } catch { /* let go already */ }
    swallowRelease()
    document.documentElement.dataset['railDrag'] = ''
    if (p.held) haptic('light')
    now.current.onLift()
    draw()
    mine.place = placeAt(box, at, p.id)
    show(mine)
  }

  const onPointerDown = (id: string, e: React.PointerEvent<HTMLElement>) => {
    if (!on || !e.isPrimary || e.button !== 0) return
    const mouse = e.pointerType === 'mouse'
    const p: Press = press.current = { id, el: e.currentTarget, pointer: e.pointerId, x: e.clientX, y: e.clientY, held: false }
    const heard = new AbortController(), options = { capture: true, signal: heard.signal }
    const forget = () => {
      offMove()
      heard.abort()
      rail.current?.removeAttribute('data-held')
      if (press.current === p) press.current = null
    }
    const offMove = listen(window, 'pointermove', (m) => {
      if (m.pointerId !== p.pointer || (!mouse && !p.held)) return
      if (Math.hypot(m.clientX - p.x, m.clientY - p.y) <= (mouse ? MOUSE_SLOP : SLOP)) return
      forget()
      begin(p, m)
    }, { capture: true, passive: true })
    window.addEventListener('pointerup', forget, options)
    window.addEventListener('pointercancel', forget, options)
  }
  /** The server's menu has opened under a finger that is still down: moving on from here takes the server along.
   *  The rail does not scroll under it (data-held). */
  const held = (id: string) => {
    if (press.current?.id !== id) return
    press.current.held = true
    rail.current?.setAttribute('data-held', '')
    prepareHaptic('light')
  }

  // The keyboard's way: Ctrl+D (Cmd+D) takes the server with the focus, arrows choose its place, Space or Enter
  // puts it there and Escape leaves it where it was.
  const keyed = (l: Lift) => {
    const rest = now.current.ids.filter((x) => x !== l.id), from = now.current.ids.indexOf(l.id)
    const to = !l.place ? from : rest.indexOf(l.place.of) + Number(l.place.side === 'after')
    return { rest, from, to }
  }
  const onKeyDown = (id: string, e: React.KeyboardEvent<HTMLElement>) => {
    const l = lift?.by === 'key' && lift.id === id ? lift : null
    const take = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd'
    if (!on || (!l && !take)) return
    const what = name(id), of = `of ${ids.length}`
    if (!l) {
      if (lift) return
      show({ id, by: 'key', place: null })
      say(`${what} picked up, place ${ids.indexOf(id) + 1} ${of}. Up and down arrows move it, Space puts it there, Escape cancels.`)
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const { rest, from, to: was } = keyed(l), to = Math.max(0, Math.min(rest.length, was + (e.key === 'ArrowUp' ? -1 : 1)))
      const place: Place | null = to === from ? null : to < rest.length ? { of: rest[to]!, side: 'before' } : { of: rest.at(-1)!, side: 'after' }
      show({ ...l, place })
      say(`${what}, place ${to + 1} ${of}`)
      const near = rail.current && tileOf(rail.current, place?.of ?? id)
      near?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === ' ' || e.key === 'Enter' || take) {
      say(`${what} is at place ${keyed(l).to + 1} ${of}`)
      const el = e.currentTarget
      flushSync(() => { drop(l); show(null) })
      // Taken to its new place in the page, it lost the focus.
      el.focus({ preventScroll: true })
      el.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Escape') {
      say(`${what} stays at place ${ids.indexOf(id) + 1} ${of}`)
      show(null)
    } else if (e.key !== 'Tab') {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  const onBlur = (id: string) => { if (now.current.lift?.by === 'key' && now.current.lift.id === id) show(null) }

  return { lift, said, ghost, spot, landed: () => show((l) => (l?.landing ? null : l)), held, onPointerDown, onKeyDown, onBlur }
}
