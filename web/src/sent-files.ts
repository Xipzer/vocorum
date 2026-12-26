// The files of a message as its row draws them before the hub's copies have come. While they go up the row
// has them under ids of its own (`upload-` and the file's key, outbox.ts). Their pictures are drawn from the
// files picked, at once and until the hub's have loaded: the hub makes a big screenshot's preview on first
// view, a few at a time. Kept by the hub's attachment id; let go a while after the hub's copy has shown, and
// the oldest first past a cap.
import { onBytesLost } from './device-db.ts'

const UPLOAD = 'upload-'
export const uploadId = (key: string) => UPLOAD + key
/** The key of a file still going up, by its id in the row. */
export const uploadKey = (id: string) => (id.startsWith(UPLOAD) ? id.slice(UPLOAD.length) : undefined)
/** A message of his whose files are still going up. */
export const goingUp = (m: { local?: boolean; attachments: ReadonlyArray<{ id: string }> }) => Boolean(m.local && m.attachments[0] && uploadKey(m.attachments[0].id))

// When a file of a message he just sent came to the hub, under its id in the row before and after: its ring becomes
// a tick, and the row is drawn anew meanwhile (the hub's ids, then the hub's message). Whatever draws it goes on
// from this moment. One that was there before Send has nothing to say: -Infinity.
const there = new Map<string, number>()
const THERE_MAX = 200
export function cameUp(ids: string[], at = performance.now()) {
  for (const id of ids) if (!there.has(id)) there.set(id, at)
  for (const old of there.keys()) { if (there.size <= THERE_MAX) break; there.delete(old) }
}
export const upSince = (id: string | undefined) => (id === undefined ? undefined : there.get(id))

// How big a picture or a film in the box is, by its file's key, as its thumbnail there found it. The row it is sent in has
// its height from the first frame; without it the words came alone, and the picture pushed the chat up a moment later.
const seen = new Map<string, { width: number; height: number }>()
export function sizeSeen(key: string, width: number, height: number) {
  if (!width || !height) return
  seen.delete(key)
  seen.set(key, { width, height })
  for (const old of seen.keys()) { if (seen.size <= THERE_MAX) break; seen.delete(old) }
}
export const seenSize = (key: string) => seen.get(key)

const KEPT_MAX = 60
const AFTER_SHOWN_MS = 5 * 60_000
const kept = new Map<string, { url: string; film?: boolean; frame?: string; timer?: ReturnType<typeof setTimeout> }>()

/** `from`: the file or the voice note, or the address of a photo in the phone's library. */
export function keepPicture(id: string, from: Blob | string) {
  if (kept.has(id) || (typeof from !== 'string' && !/^(image|video|audio)\//.test(from.type))) return
  kept.set(id, typeof from === 'string' ? { url: from } : { url: URL.createObjectURL(from), film: from.type.startsWith('video/') })
  for (const old of kept.keys()) {
    if (kept.size <= KEPT_MAX) break
    letGo(old)
  }
}
/** The address the picture `id` is drawn from while kept (the same one all along: decoded once). */
export const keptPicture = (id: string) => kept.get(id)?.url

// Drawn from the hub from now on, or from the file as read again (uploads.ts).
onBytesLost(() => { for (const [id, k] of [...kept]) if (k.url.startsWith('blob:')) letGo(id) })

/** The hub has it now: the picture kept under `from` is this attachment's. */
export function pictureIs(from: string, id: string) {
  const k = kept.get(from)
  if (!k || kept.has(id)) return
  kept.delete(from)
  kept.set(id, k)
}

export function letGo(id: string) {
  const k = kept.get(id)
  if (!k) return
  clearTimeout(k.timer)
  if (k.url.startsWith('blob:')) URL.revokeObjectURL(k.url)
  if (k.frame) URL.revokeObjectURL(k.frame)
  kept.delete(id)
}

const idOf = (url: string) => /^\/attachments\/([^/?#]+)\//.exec(url)?.[1]
/** The picture from the sent file for a hub address, while kept. */
export const sentPicture = (url: string) => {
  const id = idOf(url)
  return id ? keptPicture(id) : undefined
}
/** What there is of a video of his while its file is kept: the film itself, or the still the phone's library gave of it.
 *  `url`: the hub's address, or the kept one while it goes up. */
export const sentFilm = (url: string): { film?: string; still?: string } | undefined => {
  const id = idOf(url), k = id ? kept.get(id) : [...kept.values()].find((k) => k.url === url)
  return k && (k.film ? { film: k.url, still: k.frame || undefined } : { still: k.url })
}
/** What a player shows now, as a picture. */
export function frameOf(player: HTMLVideoElement) {
  const canvas = document.createElement('canvas'), scale = Math.min(1, 1600 / player.videoWidth)
  canvas.width = Math.round(player.videoWidth * scale)
  canvas.height = Math.round(player.videoHeight * scale)
  canvas.getContext('2d')?.drawImage(player, 0, 0, canvas.width, canvas.height)
  return new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85))
}
/** Its picture as a player shows it now: the row is drawn anew as the hub gets it, and the next player opens on this. */
export function keepFrame(film: string, player: HTMLVideoElement) {
  const k = [...kept.values()].find((k) => k.film && k.url === film)
  if (!k || k.frame !== undefined || !player.videoWidth) return
  k.frame = ''
  void frameOf(player).then((blob) => { if (blob && [...kept.values()].includes(k)) k.frame = URL.createObjectURL(blob) })
}
/** The hub's copy has shown: the file's goes a while later (another view of it may still be drawing). */
export function hubShown(url: string) {
  const id = idOf(url), k = id && kept.get(id)
  if (!k || k.timer) return
  k.timer = setTimeout(() => letGo(id), AFTER_SHOWN_MS)
}
/** The file it is drawn from cannot be read any more: the hub's copy, from here on. */
export function pictureLost(url: string) {
  const id = idOf(url)
  if (id) letGo(id)
}
/** Another account is signed in: nothing the last one sent is drawn for it. A message still going up keeps its own. */
export function forgetSent() {
  for (const id of kept.keys()) if (!uploadKey(id)) letGo(id)
}
