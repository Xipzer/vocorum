import { useEffect, useState } from 'react'
import { faceLost, keepFace, useFace } from './kept-faces.ts'
import { onceHeld, store, useStore } from './store.ts'

/** A picture on its way this long is no longer about to come: letters stand until it does. */
export const LETTER_MS = 400

const isOnline = (d: typeof store.data) => d.online

/** A picture's address, or null where there is none or it did not load, so its letters stand instead; asked for again
 *  when the hub is back. One this device keeps is drawn from there (kept-faces.ts). The second part goes on the image. */
export function usePicture(src: string | null | undefined): [string | null, () => void] {
  const [failed, setFailed] = useState<string | null>(null)
  const [slow, setSlow] = useState<string | null>(null)
  const away = useStore((d) => d.keptAt !== undefined)
  const url = useFace(src)
  useEffect(() => { if (src && store.data.online) keepFace(src) })
  useEffect(() => onceHeld(isOnline, () => {
    setFailed(null)
    if (src) keepFace(src)
  }), [src])
  // One that takes its time, the first time it is seen: letters meanwhile, not an empty tile.
  useEffect(() => {
    if (!src || url !== src) return
    const image = new Image(), done = () => { clearTimeout(timer); setSlow(null) }
    const timer = setTimeout(() => setSlow(src), LETTER_MS)
    image.onload = image.onerror = done
    image.src = src
    return () => { clearTimeout(timer); image.onload = image.onerror = null }
  }, [src, url])
  // A kept copy that will not draw gives way to the hub's own.
  if (src && url !== src) return [url, () => faceLost(url!)]
  // With no hub in reach it would not come: its letters, not an empty tile.
  return [src && src !== failed && src !== slow && !away ? src : null, () => setFailed(src ?? null)]
}
