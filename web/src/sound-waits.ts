// A sound he pressed Play on that does not come yet: on a slow line its button said Pause, as if it played.
import { useEffect, useState, type RefObject } from 'react'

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
