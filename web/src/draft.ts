// The message box's draft per chat, as Discord keeps it: what is typed and the files added,
// with their names, alt text, spoiler marks and uploads. Switching chats keeps it, and so
// does closing the window, a relaunch or an app update. Text lives in localStorage under
// `draft:<chat>`; the files under the same key in IndexedDB, as their bytes (up to a cap)
// and the hub's upload id once there is one. Sending clears what was sent.
//
// A file's upload carries on when its chat is left, and shows again on coming back. After a
// reload a file comes back from its kept bytes, or else from the hub by its upload id; one
// that was neither kept nor uploaded yet (bigger than the cap and still on its way) is gone.
import { useSyncExternalStore } from 'react'
import type { Attachment } from './api.ts'

// A typed draft from before this change (kept only for the session) is carried over once.
export function readDraft(key: string): string {
  try {
    const kept = localStorage.getItem(key)
    if (kept !== null) return kept
    const old = sessionStorage.getItem(key)
    if (old) { localStorage.setItem(key, old); sessionStorage.removeItem(key) }
    return old ?? ''
  } catch { return '' }
}
export function writeDraft(key: string, text: string) {
  try {
    if (text) localStorage.setItem(key, text)
    else localStorage.removeItem(key)
  } catch { /* storage full or unavailable: the draft stays in the field */ }
}

/** A file in the message box. The server keeps the name it was uploaded under, so a rename or a
 *  spoiler toggle uploads the kept File again under the new name. */
export type DraftFile = { key: string; file: File; name: string; description: string; spoiler: boolean; preview?: string; attachment?: Attachment; error?: string }
/** What a reload finds of it. No bytes: too big to keep, it comes back from the hub. */
export type KeptFile = { key: string; name: string; description: string; spoiler: boolean; file: { name: string; type: string; lastModified: number }; blob?: Blob; attachment?: Attachment }
export type FileKeep = { load: (draft: string) => Promise<KeptFile[] | undefined>; save: (draft: string, files: KeptFile[]) => Promise<void> }
/** Back from the hub: its bytes, `null` when the hub no longer has it, `undefined` when it can't be reached. */
export type Fetched = Blob | null | undefined

export const FILE_KEPT_MAX = 10 * 1024 * 1024
export const DRAFT_KEPT_MAX = 25 * 1024 * 1024

export const uploadName = (u: Pick<DraftFile, 'name' | 'spoiler'>) => (u.spoiler ? `SPOILER_${u.name}` : u.name)
const visual = (type: string) => /^(image|video)\//.test(type)
const NONE: DraftFile[] = []

export function createDraftFiles(deps: {
  upload: (file: Blob, filename: string) => Promise<Attachment>
  /** `bytes`: the file itself is wanted; otherwise only whether the hub still has it. */
  fetchBack: (a: Attachment, bytes: boolean) => Promise<Fetched>
  keep: FileKeep
  hold?: () => () => void
  /** A kept file the hub no longer has, and that cannot be uploaded again. */
  onLost?: (draft: string, name: string) => void
}) {
  const drafts = new Map<string, DraftFile[]>()
  // The latest upload per file, settled or not, for a send to wait on.
  const jobs = new Map<string, Promise<Attachment | null>>()
  const restored = new Map<string, Promise<void>>()
  const listeners = new Set<() => void>()
  const writes = new Map<string, Promise<void>>()

  const list = (draft: string) => drafts.get(draft) ?? NONE
  const kept = (files: DraftFile[]) => {
    let total = 0
    return files.flatMap((u): KeptFile[] => {
      const fits = u.file.size <= FILE_KEPT_MAX && total + u.file.size <= DRAFT_KEPT_MAX
      if (fits) total += u.file.size
      if (!fits && !u.attachment) return []
      return [{ key: u.key, name: u.name, description: u.description, spoiler: u.spoiler, file: { name: u.file.name, type: u.file.type, lastModified: u.file.lastModified }, ...(fits && { blob: u.file }), ...(u.attachment && { attachment: u.attachment }) }]
    })
  }
  // One write at a time per draft, in order, each with the draft as it is by then; never
  // before the reload's files have been read back.
  const persist = (draft: string) => {
    const next = Promise.all([writes.get(draft), restored.get(draft)]).then(() => deps.keep.save(draft, kept(list(draft)))).catch(() => {})
    writes.set(draft, next)
  }
  const set = (draft: string, files: DraftFile[], save = true) => {
    if (files.length) drafts.set(draft, files)
    else drafts.delete(draft)
    for (const l of listeners) l()
    if (save) persist(draft)
  }
  const patch = (draft: string, key: string, change: Partial<DraftFile>) => {
    const files = list(draft)
    if (files.some((u) => u.key === key)) set(draft, files.map((u) => (u.key === key ? { ...u, ...change } : u)))
  }
  const forget = (files: DraftFile[]) => {
    for (const u of files) {
      if (u.preview) URL.revokeObjectURL(u.preview)
      jobs.delete(u.key)
    }
  }

  const start = (draft: string, key: string) => {
    const u = list(draft).find((x) => x.key === key)
    if (!u) return
    patch(draft, key, { attachment: undefined, error: undefined })
    const release = deps.hold?.()
    const job: Promise<Attachment | null> = deps.upload(u.file, uploadName(u)).then(
      (attachment) => {
        if (jobs.get(key) !== job) return null
        patch(draft, key, { attachment })
        return attachment
      },
      (e: unknown) => {
        if (jobs.get(key) === job) patch(draft, key, { error: e instanceof Error ? e.message : 'Upload failed' })
        return null
      },
    ).finally(() => release?.())
    jobs.set(key, job)
  }

  const revive = async (draft: string, k: KeptFile): Promise<DraftFile | null> => {
    let blob = k.blob
    let attachment = k.attachment
    if (attachment) {
      const back = await deps.fetchBack(attachment, !blob)
      if (back === null) attachment = undefined
      else if (back && !blob) blob = back
    }
    if (!blob) {
      deps.onLost?.(draft, k.name)
      return null
    }
    const file = new File([blob], k.file.name, { type: k.file.type || blob.type, lastModified: k.file.lastModified })
    return { key: k.key, file, name: k.name, description: k.description, spoiler: k.spoiler, ...(visual(file.type) && { preview: URL.createObjectURL(file) }), ...(attachment && { attachment }) }
  }

  const api = {
    list,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** Once per draft and page: what a reload left of it joins what has been added since. */
    restore(draft: string): Promise<void> {
      let done = restored.get(draft)
      if (done) return done
      done = (async () => {
        const saved = await deps.keep.load(draft).catch(() => undefined)
        if (!saved?.length) return
        const back = (await Promise.all(saved.map((k) => revive(draft, k)))).filter((u): u is DraftFile => u !== null)
        const here = new Set(list(draft).map((u) => u.key))
        const fresh = back.filter((u) => !here.has(u.key))
        set(draft, [...fresh, ...list(draft)], fresh.length !== saved.length)
        for (const u of fresh) {
          if (u.attachment) jobs.set(u.key, Promise.resolve(u.attachment))
          else start(draft, u.key)
        }
      })().catch(() => {})
      restored.set(draft, done)
      return done
    },
    add(draft: string, files: Iterable<File>) {
      const added = [...files].map((file): DraftFile => {
        const spoiler = file.name.startsWith('SPOILER_')
        return { key: `${file.name}-${Math.random()}`, file, name: spoiler ? file.name.slice(8) || 'file' : file.name, description: '', spoiler, ...(visual(file.type) && { preview: URL.createObjectURL(file) }) }
      })
      set(draft, [...list(draft), ...added])
      for (const u of added) start(draft, u.key)
    },
    change(draft: string, key: string, change: Pick<Partial<DraftFile>, 'name' | 'description' | 'spoiler'>) {
      const u = list(draft).find((x) => x.key === key)
      if (!u) return
      patch(draft, key, change)
      if (uploadName({ ...u, ...change }) !== uploadName(u) || u.error) start(draft, key)
    },
    retry: (draft: string, key: string) => start(draft, key),
    /** The upload a send waits for: the hub's file, or null if it failed or was superseded. */
    settled(key: string) {
      return jobs.get(key) ?? Promise.resolve(null)
    },
    /** Removed from the box, or sent. */
    remove(draft: string, keys: readonly string[]) {
      const files = list(draft)
      forget(files.filter((u) => keys.includes(u.key)))
      set(draft, files.filter((u) => !keys.includes(u.key)))
    },
    /** Every write so far has reached the keep. */
    flushed: () => Promise.all(writes.values()).then(() => {}),
  }
  return api
}
export type DraftFiles = ReturnType<typeof createDraftFiles>

export function useDraftFiles(files: DraftFiles, draft: string) {
  return useSyncExternalStore(files.subscribe, () => files.list(draft))
}
