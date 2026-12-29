// The files of every message box and of every message still going up (outbox.ts), for the page's life and
// across reloads: two panes on one chat show the same ones, and an upload carries on whichever chat is on screen.
//
// A message sent with files is one of outbox.ts's from Send on; its files move to a draft of its own here
// (`fileKey`), go up, and the message goes once all are the hub's. One window sends a message's files up: it
// holds a lock on it for as long, and a window opened later, or left when that one closes, takes over.
import { useSyncExternalStore } from 'react'
import { ApiError, api, onAnswered, type Message } from './api.ts'
import { hubReached, letGoAside, putAside } from './away-files.ts'
import { hold } from './busy.ts'
import { onBytesLost } from './device-db.ts'
import { byName, leaves, leftMoved } from './left-behind.ts'
import { createDraftFiles, sends, uploadedAs, uploadName, type DraftFile, type Fetched } from './draft.ts'
import { haptic } from './haptics.ts'
import { whenMissSaid } from './hub-away.ts'
import { holdPlace, ended, keepVoice } from './voice-outbox.ts'
import * as outbox from './outbox.ts'
import { atRest, goesSmall, isLarge, isPhoto, lineSpeed, LONGEST, onSizeChange, shrunk, WEAK, wentUp } from './photo-size.ts'
import { photoLibrary, THUMB } from './photos.ts'
import { cameUp, forgetSent, goingUp, keepPicture, letGo, seenSize, uploadId, uploadKey } from './sent-files.ts'
import { store } from './store.ts'
import type { Delivery } from './busy-contract.ts'
import { hubNow } from './hub-clock.ts'
import { snowflakeTime } from './thread-list.ts'
import { onTurns } from './turns.ts'
import { PARTS, partsKey, type Spoken } from './upload-parts.ts'
import { onWaitedFor, waitedFor } from './waited-for.ts'
import { heldKey, loadFiles, moveFiles, onFilesGone, saveFiles, tellFilesGone, type VoiceDraft } from './voiceDraft.ts'
import { freed, letGo as hubLetGo, letGoAgain, lettingGo, stillUp, VOICE_IN_PARTS, WHEN_UPLOADED } from './when-uploaded.ts'

// The hub deletes a file that is taken out of the box again.
const LET_GO = 'upload-let-go'
const letsGo = () => Boolean(store.data.state?.features?.includes(LET_GO) && store.data.state.features.includes(PARTS))
// Taken out while there was no line: said again when there is one. What is never said goes at the hub within a day.
const owed = new Set<Parameters<typeof api.letGo>[0]>()
const saying = new Set<Parameters<typeof api.letGo>[0]>()
const takenOut = (what: Parameters<typeof api.letGo>[0]) => {
  owed.add(what)
  if (saying.has(what)) return
  saying.add(what)
  void api.letGo(what).then(() => owed.delete(what), (e) => { if (!outbox.unreached(e)) owed.delete(what) }).finally(() => saying.delete(what))
}
// On a line below WEAK, or not known yet, a photo that lies in the box goes only while he waits for nothing else.
let edits = false
let sizes = false
let readies = false
let keeps = false
const AGAIN_AFTER = 400
const SETTLED_AFTER = 250
// The hub keeps such a photo for a day (src/upload-parts.ts KEPT_MS).
const STALE_AFTER = 20 * 3600_000
/** How fast the line is, by what the app says of each part. */
const measured = (progress: (part: number) => void) => {
  let at = performance.now(), had = 0
  return (part: number, bytes: number) => {
    const now = performance.now(), more = part * bytes - had
    if (had && more > 0) wentUp(more, now - at)
    at = now
    had = part * bytes
    progress(part)
  }
}

const LONG_ENOUGH = 256 * 1024
const timed = async <T>(bytes: number, up: () => Promise<T>) => {
  const from = performance.now(), answer = await up()
  if (bytes > LONG_ENOUGH) wentUp(bytes, performance.now() - from)
  return answer
}

// A picture the page has says no size of its own before it is read: a small one is none of these.
const HEAVY = 1_500_000
// One that is only in iCloud is fetched first: past this it goes as it is, and the next one is made.
const MADE_MS = 10_000
// The system's own picker says no size. An app that makes the picture smaller leaves one that is small already as it is.
const unsized = ({ width, height }: { width: number; height: number }) => !width && !height
const small = {
  wants: (u: DraftFile) => (u.library ? (edits || sizes) && u.library.kind === 'image' && (isLarge(u.library) || (sizes && unsized(u.library))) && isPhoto(u.name) : Boolean(u.file && u.file.size > HEAVY && isPhoto(u.file.name))) && goesSmall(),
  by: (u: DraftFile) => sizes && Boolean(u.library),
  make: async (u: DraftFile) => {
    if (u.file) return shrunk(u.file, u.name, true)
    await atRest(() => [...carried.values()].some((c) => c.files.some((f) => f.key === u.key)))
    const picture = await (await photoLibrary())?.edit?.(u.library!.id, u.name, LONGEST, AbortSignal.timeout(MADE_MS))
    return picture ? await shrunk(picture, u.name) ?? picture : null
  },
}

const inParts = (key: string, name: string) => (store.data.state?.features?.includes(PARTS) ? partsKey(key, name) : undefined)

export const draftFiles = createDraftFiles({
  uploaded: () => haptic('soft'),
  upload: (file, filename, progress, stop, key, begun, note) => timed(file.size, () => api.upload(file, filename, note, progress, stop, note && !store.data.state?.features?.includes(VOICE_IN_PARTS) ? undefined : inParts(key, filename), (upload, have) => {
    hubReached(upload, have)
    begun(upload)
  })),
  freed: (key) => freed(outbox.sender(), key) ?? sentMeanwhile(key),
  fetchBack: async (a, bytes): Promise<Fetched> => {
    try {
      const r = await fetch(`/attachments/${a.id}/${encodeURIComponent(a.filename)}`, { method: bytes ? 'GET' : 'HEAD', credentials: 'same-origin' })
      if (r.status === 404) return null
      if (!r.ok) return undefined
      if (!bytes) return new Blob()
      const blob = await r.blob()
      // WebKit makes an empty one, without an error, while the process that holds its bytes is away (device-db.ts).
      return blob.size || !a.size ? blob : undefined
    } catch {
      return undefined
    }
  },
  keep: {
    load: async (draft) => {
      // The page went between a message's place in the outbox and its files: they are its own, not the box's.
      for (const { from, to, keys } of outbox.strayFiles(draft)) await moveFiles(from, to, keys)
      return loadFiles(draft)
    },
    save: (draft, files, mine) => saveFiles(draft, files, undefined, mine),
    move: moveFiles,
  },
  gone: tellFilesGone,
  rests: () => keeps,
  small,
  // The app hears first what lies in the boxes, and prepares it (`tellReady`).
  later: (run) => void window.setTimeout(run, SETTLED_AFTER),
  ahead: () => readies && letsGo() && store.data.online && !document.hidden && !(waitedFor() && (lineSpeed() ?? 0) < WEAK),
  letGo: (what) => { if (letsGo()) takenOut(what) },
  stale: (a) => hubNow() - snowflakeTime(a.id) > STALE_AFTER,
  // Half of what the browser still gives this site: a picked file survives a reload whatever its size.
  room: async () => {
    const e = await navigator.storage?.estimate?.()
    return e?.quota ? Math.max(0, (e.quota - (e.usage ?? 0)) / 2) : undefined
  },
  // A file on its way up would be lost by a restart for an update or a move to a new build.
  hold: () => hold('upload'),
  // A message's own are said with it (adopt).
  onLost: (draft, name) => { if (draft.startsWith('draft:')) store.fail(`${name} could not be restored to your draft.`) },
  // No connection, or the hub restarting: the file waits and goes again, as a typed message does.
  unreached: outbox.unreached,
  told: whenMissSaid,
  library: async () => {
    const library = await photoLibrary()
    return library && { thumb: (id) => library.thumb(id, THUMB), still: async (ids) => (await library.get(ids)).map((p) => p.id), upload: (id, filename, progress, key, begun, less) => library.upload(id, filename, measured(progress), inParts(key, filename), begun, less) }
  },
})

// The app gets a photo ready while it is in the box. It is told once per change, and once at the start: it may have some from
// before. Without an answer it only takes longer at Send.
let ready: string | undefined
let telling = false
function tellReady() {
  if (telling) return
  telling = true
  void photoLibrary().then((library) => {
    telling = false
    if (library && !edits && !sizes) {
      edits = Boolean(library.edit)
      sizes = Boolean(library.sizes)
      if (edits || sizes) draftFiles.ahead()
    }
    if (!readies && library?.ready) {
      readies = true
      keeps = Boolean(library.keeps)
      draftFiles.ahead()
    }
    const ids = draftFiles.libraryIds(), less = sizes && goesSmall(), is = JSON.stringify([less, ids])
    if (!library?.ready || is === ready) return
    ready = is
    return library.ready(ids, less)
  }).catch(() => { telling = false })
}
draftFiles.subscribe(tellReady)
onSizeChange(tellReady)
tellReady()

let again: number | undefined
onWaitedFor(() => {
  window.clearTimeout(again)
  if (!waitedFor()) again = window.setTimeout(draftFiles.ahead, AGAIN_AFTER)
  else if ((lineSpeed() ?? 0) < WEAK) draftFiles.rest()
})
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => (document.hidden ? draftFiles.leave() : draftFiles.ahead()))
onFilesGone((draft, keys) => draftFiles.remove(draft, keys, true))
store.onViewerChange(forgetSent)
outbox.onRelease((key) => {
  // The hub had them whole and sent it, or he deleted it: nothing of it goes up any more.
  for (const [nonce, c] of carried) if (c.fileKey === key) drop(nonce)
  return draftFiles.release(key)
}, {
  list: async (key) => {
    await draftFiles.restore(key)
    return draftFiles.list(key)
  },
  back: async (o, files, box, kept) => {
    const [note, ...rest] = files[0] && outbox.isNote(files[0].key) ? files : [undefined, ...files], had = new Set(draftFiles.list(box).map((u) => u.key))
    const keys = rest.map((u, i) => draftFiles.again(box, u!, i))
    try {
      if (kept) {
        await draftFiles.flushed()
        if (draftFiles.list(box).some((u) => u.unsaved && keys.includes(u.key))) throw new Error('This device has no room for its files there.')
      }
      if (note?.file) await noteInto(box, o.nonce, note.file, note.note, (o.marks ?? []).flatMap(({ at, n }) => keys[n - 1] ? [{ at, key: keys[n - 1]! }] : []))
    } catch (error) {
      if (kept) draftFiles.remove(box, keys.filter((key) => !had.has(key)))
      throw error
    }
  },
})

const sizeOf = (u: DraftFile) => {
  const at = [u.attachment, u.library, u.there?.at, seenSize(u.key)].find((s) => s?.width && s.height)
  return at && { width: at.width!, height: at.height! }
}
const sent = (u: DraftFile): outbox.SentFile => ({
  key: u.key, filename: uploadName(u), size: sends(u)?.size ?? u.there?.at.size ?? 0,
  ...((sends(u)?.type || u.there?.file.type || u.library) && { content_type: sends(u)?.type || u.there?.file.type || (u.library!.kind === 'video' ? 'video/mp4' : 'image/jpeg') }),
  ...(u.description.trim() && { description: u.description.trim() }), ...(u.spoiler && { spoiler: true }),
  ...sizeOf(u), ...(u.note && { duration_secs: u.note.durationSecs, waveform: u.note.waveform }),
})
const picture = (u: DraftFile) => {
  const from = u.file ?? u.preview
  if (from) keepPicture(uploadId(u.key), from)
}

/** Sends a message with files out of the box `draft`: it is in the chat from now on, and the box is free. Not kept:
 *  everything is still in the box. */
export const sendFiles = (o: Parameters<typeof outbox.send>[0], files: DraftFile[], draft: string, replyTo?: Message) => sendAll(o, files, draft, replyTo)

/** A voice note with the files in the box (R249): the note first, its nonce the message's. `stored`: whether this device
 *  has the recording with the message now. */
export type SpokenNote = { nonce: string; file: File; meta: Spoken }
export function sendNote(o: Omit<Parameters<typeof outbox.send>[0], 'spoken'>, note: SpokenNote, files: DraftFile[], draft: string, replyTo?: Message) {
  let stored!: (is: boolean) => void
  const kept = new Promise<boolean>((resolve) => { stored = resolve })
  const result = sendAll({ ...o, spoken: true }, files, draft, replyTo, note, stored)
  ended(note.nonce)
  return result.saved ? { ...result, stored: kept } : result
}
const noteFile = ({ nonce, file, meta }: SpokenNote): DraftFile => ({ key: outbox.noteKey(nonce), file, name: file.name, description: '', spoiler: false, note: meta })
/** Its row from the moment he lets go: the recording, which is still being closed, and the files. */
export function showNote(o: { nonce: string; channelId: string; reply?: { id: string; ping: boolean }; delivery?: Delivery; marks?: outbox.VoiceMark[] }, seconds: number, files: DraftFile[]) {
  files.forEach(picture)
  holdPlace(o.nonce, o.channelId)
  outbox.showSoon({ ...o, content: '', files: [{ key: outbox.noteKey(o.nonce), filename: 'voice-message.ogg', size: 0, content_type: 'audio/ogg', duration_secs: seconds }, ...files.map(sent)] })
}

function sendAll(o: Parameters<typeof outbox.send>[0], files: DraftFile[], draft: string, replyTo?: Message, note?: SpokenNote, stored?: (is: boolean) => void) {
  draftFiles.renewStale(draft)
  files = files.map((u) => draftFiles.list(draft).find((x) => x.key === u.key) ?? u)
  const owner = outbox.sender(), nonce = note?.nonce ?? outbox.nonceNow(), fileKey = `send:${owner}:${nonce}`
  const all = note ? [noteFile(note), ...files] : files
  all.forEach(picture)
  carry({ nonce, fileKey, files: all.map(sent) }, true)
  const result = outbox.send({ ...o, fileKey, files: all.map(sent) }, replyTo, nonce)
  if (!result.saved) {
    drop(nonce)
    for (const u of all) letGo(uploadId(u.key))
    return result
  }
  const going = carried.get(nonce)!, left = () => { going.leaving = false; look(nonce) }
  going.leaving = true
  const moved = draftFiles.move(draft, fileKey, files)
  if (note) {
    draftFiles.addNote(fileKey, outbox.noteKey(nonce), note.file, note.meta)
    leftMoved()
    void moved.then(() => draftFiles.flushed()).then(() => {
      stored?.(!draftFiles.find(outbox.noteKey(nonce))?.unsaved)
      left()
    })
  } else void moved.then(left)
  window.setTimeout(left, LEAVE_WAIT)
  draftFiles.begin(fileKey)
  return result
}

// With none begun yet the hub knows each by the name its upload will have.
leaves('typed', () => {
  const nameOf = (u: DraftFile) => partsKey(uploadedAs(u), uploadName(u))
  return outbox.leaving((key) => {
    const u = draftFiles.find(key)
    return u && (u.attachment?.id ?? byName(nameOf(u)))
  }).map(({ keys, ...m }) => ({ ...m, files: keys.flatMap((key) => {
    const u = draftFiles.find(key)
    const bytes = u && sends(u)
    return bytes && !u.attachment ? [{ key: nameOf(u), filename: uploadName(u), type: bytes.type || 'application/octet-stream', bytes, ...(u.note && { voice: u.note }) }] : []
  }) }))
})

type Going = { nonce: string; fileKey?: string; files?: outbox.SentFile[]; marks?: outbox.VoiceMark[] }
// The messages whose files this window sends up, or would if the window that does were gone (`here`: it does).
// `leaving`: on the device its files are still in the box. It does not go before they have left it: a page ended in
// between would find them there again, sent already. Storage that does not answer holds it no longer than LEAVE_WAIT.
// `back`: he takes it back, and nothing becomes of it until the hub has answered. `told`: the hub sends it once it has
// its files, or is being told; not again before `tellAt`. `waits`: when the hub last said that it does (hubNow():
// the page's own clock stands still while a phone sleeps).
// `aside`: the uploads the app has put aside.
type Carried = { fileKey: string; files: outbox.SentFile[]; here: boolean; leaving?: boolean; stalled?: boolean; looked?: boolean; back?: boolean; told?: boolean; tellAt?: number; waits?: number; asking?: Promise<void>; aside?: Set<string>; done: () => void }
const carried = new Map<string, Carried>()
const LEAVE_WAIT = 5_000
const TELL_AGAIN = 3_000
// How long a start asks the hub about a message before its files go up anew.
const ASK_FIRST = 5_000
// How long Cancel waits for the hub's word. Without it he has his words back, and the hub is asked on.
const CANCEL_WAIT = 1_500

function carry({ nonce, fileKey, files }: Going, here = false) {
  if (carried.has(nonce) || !fileKey || !files) return
  let done!: () => void
  const held = new Promise<void>((resolve) => { done = resolve })
  carried.set(nonce, { fileKey, files, here, done })
  const run = () => (here ? held : adopt(nonce).then((mine) => (mine ? held : undefined)))
  const ask = () => void (navigator.locks ? navigator.locks.request(`vocorum-files:${nonce}`, run) : run()).catch(() => {})
  if (here) return ask()
  // Another window can hear of a message sent just now before its sender's request for the lock is in: the
  // sender's comes first.
  window.setTimeout(ask, Math.min(SENDER_FIRST, Math.max(0, SENDER_FIRST - (hubNow() - snowflakeTime(nonce)))))
}
const SENDER_FIRST = 2_000
const drop = (nonce: string) => {
  for (const upload of carried.get(nonce)?.aside ?? []) void letGoAside(upload).catch(() => {})
  carried.get(nonce)?.done()
  carried.delete(nonce)
}

// The page that sent it has ended, or this is its next one: its files are read back and go on.
async function adopt(nonce: string) {
  const c = carried.get(nonce), o = outbox.uploadingNow().find((o) => o.nonce === nonce)
  if (!c || !o) return void carried.delete(nonce)
  const leaves = lettingGo(nonce)
  // The hub may have sent it while no page was open: begun again, its files would go up for nothing.
  if (o.handed && !leaves) {
    const said = await outbox.handOver(nonce, o.handed, ASK_FIRST)
    if (carried.get(nonce) !== c) return
    if (said === 'sent') return drop(nonce)
    c.told = said === 'waits'
    if (c.told) c.waits = Date.now()
  }
  await draftFiles.restore(c.fileKey)
  const there = draftFiles.list(c.fileKey)
  there.forEach(picture)
  c.here = true
  // Refused in the page before: it goes up again now, and what he sends after it waits again (look).
  c.stalled = o.stalled
  // Taken back in the page before, which ended without the hub's answer.
  if (leaves) { cancelSend(nonce); return true }
  const lost = c.files.find((f) => !there.some((u) => u.key === f.key))
  if (lost) {
    cancelSend(nonce)
    store.fail(`${lost.spoiler ? 'A file' : lost.filename} was not kept on this device. Your message is back in the box.`)
    return
  }
  leftMoved()
  if (!o.handed) draftFiles.renewStale(c.fileKey)
  draftFiles.begin(c.fileKey)
  outbox.redrawFiles(nonce)
  look(nonce)
  return true
}

// How the files of a message stand: all there, and it goes; one failed, and what is behind it goes.
function look(nonce: string) {
  const c = carried.get(nonce)
  // Another account is signed in here: his goes when he is back (scan).
  if (!c?.here || c.back || !c.fileKey.startsWith(`send:${outbox.sender()}:`)) return
  const now = draftFiles.list(c.fileKey)
  const up = c.files.flatMap((f) => now.find((u) => u.key === f.key)?.attachment ?? [])
  for (const u of now) if (u.attachment) cameUp([uploadId(u.key), u.attachment.id], c.looked ? undefined : -Infinity)
  if (now.length) c.looked = true
  if (up.length === c.files.length) {
    if (c.leaving) return
    drop(nonce)
    outbox.filesUp(nonce, up)
    void draftFiles.release(c.fileKey)
    return
  }
  tell(nonce, c, now)
  if (c.waits !== undefined) aside(c, now)
  const stalled = now.some((u) => u.error)
  if (Boolean(c.stalled) === stalled) return
  c.stalled = stalled
  outbox.filesStall(nonce, stalled)
}
draftFiles.subscribe(() => { for (const nonce of carried.keys()) look(nonce) })

// Every file of it has a place at the hub: from here on the hub can send it by itself. Not while the device still has
// them in the box: a page ended then would find them there again, sent already.
function tell(nonce: string, c: Carried, now: DraftFile[]) {
  if (c.told || c.leaving || performance.now() < (c.tellAt ?? 0) || !store.data.state?.features?.includes(WHEN_UPLOADED)) return
  const names = c.files.flatMap((f) => {
    const u = now.find((u) => u.key === f.key)
    return u?.attachment?.id ?? (u?.upload ? stillUp(u.upload) : [])
  })
  if (names.length !== c.files.length) return
  c.told = true
  void outbox.handOver(nonce, names).then((said) => {
    if (said === 'waits') {
      c.waits = Date.now()
      look(nonce)
    }
    if (said !== 'later') return
    c.told = false
    c.tellAt = performance.now() + TELL_AGAIN
  })
}
// What the page sends itself, the app sends on when the page stands still.
function aside(c: Carried, now: DraftFile[]) {
  for (const { upload, attachment, ...u } of now) {
    if (!upload) continue
    const file = sends(u)
    if (attachment) {
      if (c.aside?.delete(upload)) void letGoAside(upload).catch(() => {})
    } else if (file) {
      (c.aside ??= new Set()).add(upload)
      putAside(upload, file)
    }
  }
}
// A file goes up again after the line was lost, perhaps hours later: iOS may have brought it meanwhile, and the hub sent
// the message. Begun again it would go up for nothing. Asked once for all its files.
function sentMeanwhile(key: string) {
  const [nonce, c] = [...carried].find(([, c]) => c.files.some((f) => f.key === key)) ?? []
  if (!nonce || !c || c.waits === undefined || Date.now() - c.waits < TELL_AGAIN) return
  return c.asking ??= outbox.handOver(nonce, outbox.handedAs(nonce), ASK_FIRST).then((said) => {
    if (said === 'waits') c.waits = Date.now()
    // It waits until this message is let go of here, which is on its way.
    if (said === 'sent') throw new ApiError(0, 'It is sent.')
  }).finally(() => { c.asking = undefined })
}
// The one before it is out: this one is the next.
onTurns(() => { for (const [nonce, c] of carried) { c.tellAt = 0; look(nonce) } })

// The recording of one he took back is the box's unsent voice note again, under a name of its own: the hub takes nothing
// under the old one any more. The name comes from the old one: ended in between and begun again, it is the same note.
const noteInto = (box: string, nonce: string, blob: Blob, meta: Spoken | undefined, marks: VoiceDraft['marks']) => {
  const again = String(BigInt(nonce) + 1n)
  return keepVoice({ key: heldKey(box.slice('draft:'.length), again), nonce: again, blob, name: blob instanceof File ? blob.name : 'voice-message.ogg', meta, marks } satisfies VoiceDraft)
}
async function noteBack(key: string, { nonce, fileKey, files, marks }: Going, box: string) {
  const here = draftFiles.list(fileKey!).find((u) => u.key === key), kept = here ? undefined : (await loadFiles(fileKey!))?.find((k) => k.key === key)
  const blob = here?.file ?? kept?.blob
  if (blob) await noteInto(box, nonce, blob, here?.note ?? kept?.note, marks?.flatMap(({ at, n }) => files![n] ? [{ at, key: files![n]!.key }] : []))
  letGo(uploadId(key))
  if (here) draftFiles.remove(fileKey!, [key])
  else await saveFiles(fileKey!, [], undefined, (k) => k === key)
}
const goBack = async (o: Going, box: string) => {
  const { nonce, fileKey, files } = o
  const note = files!.find((f) => outbox.isNote(f.key))
  if (note) await noteBack(note.key, o, box)
  const keys = files!.map((f) => f.key).filter((key) => !outbox.isNote(key)), here = draftFiles.list(fileKey!)
  for (const key of keys) letGo(uploadId(key))
  if (!here.length) return moveFiles(fileKey!, box, keys)
  draftFiles.unbegin(fileKey!, keys)
  draftFiles.move(fileKey!, box, draftFiles.list(fileKey!))
  // The last byte of them would still send it.
  if (lettingGo(nonce)) draftFiles.restart(box, keys)
  return draftFiles.flushed()
}
/** Cancel, while its files are going up: words and files are in the box again. */
export function cancelSend(nonce: string) {
  const back = () => {
    drop(nonce)
    outbox.takeBack(nonce, goBack)
  }
  const o = outbox.handed(nonce), c = carried.get(nonce)
  if (!o) return back()
  if (c?.back) return
  if (c) c.back = true
  // It is the hub's to say whether it is too late.
  const said = hubLetGo(o).catch(() => undefined), late = new Promise<undefined>((resolve) => { window.setTimeout(resolve, store.data.online ? CANCEL_WAIT : 0) })
  void Promise.race([said, late]).then((said) => {
    if (said !== 'sent') return back()
    if (c) c.back = false
    look(nonce)
  })
}

let begun: string | null | undefined
const scan = () => {
  const first = begun !== outbox.sender()
  begun = outbox.sender()
  outbox.finishTakingBack(goBack, first)
  for (const o of outbox.uploadingNow()) carry(o)
  for (const nonce of carried.keys()) look(nonce)
}
onBytesLost(() => void draftFiles.renew().then(() => {
  for (const [nonce, c] of carried) {
    draftFiles.list(c.fileKey).forEach(picture)
    outbox.redrawFiles(nonce)
  }
}))
if (typeof window !== 'undefined') {
  // The hub can be reached again, or the store has just learnt who he is: what waited goes, and what an
  // earlier page left goes on.
  outbox.onBack(() => {
    const here = outbox.uploadingNow()
    letGoAgain(outbox.sender(), (nonce) => here.some((o) => o.nonce === nonce))
    draftFiles.resume()
    owed.forEach((what) => takenOut(what))
    scan()
  })
  window.addEventListener('storage', (e) => { if (e.newValue && e.key?.startsWith('outbox:send:')) scan() })
  // The hub never left, and has just answered something else: a waiting file goes without its long wait, and what was not
  // heard as he took it out is said again.
  onAnswered(() => {
    draftFiles.answered()
    owed.forEach((what) => takenOut(what))
  })
}

export type SendingFiles = { files: DraftFile[]; done: number; total: number; sent: number; size: number; part: number; failed: DraftFile[]; waiting: boolean; unsaved: boolean }
const states = new WeakMap<object, SendingFiles>()
const progressOf = (u: DraftFile) => (u.attachment ? 1 : u.progress ?? 0)
function stateOf(m: Message): SendingFiles | null {
  const files = m.attachments.flatMap((a) => draftFiles.find(uploadKey(a.id) ?? '') ?? [])
  if (!files.length) return null
  const was = states.get(m.attachments)
  if (was && was.files.length === files.length && was.files.every((u, i) => u === files[i])) return was
  // A photo of the phone's library says how far it is, not how big.
  const size = files.every(sends) ? files.reduce((n, u) => n + sends(u)!.size, 0) : 0
  const sent = files.reduce((n, u) => n + (sends(u)?.size ?? 0) * progressOf(u), 0)
  const left = files.filter((u) => !u.attachment)
  const state = {
    files, size, sent, total: files.length, done: files.length - left.length,
    part: size ? sent / size : files.reduce((n, u) => n + progressOf(u), 0) / files.length,
    failed: files.filter((u) => u.error),
    waiting: left.length > 0 && left.every((u) => u.waiting),
    unsaved: left.some((u) => u.unsaved),
  }
  states.set(m.attachments, state)
  return state
}
/** How the files of a message still going up stand; null where another window sends them. */
export const useSendingFiles = (m: Message) => useSyncExternalStore(draftFiles.subscribe, () => stateOf(m))
/** Whether a message is held up by its files. One whose files were all at the hub before Send is not: it only waits for
 *  them to be moved out of the box, and has nothing to say of an upload. */
export const useGoingUp = (m: Message) => useSyncExternalStore(draftFiles.subscribe, () => goingUp(m) && stateOf(m)?.done !== m.attachments.length)
export const retryFile = (u: DraftFile) => draftFiles.retry('', u.key)
const still = () => () => {}
/** One of them, by its id in the row. */
export const useSendingFile = (id: string | undefined) => useSyncExternalStore(id ? draftFiles.subscribe : still, () => (id ? draftFiles.find(uploadKey(id) ?? '') : undefined))
