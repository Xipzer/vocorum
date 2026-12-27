// The rows of a list that changes by itself, held while he presses on it: with a finger or the mouse button down
// nothing comes, goes or moves under it, and what changed meanwhile is drawn once it is let go, and has come to rest
// if he sent it on. (Scrolled down, the rows in view keep their place in every list: scroll-anchor.ts.)
import { createContext, useContext, useEffect, useImperativeHandle, useReducer, useRef, useState, type ComponentProps } from 'react'
import { followTouch } from './gesture.ts'
import { listen } from './perf.ts'
import { useRowsGlide } from './rows-glide.ts'
import { CLICK_MS, whenListRests } from './scroll-anchor.ts'

type Held = { body: () => HTMLElement | null; hold: () => void; letGo: () => void; draw: () => void; pressed: () => boolean; waits: Set<() => void> }
const lists = new Set<Held>()

const press = (target: EventTarget | null) => {
  const under = [...lists].filter(l => target instanceof Node && l.body()?.contains(target))
  if (!under.length) return
  for (const list of under) list.hold()
  return () => {
    const heard = new AbortController()
    const over = () => {
      heard.abort()
      window.clearTimeout(timer)
      for (const list of under) list.letGo()
    }
    const draw = () => { for (const list of under) list.draw() }
    const timer = window.setTimeout(() => {
      heard.abort()
      for (const list of under) {
        const go = () => { list.letGo(); list.draw() }, body = list.body()
        if (body) whenListRests(body, go)
        else go()
      }
    }, CLICK_MS)
    // Let go as the click begins, so what the click itself changes shows at once; what waited, after it.
    window.addEventListener('click', () => { over(); window.setTimeout(draw) }, { capture: true, signal: heard.signal })
  }
}
if (typeof window !== 'undefined') {
  listen(window, 'touchstart', e => {
    if (e.touches.length !== 1) return
    const end = press(e.target)
    if (end) followTouch(e, { end })
  }, { capture: true, passive: true })
  window.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse') return
    const end = press(e.target)
    if (!end) return
    const heard = new AbortController(), up = () => { heard.abort(); end() }
    for (const kind of ['pointerup', 'pointercancel', 'dragend']) window.addEventListener(kind, up, { capture: true, signal: heard.signal })
    // Not in its capture, where every field and button that loses the focus is heard too.
    window.addEventListener('blur', up, { signal: heard.signal })
  }, true)
}

const Still = createContext<Held | null>(null)
/** For what stands in such a list and reads by itself what it draws (the agents' states): `now`, or while he presses what it was before. */
export function useStill<T>(now: T): T {
  const list = useContext(Still), [, draw] = useReducer((n: number) => n + 1, 0)
  const shown = useRef(now), late = useRef(false)
  if (list?.pressed()) late.current = true
  else {
    shown.current = now
    late.current = false
  }
  useEffect(() => {
    if (!list) return
    const again = () => { if (late.current) draw() }
    list.waits.add(again)
    return () => void list.waits.delete(again)
  }, [list])
  return shown.current
}

/** A panel's body whose rows change by themselves. */
export function StillRows({ ref, children, ...box }: ComponentProps<'div'>) {
  const [, draw] = useReducer((n: number) => n + 1, 0)
  const body = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => body.current!)
  const presses = useRef(0), rows = useRef(children), latest = useRef(children)
  latest.current = children
  const [list] = useState<Held>(() => ({
    body: () => body.current,
    hold: () => void presses.current++,
    letGo: () => void presses.current--,
    draw: () => {
      if (presses.current) return
      if (rows.current !== latest.current) draw()
      for (const again of list.waits) again()
    },
    pressed: () => presses.current > 0,
    waits: new Set(),
  }))
  useEffect(() => {
    lists.add(list)
    return () => void lists.delete(list)
  }, [])
  if (!presses.current) rows.current = children
  useRowsGlide(body)
  return <Still.Provider value={list}><div ref={body} {...box}>{rows.current}</div></Still.Provider>
}
