// Where the connection's pill stands (App.tsx OfflineNotice): over no control, whatever is open. It has three places in the
// stylesheet (styles/53-offline-skeleton-gaps.css): under a chat's header, over a phone's own bar in the channel list, and at
// the window's foot. The view says which is its own; a layer that covers that place sends it to one it leaves free, or to the
// foot of its own card, above the bar that card may keep there (Sheet.tsx `foot`, a dialog's buttons). A panel over the middle of a chat (its
// threads, on a computer) leaves the message box in reach: the pill stands above that one too.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { layerCards, layerOver, restsAt, watchLayers } from './layers.ts'

export type Spot = 'head' | 'list' | 'foot'

/** What a chat that is in view keeps at its foot. */
const chatFoot = () => [...document.querySelectorAll<HTMLElement>('.chat .footer, .chat .archived-bar')].find((el) => el.offsetHeight) ?? null

export function useSpot(pill: RefObject<HTMLElement | null>, home: Spot): Spot {
  const [spot, setSpot] = useState(home)
  const settle = () => {
    const el = pill.current
    if (!el) return
    const style = getComputedStyle(el), left = (innerWidth - el.offsetWidth) / 2
    const under = (top: number) => layerOver({ left, right: left + el.offsetWidth, top, bottom: top + el.offsetHeight })
    const over = (at: Spot) => {
      const far = parseFloat(style.getPropertyValue(`--spot-${at}`)) || 0
      return under(at === 'head' ? far : innerHeight - far - el.offsetHeight)
    }
    const next = !over(home) ? home : home !== 'head' && !over('head') ? 'head' : 'foot'
    const card = next === 'foot' ? over('foot') : null
    const box = next === 'foot' && !card ? chatFoot() : null
    const bar = card?.querySelector<HTMLElement>('.sheet-scroll + *, .modal-footer') ?? (box && !under(restsAt(box).top - 8 - el.offsetHeight) ? box : null)
    el.style.setProperty('--spot-bar', bar ? `${innerHeight - restsAt(bar).top + 8}px` : '0px')
    setSpot(next)
  }
  const live = useRef(settle)
  live.current = settle
  // Before the frame is drawn: it is never seen in a place it does not keep.
  useLayoutEffect(settle)
  useEffect(() => {
    const again = () => live.current()
    // A card is told of before it stands (a popout is placed once it was measured) and grows as its rows come; words of
    // more lines make the message box taller.
    const sizes = new ResizeObserver(again)
    const follow = () => {
      sizes.disconnect()
      for (const el of [...layerCards(), chatFoot()]) if (el) sizes.observe(el)
      again()
    }
    follow()
    const off = watchLayers(follow)
    window.addEventListener('resize', again)
    return () => { off(); sizes.disconnect(); window.removeEventListener('resize', again) }
  }, [])
  return spot
}
