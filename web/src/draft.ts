// The message box's draft per chat, as Discord keeps it: what is typed and the files added,
// with their names, alt text, spoiler marks and uploads. Switching chats keeps it, and so
// does closing the window, a relaunch or an app update. Text lives in localStorage under
// `draft:<chat>`; the files under the same key in IndexedDB, as their bytes (as far as the device
// has room) and the hub's upload id once there is one. Sending clears what was sent.
//
// A file's upload carries on when its chat is left, and shows again on coming back. After a
// reload a file comes back from its kept bytes, or else from the hub by its upload id; one
// that was neither kept nor uploaded yet (no room for it, and still on its way) is gone.
//
// A photo ticked in the iPhone app's library is in the draft too, but is not a file in the
// page: the draft holds its id and shows the library's thumbnail, and the app sends the
// original to the hub. That goes on by itself while the photo lies in the box, one at a time, and
// the box says nothing of it (`ahead`): a try that fails is made again when the message is sent.
// Taken out again, the hub deletes it. Where the hub or the app cannot do that, it goes up when the
// message is sent, as in Discord. It is kept by its id, and comes back after a relaunch if the
// library still has it.
//
// A message sent with files is a draft of its own from then on (`send:<its nonce>`, outbox.ts): `move`
// takes them there with their uploads as they stand, and brings them back when he cancels it.
import { useCallback, useSyncExternalStore } from 'react'
import type { Attachment } from './api.ts'
import { fileDraftKeys, onFileDraftChange } from './voiceDraft.ts'
import { draftOf, storedInput, writer } from './input-owner.ts'
import { keepText } from './keep-text.ts'
import { allOpen, onceRead, opens } from './device-db.ts'
import { damaged, UnreadableFile } from './unreadable-file.ts'
import type { Spoken } from './upload-parts.ts'
import { DROPPED } from './upload-stop.ts'

// The list observes presence, not the draft itself. Only the affected rows
// hear about a change, and only when the first thing arrives or the last goes.
const watchers = new Map<string, Set<() => void>>()
const textPresent = new Map<string, boolean>()
const filesPresent = new Map<string, boolean>()
// A local edit owns the mark until the latest write has kept every file.
// In particular, another window can clear the disk copy while this one is full.
const localFileChanges = new Set<string>()
let checkedFiles = false

function notePresence(key: string, source: Map<string, boolean>, present: boolean) {
  if (source.get(key) === present) return
  const before = Boolean(textPresent.get(key) || filesPresent.get(key))
  source.set(key, present)
  if (before !== Boolean(textPresent.get(key) || filesPresent.get(key))) watchers.get(key)?.forEach(notify => notify())
}

function hasDraft(key: string) {
  if (!textPresent.has(key)) {
    // Looking at the list must not migrate an old session draft or write it.
    try { textPresent.set(key, Boolean((localStorage.getItem(key) ?? sessionStorage.getItem(key))?.trim())) } catch { /* unavailable */ }
  }
  return Boolean(textPresent.get(key) || filesPresent.get(key))
}

onFileDraftChange((key, present) => {
  if (!localFileChanges.has(key)) notePresence(key, filesPresent, present)
})
if (typeof window !== 'undefined') window.addEventListener('storage', e => {
  if (e.key === null) {
    textPresent.clear()
    for (const group of watchers.values()) group.forEach(notify => notify())
  } else if (e.key.startsWith('draft:')) notePresence(e.key, textPresent, Boolean(e.newValue?.trim()))
  for (const [key, notify] of boxes) if (e.key === null || e.key === key) notify()
})
// The boxes shown here, told when another window changes the words kept for their chat.
const boxes = new Set<readonly [string, () => void]>()
export function onOtherDraft(key: string, notify: () => void) {
  const box = [key, notify] as const
  boxes.add(box)
  return () => void boxes.delete(box)
}

/** Which chats' boxes have nothing in them, words or files. */
export async function freeBoxes() {
  const files = await fileDraftKeys().then((keys) => new Set(keys), () => undefined)
  return (channelId: string) => files !== undefined && !readDraft(draftOf(channelId)).trim() && !files.has(draftOf(channelId)) && !filesPresent.get(draftOf(channelId))
}

export function useHasDraft(channelId: string) {
  const key = draftOf(channelId)
  const subscribe = useCallback((notify: () => void) => {
    const group = watchers.get(key) ?? new Set<() => void>()
    watchers.set(key, group.add(notify))
    if (!checkedFiles) {
      checkedFiles = true
      void fileDraftKeys().then(keys => {
        // A live change, including a removal, wins over the initial read.
        for (const k of keys) if (!filesPresent.has(k)) notePresence(k, filesPresent, true)
      }, () => {})
    }
    return () => {
      group.delete(notify)
      if (!group.size) watchers.delete(key)
    }
  }, [key])
  return useSyncExternalStore(subscribe, () => hasDraft(key))
}

// A typed draft from before this change (kept only for the session) is carried over once.
const volatileText = new Map<string, string>()
export function readDraft(key: string): string {
  if (volatileText.has(key)) return volatileText.get(key)!
  try {
    const kept = localStorage.getItem(key)
    if (kept !== null) return kept
    const old = sessionStorage.getItem(key)
    if (old) { localStorage.setItem(key, old); sessionStorage.removeItem(key) }
    return old ?? ''
  } catch { return '' }
}
/** What the device has of it, not what only this page holds. */
export const keptDraft = (key: string) => { try { return localStorage.getItem(key) ?? '' } catch { return '' } }
export function writeDraft(key: string, text: string) {
  try {
    if (text) keepText(key, text)
    else if (localStorage.getItem(key) !== null) localStorage.removeItem(key)
    volatileText.delete(key)
  } catch { volatileText.set(key, text) }
  notePresence(key, textPresent, Boolean(text.trim()))
}

// Scheduling may clear only a saved, unambiguous copy. readDraft can mask
// another window's words or migrate an old session copy during comparison.
export function savedScheduleDraft(key: string, expected: string) {
  if (volatileText.has(key) || !storedInput()) return false
  try { return sessionStorage.getItem(key) === null && localStorage.getItem(key) === expected }
  catch { return false }
}

export function clearScheduledDraft(key: string, expected: string) {
  if (!savedScheduleDraft(key, expected)) return false
  try {
    localStorage.removeItem(key)
    if (localStorage.getItem(key) !== null) return false
  } catch { return false }
  notePresence(key, textPresent, false)
  return true
}
/** The same once he has left that chat: a box open there again meanwhile shows the words as he left them, and hears that they went. */
export function clearLeftDraft(key: string, expected: string) {
  if (clearScheduledDraft(key, expected)) for (const [box, notify] of boxes) if (box === key) notify()
}

/** A photo or video in the phone's library, by the library's own id. */
export type LibraryItem = { id: string; kind: 'image' | 'video'; width: number; height: number; durationSecs?: number }
/** A file in the message box: a `file` in the page, or a `library` item the app holds. The server
 *  keeps the name a file was uploaded under, so a rename or a spoiler toggle uploads the kept File
 *  again under the new name; a library item is uploaded at Send, under the name it has by then.
 *  `progress`: the part of it sent so far, 0 to 1. `missed`: its upload could not reach the hub; it
 *  goes again by itself when the hub can be reached, and a send waits for it. `waiting`: and it says so (`told`).
 *  `retryAt`: while it waits, when its timer tries again by itself (performance.now(): a clock corrected meanwhile moves nothing).
 *  `upload`: the hub's name for its upload on its way, where it has one (upload-parts.ts).
 *  `there`: what it is and where the hub has it, for one whose bytes could not be asked for yet, or that goes up again under a new name. */
export type DraftFile = { key: string; file?: File; /** The same picture made smaller, which goes up in its place (photo-size.ts). */ small?: File; /** The app makes it smaller on its way. */ less?: true; /** Goes up as it is: begun so, or it could not be made smaller. */ whole?: true; there?: { file: NonNullable<KeptFile['file']>; at: Attachment }; library?: LibraryItem; name: string; description: string; spoiler: boolean; preview?: string; attachment?: Attachment; upload?: string; error?: string; /** That stands however often it is tried (unreadable-file.ts): no Retry. */ final?: boolean; progress?: number; missed?: boolean; waiting?: boolean; retryAt?: number; unsaved?: boolean; /** A voice note, which its message sends with its other files. */ note?: Spoken }
/** What a reload finds of it. No bytes: no room to keep them, it comes back from the hub. */
export type KeptFile = { key: string; name: string; description: string; spoiler: boolean; file?: { name: string; type: string; lastModified: number }; blob?: Blob; /** The device has its bytes, also while it does not give them. */ ref?: string; attachment?: Attachment; /** The hub has it under the name from before: it goes up again. */ renamed?: true; library?: LibraryItem; less?: true; whole?: true; note?: Spoken }
/** The photo library as the draft needs it (photos.ts): a thumbnail's address, which ids are
 *  still there, and the upload of one, with a way to stop it. */
export type DraftLibrary = { thumb: (id: string) => string; still: (ids: string[]) => Promise<string[]>; upload: (id: string, filename: string, progress: (part: number) => void, key: string, begun: (upload: string) => void, less: boolean) => { done: Promise<Attachment>; /** When nothing of it is under way any more, which can be after `done`. */ ended?: Promise<void>; /** `keep`: it goes on later. */ cancel: (keep?: boolean) => void } }
/** `mine`: whether this page has had that file in the draft. One it never had is another window's, and stays. */
export type FileKeep = {
  load: (draft: string) => Promise<KeptFile[] | undefined>
  save: (draft: string, files: KeptFile[], mine: (key: string) => boolean) => Promise<void>
  move?: (from: string, to: string, keys: readonly string[]) => Promise<void>
}
/** Back from the hub: its bytes, `null` when the hub no longer has it, `undefined` when it can't be reached. */
export type Fetched = Blob | null | undefined

// What is kept where the browser does not say how much room it has.
export const FILE_KEPT_MAX = 10 * 1024 * 1024
export const DRAFT_KEPT_MAX = 25 * 1024 * 1024

/** What an upload of it is known by on this device: an edited picture keeps its key, and with the time of its bytes one never
 *  goes on where another stopped. A photo of the phone's library the app names by its bytes as well. */
export const uploadedAs = (u: Pick<DraftFile, 'key' | 'library' | 'file' | 'small' | 'less' | 'there'>) => (u.library && !u.small ? u.key + (u.less ? ':less' : '') : `${u.key}:${(sends(u) ?? u.there!.file).lastModified}`)
const nameOf = ({ name, small }: Pick<DraftFile, 'name' | 'small'>) => (small ? name.replace(/\.hei[cf]$/i, '.jpg') : name)
export const uploadName = (u: Pick<DraftFile, 'name' | 'spoiler' | 'small'>) => (u.spoiler ? 'SPOILER_' : '') + nameOf(u)
/** The bytes of it that this page has and sends. */
export const sends = (u: Pick<DraftFile, 'file' | 'small'>) => u.small ?? u.file
/** image, video, or what its type says. */
export const fileKind = (u: DraftFile) => u.library?.kind ?? (u.file ?? u.there?.file)?.type.split('/')[0] ?? ''
/** A library item the box says nothing of: not at the hub yet, and nobody waits for it before Send. */
export const awaitsSend = (u: DraftFile) => Boolean(u.library) && !u.attachment && !u.error && !u.waiting && u.progress === undefined
/** On its way to the hub. */
export const uploading = (u: DraftFile) => !u.attachment && !u.error && !u.waiting && !awaitsSend(u)
/** Another account's: nothing of it goes up under this one. */
const foreign = (draft: string) => Boolean(writer()) && /^(draft|send):/.test(draft) && !draft.startsWith(`draft:${writer()}:`) && !draft.startsWith(`send:${writer()}:`)
const visual = (type: string) => /^(image|video)\//.test(type)
const whatOf = ({ name, type, lastModified }: File): NonNullable<KeptFile['file']> => ({ name, type, lastModified })
const NONE: DraftFile[] = []
const AWAY = new Error('The hub could not be reached.')
const bytesOf = (files: KeptFile[]) => files.reduce((sum, k) => sum + (k.blob?.size ?? 0), 0)

// How long a try may take to end before what waits for that goes all the same.
const ENDS_MS = 5000
export function createDraftFiles(deps: {
  /** `progress`: told the part sent so far, 0 to 1. `stop`: ends it. `begun`: told the hub's name for it. */
  upload: (file: Blob, filename: string, progress: (part: number) => void, stop: AbortController, key: string, begun: (upload: string) => void, note?: Spoken) => Promise<Attachment>
  /** What an upload of this file waits for before it may go; nothing, as a rule. */
  freed?: (key: string) => Promise<unknown> | undefined
  /** `bytes`: the file itself is wanted; otherwise only whether the hub still has it. */
  fetchBack: (a: Attachment, bytes: boolean) => Promise<Fetched>
  keep: FileKeep
  hold?: () => () => void
  /** The last outstanding upload in a batch completed. */
  uploaded?: () => void
  /** A kept file the hub no longer has, and that cannot be uploaded again. */
  onLost?: (draft: string, name: string) => void
  /** The phone's photo library; null where there is none. */
  library?: () => Promise<DraftLibrary | null>
  /** An upload that never reached the hub (no connection, a restart): it waits and goes again. */
  unreached?: (e: unknown) => boolean
  /** Runs `say` when one that waits since then says so, and gives the way to call it off; absent, it says so at once. */
  told?: (say: () => void, since: number) => () => void
  /** Files taken out of a draft here, or sent: another window may show them too. */
  gone?: (draft: string, keys: readonly string[]) => void
  /** Whether a library's photo may go up now while it lies in the box; absent, none does. */
  ahead?: () => boolean
  /** Whether one that goes up while it lies there can make room and go on later; else it goes to its end. */
  rests?: () => boolean
  /** When a change in the boxes is over, before the next one goes up. */
  later?: (run: () => void) => void
  /** Taken out of a box, by the hub's name for the file or for its unfinished upload: the hub need not keep it. */
  letGo?: (what: { attachment: string } | { upload: string }) => void
  /** Whether the hub may have forgotten a photo that lay in a box as long as this one. */
  stale?: (a: Attachment) => boolean
  /** Pictures that go up smaller: whether this one would now, and the smaller one, or nothing where that does not work out. */
  small?: { wants: (u: DraftFile) => boolean; make: (u: DraftFile) => Promise<File | null>; /** Whether the app makes this one smaller itself. */ by?: (u: DraftFile) => boolean }
  /** The bytes the device can still give to kept files; undefined where it does not say. */
  room?: () => Promise<number | undefined>
}) {
  const drafts = new Map<string, DraftFile[]>()
  // Every file this page has had, sent and removed ones too.
  const had = new Set<string>()
  // The latest upload per file, settled or not, for a send to wait on.
  const jobs = new Map<string, Promise<Attachment | null>>()
  // How to stop a file's upload on its way: one removed, renamed or edited is not sent to its end.
  // `gone`: it is not wanted any more. `rest`: a library's photo makes room for a while.
  const stops = new Map<string, (how?: 'gone' | 'rest') => void>()
  // The library's photo that goes up while it lies in the box, how far it is, and what makes it an upload like any other.
  const ahead = new Map<string, { part: number; sent: () => void }>()
  // Turned away while they lay there: not again before Send, which says why. A film that made room once waits for Send too:
  // on such a line it would be read and begun again at every chat he opens.
  const refused = new Set<string>()
  // A library item's try, until the app is through with it: one file does not go twice at a time, and what the hub has of it
  // is let go of only then, or a try still under way would begin it again.
  const ending = new Map<string, Promise<unknown>>()
  // The bytes of a file that waits for the hub: by its next try the picked one may be moved, deleted or written
  // to (a screenshot dragged from its corner, a log an agent still writes), and then it cannot be read any more.
  const copies = new Map<string, Blob>()
  /** The copy an upload began with. */
  const began = new WeakMap<Promise<unknown>, Blob>()
  const copy = (draft: string, u: DraftFile) => {
    const { key } = u, file = sends(u)
    if (!file || file.size > FILE_KEPT_MAX || copies.has(key)) return
    void file.arrayBuffer().then((bytes) => { if (list(home(draft, key)).some((u) => u.key === key && sends(u) === file && !u.attachment)) copies.set(key, new Blob([bytes], { type: file.type })) }, () => {})
  }
  // The draft each file is in now: one that moves takes its upload along, which is told of there.
  const homes = new Map<string, string>()
  const home = (draft: string, key: string) => homes.get(key) ?? draft
  const restored = new Map<string, Promise<void>>()
  const listeners = new Set<() => void>()
  const writes = new Map<string, Promise<void>>()
  const unreadable = new Set<string>()
  // A file waiting for the hub: the send that waits on it is handed its next upload, and a timer
  // tries again in case the connection's return goes unnoticed (a hub restart behind a live link).
  const later = new Map<string, (next: Promise<Attachment | null>) => void>()
  // The timer's own tries come AGAIN_MS apart (`tries`: how many of its waits have begun). Between two
  // of them an answer from the hub may bring ONE try early (`answered`). On the page's own clock:
  // `at`, when the last try ended; `due`, when the timer's own next try is. `hurried`: this wait has
  // had its early try (set, on its way or failed); `early`: the try on its way is that one.
  // `since`: when the first of its tries missed.
  const timers = new Map<string, { timer: ReturnType<typeof setTimeout>; tries: number; since: number; at: number; due: number; hurried: boolean; early: boolean }>()
  // Of one that waits and does not say so yet: how to call that off.
  const untold = new Map<string, () => void>()
  const AGAIN_MS = [3_000, 10_000, 30_000]
  const again = (draft: string, key: string, wait: number) => setTimeout(() => {
    const at = home(draft, key)
    if (list(at).find((x) => x.key === key)?.missed) start(at, key)
  }, wait)
  const settle = (key: string) => {
    later.get(key)?.(Promise.resolve(null))
    later.delete(key)
    clearTimeout(timers.get(key)?.timer)
    timers.delete(key)
  }

  const list = (draft: string) => drafts.get(draft) ?? NONE
  // The bytes each draft has on the device, as last written: its room beside what is still free.
  const held = new Map<string, number>()
  const caps = async (draft: string) => {
    const room = await deps.room?.().catch(() => undefined)
    if (room === undefined) return { file: FILE_KEPT_MAX, total: DRAFT_KEPT_MAX }
    const total = Math.max(0, room) + (held.get(draft) ?? 0)
    return { file: total, total }
  }
  const kept = (files: DraftFile[], cap: { file: number; total: number }) => {
    let total = 0
    const fitting = new Set<string>()
    // The ones the hub does not have yet first: another can come back from there.
    for (const u of [...files.filter((u) => !u.attachment), ...files.filter((u) => u.attachment)]) {
      const bytes = sends(u)
      if (!bytes || bytes.size > cap.file || total + bytes.size > cap.total) continue
      total += bytes.size
      fitting.add(u.key)
    }
    return files.flatMap((u): KeptFile[] => {
      const fits = fitting.has(u.key), bytes = sends(u)
      if (!fits && !u.library && u.there) return [{ key: u.key, name: u.name, description: u.description, spoiler: u.spoiler, file: u.there.file, attachment: u.attachment ?? u.there.at, ...(!u.attachment && { renamed: true as const }) }]
      if (u.library) return [{ key: u.key, name: u.name, description: u.description, spoiler: u.spoiler, library: u.library, ...(u.less && { less: u.less }), ...(u.whole && { whole: u.whole }), ...(u.small && fits && { file: whatOf(u.small), blob: u.small }), ...(u.attachment && { attachment: u.attachment }) }]
      if (!bytes) return []
      if (!fits && !u.attachment) return []
      // The smaller one is all that is kept of it, under the name it goes up by.
      return [{ key: u.key, name: nameOf(u), description: u.description, spoiler: u.spoiler, file: whatOf(bytes), ...(fits && { blob: bytes }), ...(u.attachment && { attachment: u.attachment }), ...(u.note && { note: u.note }) }]
    })
  }
  // One write at a time per draft, in order, each with the draft as it is by then; never
  // before the reload's files have been read back.
  const persist = (draft: string) => {
    const next = Promise.all([writes.get(draft), restored.get(draft)]).then(async () => {
      if (writes.get(draft) !== next) return
      const cap = await caps(draft)
      if (writes.get(draft) !== next) return
      const files = kept(list(draft), cap)
      const saved = new Set<string>()
      if (!unreadable.has(draft)) {
        try {
          await deps.keep.save(draft, files, (key) => had.has(key))
          held.set(draft, bytesOf(files))
          for (const file of files) saved.add(file.key)
        } catch { /* a failed write leaves the draft in memory only */ }
      }
      if (writes.get(draft) !== next) return
      const current = list(draft)
      if (current.every(u => saved.has(u.key))) localFileChanges.delete(draft)
      if (current.some((u) => !!u.unsaved === saved.has(u.key))) {
        set(draft, current.map((u) => ({ ...u, unsaved: !saved.has(u.key) })), false)
      }
    })
    writes.set(draft, next)
  }
  const set = (draft: string, files: DraftFile[], save = true) => {
    if (files.length) drafts.set(draft, files)
    else drafts.delete(draft)
    for (const u of files) { had.add(u.key); homes.set(u.key, draft) }
    if (save) localFileChanges.add(draft)
    // A restore or progress update must not overwrite a newer list change.
    if (save || !filesPresent.has(draft)) notePresence(draft, filesPresent, files.length > 0)
    for (const l of listeners) l()
    if (!save) return
    persist(draft)
    soon()
  }
  const patch = (draft: string, key: string, change: Partial<DraftFile>) => {
    const files = list(draft)
    if (files.some((u) => u.key === key)) set(draft, files.map((u) => (u.key === key ? { ...u, ...change } : u)))
  }
  // `gone`: not to go on later either, so the hub need not keep what it has.
  const halt = (key: string, how?: 'gone' | 'rest') => {
    untold.get(key)?.()
    untold.delete(key)
    jobs.delete(key)
    ahead.delete(key)
    stops.get(key)?.(how)
    stops.delete(key)
  }
  const over = (key: string) => (ending.has(key) ? Promise.race([ending.get(key), new Promise((resolve) => setTimeout(resolve, ENDS_MS))]) : undefined)
  // Not wanted any more: also what the hub has of it by now. The app does not let go of a try that had ended before.
  const drop = (u: DraftFile) => {
    halt(u.key, 'gone')
    if (!deps.letGo || !(u.library || u.upload)) return
    const what = u.attachment ? { attachment: u.attachment.id } : u.library && u.upload ? { upload: u.upload } : undefined
    if (what) void Promise.resolve(over(u.key)).then(() => deps.letGo!(what))
  }
  const forget = (files: DraftFile[], gone: boolean) => {
    for (const u of files) {
      if (u.preview && u.file) URL.revokeObjectURL(u.preview)
      copies.delete(u.key)
      gone ? drop(u) : halt(u.key)
    }
  }

  // The pictures being made smaller, one after the other. `stop`: it goes as it is instead.
  type Making = { small: Promise<File | null>; stop: () => void }
  const making = new Map<string, Making>()
  let made: Promise<unknown> = Promise.resolve()
  const getsSmall = (u: DraftFile) => !u.small && !u.whole && !u.less && !u.attachment && !u.upload && Boolean(deps.small?.wants(u) && !deps.small.by?.(u))
  const makeSmall = (draft: string, u: DraftFile) => {
    const has = making.get(u.key)
    if (has) return has.small
    let stop = () => {}
    const stopped = new Promise<null>((resolve) => { stop = () => resolve(null) })
    const here = (): boolean => making.get(u.key) === one
    const turn: Promise<File | null> = made.then(() => (here() ? deps.small!.make(u) : null)).catch(() => null)
    made = turn
    const one: Making = { stop, small: Promise.race([turn, stopped]).then((small) => {
      if (!here()) return null
      making.delete(u.key)
      patch(home(draft, u.key), u.key, small ? { small } : { whole: true })
      return small
    }) }
    making.set(u.key, one)
    return one.small
  }
  // At once, not first at Send: he may put the phone away right after it.
  const prepare = () => {
    if (deps.small) for (const [draft, files] of drafts) if (!foreign(draft)) for (const u of files) if (u.library && getsSmall(u)) void makeSmall(draft, u)
  }

  // One at a time, a photo before a film and the newest first, as the app prepares them, and nothing beside what he sends
  // or has just added.
  const next = () => {
    if (ahead.size || !deps.ahead?.()) return
    const mine = [...drafts].flatMap(([draft, files]) => (foreign(draft) ? [] : files.map((u) => ({ draft, u }))))
    if (mine.some(({ u }) => uploading(u) || u.missed)) return
    const lying = mine.filter(({ draft, u }) => draft.startsWith('draft:') && awaitsSend(u) && !jobs.has(u.key) && !refused.has(u.key) && !making.has(u.key))
    const one = lying.findLast(({ u }) => u.library!.kind === 'image') ?? lying.at(-1)
    if (one) start(one.draft, one.u.key, true, true)
  }
  let coming = false
  const soon = () => {
    if (coming || !deps.ahead) return
    coming = true
    ;(deps.later ?? queueMicrotask)(() => { coming = false; prepare(); next() })
  }

  // How far an upload has gone, shown on its file (by the whole percent) and not kept, while
  // `still` says it is the file's upload (a retry or a rename starts another).
  const reporter = (from: string, key: string, still: () => boolean) => (part: number) => {
    const lying = still() && ahead.get(key)
    if (lying) return void (lying.part = Math.max(lying.part, Math.min(1, part)))
    const draft = home(from, key), files = list(draft)
    const u = files.find((x) => x.key === key)
    if (still() && u && !u.attachment && !u.error && !u.missed && part <= 1 && Math.floor(part * 100) > Math.floor((u.progress ?? 0) * 100)) set(draft, files.map((x) => (x.key === key ? { ...x, progress: part } : x)), false)
  }
  // The hub's name for that upload; not kept either, a next one has the same.
  const namer = (from: string, key: string, still: () => boolean) => (upload: string) => {
    const draft = home(from, key), files = list(draft)
    if (still() && files.some((x) => x.key === key && x.upload !== upload)) set(draft, files.map((x) => (x.key === key ? { ...x, upload } : x)), false)
  }
  // A library item goes from the app straight to the hub: its progress shows, and is not kept.
  const fromLibrary = (draft: string, key: string, item: LibraryItem, filename: string, less: boolean): Promise<Attachment> => {
    let stopped = false
    let stop: ((keep?: boolean) => void) | undefined
    const cancel = (how?: 'gone' | 'rest') => { stopped = true; stop?.(how === 'rest') }
    stops.set(key, cancel)
    // Native reports can arrive after the result or during a later retry.
    const still = () => stops.get(key) === cancel, sent = reporter(draft, key, still)
    return (async () => {
      const library = await deps.library?.()
      if (foreign(draft)) throw new Error('The active account changed.')
      if (!library) throw new Error('The photo library is not available.')
      await deps.freed?.(key)
      await over(key)
      if (stopped) throw new Error('cancelled')
      const up = library.upload(item.id, filename, sent, uploadedAs({ key, library: item, ...(less && { less }) }), namer(draft, key, still), less)
      const ended = (up.ended ?? up.done.then(() => {}, () => {})).then(() => { if (ending.get(key) === ended) ending.delete(key) })
      ending.set(key, ended)
      stop = up.cancel
      return up.done
    })()
  }
  /** The bytes of a file only the hub has, into the page. Without an answer nothing changes. */
  const fetched = async (draft: string, key: string): Promise<Fetched> => {
    const there = list(draft).find((x) => x.key === key)?.there
    if (!there) return undefined
    const bytes = await deps.fetchBack(there.at, true)
    const at = home(draft, key), now = list(at).find((x) => x.key === key)
    if (!bytes || now?.there !== there || now.file) return bytes
    const file = fileOf(bytes, there.file)
    // On its way up again it keeps its place at the hub until it is there: the device may have no room for it.
    patch(at, key, { file, ...(now.attachment && { there: undefined }), ...(visual(file.type) && { preview: URL.createObjectURL(file) }) })
    return file
  }
  // Asked for just now, and no answer: not again at every other answer of the hub's.
  const asked = new Set<string>()
  const fetchMissing = () => {
    for (const [draft, files] of drafts) for (const u of files) {
      // A message that goes needs none.
      if (!u.there || !u.attachment || asked.has(u.key) || foreign(draft) || draft.startsWith('send:')) continue
      asked.add(u.key)
      void fetched(draft, u.key).then((bytes) => {
        setTimeout(() => asked.delete(u.key), bytes === undefined ? AGAIN_MS[0] : 0)
        const at = home(draft, u.key)
        // Sent meanwhile: the hub says it of the message, which comes back with every file it had.
        if (bytes !== null || at.startsWith('send:') || !list(at).some((x) => x.key === u.key && x.there === u.there)) return
        api.remove(at, [u.key])
        deps.onLost?.(at, u.name)
      })
    }
  }
  const start = (draft: string, key: string, quiet = false, lying = false) => {
    if (foreign(draft)) return
    const u = list(draft).find((x) => x.key === key)
    if (!u) return
    halt(key)
    // Decided once: what the hub has of it is of the one or of the other.
    const small = getsSmall(u), less = Boolean(u.library && !u.small && !u.whole && (u.less || (deps.small?.wants(u) && deps.small.by?.(u))))
    const waited = timers.get(key)
    if (waited) { clearTimeout(waited.timer); waited.early = false }
    // One that missed goes on from as far as it was: what it sends again is not told.
    patch(draft, key, { attachment: undefined, upload: undefined, error: undefined, final: undefined, missed: undefined, waiting: undefined, retryAt: undefined, progress: (u.missed ? u.progress : undefined) ?? (u.library && !lying ? 0 : undefined), ...(less ? { less: true as const } : deps.small && !u.small && !small && { whole: true as const }) })
    // Nothing is lost with one that lies in the box: it goes on after a restart.
    let release = lying ? undefined : deps.hold?.()
    const mine = { part: 0, sent: () => {
      ahead.delete(key)
      quiet = false
      release = deps.hold?.()
      patch(home(draft, key), key, { progress: mine.part })
    } }
    if (lying) ahead.set(key, mine)
    const still = () => jobs.get(key) === job, sent = reporter(draft, key, still)
    const stop = new AbortController()
    if (!u.library || u.small || small) stops.set(key, (how) => stop.abort(how === 'gone' ? DROPPED : undefined))
    const going = () => { if (stop.signal.aborted) throw new Error('cancelled') }
    const go = (bytes: Blob, as: DraftFile) => deps.upload(bytes, uploadName(as), sent, stop, uploadedAs(as), namer(draft, key, still), u.note)
    const send = (bytes: Blob, as = u) => {
      const freed = deps.freed?.(key)
      return freed ? freed.then(() => { going(); return go(bytes, as) }) : go(bytes, as)
    }
    const whole = () => u.library ? fromLibrary(draft, key, u.library, uploadName(u), less) : u.file ? send(copies.get(key) ?? u.file) : fetched(draft, key).then((bytes) => {
      going()
      if (!bytes) throw bytes === null ? new Error('The original attachment is no longer available.') : AWAY
      return send(bytes)
    })
    const job: Promise<Attachment | null> = (u.small ? send(copies.get(key) ?? u.small) : small ? makeSmall(draft, u).then((file) => {
      going()
      return file ? send(file, { ...u, small: file }) : whole()
    }) : whole()).then(
      (attachment) => {
        release?.()
        if (jobs.get(key) !== job) return null
        timers.delete(key)
        copies.delete(key)
        ahead.delete(key)
        const at = home(draft, key)
        patch(at, key, { attachment, there: undefined, progress: undefined })
        if (!quiet && list(at).every((f) => f.attachment || awaitsSend(f))) deps.uploaded?.()
        return attachment
      },
      (e: unknown): Attachment | null | Promise<Attachment | null> => {
        // Let go of the hold now: a file waiting for the hub must not keep the app from restarting.
        release?.()
        if (jobs.get(key) !== job) return null
        if (ahead.delete(key)) {
          jobs.delete(key)
          stops.delete(key)
          if (!deps.unreached?.(e)) refused.add(key)
          // Without a line the next comes when there is one again (`resume`), or at the timer's pace.
          setTimeout(soon, refused.has(key) ? 0 : AGAIN_MS.at(-1))
          return null
        }
        if (e === AWAY || deps.unreached?.(e)) {
          // Not failed: it waits, and goes again when the hub can be reached. A send waiting on
          // this upload waits on the next one.
          copy(draft, list(home(draft, key)).find((x) => x.key === key) ?? u)
          const was = timers.get(key), now = performance.now()
          // A try an answer brought early has failed too: the timer's own next try stays where it was
          // (and never sooner than the first wait after this one), and no answer brings another before
          // it. Any other miss begins the timer's next wait.
          const tries = was?.early ? was.tries : (was?.tries ?? 0) + 1
          const wait = was?.early ? Math.max(AGAIN_MS[0]!, was.due - now) : AGAIN_MS[Math.min(tries - 1, AGAIN_MS.length - 1)]!
          const since = was?.since ?? now, say = () => patch(home(draft, key), key, { waiting: true })
          patch(home(draft, key), key, { missed: true, retryAt: performance.now() + wait })
          timers.set(key, { tries, since, at: now, due: now + wait, hurried: Boolean(was?.early), early: false, timer: again(draft, key, wait) })
          if (deps.told) untold.set(key, deps.told(say, since))
          else say()
          return new Promise<Promise<Attachment | null>>((resolve) => later.set(key, resolve)).then((next) => next)
        }
        const failed = () => {
          timers.delete(key)
          patch(home(draft, key), key, { error: (e instanceof Error && e.message) || 'Upload failed', final: e instanceof UnreadableFile, progress: undefined })
          return null
        }
        const bytes = sends(list(home(draft, key)).find((x) => x.key === key) ?? u)
        if (!(e instanceof UnreadableFile) || !bytes) return failed()
        if (u.library) {
          // The library has it still.
          patch(home(draft, key), key, { small: undefined, whole: true, upload: undefined })
          start(home(draft, key), key, quiet)
          return jobs.get(key)!
        }
        // What the page holds of it cannot be read: the device keeps it too.
        return keptCopy(home(draft, key), key, copies.get(key) ?? bytes).then((blob) => {
          if (jobs.get(key) !== job) return null
          if (!blob) return failed()
          copies.set(key, blob)
          start(home(draft, key), key, quiet)
          return jobs.get(key)!
        })
      },
    ).finally(() => {
      if (jobs.get(key) === job) stops.delete(key)
    })
    jobs.set(key, job)
    const from = copies.get(key)
    if (from) began.set(job, from)
    // A send waiting on this file's last upload now waits on this one.
    const waiting = later.get(key)
    later.delete(key)
    waiting?.(job)
  }

  /** The device's own bytes of a file whose bytes here cannot be read, once they can be; nothing for one that can. */
  const keptCopy = async (draft: string, key: string, file: Blob) => await opens(file) ? null : onceRead(async () => {
    // It may be sent meanwhile, or come back: it lies with the draft it is in by now, once that is written.
    const at = home(draft, key)
    await writes.get(at)
    // Of an edited picture only the bytes of that edit: one that could not be stored left those from before it there.
    const now = list(at).find((u) => u.key === key), edit = now && sends(now)?.lastModified
    const blob = (await deps.keep.load(at))?.find((k) => k.key === key && k.file?.lastModified === edit)?.blob
    if (home(draft, key) !== at) return undefined
    if (!blob || (file.size && blob.size !== file.size)) return null
    return await opens(blob) ? blob : undefined
  })

  // The kept file itself where it can be: a new one would be kept anew and the old one deleted, and what
  // WebKit reads from storage cannot be read once its row is gone.
  const fileOf = (blob: Blob, was: NonNullable<KeptFile['file']>) =>
    blob instanceof File && blob.name === was.name && blob.type === (was.type || blob.type) ? blob : new File([blob], was.name, { type: was.type || blob.type, lastModified: was.lastModified })

  const revive = async (draft: string, k: KeptFile): Promise<DraftFile | null> => {
    let blob = k.blob
    let attachment = k.attachment
    if (k.library) {
      // By its id: its picture is the library's again, and one already at the hub need not go twice.
      // Just after a start the app can fail to say whether it has one (photos.ts).
      const library = await onceRead(async () => (await deps.library?.()) ?? undefined)
      if (!library) {
        deps.onLost?.(draft, k.name)
        return null
      }
      if (attachment && (await deps.fetchBack(attachment, false)) === null) attachment = undefined
      const small = blob && k.file && !attachment && !await damaged(blob).catch(() => true) ? fileOf(blob, k.file) : undefined
      return { key: k.key, library: k.library, name: k.name, description: k.description, spoiler: k.spoiler, preview: library.thumb(k.library.id), ...(small && { small }), ...(k.less && { less: k.less }), ...(k.whole && { whole: k.whole }), ...(attachment && { attachment }) }
    }
    if (!k.file) return null
    // Its upload may have begun.
    const whole = deps.small && { whole: true as const }
    if (k.renamed && attachment) return { ...whole, key: k.key, there: { file: k.file, at: attachment }, name: k.name, description: k.description, spoiler: k.spoiler }
    if (attachment) {
      const gone = !blob || await damaged(blob).catch(() => true)
      const back = await deps.fetchBack(attachment, gone)
      if (back === null) attachment = undefined
      else if (back && gone) blob = back
      // No answer says nothing about the file: it stays, and its bytes come when the hub does.
      else if (!blob) return { ...whole, key: k.key, there: { file: k.file, at: attachment }, name: k.name, description: k.description, spoiler: k.spoiler, attachment }
    }
    if (!blob) {
      deps.onLost?.(draft, k.name)
      return null
    }
    const file = fileOf(blob, k.file)
    return { ...whole, key: k.key, file, name: k.name, description: k.description, spoiler: k.spoiler, ...(visual(file.type) && { preview: URL.createObjectURL(file) }), ...(attachment && { attachment }) }
  }

  const api = {
    list,
    find: (key: string) => list(homes.get(key) ?? '').find((u) => u.key === key),
    /** The library's photos that are not at the hub yet, in a box or in a message that goes. The one picked last is last. */
    libraryIds(): string[] {
      const at = new Map([...drafts].flatMap(([draft, files]) => (foreign(draft) ? [] : files.flatMap((u) => (u.library && !u.attachment && !u.small && !getsSmall(u) ? [[u.key, u.library.id] as const] : [])))))
      return [...new Set([...had].reverse().flatMap((key) => at.get(key) ?? []))].reverse()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** Once per draft and page: what a reload left of it joins what has been added since. */
    restore(draft: string): Promise<void> {
      let done = restored.get(draft)
      if (done) return done
      done = (async () => {
        // One refusal is not the last word, nor is a row that comes before its bytes: said gone, it was written anew
        // without them. What never could be read is not permission to replace an older draft.
        let saved: KeptFile[] | undefined
        await onceRead(async () => {
          saved = undefined // what a try before gave without its bytes is no answer either
          saved = (await deps.keep.load(draft)) ?? []
          return saved.every((k) => k.blob || !(k.ref || k.file && !k.attachment)) || undefined
        })
        if (!saved) return void unreadable.add(draft)
        if (!saved.length) return
        for (const k of saved) had.add(k.key)
        held.set(draft, bytesOf(saved))
        let back = (await Promise.all(saved.map(async (k) => { const u = await revive(draft, k); return u && k.note ? { ...u, note: k.note } : u }))).filter((u): u is DraftFile => u !== null)
        // Photos deleted from the library, or no longer shared with the app, since they were ticked.
        const ids = back.flatMap((u) => (u.library ? [u.library.id] : []))
        const still = ids.length ? await deps.library?.().then((library) => library?.still(ids)).catch(() => undefined) : undefined
        if (still) {
          // A photo picked through iOS's own picker that PhotoKit could not name (`pick-…`) lasts
          // only while the app runs: gone after a relaunch, it goes quietly.
          for (const u of back) if (u.library && !still.includes(u.library.id) && !u.library.id.startsWith('pick-')) deps.onLost?.(draft, u.name)
          back = back.filter((u) => !u.library || still.includes(u.library.id))
        }
        const here = new Set(list(draft).map((u) => u.key))
        const fresh = back.filter((u) => !here.has(u.key))
        set(draft, [...fresh, ...list(draft)], fresh.length !== saved.length)
        for (const u of fresh) {
          if (u.attachment) jobs.set(u.key, Promise.resolve(u.attachment))
          else if (u.file || u.there) start(draft, u.key, true)
        }
        soon()
      })().catch(() => {})
      restored.set(draft, done)
      return done
    },
    /** `preview`: the address of the one file, where it has one already; let go of here. */
    add(draft: string, files: Iterable<File>, preview?: string) {
      const added = [...files].map((file): DraftFile => {
        const spoiler = file.name.startsWith('SPOILER_')
        return { key: `${file.name}-${Math.random()}`, file, name: spoiler ? file.name.slice(8) || 'file' : file.name, description: '', spoiler, ...(visual(file.type) && { preview: preview ?? URL.createObjectURL(file) }) }
      })
      set(draft, [...list(draft), ...added])
      for (const u of added) start(draft, u.key)
    },
    /** The voice note of a message that has files, before them. */
    addNote(draft: string, key: string, file: File, note: Spoken) {
      set(draft, [{ key, file, name: file.name, description: '', spoiler: false, note }, ...list(draft)])
      start(draft, key)
    },
    /** A photo or video from the library: nothing is uploaded until the message is sent. */
    addLibrary(draft: string, item: LibraryItem & { name: string }, preview: string) {
      api.addLibraries(draft, [{ item, preview }])
    },
    /** Several at once (a pick of many): one change to the draft, not one each. Ones already in it are left. */
    addLibraries(draft: string, items: Array<{ item: LibraryItem & { name: string }; preview: string }>) {
      const here = new Set(list(draft).flatMap((u) => (u.library ? [u.library.id] : [])))
      const added = items.filter(({ item }) => !here.has(item.id) && (here.add(item.id), true)).map(({ item, preview }): DraftFile => {
        const { name, ...library } = item
        const spoiler = name.startsWith('SPOILER_')
        return { key: `library-${item.id}-${Math.random()}`, library: { id: library.id, kind: library.kind, width: library.width, height: library.height, ...(library.durationSecs && { durationSecs: library.durationSecs }) }, name: spoiler ? name.slice(8) || 'file' : name, description: '', spoiler, preview }
      })
      if (added.length) set(draft, [...list(draft), ...added])
    },
    /** An edited picture in place of the file it was made from: the same name, alt text and
     *  spoiler mark, uploaded again. `preview`: its address, let go of here. */
    replaceFile(draft: string, key: string, file: File, preview = visual(file.type) ? URL.createObjectURL(file) : undefined) {
      const u = list(draft).find((x) => x.key === key)
      if (!u || (!u.file && !u.library)) return void (preview && URL.revokeObjectURL(preview))
      // A photo the app held: edited, it is a picture in the page now, uploaded by the page. Its
      // thumbnail was the library's (not a blob of ours to let go).
      if (u.file && u.preview) URL.revokeObjectURL(u.preview)
      const name = u.file && file.name !== u.file.name ? file.name : u.name
      copies.delete(key)
      making.delete(key)
      drop(u)
      patch(draft, key, { file, small: undefined, less: undefined, whole: undefined, upload: undefined, there: undefined, library: undefined, name, preview, attachment: undefined, error: undefined, final: undefined, progress: undefined })
      start(draft, key)
    },
    /** Sending: every library item that has not gone up yet starts now, and what goes up already is said from here on.
     *  `settled` waits for each. */
    begin(draft: string) {
      if (draft.startsWith('draft:')) api.renewStale(draft)
      // It has the line for itself.
      api.rest(draft)
      for (const u of list(draft)) {
        refused.delete(u.key)
        if (ahead.has(u.key)) ahead.get(u.key)!.sent()
        else if (awaitsSend(u) && !jobs.has(u.key)) start(draft, u.key)
      }
    },
    /** Before a send looks which files are there: a photo that lay in the box for so long that the hub may have let go of
     *  it goes up again. */
    renewStale(draft: string) {
      for (const u of list(draft)) {
        if (!u.library || !u.attachment || !deps.stale?.(u.attachment)) continue
        halt(u.key)
        patch(draft, u.key, { attachment: undefined })
      }
    },
    /** A photo that lies in a box may go up now, as far as `deps.ahead` lets it. */
    ahead: soon,
    /** It makes room, and goes on from there later. `but`: not one that lies in this draft. */
    rest(but?: string) {
      for (const key of [...ahead.keys()]) {
        const [draft, files] = [...drafts].find(([, files]) => files.some((u) => u.key === key)) ?? []
        const u = files?.find((u) => u.key === key)
        // What the page sends itself always can.
        if ((draft !== undefined && draft === but) || !(deps.rests?.() || u?.small)) continue
        halt(key, 'rest')
        if (u?.library?.kind === 'video') refused.add(key)
      }
    },
    /** He has left without sending: none of it goes on unseen. Where one cannot go on later, a photo well under way goes to
     *  its end, and a film goes at Send. */
    leave() {
      // Sent, and not smaller yet: the app can only go on with it as it is.
      for (const [key, one] of [...making]) if (homes.get(key)?.startsWith('send:')) one.stop()
      api.rest()
      if (deps.rests?.()) return
      for (const key of [...ahead.keys()]) if ([...drafts.values()].flat().find((u) => u.key === key)?.library?.kind === 'video') {
        halt(key)
        refused.add(key)
      }
    },
    /** Sent, or cancelled: files go from one draft to another, ahead of what is there, their uploads going on. */
    move(from: string, to: string, files: readonly DraftFile[]) {
      const keys = files.map((u) => u.key), had = new Set(keys)
      // As they are now: an upload may have gone on since `files` were read.
      const going = files.map((u) => list(from).find((x) => x.key === u.key) ?? u)
      // A message's own files begin here; a box may have some of its own still to be read back.
      if (!restored.has(to)) to.startsWith('send:') ? restored.set(to, Promise.resolve()) : void api.restore(to)
      const bytes = going.reduce((sum, u) => sum + (u.unsaved ? 0 : sends(u)?.size ?? 0), 0)
      // After what each had to write before, and before what each has to write now.
      const next = Promise.all([from, to].flatMap((d) => [writes.get(d), restored.get(d)])).then(() => deps.keep.move?.(from, to, keys)).then(() => {
        held.set(from, Math.max(0, (held.get(from) ?? 0) - bytes))
        held.set(to, (held.get(to) ?? 0) + bytes)
      }).catch(() => {})
      writes.set(from, next)
      writes.set(to, next)
      set(to, [...going, ...list(to).filter((u) => !had.has(u.key))])
      set(from, list(from).filter((u) => !had.has(u.key)))
      deps.gone?.(from, keys)
      return next
    },
    /** The message they were sent with holds them by itself now (outbox.ts): this page lets go of them, once
     *  every write of them has ended. What is kept on the device stays. */
    async release(draft: string) {
      for (let last; (last = writes.get(draft));) {
        await last
        if (writes.get(draft) === last) break
      }
      const files = list(draft)
      for (const u of files) { settle(u.key); homes.delete(u.key) }
      forget(files, false)
      set(draft, [], false)
      for (const kept of [writes, restored, held, filesPresent]) kept.delete(draft)
    },
    /** Not sent after all: a library item goes up only at Send, so one on its way stops. */
    unbegin(draft: string, keys: readonly string[]) {
      for (const u of list(draft)) {
        if (!keys.includes(u.key) || !u.library || u.attachment || u.error) continue
        settle(u.key)
        halt(u.key, 'gone')
        patch(draft, u.key, { progress: undefined, missed: undefined, waiting: undefined, retryAt: undefined })
      }
    },
    /** What is on its way of these stops, and goes on once it is `freed`. */
    restart(draft: string, keys: readonly string[]) {
      for (const u of list(draft)) if (keys.includes(u.key) && uploading(u) && !u.missed) start(draft, u.key, true)
    },
    change(draft: string, key: string, change: Pick<Partial<DraftFile>, 'name' | 'description' | 'spoiler'>) {
      const u = list(draft).find((x) => x.key === key)
      if (!u) return
      const renamed = uploadName({ ...u, ...change }) !== uploadName(u)
      if (u.library) {
        // It goes up at Send under the name it has by then; one that went up under the old name goes again.
        if (renamed || u.error) {
          // No upload replaces this one until Send. Release the old send and
          // its reconnect timer now, just as when removing an attachment.
          settle(key)
          refused.delete(key)
          drop(u)
        }
        patch(draft, key, { ...change, ...((renamed || u.error) && { attachment: undefined, upload: undefined, error: undefined, final: undefined, progress: undefined, missed: undefined, waiting: undefined, retryAt: undefined }) })
        return
      }
      patch(draft, key, { ...change, ...(renamed && u.file && u.attachment && { there: { file: whatOf(sends(u)!), at: u.attachment } }) })
      if (renamed) halt(key, 'gone')
      if (renamed || u.error) start(draft, key)
    },
    retry(draft: string, key: string) {
      // A retry action can outlive its failed tile. Do not replace a live
      // attempt or discard its receipt when the same action arrives again.
      const at = home(draft, key), u = list(at).find((x) => x.key === key)
      if (u && !u.attachment && !uploading(u)) start(at, key)
    },
    /** The hub can be reached again: every file waiting for it goes now. */
    resume() {
      for (const [draft, files] of drafts) for (const u of files) if (u.missed) start(draft, u.key)
      asked.clear()
      fetchMissing()
      soon()
    },
    /** The hub has just answered something else of this page's: a file waiting for it need not sit
     *  out its timer (30 s from the third miss on). One try is brought early in each of the timer's
     *  waits: AGAIN_MS[0] after the last try, or now if that is past. If that try fails too, the timer's
     *  own next try stands and further answers bring nothing before it: a hub that answers everything
     *  else and refuses uploads is sent the file twice in 30 s at most, not at every answer. */
    answered() {
      fetchMissing()
      for (const [draft, files] of drafts) for (const u of files) {
        const wait = u.missed ? timers.get(u.key) : undefined
        if (!wait || wait.hurried) continue
        const now = performance.now(), left = Math.max(0, AGAIN_MS[0]! - (now - wait.at))
        // The timer's own try is no later than that: nothing to bring forward.
        if (now + left >= wait.due) continue
        wait.hurried = true
        clearTimeout(wait.timer)
        wait.timer = setTimeout(() => {
          const at = home(draft, u.key)
          if (!list(at).find((x) => x.key === u.key)?.missed) return
          start(at, u.key)
          const going = timers.get(u.key)
          if (going) going.early = true
        }, left)
        patch(draft, u.key, { retryAt: performance.now() + left })
      }
    },
    /** What the page holds of its files cannot be read any more (device-db.ts): the ones the device keeps are read
     *  from there, and what the hub does not have yet goes up from its start. */
    async renew() {
      const lost = new Map([...drafts].flatMap(([, files]) => files.map((u) => [u.key, u.file] as const)))
      copies.clear()
      await Promise.all([...drafts.keys()].map(async (draft) => {
        // An edit may still be on its way there: until the last write has ended the device has what was before it.
        for (let last; (last = writes.get(draft));) {
          await last
          if (writes.get(draft) === last) break
        }
        const kept = async () => (await deps.keep.load(draft)) ?? []
        const read = await onceRead(async () => {
          const files = await kept()
          return await allOpen(files.filter((k) => lost.has(k.key))) ? files : undefined
        })
        for (const k of read ?? await kept().catch(() => [])) {
          const at = home(draft, k.key), u = list(at).find((x) => x.key === k.key)
          // Edited since: what the page has is all there is.
          if (!k.blob || !k.file || !u?.file || u.file !== lost.get(k.key) || (u.file.size && k.blob.size !== u.file.size) || k.file.lastModified !== u.file.lastModified) continue
          const file = fileOf(k.blob, k.file)
          if (u.preview) URL.revokeObjectURL(u.preview)
          patch(at, k.key, { file, preview: visual(file.type) ? URL.createObjectURL(file) : undefined })
          // One that waited for the same bytes may be on its way with them already. One that began with the old ones is not,
          // also where a copy was made since.
          const job = jobs.get(k.key), from = job && began.get(job)
          const goes = uploading(u) && from !== undefined && from === copies.get(k.key)
          if (!u.attachment && !goes) start(at, k.key, true)
        }
      }))
    },
    /** A send the hub refused: its files go back into the box they were sent from, already up. */
    putBack(draft: string, files: DraftFile[]) {
      const here = new Set(list(draft).map((u) => u.key))
      const back = files.filter((u) => !here.has(u.key)).map((u) => ({ ...u, missed: undefined, waiting: undefined, retryAt: undefined, progress: undefined, ...(u.file && visual(u.file.type) && { preview: URL.createObjectURL(u.file) }) }))
      for (const u of back) if (u.attachment) jobs.set(u.key, Promise.resolve(u.attachment))
      if (back.length) set(draft, [...back, ...list(draft)])
    },
    /** One he took out, back in its place as he had it. What went up of it was let go of, so it goes up anew, as one just
     *  added; one whose bytes the hub alone has stayed there. Under a key of its own, which it answers: the hub can still be
     *  about to let go of the first. */
    again(draft: string, was: DraftFile, at: number): string {
      const files = list(draft), same = files.find((u) => was.library && u.library?.id === was.library.id)
      if (same) return same.key
      const here = was.file || was.library
      const back: DraftFile = {
        ...was, key: `${was.key.slice(0, was.key.lastIndexOf('-') + 1)}${Math.random()}`, missed: undefined, waiting: undefined, retryAt: undefined, progress: undefined,
        ...(here && { attachment: undefined, upload: undefined, error: undefined, final: undefined, there: undefined }),
        ...(was.file && visual(was.file.type) && { preview: URL.createObjectURL(was.file) }),
      }
      if (back.attachment) jobs.set(back.key, Promise.resolve(back.attachment))
      set(draft, [...files.slice(0, at), back, ...files.slice(at)])
      if (was.file && !was.library) start(draft, back.key)
      return back.key
    },
    /** The upload a send waits for: the hub's file, or null if it failed or was superseded. */
    settled(key: string) {
      return jobs.get(key) ?? Promise.resolve(null)
    },
    /** Sent, and the hub has it: out of the box. */
    spent(draft: string, keys: readonly string[]) {
      for (const u of list(draft)) if (keys.includes(u.key)) { settle(u.key); forget([u], false) }
      set(draft, list(draft).filter((u) => !keys.includes(u.key)))
      deps.gone?.(draft, keys)
    },
    /** Taken out of the box. `elsewhere`: in another window, which has already kept the draft without them. */
    remove(draft: string, keys: readonly string[], elsewhere = false) {
      const files = list(draft)
      if (elsewhere && !files.some((u) => keys.includes(u.key))) return
      for (const k of keys) settle(k)
      // In another window it can be on its way, under the same key.
      forget(files.filter((u) => keys.includes(u.key)), !elsewhere)
      set(draft, files.filter((u) => !keys.includes(u.key)), !elsewhere)
      if (!elsewhere) deps.gone?.(draft, keys)
    },
    /** Every write so far has reached the keep. */
    // A write that a newer one took over from ends without a word of what the device has: until the last is through.
    flushed: async () => {
      for (let seen: Array<Promise<void>> = []; [...writes.values()].some((w) => !seen.includes(w));) await Promise.all(seen = [...writes.values()])
    },
  }
  return api
}
export type DraftFiles = ReturnType<typeof createDraftFiles>

export function useDraftFiles(files: DraftFiles, draft: string) {
  return useSyncExternalStore(files.subscribe, () => files.list(draft))
}
