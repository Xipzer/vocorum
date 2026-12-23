// A sound on a slow line. One he pressed Play on that does not come yet: its button said Pause, as if it played. And one
// this device has just sent: it plays from its own file, not from the hub's copy of it.
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { pictureLost, sentPicture } from './sent-files.ts'

/** What to play for the hub's `url`. `lose`: it would not play; true when that was its own file and the hub's follows. */
export function useOwnSound(url: string, player: RefObject<HTMLMediaElement | null>) {
  const own = useMemo(() => sentPicture(url), [url]), [lost, setLost] = useState<string>()
  const src = lost !== url && own ? own : url, going = useRef(false)
  useEffect(() => {
    if (!going.current) return
    going.current = false
    void player.current?.play().catch(() => {})
  }, [src])
  return { src, lose: () => {
    if (src === url) return false
    going.current = player.current?.paused === false
    pictureLost(url)
    setLost(url)
    return true
  } }
}

const NEWS = ['play', 'playing', 'pause', 'waiting', 'canplay', 'error', 'emptied', 'ended', 'seeked']

/** `playing`: the player's own word, so that a player drawn anew is listened to. */
export function useSoundWaits(player: RefObject<HTMLMediaElement | null>, playing: boolean) {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const sound = player.current
    if (!sound || !playing) return setOn(false)
    let timer = 0
    const look = () => {
      window.clearTimeout(timer)
      if (sound.paused || sound.error || sound.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return setOn(false)
      timer = window.setTimeout(() => setOn(true), 200)
    }
    for (const e of NEWS) sound.addEventListener(e, look)
    look()
    return () => { window.clearTimeout(timer); for (const e of NEWS) sound.removeEventListener(e, look) }
  }, [player, playing])
  return on
}
