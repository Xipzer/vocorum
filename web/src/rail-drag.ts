// Moving a server or a folder in the rail, as Discord's: dragged with a mouse, held and dragged with a finger or a
// pen (the hold opens its menu, and moving on from it takes it along), or picked up with Ctrl+D on a keyboard. A line
// shows where it would land, and a dot and a ring what it would go into; nothing else moves until it is let go.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { afterStep, isFolder, type ServerItem, type ServerStep } from '../../src/server-order.ts'
import { haptic } from './haptics.ts'
import { useLift, type Carry } from './lift.ts'
import { explain } from './Tooltip.tsx'
import { inSentence } from './direction.ts'
import { keyOf } from './shortcut-keys.ts'

/** Where it would land: beside a server or a folder (`in`: within that open folder), or `on` one: into the folder, or
 *  with that server in a new one. */
export type Place = { of: string; side: 'before' | 'after' | 'on'; in: string | null }
/** What is being moved. `landing`: let go, and gliding to where it stands now. */
export type Lift = { id: string; by: 'pointer' | 'key'; place: Place | null; landing?: boolean }

// How far beside the rail a drop still counts.
const BESIDE = 48
// The part of a tile at either end of it that means beside it, not into it.
const RIM = 0.25

const isFolderId = (id: string) => id.startsWith('f')
const servers = (el: Element) => [...el.querySelectorAll<HTMLElement>('[data-server]')]
export const inRail = (rail: HTMLElement, id: string) => rail.querySelector<HTMLElement>(isFolderId(id) ? `[data-folder="${id}"]` : `[data-server="${id}"]`)
/** The tile itself, without the room round it. */
export const markOf = (rail: HTMLElement, id: string) => inRail(rail, id)?.querySelector<HTMLElement>('.rail-guild')

function nearest(els: HTMLElement[], y: number) {
  let found: { el: HTMLElement; r: DOMRect } | undefined, near = Infinity
  for (const el of els) {
    const r = el.getBoundingClientRect(), far = Math.max(r.top - y, y - r.bottom, 0)
    if (far < near) (near = far, found = { el, r })
  }
  return found
}

function placeAt(rail: HTMLElement, { x, y }: { x: number; y: number }, moving: string): Place | null {
  const box = rail.getBoundingClientRect()
  if (x < box.left - BESIDE || x > box.right + BESIDE) return null
  const unit = nearest([...rail.querySelectorAll<HTMLElement>(':scope > :is([data-server], [data-folder])')], y)
  const id = unit?.el.dataset['server'] ?? unit?.el.dataset['folder']
  if (!unit || !id || id === moving) return null
  const { el, r } = unit, beside = (side: Place['side']): Place => ({ of: id, side, in: null })
  if (isFolderId(moving)) return beside(y < (r.top + r.bottom) / 2 ? 'before' : 'after')
  const inside = isFolderId(id) ? servers(el) : []
  if (!inside.length) {
    const at = (y - r.top) / r.height
    return beside(at < RIM ? 'before' : at > 1 - RIM ? 'after' : 'on')
  }
  // An open folder: before it over the head of it, after it below its ground, and else among its servers.
  if (y < r.top + markOf(rail, id)!.offsetHeight * RIM) return beside('before')
  if (y > r.bottom) return beside('after')
  const by = nearest(inside, y)!, of = by.el.dataset['server']!
  return of === moving ? null : { of, side: y < (by.r.top + by.r.bottom) / 2 ? 'before' : 'after', in: id }
}

const stepOf = (id: string, { of, side, in: inside }: Place): ServerStep =>
  side !== 'on' ? { move: id, side, of, in: inside }
    : isFolderId(of) ? { move: id, into: of }
      : { group: id, with: of, folder: `f${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}` }

/** Every place it can go to, from the top, for the keyboard; null where it is now. */
function stops(items: readonly ServerItem[], open: readonly string[], id: string): Array<Place | null> {
  const all: Place[] = []
  const alone = isFolderId(id)
  for (const item of items) {
    const of = isFolder(item) ? item.id : item
    all.push({ of, side: 'before', in: null })
    if (alone) continue
    if (isFolder(item) && open.includes(of)) {
      for (const server of item.servers) all.push({ of: server, side: 'before', in: of })
      all.push({ of: item.servers.at(-1)!, side: 'after', in: of })
    } else all.push({ of, side: 'on', in: null })
  }
  const last = items.at(-1)
  if (last) all.push({ of: isFolder(last) ? last.id : last, side: 'after', in: null })
  const stays = (place: Place) => place.of === id || afterStep(items, stepOf(id, place)) === items
  return all.map((place) => (stays(place) ? null : place)).filter((place, i, list) => place || i === 0 || list[i - 1])
}

/** `items`: the rail as shown, `open`: its open folders. `name`: what a server or a folder is called, for a screen reader. */
export function useRailDrag(rail: RefObject<HTMLElement | null>, given: {
  items: readonly ServerItem[]; open: readonly string[]; name: (id: string) => string; on: boolean; onLift: () => void; onStep: (step: ServerStep) => void
}) {
  const { items, open, name, on } = given
  const [lift, show] = useState<Lift | null>(null)
  const [said, say] = useState('')
  const ghost = useRef<HTMLDivElement>(null)
  // Where the ghost is drawn: under the pointer, by the point it was taken at.
  const spot = useRef({ x: 0, y: 0 })
  const now = useRef({ ...given, lift })
  useLayoutEffect(() => { now.current = { ...given, lift } })
  // It went (removed, or left) while it was being moved.
  const gone = lift && !items.some((item) => (isFolder(item) ? item.id === lift.id || item.servers.includes(lift.id) : item === lift.id))
  useEffect(() => { if (gone) { carried.drop(); show(null) } }, [gone])

  const drop = ({ id, place }: Lift) => { if (place) now.current.onStep(stepOf(id, place)) }

  const carried = useLift(() => rail.current, on, (id, from): Carry | null => {
    const box = rail.current, mark = box && markOf(box, id)
    if (!box || !mark) return null
    const r = mark.getBoundingClientRect(), grab = { x: r.left - from.x, y: r.top - from.y }
    let mine: Lift = { id, by: 'pointer', place: null }
    now.current.onLift()
    show(mine)
    return {
      to: (at) => {
        spot.current = { x: at.x + grab.x, y: at.y + grab.y }
        if (ghost.current) ghost.current.style.transform = `translate(${spot.current.x}px, ${spot.current.y}px)`
        const place = placeAt(box, at, id), was = mine.place
        if (place?.of === was?.of && place?.side === was?.side && place?.in === was?.in) return
        if (place) haptic('selection')
        // What it would go into says its name, as Discord's.
        document.documentElement.dataset['lift'] = place?.side === 'on' ? 'on' : ''
        if (place?.side === 'on') explain(markOf(box, place.of)!.closest<HTMLElement>('.rail-item'))
        show(mine = { ...mine, place })
      },
      over: (kept) => {
        if (kept && mine.place) haptic('medium')
        // The new order and the end of the drag in one drawing: the ghost then glides to where the tile is now.
        flushSync(() => {
          if (kept) drop(mine)
          show({ ...mine, place: null, landing: true })
        })
      },
    }
  })

  // The keyboard's way: Ctrl+D (Cmd+D) takes what has the focus, arrows choose its place, Space or Enter puts it
  // there and Escape leaves it where it was.
  const where = (place: Place | null) => {
    if (!place) return 'where it was'
    const of = name(place.of), inside = place.in && `in ${inSentence(name(place.in))}, `
    return place.side !== 'on' ? `${inside ?? ''}${place.side} ${of}` : isFolderId(place.of) ? `into ${of}` : `with ${of} in a new folder`
  }
  const onKeyDown = (id: string, e: React.KeyboardEvent<HTMLElement>) => {
    const l = lift?.by === 'key' && lift.id === id ? lift : null
    const take = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && keyOf(e) === 'd'
    if (!on || (!l && !take)) return
    const what = name(id)
    if (!l) {
      if (lift) return
      show({ id, by: 'key', place: null })
      say(`${what} picked up. Up and down arrows move it, Space puts it there, Escape cancels.`)
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const all = stops(items, open, id), key = JSON.stringify(l.place)
      const place = all[Math.max(0, Math.min(all.length - 1, all.findIndex((p) => JSON.stringify(p) === key) + (e.key === 'ArrowUp' ? -1 : 1)))] ?? null
      show({ ...l, place })
      say(where(place))
      const near = rail.current && markOf(rail.current, place?.of ?? id)
      near?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === ' ' || e.key === 'Enter' || take) {
      say(l.place ? `${what} moved ${where(l.place)}` : `${what} stays where it was`)
      flushSync(() => { drop(l); show(null) })
      // Taken to its new place in the page, or into a closed folder, it lost the focus.
      const box = rail.current, folder = now.current.items.find((item) => isFolder(item) && item.servers.includes(id))
      const tile = box && (markOf(box, id) ?? (folder && isFolder(folder) ? markOf(box, folder.id) : null))?.closest<HTMLElement>('.rail-item')
      tile?.focus({ preventScroll: true })
      tile?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Escape') {
      say(`${what} stays where it was`)
      show(null)
    } else if (e.key !== 'Tab') {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  const onBlur = (id: string) => { if (now.current.lift?.by === 'key' && now.current.lift.id === id) show(null) }

  return { lift, said, ghost, spot, landed: () => show((l) => (l?.landing ? null : l)), held: carried.held, onPointerDown: carried.onPointerDown, onKeyDown, onBlur }
}
