// The film of a topic: the walk of "Show me", recorded on the real app (tests/help-film.ts), or its still picture. It runs only while
// it is seen, in the window that is in use (still.ts). With motion reduced it stands, and a press on a step shows that step.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import FILMS from '../../../src/help/films.json' with { type: 'json' }
import { useReducedMotion } from '../viewport.ts'

/** `at`: when each step of the topic begins, in seconds. */
type Pack = { sum: string; parts: Record<string, number[]>; at: Partial<Record<Kind, number[]>> }
export type Kind = 'phone' | 'tablet' | 'computer'
type Film = { kind: Kind; at: number[]; part: (name: string) => string | undefined }
const packs = FILMS.packs as unknown as Record<string, Pack>

let mp4: boolean | undefined
/** The app on a Linux without H.264 can play none: a phone's and a computer's films are there as WebM too, an iPad's are not. */
const plays = () => (mp4 ??= document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"') !== '')

/** What was filmed on such a device, or on the one most like it: one that can be played here before one that cannot. */
export function filmOf(id: string, kind: Kind): Film | undefined {
  const pack = Object.hasOwn(packs, id) ? packs[id]! : undefined, like: Kind[] = [kind, ...(kind === 'computer' ? [] : ['phone', 'tablet'] as const)]
  const has = pack && ((plays() ? undefined : [...like, 'computer' as const].find((k) => pack.parts[`${k}.webm`])) ?? like.find((k) => pack.parts[`${k}.webp`]))
  return has && { kind: has, at: pack.at[has] ?? [], part: (name) => pack.parts[`${has}${name}`] && `/client/help/${pack.sum.slice(0, 12)}/${has}${name}` }
}

/** Another window is in use, or none: nothing moves meanwhile (still.ts). */
const isStill = () => 'still' in document.documentElement.dataset
const onStill = (heard: () => void) => { const watch = new MutationObserver(heard); watch.observe(document.documentElement, { attributeFilter: ['data-still'] }); return () => watch.disconnect() }

/** `step`: the one he picked, or null: all in turn. */
export function FilmPlayer({ film, playing, step = null, onStep, small }: { film: Film; playing: boolean; step?: number | null; onStep?: (step: number) => void; small?: boolean }) {
  const still = useReducedMotion(), rests = useSyncExternalStore(onStill, isStill), stage = useRef<HTMLDivElement>(null), video = useRef<HTMLVideoElement>(null)
  const [seen, setSeen] = useState(false), [shows, setShows] = useState(false), [gone, setGone] = useState(false)
  const moves = Boolean(film.part('.mp4')), runs = moves && playing && seen && !still && !rests
  // Nothing of the film is loaded before it runs; one that ran keeps its place.
  const [wanted, setWanted] = useState(false)
  useEffect(() => { if (moves && (runs || step !== null)) setWanted(true); else if (!playing) setWanted(false) }, [moves, runs, step, playing])
  useEffect(() => {
    const watch = new IntersectionObserver(([e]) => setSeen(e!.isIntersecting), { threshold: 0.3 })
    watch.observe(stage.current!)
    return () => watch.disconnect()
  }, [])
  const begins = step === null ? 0 : film.at[step] ?? 0, ends = step === null ? Infinity : film.at[step + 1] ?? Infinity
  useEffect(() => {
    const v = video.current
    if (!wanted || !v) return setShows(false)
    const stand = () => { v.currentTime = still ? Math.max(begins, Math.min(ends, v.duration) - 0.2) : begins }
    if (step !== null) { if (v.readyState) stand(); else v.addEventListener('loadedmetadata', stand, { once: true }) }
    return () => v.removeEventListener('loadedmetadata', stand)
  }, [wanted, step, still, begins, ends])
  // Refused (a phone that saves its battery), it stays the still picture.
  useEffect(() => { if (runs) void video.current?.play().catch(() => {}); else video.current?.pause() }, [runs, wanted])
  const told = () => {
    const v = video.current!
    if (runs && step !== null && v.currentTime >= Math.min(ends, v.duration) - 0.2) v.currentTime = begins
    onStep?.(step ?? Math.max(0, film.at.findLastIndex((at) => v.currentTime >= at)))
  }
  if (gone) return null
  return (
    <div ref={stage} className={`help-stage ${film.kind}`} data-small={small || undefined} data-runs={runs || undefined} aria-hidden="true" inert>
      <img src={film.part(small || still || !moves ? '-end.webp' : '.webp')} alt="" onError={() => setGone(true)} />
      {wanted && <video ref={video} data-shows={shows || undefined} muted playsInline loop preload="auto" disablePictureInPicture onPlaying={() => setShows(true)} onSeeked={() => { setShows(true); told() }} onTimeUpdate={told}>
        <source src={film.part('.mp4')} type="video/mp4" />
        {film.part('.webm') && <source src={film.part('.webm')} type="video/webm; codecs=vp9" />}
      </video>}
    </div>
  )
}
