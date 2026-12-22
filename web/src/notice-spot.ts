// Where the connection's pill stands (App.tsx OfflineNotice): over no control, whatever is open. It has three places in the
// stylesheet (styles/53-offline-skeleton-gaps.css): under a chat's header, over a phone's own bar in the channel list, and at
// the window's foot. The view says which is its own; a layer that covers that place sends it to one it leaves free, or to the
// foot of its own card, above the bar that card may keep there (Sheet.tsx `foot`).

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { layerOver, restsAt, watchLayers } from './layers.ts'

export type Spot = 'head' | 'list' | 'foot'

export function useSpot(pill: RefObject<HTMLElement | null>, home: Spot): Spot {
  const [spot, setSpot] = useState(home)
  const settle = () => {
    const el = pill.current
    if (!el) return
    const style = getComputedStyle(el), left = (innerWidth - el.offsetWidth) / 2
    const over = (at: Spot) => {
      const far = parseFloat(style.getPropertyValue(`--spot-${at}`)) || 0
      const top = at === 'head' ? far : innerHeight - far - el.offsetHeight
      return layerOver({ left, right: left + el.offsetWidth, top, bottom: top + el.offsetHeight })
    }
    const next = !over(home) ? home : home !== 'head' && !over('head') ? 'head' : 'foot'
    const bar = next === 'foot' && over('foot')?.querySelector<HTMLElement>('.sheet-scroll + *')
    el.style.setProperty('--spot-bar', bar ? `${innerHeight - restsAt(bar).top + 8}px` : '0px')
    setSpot(next)
  }
  const live = useRef(settle)
  live.current = settle
  // Before the frame is drawn: it is never seen in a place it does not keep.
  useLayoutEffect(settle)
  useEffect(() => {
    const again = () => live.current(), off = watchLayers(again)
    window.addEventListener('resize', again)
    return () => { off(); window.removeEventListener('resize', again) }
  }, [])
  return spot
}
