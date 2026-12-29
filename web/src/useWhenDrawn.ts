import { useEffect, useRef } from 'react'

/** Runs what it is given once all that stands now has been painted: at the second frame. What still waits as the component goes is
 *  called off. A page nobody sees gets no frame, so there each chat opened and left stayed whole, held by what waited in it. */
export function useWhenDrawn() {
  const waits = useRef(new Map<object, number>())
  // Not a layout effect: those of the component can still begin a wait as they end.
  useEffect(() => {
    const all = waits.current
    return () => { for (const id of all.values()) cancelAnimationFrame(id); all.clear() }
  }, [])
  return useRef((then: () => void) => {
    const mine = {}, all = waits.current
    all.set(mine, requestAnimationFrame(() => all.set(mine, requestAnimationFrame(() => { all.delete(mine); then() }))))
  }).current
}
