// A film whose hub was away for a while (a tunnel, an update of the hub). Apple's player says nothing of it: the picture
// stands, its clock and its sound go on as if all were well, and once it has waited too long for a part it never asks
// again. So as the hub is back the page looks at each film he played: where the picture has stood, the film is loaded
// again at the place where it stopped, and he misses nothing of it. Only then: a film can have a picture that rests by
// itself (a recording of a still screen), and nothing but the hub's return tells the two apart.

import { onReconnect } from './hub-away.ts'

// A picture that rests shorter than this is no sign of anything.
const STOOD_MS = 2000
// One that went on by itself longer ago than this is left alone: he is past it.
const PASSED_MS = 3000

// `at`: when its picture last changed, and `place` where. `rests`: since when he has it paused, which counts for nothing.
// `stood`: the last time it stood and went on by itself.
type Look = { pictures: number; place: number; at: number; rests: number | null; stood?: { place: number; until: number } }
const looks = new Map<HTMLVideoElement, Look>()
let listens = false

const stands = (l: Look, now: number) => (l.rests ?? now) - l.at >= STOOD_MS
const picturesOf = (video: HTMLVideoElement) => video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0
// Its picture is elsewhere, and is not counted here.
const elsewhere = (video: HTMLVideoElement) => document.pictureInPictureElement === video || (video as { webkitCurrentPlaybackTargetIsWireless?: boolean }).webkitCurrentPlaybackTargetIsWireless === true

function look(video: HTMLVideoElement) {
  const l = looks.get(video)
  if (!l) return
  const now = performance.now(), pictures = picturesOf(video)
  if (pictures === l.pictures) return
  if (stands(l, now) && l.pictures) l.stood = { place: l.place, until: now }
  Object.assign(l, { pictures, place: video.currentTime, at: now })
}
const looked = (e: Event) => look(e.currentTarget as HTMLVideoElement)
const begin = (video: HTMLVideoElement) => {
  const now = performance.now()
  looks.set(video, { pictures: picturesOf(video), place: video.currentTime, at: now, rests: video.paused ? now : null })
}
// He goes to another place of it: it is from there that the picture may stand.
const anew = (e: Event) => begin(e.currentTarget as HTMLVideoElement)
const paused = (e: Event) => {
  looked(e)
  const l = looks.get(e.currentTarget as HTMLVideoElement)
  if (l) l.rests ??= performance.now()
}
const goesOn = (e: Event) => {
  const l = looks.get(e.currentTarget as HTMLVideoElement)
  if (l?.rests != null) { l.at += performance.now() - l.rests; l.rests = null }
}
const gone = (e: Event) => forget(e.currentTarget as HTMLVideoElement)
const EVENTS = [['timeupdate', looked], ['pause', paused], ['play', goesOn], ['seeking', anew], ['emptied', gone]] as const
function forget(video: HTMLVideoElement) {
  looks.delete(video)
  for (const [name, fn] of EVENTS) video.removeEventListener(name, fn)
}

function back() {
  for (const [video, l] of looks) {
    if (!video.isConnected || !video.hasAttribute('src')) { forget(video); continue }
    look(video)
    const now = performance.now()
    const place = stands(l, now) ? l.place : l.stood && now - l.stood.until <= PASSED_MS ? l.stood.place : null
    if (place === null || !video.videoWidth || !l.pictures || elsewhere(video)) continue
    again(video, place)
  }
}

function again(video: HTMLVideoElement, place: number) {
  const goes = !video.paused && !video.ended, rate = video.playbackRate
  forget(video)
  // As a film he comes back to (Media.tsx): the frame of its place, not the still of its start.
  video.preload = 'metadata'
  video.removeAttribute('poster')
  video.load()
  video.currentTime = place
  video.playbackRate = rate
  if (goes) void video.play().catch(() => {})
}

/** He pressed Play. */
export function backWithHub(video: HTMLVideoElement) {
  if (!listens) onReconnect(back)
  listens = true
  if (looks.has(video)) return
  begin(video)
  for (const [name, fn] of EVENTS) video.addEventListener(name, fn)
}
