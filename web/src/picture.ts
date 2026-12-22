import { useEffect, useState } from 'react'
import { useStore } from './store.ts'

/** A picture's address, or null where there is none or it did not load, so its letters stand instead; asked for again
 *  when the hub is back. The second part goes on the image. */
export function usePicture(src: string | null | undefined): [string | null, () => void] {
  const [failed, setFailed] = useState<string | null>(null)
  const online = useStore((d) => d.online)
  useEffect(() => { if (online) setFailed(null) }, [online])
  return [src && src !== failed ? src : null, () => setFailed(src ?? null)]
}
