// The phone's photo library, for the grid in the + sheet. A web page cannot read it: only the
// iPhone app can, through its shell. In a browser, a home-screen app or the desktop app there
// is none, `photoLibrary()` resolves to null, and the sheet offers the system's pickers instead.
//
// The rest of the client talks to `PhotoLibrary` only. Every name the shell provides is in
// this file: the commands in one table, and the address of a thumbnail.
//
// A photo never enters the page. Its thumbnail is a small picture from the app's own origin,
// and the shell sends the original from the library straight to the hub when asked.

import { ApiError, movedWait, within, type Attachment } from './api.ts'
import { appCan, appInfo, core, native } from './native.ts'

export type PhotoAccess = 'undetermined' | 'granted' | 'limited' | 'denied'
/** One picture or video in the library. `id` is the library's own and opaque here, and stays the
 *  same across relaunches. `created`: ms since 1970. `name`: what it uploads as by default. */
export type Photo = { id: string; kind: 'image' | 'video'; width: number; height: number; durationSecs?: number; created: number; name: string }
export type PhotoUpload = { done: Promise<Attachment>; /** When the app is through with it, which can be after `done`: the page gives up one that stands still. */ ended: Promise<void>; /** Stops it; `done` then rejects as cancelled. `keep`: it goes on later, and the hub keeps what it has. */ cancel: (keep?: boolean) => void }

export type PhotoLibrary = {
  status(): Promise<PhotoAccess>
  /** The system's prompt, then what the person chose. */
  request(): Promise<PhotoAccess>
  /** Limited access: the system's sheet to share more photos. Resolves when it closes. */
  manage(): Promise<void>
  /** The app's page in the system's Settings. */
  settings(): Promise<void>
  /** Newest first. `before`: the `created` of the oldest one already shown. */
  recent(query: { limit: number; before?: number }): Promise<Photo[]>
  /** Those of `ids` that still exist and may be read. */
  get(ids: string[]): Promise<Photo[]>
  /** A JPEG an <img> can show, its shorter side `size` px (up to 512), not cropped. */
  thumb(id: string, size: number): string
  /** Local playback with range requests, available only on supporting shells. */
  video?: (id: string) => string
  /** A photo at a size to edit (up to 4096 on its long side), as a file the page holds: only in
   *  an app that lists `photos-edit`. */
  edit?: (id: string, name: string, longest?: number, signal?: AbortSignal) => Promise<File>
  /** Sends the original to the hub. `progress`: the part sent so far, 0 to 1, and of how many bytes. `parts`: as in api.ts `upload`; an app
   *  that cannot go on with one sends it whole. */
  upload(id: string, filename: string, progress?: (part: number, bytes: number) => void, parts?: string, begun?: (upload: string) => void, less?: boolean): PhotoUpload
  /** Told which of them he may send next, the newest last, each time that changes: all, so one not named any more is let
   *  go of. A film is copied and read before its first byte goes, which takes too long for one who leaves as he sends. */
  ready?: (ids: string[], less?: boolean) => Promise<void>
  /** The app itself sends a photo smaller where `less` is asked for, straight from the library. */
  sizes?: true
  /** An upload stopped to go on later can be begun again at once, and cancelled for good in between. */
  keeps?: true
  /** iOS's own picker, any number; resolves when it closes with what was chosen (none if
   *  cancelled), nothing read yet. Absent in an app without it: then the file input. */
  pick?: () => Promise<Photo[]>
}

const COMMANDS = {
  status: 'photos_status',
  request: 'photos_request',
  manage: 'photos_manage',
  settings: 'photos_settings',
  recent: 'photos_recent',
  get: 'photos_get',
  upload: 'photos_upload',
  cancel: 'photos_upload_cancel',
  pick: 'photos_pick',
  ready: 'photos_ready',
} as const
const thumbUrl = (id: string, size: number) => `/app/photos/thumb/${encodeURIComponent(id)}?w=${Math.min(512, Math.max(1, Math.round(size)))}`
/** What a photo is made smaller to on mobile data (photo-size.ts), by the page or by the app. */
export const SMALLER = { longest: 3840, quality: 0.8 }
const CANCELLED = 'cancelled'

/** A cancelled upload: nothing to tell the person. */
export const photoCancelled = (e: unknown) => e instanceof Error && e.message === CANCELLED

const ACCESS = new Set<PhotoAccess>(['undetermined', 'granted', 'limited', 'denied'])
const access = (value: unknown): PhotoAccess => (ACCESS.has(value as PhotoAccess) ? (value as PhotoAccess) : 'denied')
const size = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)

// What crosses from the shell is checked like anything else from outside the page.
function photo(raw: unknown): Photo | null {
  const p = raw as Partial<Photo> | null
  if (!p || typeof p.id !== 'string' || !p.id) return null
  const kind = p.kind === 'video' ? 'video' : 'image'
  const duration = size(p.durationSecs)
  return { id: p.id, kind, width: size(p.width), height: size(p.height), created: size(p.created), name: typeof p.name === 'string' && p.name ? p.name : kind === 'video' ? 'video.mov' : 'photo.jpg', ...(duration && { durationSecs: duration }) }
}
const photos = (list: unknown) => (Array.isArray(list) ? list.map(photo).filter((p): p is Photo => p !== null) : [])
// The shell rejects with the hub's own reason as text, or "cancelled". Two of its answers are no
// reason of the hub's: it could not reach the hub, or the connection went with the file on its way (no
// network, the hub restarting for an update), and the hub answered with a status and no words. Those
// are said as the page's own uploads say them (ApiError, 0 or the status), so the file waits and goes
// again by itself where a page's upload would (draft.ts `unreached`), not a failure to retry by hand
// (a 65 s screen recording, cut by the hub's restart, was one).
const UNREACHED = /^(Can't reach the hub\b|The hub closed the connection\b)/i
// The shell says a status three ways: "The hub answered 503." (photos.rs), "The hub answered 503"
// (lib.rs) and "The hub answered 503 Service Unavailable" (hub.rs, reached through the upload's
// checks before it starts). All three are that status; only the first was read as one, so the other
// two showed as a refusal with a red Retry.
const ANSWERED = /^the hub answered (\d{3})\b/i
// A shell that says it in fields rejects with `{ status?, message }` instead: 0 when the hub was not
// reached or the connection went, the hub's status when it refused, none when there is nothing to
// send again. Nothing is read out of its words then.
export function uploadFailure(e: unknown): Error {
  if (e && typeof e === 'object' && !(e instanceof Error)) {
    const { status, message } = e as { status?: unknown; message?: unknown }
    const said = typeof message === 'string' && message.trim() ? message.trim() : 'Upload failed'
    return typeof status === 'number' && Number.isInteger(status) && (status === 0 || (status >= 100 && status <= 599)) ? new ApiError(status, said) : new Error(said)
  }
  const text = typeof e === 'string' && e.trim() ? e.trim() : e instanceof Error && e.message ? e.message : 'Upload failed'
  if (UNREACHED.test(text)) return new ApiError(0, text)
  const status = ANSWERED.exec(text)
  return status ? new ApiError(Number(status[1]), text) : new Error(text)
}

function library(features?: string[]): PhotoLibrary {
  const invoke = async <T>(command: string, args?: Record<string, unknown>) => (await core()).invoke<T>(command, args)
  let uploads = 0
  return {
    status: async () => access(await invoke(COMMANDS.status)),
    request: async () => access(await invoke(COMMANDS.request)),
    manage: () => invoke<void>(COMMANDS.manage),
    settings: () => invoke<void>(COMMANDS.settings),
    recent: async ({ limit, before }) => photos(await invoke(COMMANDS.recent, { limit, ...(before !== undefined && { before }) })),
    get: async (ids) => (ids.length ? photos(await invoke(COMMANDS.get, { ids })) : []),
    ...(features?.includes('photos-pick') && { pick: async () => photos(await invoke(COMMANDS.pick)) }),
    ...(features?.includes('photos-ready') && { ready: (ids: string[], less?: boolean) => invoke<void>(COMMANDS.ready, { ids, ...(less && SMALLER) }) }),
    ...(features?.includes('photos-keep') && { keeps: true }),
    ...(features?.includes('photos-size') && { sizes: true }),
    thumb: thumbUrl,
    ...(features?.includes('photos-video') && { video: (id: string) => `/app/photos/video/${encodeURIComponent(id)}` }),
    ...(appCan('photos-edit') && {
      async edit(id: string, name: string, longest = 4096, signal?: AbortSignal) {
        const r = await fetch(`/app/photos/thumb/${encodeURIComponent(id)}?edit=1&w=${longest}`, { signal })
        if (!r.ok) throw new Error('This photo could not be opened for editing.')
        return new File([await r.blob()], name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: Date.now() })
      },
    }),
    upload(id, filename, progress, parts, begun, less) {
      const token = `${Date.now().toString(36)}-${++uploads}-${Math.random().toString(36).slice(2)}`
      let stopped = false, still = false, again: boolean | undefined
      // `keep`: it goes again, on from what the hub has of it. Not so when he takes it back.
      // `rest`: nothing more goes up of it until then; without it iOS goes on with what it has while he is away.
      const end = (keep: boolean, rest = keep) => void invoke(COMMANDS.cancel, { token, keep, rest }).catch(() => {})
      // No limit until the shell says it is sending: others may go first, and an original kept in iCloud is fetched.
      let over = () => {}, asked = false
      const ended = new Promise<void>((resolve) => { over = resolve })
      const done = within(null, async (signal, wait) => {
        signal.addEventListener('abort', () => { still = true; end(true, false) }, { once: true })
        const { Channel, invoke } = await core()
        const channel = new Channel<{ sent: number; total: number; upload?: string }>()
        channel.onmessage = ({ sent, total, upload }) => {
          // The cancel came before the upload it was for.
          if (again !== undefined) {
            end(again)
            again = undefined
          }
          if (typeof upload === 'string' && upload) begun?.(upload)
          if (!(total > 0)) return
          const part = Math.min(1, Math.max(0, sent / total))
          wait(movedWait(part))
          progress?.(part, total)
        }
        if (stopped) throw new Error(CANCELLED)
        asked = true
        // `early`: what takes long iOS may begin as soon as he leaves (the app's away.rs). It is said here, for the page is new
        // without a new app: should a real iPhone make nothing of it, false ends it. An app that does not know it passes over it.
        const answer = invoke<Attachment>(COMMANDS.upload, { id, filename, token, progress: channel, early: true, ...(parts && { parts }), ...(less && SMALLER) })
        void answer.then(over, over)
        return answer
      }).catch((e: unknown) => { throw stopped ? new Error(CANCELLED) : uploadFailure(e) })
      // Never asked for: nothing to wait for.
      done.catch(() => { if (!asked) over() })
      return {
        done, ended,
        cancel: (keep = false) => {
          if (stopped) return
          stopped = true
          // One that stood still has ended already, and the next try has its name at the hub.
          if (still) return
          end(keep)
          again = keep
        },
      }
    },
  }
}

let found: Promise<PhotoLibrary | null> | undefined
/** The iPhone app's photo library, or null everywhere else. */
export function photoLibrary(): Promise<PhotoLibrary | null> {
  if (!native) return (found ??= Promise.resolve(null))
  return (found ??= appInfo().then(
    (info) => {
      // The app says what it can do; an app from before it said so is asked once, and one from
      // before the bridge does not know the command: then there is no library.
      if (Array.isArray(info.features)) return info.features.includes('photos') ? library(info.features) : null
      if (info.platform !== 'ios') return null
      const photos = library()
      return photos.status().then(() => photos, () => null)
    },
    // Asked again after a failure: the app's own answer about itself is only ever late, not missing.
    () => ((found = undefined), null),
  ))
}

/** The size asked for a thumbnail, in the grid and above the box alike: one picture, fetched once. */
export const THUMB = typeof window === 'undefined' ? 256 : Math.min(512, Math.ceil(104 * Math.min(3, window.devicePixelRatio || 1)))
