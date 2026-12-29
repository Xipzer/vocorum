// His place in a film, a sound and a picture of the Workspace: the second and the speed, and how far down a tall picture.

import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ItemPlace } from './item-places.ts'
import { listen } from './perf.ts'
import { frameOf } from './sent-files.ts'

type TimeAt = { at: number; rate?: number }
/** So often it is written down while it plays: an app that is closed says nothing. */
const EVERY_S = 5

/** Keeps the second he is at in `media`, and its speed, which it returns as it was. `own`: the second of each version he had
 *  before him while this is open; one he had not begins at that of the other. `onFrame`: what the film showed as he left it. */
export function useMediaPlace(media: RefObject<HTMLMediaElement | null>, place: ItemPlace, file: string, own: Map<string, number>, onFrame: (file: string, frame: Blob) => void, onBusy: (busy: boolean) => void) {
  const [rate] = useState(() => place.read<TimeAt>('time')?.rate ?? 1)
  const live = useRef({ onFrame, onBusy })
  live.current = { onFrame, onBusy }
  useLayoutEffect(() => {
    const el = media.current
    if (!el) return
    const was = place.read<TimeAt>('time')
    let last = own.get(file) ?? was?.at ?? 0, begun = false
    // A new version may end before that.
    const begin = () => {
      if (begun) return
      begun = true
      own.set(file, last)
      if (last && last < el.duration - 0.5) el.currentTime = last
      if (rate !== 1) el.playbackRate = rate
      tell()
    }
    const keep = () => {
      if (!begun) return
      own.set(file, last = el.ended ? 0 : el.currentTime)
      place.write('time', last || el.playbackRate !== 1 ? { at: last, ...(el.playbackRate !== 1 && { rate: el.playbackRate }) } : undefined)
    }
    const on = (e: Event) => {
      if (e.type === 'timeupdate' && Math.abs(el.currentTime - last) < EVERY_S) return
      keep()
      tell()
    }
    // He is in the middle of it, also while it stands still.
    const tell = () => live.current.onBusy(!el.ended && (last > 0 || !el.paused))
    if (el.readyState) begin()
    el.addEventListener('loadedmetadata', begin)
    // Another copy of it is loaded: it begins at the same second.
    const empty = () => { begun = false }
    el.addEventListener('emptied', empty)
    const heard = ['timeupdate', 'pause', 'play', 'seeked', 'ended', 'ratechange']
    for (const type of heard) el.addEventListener(type, on)
    return () => {
      el.removeEventListener('loadedmetadata', begin)
      el.removeEventListener('emptied', empty)
      for (const type of heard) el.removeEventListener(type, on)
      if (el.readyState) keep()
      live.current.onBusy(false)
      if (last && el instanceof HTMLVideoElement && el.readyState >= 2) void frameOf(el).then((frame) => frame && live.current.onFrame(file, frame))
    }
  }, [media, place, file, own])
  return rate
}

/** How far down the picture he is, as a share of its height. */
export function usePicturePlace(scroller: RefObject<HTMLElement | null>, place: ItemPlace, shown: string | null) {
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || shown === null) return
    let share = place.read<number>('picture'), set = -1
    const put = () => {
      if (!share || Math.abs(share * el.scrollHeight - el.scrollTop) < 1) return
      el.scrollTop = share * el.scrollHeight
      set = el.scrollTop
    }
    const off = listen(el, 'scroll', () => {
      if (el.scrollTop === set) return
      set = -1
      place.write('picture', share = el.scrollTop > 0 ? el.scrollTop / el.scrollHeight : undefined)
    }, { passive: true })
    const sizes = new ResizeObserver(put)
    const watch = () => { sizes.disconnect(); for (const one of [el, ...el.children]) sizes.observe(one); put() }
    // The picture stands in for its own room once it is here.
    const parts = new MutationObserver(watch)
    parts.observe(el, { childList: true })
    watch()
    return () => { off(); sizes.disconnect(); parts.disconnect() }
  }, [scroller, place, shown])
}
