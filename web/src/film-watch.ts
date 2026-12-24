// Does a film run as it should? One that lags is told by nothing else: the page is free, and the player says it plays.
// So each stretch he plays, from Play to its end or stop, is one record for the owner's own record (telemetry.ts), and a
// long one is told every PART_MS, or an app that ends in the middle would tell nothing.
//   s        where: in the chat, in the viewer, or in the Workspace (`panel`).
//   first    ms from Play until it ran; none: it never did.
//   clock    ms it ran by the clock, a jump to another place left out.
//   film     ms of the film that went by in them (at its own speed: as many as `clock` when all is well).
//   shown, dropped   its pictures the player counted, and those of them it left out.
//   waits, waited    how often it stood still for more of the film, and the ms of that.
//   others   other films on the page that held an address as he pressed Play.
//   talk     ms since a talk or call in this page ended, an hour at most, 0 while one went on; none: there was none. The
//            sound of a call is the web view's own, and may still stand as a call's when a film begins.

import { sinceCall } from './voice.ts'

export const FILM_PLACES = ['chat', 'viewer', 'panel'] as const
export const FILM_STEPS = ['first', 'clock', 'film', 'shown', 'dropped', 'waits', 'waited', 'others', 'talk'] as const
export type FilmPlayed = { s: (typeof FILM_PLACES)[number]; at: number; took: Partial<Record<(typeof FILM_STEPS)[number], number>> }

const PART_MS = 30_000

const listeners = new Set<(played: FilmPlayed) => void>()
export function onFilmPlayed(fn: (played: FilmPlayed) => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

const watched = new WeakSet<HTMLVideoElement>()

/** He pressed Play. */
export function watchFilm(video: HTMLVideoElement) {
  if (!listeners.size || watched.has(video)) return
  watched.add(video)
  const s = video.closest('.lightbox') ? 'viewer' : video.closest('.plain-video') ? 'panel' : 'chat'
  const others = [...document.querySelectorAll('video[src]')].filter((v) => v !== video).length
  const call = sinceCall(), talk = call === null ? undefined : Math.min(call, 3.6e6)
  const counted = () => { const q = video.getVideoPlaybackQuality?.(); return { shown: q?.totalVideoFrames ?? 0, dropped: q?.droppedVideoFrames ?? 0 } }
  const pressed = performance.now()
  let at = pressed, first: number | undefined, told = false
  // Since when it runs and from which place of the film; null while it does not, or jumps.
  let runs: { t: number; from: number } | null = null, place = video.currentTime, stood: number | null = null
  let clock = 0, film = 0, waits = 0, waited = 0, was = counted()

  const halt = (now: number) => {
    if (stood !== null) waited += now - stood
    stood = null
    if (!runs) return
    clock += now - runs.t
    film += Math.max(0, place - runs.from) * 1000 / (video.playbackRate || 1)
    runs = null
  }
  const tell = (now: number) => {
    const is = counted(), took = { ...(first !== undefined && !told && { first }), clock, film, shown: Math.max(0, is.shown - was.shown), dropped: Math.max(0, is.dropped - was.dropped), waits, waited, others, ...(talk !== undefined && { talk }) }
    for (const step of FILM_STEPS) if (took[step] !== undefined) took[step] = Math.round(took[step])
    for (const fn of listeners) fn({ s, at, took })
    told = true
    at = now; was = is; clock = film = waits = waited = 0
  }
  const on: Record<string, () => void> = {
    playing: () => {
      const now = performance.now()
      first ??= now - pressed
      if (stood !== null) waited += now - stood
      stood = null
      if (!video.seeking) runs ??= { t: now, from: place = video.currentTime }
    },
    timeupdate: () => {
      if (!runs || video.seeking) return
      place = video.currentTime
      const now = performance.now()
      if (now - runs.t < PART_MS) return
      const still = stood !== null
      halt(now); tell(now)
      runs = { t: now, from: place }
      if (still) stood = now
    },
    waiting: () => {
      if (!runs || video.seeking || stood !== null) return
      waits++
      stood = performance.now()
    },
    seeking: () => halt(performance.now()),
    seeked: () => { if (first !== undefined && !video.paused) runs ??= { t: performance.now(), from: place = video.currentTime } },
  }
  const end = () => {
    if (video.hasAttribute('src') && !video.seeking) place = video.currentTime
    const now = performance.now()
    halt(now); tell(now)
    watched.delete(video)
    for (const e in on) video.removeEventListener(e, on[e]!)
    for (const e of ENDS) video.removeEventListener(e, end)
  }
  for (const e in on) video.addEventListener(e, on[e]!)
  for (const e of ENDS) video.addEventListener(e, end)
}
const ENDS = ['pause', 'ended', 'error', 'emptied']
