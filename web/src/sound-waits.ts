// A sound on a slow line. One he pressed Play on that does not come yet: its button said Pause, as if it played. And one
// this device has just sent: it plays from its own file, not from the hub's copy of it. And one he has heard here before plays
// from what the device keeps of it (kept-previews.ts) while the hub is out of reach.
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { keptFiles } from './api.ts'
import { useHubGone } from './hub-away.ts'
import { pictureLost, sentPicture } from './sent-files.ts'

/** What to play for the hub's `url`. `lose`: it would not play; true when another that it can play follows. `heard`: it plays.
 *  `kept`: the device has it, with no hub in reach. */
export function useOwnSound(url: string, player: RefObject<HTMLMediaElement | null>) {
  const own = useMemo(() => sentPicture(url), [url]), [lost, setLost] = useState<string>()
  // One that plays on from what has come of the hub's is changed for the kept one only as that ends (`lose`).
  const [kept, setKept] = useState<{ url: string; src: string; plays: boolean }>(), here = kept?.url === url ? kept : undefined, gone = useHubGone()
  useEffect(() => {
    if (!gone || !url || here) return
    let over = false
    void keptFiles.read(url).then((file) => { if (file && !over) setKept({ url, src: URL.createObjectURL(file), plays: player.current?.paused !== false }) })
    return () => { over = true }
  }, [gone, url, here])
  useEffect(() => (kept ? () => URL.revokeObjectURL(kept.src) : undefined), [kept?.src])
  const src = lost !== url && own ? own : here?.plays ? here.src : url, going = useRef(false), at = useRef(0)
  useEffect(() => {
    if (!going.current || !player.current) return
    going.current = false
    if (at.current) player.current.currentTime = at.current
    void player.current.play().catch(() => {})
  }, [src])
  return { src, kept: here !== undefined, heard: () => { if (src === url) keptFiles.keep(url) }, lose: () => {
    if (src === url && !here) return false
    if (here?.plays && src === here.src) return false
    going.current = player.current?.paused === false
    at.current = src === url ? player.current?.currentTime ?? 0 : 0
    if (src === url) {
      setKept({ ...here!, plays: true })
      return true
    }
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
