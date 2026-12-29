// Where nothing stands: the V of a start, a card in the app's place, a chat of which only the outlines are there. Each says so for as
// long as it is drawn; what waits for that (fresh.ts) hears of the first one.
import { useLayoutEffect } from 'react'

const places = new Set<symbol>()
let begins = () => {}

export const isBare = () => places.size > 0
export const onBare = (listener: () => void) => { begins = listener }

export function useBare(bare = true) {
  useLayoutEffect(() => {
    if (!bare) return
    const place = Symbol()
    places.add(place)
    if (places.size === 1) begins()
    return () => void places.delete(place)
  }, [bare])
}
