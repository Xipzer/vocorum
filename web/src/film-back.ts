// A film whose hub was away for a while (a tunnel, an update of the hub). Apple's player says nothing of it: the picture
// stands, its clock and its sound go on as if all were well, and once it has waited too long for a part it never asks
// again. So as the hub is back the page looks at each film he played: where the picture stands, the film is loaded
// again at the place where it stopped, and he misses nothing of it. Only then: a film can have a picture that rests by
// itself (a recording of a still screen), and nothing but the hub's return tells the two apart. One that went on by
// itself is left alone.

import { onReconnect } from './hub-away.ts'

// So long the picture has to stand while the clock runs. Apple's player counts its pictures anew only every two seconds.
const STOOD_MS = 5000
// The clock is told about four times a second. A longer step is a page that was asleep, and says nothing of the picture.
const STEP_MS = 1000

// `place`: of the last picture seen. `still`: how long the clock has run since without another. `next`: asked to be told
// of the next picture, where the browser can; `told`: it was, since the count last moved.
type Look = { pictures: number; clock: number; at: number; place: number; still: number; next: number | null; told: boolean }
const looks = new Map<HTMLVideoElement, Look>()
let listens = false

const picturesOf = (video: HTMLVideoElement) => video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0
// Its picture is elsewhere, and is not counted here.
const elsewhere = (video: HTMLVideoElement) => document.pictureInPictureElement === video || (video as { webkitCurrentPlaybackTargetIsWireless?: boolean }).webkitCurrentPlaybackTargetIsWireless === true
// Out of sight a player may draw no pictures, and only its sound goes on.
const inSight = (video: HTMLVideoElement) => {
  if (document.hidden) return false
  const r = video.getBoundingClientRect()
  return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
}

function look(e: Event) {
  const video = e.currentTarget as HTMLVideoElement, l = looks.get(video)
  if (!l) return
  const now = performance.now(), clock = video.currentTime, pictures = picturesOf(video)
  if (pictures !== l.pictures) {
    // The count can come later than the picture: where the picture itself was told, its place is the better one.
    if (!l.told) l.place = clock
    Object.assign(l, { pictures, still: 0, told: false })
  } else if (clock > l.clock && inSight(video) && !elsewhere(video)) l.still += Math.min(now - l.at, STEP_MS)
  Object.assign(l, { clock, at: now })
  l.next ??= video.requestVideoFrameCallback?.((_, picture) => Object.assign(l, { place: picture.mediaTime, still: 0, next: null, told: true })) ?? null
}
const begin = (video: HTMLVideoElement) => {
  const next = looks.get(video)?.next ?? null
  if (next !== null) video.cancelVideoFrameCallback(next)
  looks.set(video, { pictures: picturesOf(video), clock: video.currentTime, at: performance.now(), place: video.currentTime, still: 0, next: null, told: false })
}
// He goes to another place of it: it is from there that the picture may stand.
const anew = (e: Event) => begin(e.currentTarget as HTMLVideoElement)
const gone = (e: Event) => forget(e.currentTarget as HTMLVideoElement)
const EVENTS = [['timeupdate', look], ['seeking', anew], ['emptied', gone]] as const
function forget(video: HTMLVideoElement) {
  const next = looks.get(video)?.next ?? null
  if (next !== null) video.cancelVideoFrameCallback(next)
  looks.delete(video)
  for (const [name, fn] of EVENTS) video.removeEventListener(name, fn)
}

function back() {
  for (const [video, l] of looks) {
    if (!video.isConnected || !video.hasAttribute('src')) forget(video)
    else if (l.still >= STOOD_MS && video.videoWidth && l.pictures && !elsewhere(video)) again(video, l.place)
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
