// The size a photo goes up at. Phones take photos of 24 to 48 megapixels, 5 to 8 MB each: on mobile data eight of them
// take minutes, and iOS stops the app half a minute after he leaves it. So there a photo goes up at 3840 px, about 1 MB,
// as Discord sends it; on Wi-Fi as it is. He can choose either for always (Settings, Advanced).
import { call } from './api.ts'
import { appReady } from './native.ts'
import { listen } from './perf.ts'
import { SMALLER } from './photos.ts'
import { fromOtherWindow } from './other-window.ts'

export const { longest: LONGEST, quality: QUALITY } = SMALLER

const listeners = new Set<() => void>()
/** Told when a photo he picks may go up at another size than the one before. */
export const onSizeChange = (listener: () => void) => { listeners.add(listener); return () => void listeners.delete(listener) }

export type UploadQuality = 'auto' | 'best' | 'saver'
const KEPT = 'photos:quality'
export function uploadQuality(): UploadQuality {
  const kept = localStorage.getItem(KEPT)
  return kept === 'best' || kept === 'saver' ? kept : 'auto'
}
export function setUploadQuality(quality: UploadQuality) {
  if (quality === 'auto') localStorage.removeItem(KEPT)
  else localStorage.setItem(KEPT, quality)
  tell()
}
const tell = () => { for (const l of listeners) l() }
fromOtherWindow([KEPT], tell)

// The app tells the page each change of the way out, and an app before 0.2.112 not what it is as the page starts. Until it
// has said so, the last word of an earlier page stands, unless the hub is so near that it cannot be mobile data; and where
// that was not mobile data, a slow line counts as one.
const LAST = 'network:last'
const NEAR_MS = 25
/** Bytes in a second: a line below it is a weak one. */
export const WEAK = 1_000_000
type Way = 'cellular' | 'wifi' | 'wired'
const wayOf = (path: unknown) => /\b(cellular|wifi|wired)\b/.exec(String(path ?? ''))?.[1] as Way | undefined
let told: Way | undefined, near = false, line: number | undefined
const hear = (path: unknown) => {
  const way = wayOf(path)
  if (!way) return
  told = way
  try { localStorage.setItem(LAST, way) } catch { /* the next page begins without it */ }
  for (const l of listeners) l()
}
export const lineSpeed = () => line
/** Bytes that went up in so many milliseconds. */
export const wentUp = (bytes: number, ms: number) => { line = bytes / Math.max(1, ms) * 1000 }
export function onMobileData(): boolean {
  const said = (navigator as Navigator & { connection?: { type?: string } }).connection?.type
  if (said && said !== 'unknown') return said === 'cellular'
  if (told) return told === 'cellular'
  const last = localStorage.getItem(LAST)
  if (last === 'cellular') return !near
  return last !== null && line !== undefined && line < WEAK
}
async function lookNear() {
  if (told || localStorage.getItem(LAST) !== 'cellular') return
  for (let i = 0; i < 5 && !near; i++) {
    const from = performance.now()
    if (!await call('/client/auth/status', { once: true }).then(() => true, () => false)) return
    near = performance.now() - from < NEAR_MS
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('vocorum:network', (e) => hear((e as CustomEvent<{ path?: string } | null>).detail?.path))
  void appReady.then((info) => {
    if (!info) return
    if (!told) hear(info.network)
    void lookNear()
  })
}

/** Whether a picture he picks now goes up smaller, where it is larger than that. */
export const goesSmall = () => { const quality = uploadQuality(); return quality === 'saver' || (quality === 'auto' && onMobileData()) }
/** PNG and GIF go as they are: screenshots, and what moves. */
const STILL = /\.(jpe?g|heic|heif)$/i
export const isPhoto = (name: string) => STILL.test(name)
export const isLarge = ({ width, height }: { width: number; height: number }) => Math.max(width, height) > LONGEST

// The app makes the picture on the thread that also draws, so not under a finger or while something scrolls. `now`: he has
// pressed Send, and waits for it.
const STILL_MS = 150, STILL_MOST = 4_000
export async function atRest(now: () => boolean) {
  const from = performance.now()
  let moved = from, down = false
  const at = (is: boolean | undefined) => () => { moved = performance.now(); down = is ?? down }
  const off = [listen(window, 'touchstart', at(true), { passive: true, capture: true }), listen(window, 'touchend', at(false), { passive: true, capture: true }),
    listen(window, 'touchcancel', at(false), { passive: true, capture: true }), listen(window, 'scroll', at(undefined), { passive: true, capture: true })]
  try {
    while (!now() && performance.now() - from < STILL_MOST && (down || performance.now() - moved < STILL_MS)) await new Promise((r) => setTimeout(r, 40))
  } finally { for (const stop of off) stop() }
}

let worker: Worker | null | undefined, asked = 0
const waits = new Map<number, (small: Blob | null | undefined) => void>()
// Without it the page does it itself.
const NO_WORKER_MS = 3_000
let there = false
function noWorker() {
  worker?.terminate()
  worker = null
  for (const answer of waits.values()) answer(undefined)
  waits.clear()
}
function shrinker() {
  if (worker !== undefined) return worker
  try {
    worker = typeof OffscreenCanvas === 'undefined' ? null : new Worker(new URL('./photo-shrink.worker.ts', import.meta.url), { type: 'module' })
  } catch { worker = null }
  if (worker) {
    worker.onmessage = ({ data }: MessageEvent<{ n: number; small?: Blob; as?: true }>) => { there = true; waits.get(data.n)?.(data.as ? null : data.small); waits.delete(data.n) }
    worker.onerror = noWorker
  }
  return worker
}
async function here(picture: Blob, large: boolean): Promise<Blob | undefined> {
  const whole = await createImageBitmap(picture)
  if (large && !isLarge(whole)) return void whole.close()
  const by = Math.min(1, LONGEST / Math.max(whole.width, whole.height)), canvas = document.createElement('canvas')
  canvas.width = Math.round(whole.width * by)
  canvas.height = Math.round(whole.height * by)
  const pen = canvas.getContext('2d')
  if (pen) {
    pen.imageSmoothingQuality = 'high'
    pen.drawImage(whole, 0, 0, canvas.width, canvas.height)
  }
  whole.close()
  return await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', QUALITY)) ?? undefined
}
/** The picture as a JPEG of 3840 px at most, upright; nothing where that would not be smaller, or does not work out.
 *  `large`: only one that is larger than that. */
export async function shrunk(picture: Blob, name: string, large = false): Promise<File | null> {
  const by = shrinker()
  const made = by && await new Promise<Blob | null | undefined>((answer) => {
    if (!there) setTimeout(() => { if (!there) noWorker() }, NO_WORKER_MS)
    waits.set(++asked, answer)
    by.postMessage({ n: asked, picture, longest: LONGEST, quality: QUALITY, large })
  })
  if (by && made === null) return null
  const small = made ?? await here(picture, large).catch(() => undefined)
  if (!small?.size || small.size >= picture.size || small.type !== 'image/jpeg') return null
  return new File([small], name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: Date.now() })
}
