// Keep the original bytes until the hub acknowledges the message, not just the upload.
import { appForget, appHasMore, appLeft, appLetGo, type LeftTake } from './app-mic.ts'
import type { Going } from './busy-contract.ts'
import type { KeptFile } from './draft.ts'
import { keeping, keptDb, onBytesLost, onceRead, opens, sure } from './device-db.ts'
import { currentInput, inputGeneration, writer } from './input-owner.ts'
import { storable, unpack, withBlobs, type Packed } from './idb-blobs.ts'
import { damagedHere } from './unreadable-file.ts'

/** `reason`: the microphone cut the recording short, so it was never sent. `delivery`: queue or fork, as chosen when it was recorded; none is an interrupt or a plain send.
 *  `nonce`: the recording's own, given when it is made and sent with its message, so sending it again makes one message.
 *  `wanted`: he sent it and the hub has not answered yet: it goes again by itself (voice-outbox.ts) until the hub has it or refuses it.
 *  `failed`: the hub refused it, and why: it is not sent again until he says so. `meta`: its length and waveform, worked out once.
 *  `final`: that stands however often it is tried (unreadable-file.ts).
 *  `into`: how the thread stood at his press, archived or left by him: his send opens or joins it, a resend by itself too.
 *  `handed`: the hub was told of its message ahead of its bytes, which go up under this name there (when-uploaded.ts).
 *  `posted`: the uploads this take was actually posted with. Another take can later reuse the slot, so a receipt names its take by these. */
export type VoiceDraft = Going & { key: string; blob: Blob; name: string; /** What is written beside it, in the same message. */ words?: string; reply?: string; ping?: boolean; attachment?: string; handed?: string; /** The files in the box he tapped while he spoke, and when. */ marks?: { at: number; key: string }[]; reason?: string; nonce?: string; wanted?: boolean; into?: { archived?: boolean; left?: boolean }; failed?: string; final?: boolean; meta?: { durationSecs: number; waveform: string }; revision?: { id: string; blob: Blob; size?: number; type?: string }; posted?: string[] }
/** A chat, a person and a hub. Older builds stored one unsent note at this key. */
export const voiceKey = (guildId: string | undefined, userId: string | undefined, channelId: string) => `${guildId}:${userId}:${channelId}`
// An extension box has a two-part channel (x:<id>). Keep both parts for
// recorder cleanup and outcome listeners, as well as for recovery.
export const voiceBox = (key: string) => {
  const parts = key.split(':')
  return parts.slice(0, parts[2] === 'x' ? 4 : 3).join(':')
}
export function voiceOwner(key: string) {
  const generation = inputGeneration()
  return () => generation === inputGeneration() && currentInput() && key.startsWith(`${writer()}:`)
}
export const heldKey = (box: string, nonce: string) => `${box}:held:${nonce}`
export const voiceFile = (audio: Blob) => `voice-message.${audio.type.includes('mp4') ? 'm4a' : audio.type.includes('ogg') ? 'ogg' : 'webm'}`
/** A note he sent, kept until the hub has it: its own entry, so a chat can hold several and its box is free for the next. */
export const sentKey = (boxKey: string, nonce: string) => `${boxKey}:${nonce}`
export const voiceChannel = (key: string) => voiceBox(key).split(':').slice(2).join(':')
const memory = new Map<string, VoiceDraft>()
onBytesLost(() => memory.clear())
// A stored row, its Blobs as storage holds them (idb-blobs.ts), and back.
const stored = (d: VoiceDraft) => ({ ...d, blob: storable(d.blob), ...(d.revision && { revision: { ...d.revision, blob: d.revision.blob && storable(d.revision.blob) } }) }) as unknown as VoiceDraft
const fromStored = (row: VoiceDraft | undefined): VoiceDraft | undefined => {
  if (!row) return row
  const blob = unpack(row.blob), revision = row.revision && { ...row.revision, blob: unpack(row.revision.blob) as Blob }
  return { ...row, ...(blob && { blob }), ...(revision && { revision }) }
}
// Files (v2) and partial recordings (v3) leave with this database on sign-out.
const { open: database, drop } = keptDb('vocorum-voice-drafts', 4, ({ result: db }) => {
  for (const name of ['drafts', 'files']) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'key' })
  for (const name of ['audio', 'bytes']) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name)
})
// Installed notes used guild:user:channel. Only a server-confirmed primary
// guild and the matching viewer can recover them. Moving the key and bytes
// together prevents a second window recovering another copy.
export async function upgradeVoice(guild: string, user: string, hub: string) {
  const current = voiceOwner(voiceKey(hub, user, ''))
  const db = await database()
  const prefix = `${guild}:${user}:`
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('drafts', 'readwrite'), table = tx.objectStore('drafts')
    const rows = table.getAll(IDBKeyRange.bound(prefix, prefix + '\uffff'))
    rows.onsuccess = () => {
      if (!current()) return
      for (const entry of rows.result as VoiceDraft[]) {
        const tail = entry.key.slice(prefix.length)
        const target = /^x:[\w-]+(?::held:(\d+))?$/.exec(tail)
        if (!target && !/^\d+(?::(?:held:)?\d+)?$/.test(tail)) continue
        if (!unpack(entry.blob)?.size || typeof entry.name !== 'string' || !entry.name) continue
        if (target?.[1] && entry.nonce !== undefined && entry.nonce !== target[1]) continue
        const key = `${hub}:${user}:${tail}`
        const sent = !target && tail.includes(':') && !tail.includes(':held:')
        if (sent && entry.nonce !== tail.split(':')[1]) continue
        const check = table.getKey(key)
        check.onsuccess = () => {
          if (!current() || check.result !== undefined) return
          table.add({ ...entry, key, ...(target?.[1] && { nonce: target[1] }), wanted: false, ...(sent && { failed: entry.failed || 'Recovered voice note. Check the chat before retrying.' }) })
          table.delete(entry.key)
        }
      }
    }
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
}

// A target has no channel outbox. Claim one immutable send per box across windows. Keep its
// original bytes independently of the editable draft, in the same database cleared on sign-out.
export type TargetDraft = { id: string; text: string; body: string; files: { key: string; name: string; bytes: Blob; upload: string; description: string }[] }
const targetFrom = (t: TargetDraft | undefined) => t && { ...t, files: t.files.map((f) => ({ ...f, bytes: unpack(f.bytes) as Blob })) }
export const targetDraft: typeof askTarget = (...args) => surely(() => askTarget(...args))
async function askTarget(box: string, action?: { keep: TargetDraft } | { release: string }) {
  const current = voiceOwner(box)
  const keep = action && 'keep' in action ? action.keep : undefined
  const db = await (keep ? forBytes() : database())
  return withBlobs(() => keep?.files.map((f) => f.bytes) ?? [], () => new Promise<TargetDraft | undefined>((resolve, reject) => {
    const tx = db.transaction('files', action ? 'readwrite' : 'readonly')
    const store = tx.objectStore('files')
    const key = `target:${box}`
    const read = store.get(key)
    let draft: TargetDraft | undefined
    read.onsuccess = () => {
      if (!current()) return
      draft = targetFrom(read.result?.target)
      if (!action) return
      if (keep && !draft) {
        draft = keep
        store.add({ key, target: { ...keep, files: keep.files.map((f) => ({ ...f, bytes: storable(f.bytes) })) } })
      } else if ('release' in action && draft?.id === action.release) {
        // Return the record actually matched so a late receipt cannot clear
        // the editor after another window discarded or replaced the send.
        store.delete(key)
      }
    }
    tx.oncomplete = () => resolve(draft)
    tx.onabort = () => reject(tx.error)
  }))
}

// A Blob WebKit reads from storage is only the way to its row's file, which goes when the row is moved, deleted or
// written again: a note sent after a restart could not be read any more once it had its place in the chat. So a
// recording is read whole as it leaves storage; it is a few megabytes at most.
const whole = async (blob: Blob) => {
  const bytes = [await blob.arrayBuffer()], { type } = blob
  return blob instanceof File ? new File(bytes, blob.name, { type, lastModified: blob.lastModified }) : new Blob(bytes, { type })
}
async function own(d: VoiceDraft): Promise<VoiceDraft> {
  if (!(d.blob instanceof Blob)) return d
  const db = await database(), identity = await keepsIdentity(db)
  const blob = await whole(d.blob).catch(() => null)
  if (!blob) return d
  // Its revision still names these bytes, if it did.
  return { ...d, blob, ...(d.revision && stamped(d, identity) && { revision: { ...d.revision, blob } }) }
}

export async function loadVoice(key: string) {
  if (memory.has(key)) return memory.get(key)
  const db = await database()
  const kept = await new Promise<VoiceDraft | undefined>((resolve,reject) => {
    const r = db.transaction('drafts').objectStore('drafts').get(key)
    r.onsuccess = () => resolve(fromStored(r.result)); r.onerror = () => reject(r.error)
  })
  return kept && own(kept)
}
/** The same take with bytes that can be read: the page's own, or the device's where those are gone (onBytesLost). */
export async function readable(d: VoiceDraft): Promise<VoiceDraft> {
  // One made while that process was away reads as an empty one, with no error: no recording is.
  if (d.blob.size && await opens(d.blob)) return d
  const kept = await onceRead(async () => {
    memory.delete(d.key)
    const kept = await loadVoice(d.key)
    // WebKit asks that process for a made Blob's size when it is first wanted: too late, it is 0.
    if (!kept || kept.nonce !== d.nonce || (d.blob.size && kept.blob.size !== d.blob.size)) return null
    return kept.blob.size && await opens(kept.blob) ? kept : undefined
  })
  return kept ? { ...d, blob: kept.blob } : d
}
// The first piece says what the ones after it are: a recording without it plays nowhere, and is only his to save.
const damagedAs = (begins: boolean) => ({ reason: 'This voice note was damaged on this device.', ...(!begins && { final: true }) })
/** All of its bytes, or null where they are not to be had. */
const bytesOf = async (blob: Blob) => {
  const bytes = await blob.arrayBuffer().catch(() => null)
  return bytes?.byteLength && bytes.byteLength === blob.size ? bytes : null
}
/**
 * A take as it left the microphone, before its pieces on this device go with its first write. Each piece the page
 * cannot read (onBytesLost) is taken from the device. One that is nowhere is lost for good: the rest comes back with a
 * `reason`, and is his to send. Throws where the device has it and cannot give it yet: the take is not written then, so
 * what the device has of it stays and comes back at the next start.
 */
export async function wholeTake(d: VoiceDraft): Promise<VoiceDraft> {
  const pieces = (d.nonce && recorded.get(d.nonce)) || []
  const size = pieces.reduce((n, p) => n + (p instanceof Blob ? p.size : p.byteLength), 0) || d.blob.size
  if (d.blob.size === size && await bytesOf(d.blob)) return d
  // A Blob made of a dead one leaves it out and says nothing: only bytes go together.
  let later = true, asked = 0
  const joined = () => new Blob(pieces.filter((p) => !(p instanceof Blob)), { type: d.blob.type })
  const blob = pieces.length ? await onceRead(async () => {
    const left = pieces.flatMap((piece, at) => (piece instanceof Blob ? [{ piece, at }] : []))
    const kept = left.length ? await database().then((db) => piecesOf(db, voiceBox(d.key), d.nonce!)).catch(() => null) : null
    let waits = false, gone = false, row = false
    asked++
    for (const { piece, at } of left) {
      const copy = kept?.get(at), there = copy?.size === piece.size
      const bytes = await bytesOf(piece) ?? (there ? await bytesOf(copy!) : null)
      if (bytes) pieces[at] = bytes
      else if (there || !kept) waits = true
      else gone = true
      // Its row is there, and its bytes are not, or not whole: just after a restart storage gives that back too.
      row ||= !bytes && Boolean(kept?.has(at))
    }
    later = waits || !gone
    const blob = joined(), reads = await bytesOf(blob)
    if (reads && blob.size === size) return blob
    // The device answered, and has no row of what is missing: no later try finds one. Said once it was so for a second,
    // for what is lost here goes with the first write.
    return reads && !later && !row && asked > 2 ? null : undefined
  }) : undefined
  if (blob) return { ...d, blob }
  const rest = joined()
  if (later || !await bytesOf(rest)) throw damagedHere('voice note')
  return { ...d, blob: rest, ...damagedAs(!(pieces[0] instanceof Blob)) }
}
// A revision names the bytes it was stamped for, so an older writer copying the revision but
// replacing the Blob is caught. Chromium gives back one Blob for a Blob stored twice in a record;
// WebKit (the iPhone and Mac apps) gives back two, so there the bytes are known by size and type.
const revisionOf = (d: VoiceDraft) => ({ id: crypto.randomUUID(), blob: d.blob, size: d.blob.size, type: d.blob.type })
let blobIdentity: Promise<boolean> | undefined
// Whether this engine's storage keeps a repeated Blob as one: asked once, before this window keeps any other.
// Put and taken out in two transactions. WebKit leaves the file of a Blob put and taken out in one, gives its name
// to the next Blob and does not write over it: whole until the app is ended, that Blob then had the bytes of the
// question. Asked in two, it also clears away what a build that asked in one has left.
const keepsIdentity = (db: IDBDatabase) => blobIdentity ??= (async () => {
  const key = ['\u0000identity']
  let same = false
  const step = (run: (table: IDBObjectStore) => void) => new Promise<void>((resolve, reject) => {
    const tx = db.transaction('bytes', 'readwrite')
    run(tx.objectStore('bytes'))
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error)
  })
  try {
    await step((table) => {
      const blob = new Blob(['?'])
      table.put({ blob, again: blob }, key)
      const r = table.get(key)
      r.onsuccess = () => { same = r.result?.blob === r.result?.again }
    })
    await step((table) => table.delete(key))
  } catch { /* storage that takes no Blob at all */ }
  return same
})()
/** The database, for one who is about to keep bytes in it. */
const forBytes = async () => {
  const db = await database()
  await keepsIdentity(db)
  return db
}
// The take's bytes are the ones its revision was stamped for.
const stamped = (d: VoiceDraft, identity: boolean) => {
  const r = d.revision
  if (!r?.id || !(d.blob instanceof Blob)) return false
  if (r.blob === d.blob) return true
  if (identity) return false
  return (r.size ?? r.blob?.size) === d.blob.size && (r.type ?? r.blob?.type) === d.blob.type
}

/** Every recording this device keeps, as its storage has them now (another window may have sent one). */
export async function listVoice(prepare?: (d: VoiceDraft) => boolean): Promise<VoiceDraft[]> {
  try {
    const db = await database()
    const identity = prepare ? await keepsIdentity(db) : true
    const rows = (check?: (d: VoiceDraft) => boolean) => new Promise<{ all: VoiceDraft[]; written: boolean }>((resolve, reject) => {
      const tx = db.transaction('drafts', check ? 'readwrite' : 'readonly'), table = tx.objectStore('drafts')
      const r = table.getAll()
      const out = { all: [] as VoiceDraft[], written: false }
      r.onsuccess = () => {
        out.all = (r.result as VoiceDraft[]).map((d) => fromStored(d)!)
        // Give installed notes an identity before offering their controls.
        if (check) for (const d of out.all) if (check(d) && !stamped(d, identity)) {
          d.revision = revisionOf(d)
          table.put(stored(d))
          out.written = true
        }
      }
      tx.oncomplete = () => resolve(out); tx.onabort = () => reject(tx.error)
    })
    const read = await rows(prepare)
    // A row just written again is read again: the Blob it was read with is gone (own).
    return await Promise.all((read.written ? await rows() : read).all.map(own))
  } catch {
    return [...memory.values()]
  }
}
// A key names a slot, not the bytes it held when a row offered Retry. A new
// write gets a fresh revision even for an equal-sized recording. Check and
// change in one transaction, bypassing this window's in-memory copy.
// `fragments`: the nonce whose encoder fragments belong to this take and go
// with this write. A later state write never names them: a newer recording
// can hold fragments under the same box and nonce.
const putInOrder: Array<{ rows: Array<string | undefined>; stands: Promise<boolean> }> = []
let puts = 0
// A second try would bring back what he has thrown away or sent meanwhile: where a later write of this recording stands, it is as if
// the first had been written and that one over it. A later one that was refused or failed itself takes nothing from the first.
export const saveVoice: typeof putVoice = (...args) => {
  let tried = false
  const later = async (from = putInOrder.indexOf(mine) + 1): Promise<boolean> => {
    const to = putInOrder.length
    if (from === to) return false
    return (await Promise.all(putInOrder.slice(from).map((one) => one.rows.includes(args[0]) && one.stands))).includes(true) || later(to)
  }
  const mine = { rows: [args[0], args[2]], stands: Promise.resolve(false) }
  putInOrder.push(mine)
  puts++
  const saved = surely(async () => {
    if (tried && await later()) return true
    tried = true
    return putVoice(...args)
  })
  mine.stands = saved.catch(() => false)
  return saved.finally(() => { if (!--puts) putInOrder.length = 0 })
}
async function putVoice(key: string, d?: VoiceDraft, from?: string, fragments?: string, expected?: { draft: VoiceDraft; current?: () => boolean }) {
  const before = expected?.draft
  const next = d && d.nonce && key === sentKey(voiceBox(key), d.nonce) ? { ...d, revision: revisionOf(d) } : d
  const db = await forBytes(), identity = await keepsIdentity(db)
  let applied = false
  await withBlobs(() => [next?.blob, next?.revision?.blob], () => new Promise<void>((resolve,reject) => {
    applied = false
    const tx = db.transaction(['drafts', 'audio'],'readwrite'), store = tx.objectStore('drafts')
    const write = () => {
      applied = true
      if (next) store.put(stored(next)); else store.delete(key)
      // The handover is atomic: a killed window leaves either the original bytes
      // or the completed note. Never both an interrupted take and a sent row.
      if (from && from !== key) store.delete(from)
      if (fragments) tx.objectStore('audio').delete(parts(voiceBox(key), fragments))
    }
    if (!before) write()
    else {
      const read = store.get(key)
      read.onsuccess = () => {
        const kept = fromStored(read.result as VoiceDraft | undefined)
        // A row that came back with no revision is not another window's take. Every writer here
        // stamps one, so this is drift: a row an older build left, or one whose revision did not
        // survive. Comparing against nothing refused the write for good, and the send ended with
        // nothing written and nothing shown, every later attempt refusing the same way.
        if (kept && !kept.revision?.id) { write(); return }
        if (!kept || !stamped(kept, identity) || !stamped(before, identity) || kept.revision!.id !== before.revision!.id ||
          kept.nonce !== before.nonce || kept.name !== before.name || kept.attachment !== before.attachment || kept.delivery !== before.delivery ||
          kept.reply !== before.reply || kept.ping !== before.ping || kept.wanted !== before.wanted || kept.failed !== before.failed ||
          (expected?.current && !expected.current())) return
        write()
      }
    }
    // A request's error comes before the transaction's (tx.error can still be null then): wait for the rollback.
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error)
  }))
  if (!applied) return false
  if (fragments) {
    recorded.delete(fragments)
    appLetGo(fragments, !d)
    // The whole of it, back from the app, says the same.
    if (!appHasMore(fragments)) keepBeside(fragments)
  }
  if (d && next?.revision) d.revision = next.revision
  if (from) memory.delete(from)
  if (d) memory.set(key,d); else memory.delete(key)
  return true
}

// Compound keys keep the original encoder order without rewriting earlier audio.
const parts = (box: string, nonce: string) => IDBKeyRange.bound([box, nonce], [box, nonce, Infinity])
/** Its pieces on this device, by their place in it; undefined for a row given back without its bytes. */
const piecesOf = (db: IDBDatabase, box: string, nonce: string) => new Promise<Map<number, Blob | undefined>>((resolve, reject) => {
  const tx = db.transaction('audio'), audio = tx.objectStore('audio')
  const keys = audio.getAllKeys(parts(box, nonce)), all = audio.getAll(parts(box, nonce))
  tx.oncomplete = () => resolve(new Map(keys.result.map((key, i) => [(key as [string, string, number])[2], unpack(all.result[i])])))
  tx.onabort = () => reject(tx.error)
})
const lockName = (box: string, nonce: string) => `vocorum-recording:${box}:${nonce}`
let generation = 0
// Undone as he left the app: once more, on a connection that answers (device-db.ts), and never for one who has signed out meanwhile.
const surely = <T>(write: () => Promise<T>) => {
  const session = generation
  return sure(async () => { if (session !== generation) throw new Error('Signed out meanwhile.'); return write() })
}
const active = new Set<string>()
/** By a take's nonce, until it is stored: what the microphone gave, in its order. Each piece as its bytes, as soon as
 *  they are read: the page loses every Blob it holds when iOS ends the process that has them (device-db.ts). */
const recorded = new Map<string, (ArrayBuffer | Blob)[]>()
// What goes beside a recording in its message, kept from its first second as the recording is: one that comes back after
// the app was ended still says what it was about. Small, and read at once, so not in the database.
const beside = (nonce: string) => `vocorum.voice-words:${nonce}`
const keepBeside = (nonce: string, words?: string) => { try { if (words) localStorage.setItem(beside(nonce), words); else localStorage.removeItem(beside(nonce)) } catch { /* The recording itself is kept. */ } }
const wordsBeside = (nonce: string) => { try { return localStorage.getItem(beside(nonce)) || undefined } catch { return undefined } }
/** What sent it has it on the device by itself (uploads.ts): its pieces here can go. */
export const STORED = Symbol()
export function recordVoice(box: string, nonce: string, warn: () => void, words?: string) {
  keepBeside(nonce, words)
  const session = generation, name = lockName(box, nonce)
  active.add(name)
  let unlock!: () => void
  const closed = new Promise<void>((resolve) => { unlock = resolve })
  // A second window may recover only after the recorder goes away. Web Locks
  // are also released when a window dies without running any cleanup.
  let failed = false, warned = false
  const pieces: (ArrayBuffer | Blob)[] = []
  recorded.set(nonce, pieces)
  const say = () => { if (!warned && session === generation) warn(); warned = true }
  const failure = () => { say(); failed = true }
  if (navigator.locks) void navigator.locks.request(name, () => closed).catch(failure)
  const write = async (chunk?: Blob, at = 0, again = false) => {
    if (session !== generation) return
    const db = await forBytes()
    if (session !== generation) return
    await withBlobs(() => [chunk], () => new Promise<void>((resolve, reject) => {
      const tx = db.transaction('audio', 'readwrite'), store = tx.objectStore('audio')
      if (chunk) store[again ? 'put' : 'add'](storable(chunk), [box, nonce, at])
      else store.delete(parts(box, nonce))
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error)
    }))
  }
  let pending = Promise.resolve()
  return {
    nonce,
    box,
    pieces: pieces as readonly (ArrayBuffer | Blob)[],
    append(chunk: Blob | Packed) {
      const at = pieces.push(chunk instanceof Blob ? chunk : chunk.bytes) - 1
      const read = async (blob: Blob) => {
        const bytes = await bytesOf(blob)
        if (!bytes) return blob
        pieces[at] = bytes
        return unpack({ bytes, type: blob.type })
      }
      const written = chunk instanceof Blob ? read(chunk) : unpack(chunk)
      pending = keeping(pending.then(async () => {
        if (failed) return
        const piece = await written
        // The one that is being written as storage's process ends is refused; the next connection takes it.
        await write(piece, at).catch(() => new Promise((go) => setTimeout(go, 300)).then(() => write(piece, at, true))).catch((e) => {
          // A Blob that cannot be read either: that piece is lost (wholeTake says so), the ones after it are not.
          if (piece !== chunk) throw e
          say()
        })
      })).catch(failure)
    },
    async finish(save?: () => Promise<unknown>) {
      try {
        await pending
        if (session !== generation) return
        if (save && await save() !== STORED) return
        await write()
        keepBeside(nonce)
        recorded.delete(nonce)
        appLetGo(nonce, true)
      } catch { failure() }
      finally { active.delete(name); unlock() }
    },
  }
}

// What the app recorded and no page took: the page, or the app, was ended first (app-mic.ts). It is put with
// that take's own pieces, and comes up as any interrupted take does. Another account's stays with the app.
async function takeFromApp() {
  // One that cannot be had now stays with the app until the next start.
  for (const t of await appLeft()) await takeOne(t).catch(() => {})
}
async function takeOne(t: LeftTake) {
  const session = generation, current = voiceOwner(t.box)
  if (!current() || active.has(lockName(t.box, t.nonce))) return
  const db = await forBytes()
  const look = (nonce: string) => new Promise<{ nonce: string; row?: VoiceDraft; pieces: Blob[] }>((resolve, reject) => {
    const tx = db.transaction(['drafts', 'audio']), drafts = tx.objectStore('drafts')
    const held = drafts.get(heldKey(t.box, nonce)), sent = drafts.get(sentKey(t.box, nonce)), audio = tx.objectStore('audio').getAll(parts(t.box, nonce))
    tx.oncomplete = () => resolve({ nonce, row: fromStored(held.result ?? sent.result), pieces: (audio.result as unknown[]).map(unpack).filter((b): b is Blob => Boolean(b)) })
    tx.onabort = () => reject(tx.error)
  })
  let here = await look(t.nonce)
  // Nothing of it here: he may have sent it without its end. The hub would take a second message of that name
  // for the first, so the whole one gets a name of its own (always the same, should this be asked again).
  if (!here.row && !here.pieces.length) here = await look(String(BigInt(t.nonce) + 1n))
  const { nonce, row, pieces } = here
  const words = wordsBeside(t.nonce)
  const have = row ? row.blob.size : pieces.reduce((n, b) => n + b.size, 0)
  if (have < t.bytes) {
    // Sent without its end, for want of the app's answer: that comes up once the message is out.
    if (row?.key === sentKey(t.box, nonce)) return
    const rest = await t.rest(have)
    if (session !== generation || !current()) return
    // The app may have taken its time: what was offered, sent or discarded meanwhile stands, and its end waits.
    let put = false
    if (row) {
      const blob = new Blob([await whole(row.blob), rest], { type: row.blob.type })
      put = await saveVoice(row.key, { ...row, blob, attachment: undefined, meta: undefined, revision: undefined }, undefined, undefined, { draft: row })
    } else {
      // Under its new name before the sound is: another window may offer it from then on.
      if (words) keepBeside(nonce, words)
      await withBlobs(() => [rest], () => new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['drafts', 'audio'], 'readwrite'), drafts = tx.objectStore('drafts'), audio = tx.objectStore('audio')
        const held = drafts.getKey(heldKey(t.box, nonce)), sent = drafts.getKey(sentKey(t.box, nonce)), now = audio.count(parts(t.box, nonce))
        now.onsuccess = () => {
          put = held.result === undefined && sent.result === undefined && now.result === pieces.length
          if (put) audio.add(storable(rest), [t.box, nonce, pieces.length])
        }
        tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error)
      }))
    }
    if (!put) return
  }
  // A note stored here has them in itself.
  if (row || nonce !== t.nonce) keepBeside(t.nonce)
  appLetGo(t.nonce, true)
}
let taken: { by?: string; done: Promise<void> } | undefined
/** Before this account's kept recordings are looked at: what the app has of them is here, or it does not answer. */
export function fromApp(): Promise<void> {
  const by = writer()
  if (!taken || taken.by !== by) taken = { by, done: Promise.race([takeFromApp().catch(() => {}), new Promise<void>((resolve) => setTimeout(resolve, 5_000))]) }
  return taken.done
}

/** Recover only this box's interrupted takes. A fragment is never permission to send. */
export async function recoverVoice(box: string) {
  const current = voiceOwner(box)
  await fromApp()
  const session = generation, db = await database()
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    const r = db.transaction('audio').objectStore('audio').getAllKeys(IDBKeyRange.bound([box], [box, []]))
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error)
  })
  const recovered: VoiceDraft[] = []
  for (const nonce of new Set(keys.map((key) => (key as [string, string, number])[1]))) {
    const name = lockName(box, nonce)
    if (active.has(name)) continue
    const recover = async () => {
      const kept = new Map([...await piecesOf(db, box, nonce)].filter((row): row is [number, Blob] => Boolean(row[1]))), chunks = [...kept.values()]
      if (!chunks.length || session !== generation || !current()) return
      // Read whole (own): the pieces go as the recording is saved.
      const blob = await whole(new Blob(chunks, { type: chunks[0]!.type || 'audio/webm' }))
      const words = wordsBeside(nonce)
      const d = { key: heldKey(box, nonce), nonce, blob, name: voiceFile(blob), ...(words && { words }), ...(Math.max(...kept.keys()) < kept.size ? { reason: 'Recording was interrupted.' } : damagedAs(kept.has(0))) }
      await saveVoice(d.key, d, undefined, nonce)
      recovered.push(d)
    }
    if (navigator.locks) await navigator.locks.request(name, { ifAvailable: true }, (lock) => lock ? recover() : undefined)
    else await recover()
  }
  return recovered
}
// The manifest changes with captions and upload status. Immutable file bytes
// are written once, with a new identity when a picture is actually edited.
// `at`: the row whose bytes these are, when another holds them (moveFiles).
type StoredFile = KeptFile & { ref?: string; at?: string }
const refs = new WeakMap<Blob, string>()
const chatDraft = (key: unknown): key is string => typeof key === 'string' && /^draft:(?:\d+\.\d*:\d+:)?\d+$/.test(key)

// IndexedDB has no storage event. Share only changes in whether a chat has
// files, and only after commit, so another window can trust the new mark.
const fileChanges = (() => {
  try { return typeof window !== 'undefined' && window.BroadcastChannel ? new BroadcastChannel('vocorum-file-drafts') : undefined }
  catch { return undefined }
})()

export function onFileDraftChange(notify: (key: string, present: boolean) => void) {
  fileChanges?.addEventListener('message', ({ data }) => {
    if (chatDraft(data?.key) && typeof data.present === 'boolean') notify(data.key, data.present)
  })
}

/** Files taken out of a draft in one window, or sent, go from the others that show them. */
export const tellFilesGone = (key: string, gone: readonly string[]) => fileChanges?.postMessage({ key, gone })
export function onFilesGone(notify: (key: string, gone: string[]) => void) {
  fileChanges?.addEventListener('message', ({ data }) => {
    if (chatDraft(data?.key) && Array.isArray(data.gone)) notify(data.key, data.gone)
  })
}

// The sidebar needs only chat draft keys. Never fetch previews, file bytes,
// pending sends or command attachments to draw the list.
export async function fileDraftKeys(): Promise<string[]> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const r = db.transaction('files').objectStore('files').getAllKeys(IDBKeyRange.bound('draft:', 'draft;'))
    r.onsuccess = () => resolve(r.result.filter(chatDraft))
    r.onerror = () => reject(r.error)
  })
}

export async function loadFiles(key: string) {
  const db = await database()
  return new Promise<KeptFile[] | undefined>((resolve, reject) => {
    const tx = db.transaction(['files', 'bytes'])
    const r = tx.objectStore('files').get(key)
    let files: StoredFile[] | undefined
    r.onsuccess = () => {
      files = r.result?.files
      for (const file of files ?? []) {
        if (!file.ref) continue // original inline bytes, a library id, or a hub upload
        const id = file.ref
        const read = tx.objectStore('bytes').get([file.at ?? key, id])
        read.onsuccess = () => {
          const blob = unpack(read.result)
          if (blob) { file.blob = blob; refs.set(blob, id) }
        }
      }
    }
    tx.oncomplete = () => resolve(files); tx.onabort = () => reject(tx.error)
  })
}
/** The files of a row that is let go while the page goes on with them: read whole, as a recording is (own). */
export async function takeFiles(key: string) {
  const files = await loadFiles(key)
  return files && Promise.all(files.map(async (f) => f.blob ? { ...f, blob: await whole(f.blob).catch(() => f.blob) } : f))
}
// A recovered command reviews the staged manifest independently of the
// editable form. Adopt an installed manifest once, without fetching its bytes.
// A writer unaware of revisions replaces the manifest without its stamp.
export async function fileRevision(key: string, adopt?: () => boolean) {
  const db = await database()
  return new Promise<string | null | undefined>((resolve, reject) => {
    const tx = db.transaction('files', adopt ? 'readwrite' : 'readonly'), store = tx.objectStore('files')
    const r = store.get(key)
    let revision: string | null | undefined
    r.onsuccess = () => {
      if (!r.result) { revision = null; return }
      revision = r.result.revision
      if (!revision && adopt?.()) {
        revision = crypto.randomUUID()
        store.put({ ...r.result, revision })
      }
    }
    tx.oncomplete = () => resolve(revision); tx.onabort = () => reject(tx.error)
  })
}

// Check the manifest and its owner's permission in the same transaction as
// replacing or releasing the bytes, including on the WebKit fallback path.
type FileGuard = { expected: string | null; revision?: string; current: () => boolean }
/** A guarded write found the files, or its caller's permission, changed: nothing was written. */
export class FileGuardRefused extends Error {
  constructor() { super('The saved files changed.') }
}
export const saveFiles: typeof putFiles = (...args) => surely(() => putFiles(...args))
async function putFiles(key: string, files: KeptFile[], guard?: FileGuard, mine?: (key: string) => boolean) {
  const session = generation, db = await forBytes()
  let present = files.length > 0
  let original: StoredFile[] | undefined
  // `again`: the bytes were read after a refusal (idb-blobs.ts); the manifest must be the one first read.
  const write = (again: boolean) => new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction(['files', 'bytes'], 'readwrite'), store = tx.objectStore('files'), bytes = tx.objectStore('bytes')
    const before = store.get(key)
    let refused = false
    before.onsuccess = () => {
      // The caller's check runs inside this transaction. It must not throw
      // here: an exception in a request handler is reported as uncaught.
      const allowed = () => { try { return guard!.current() } catch { return false } }
      if (guard && (generation !== session || (before.result ? before.result.revision : null) !== guard.expected || !allowed())) {
        refused = true
        tx.abort()
        return
      }
      // Conversion runs outside IndexedDB. Do not overwrite a newer manifest
      // or resurrect a draft another window removed during that interval.
      if (!again) original = before.result?.files
      else if (generation !== session || JSON.stringify(before.result?.files) !== JSON.stringify(original)) {
        tx.abort()
        return
      }
      const old = new Map<string, string | undefined>()
      const others = mine ? ((before.result?.files ?? []) as StoredFile[]).filter((f) => !mine(f.key)) : []
      for (const f of (before.result?.files ?? []) as StoredFile[]) if (f.ref && !others.includes(f)) old.set(f.ref, f.at)
      const manifest: StoredFile[] = files.map(({ blob, at: _at, ...meta }: StoredFile) => {
        if (!blob) return meta
        const ref = refs.get(blob) ?? crypto.randomUUID(), at = old.get(ref)
        refs.set(blob, ref)
        if (!old.delete(ref)) bytes.put(storable(blob), [key, ref])
        return { ...meta, ref, ...(at && { at }) }
      })
      for (const [ref, at] of old) bytes.delete([at ?? key, ref])
      manifest.unshift(...others)
      present = manifest.length > 0
      if (manifest.length) store.put({ key, files: manifest, ...(guard?.revision && { revision: guard.revision }) }); else store.delete(key)
    }
    tx.oncomplete = () => resolve(Boolean(before.result?.files?.length) !== present)
    // tx.error can still be null in onerror. Wait for the atomic rollback.
    tx.onabort = () => reject(refused ? new FileGuardRefused() : tx.error ?? new Error('Could not save attachment bytes.'))
  })
  // Manifest and bytes stay atomic; only a refusal of Blobs is retried, as bytes.
  const changed = await withBlobs(() => files.map((f) => f.blob), write)
  if (changed && chatDraft(key)) fileChanges?.postMessage({ key, present })
}
/**
 * Files that leave a draft for the message they are sent with, or come back from it: in one row or in the other,
 * never in both or in none, however the page ends. Their bytes stay where they lie: a big file needs no room
 * twice, and one that is on its way up stays readable (WebKit's Blob from storage dies with its row).
 */
export const moveFiles: typeof changeRow = (...args) => surely(() => changeRow(...args))
async function changeRow(from: string, to: string, keys: readonly string[]) {
  const db = await database()
  let emptied = false, moved = false
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite'), store = tx.objectStore('files')
    const source = store.get(from), target = store.get(to)
    target.onsuccess = () => {
      const files = (source.result?.files ?? []) as StoredFile[]
      // Bytes inside the row itself (an older build's) are not moved: the page writes them anew.
      const going = files.filter((f) => keys.includes(f.key) && !f.blob)
      if (!going.length) return
      const left = files.filter((f) => !going.includes(f))
      const there = ((target.result?.files ?? []) as StoredFile[]).filter((f) => !keys.includes(f.key))
      store.put({ ...target.result, key: to, files: [...going.map((f) => (f.ref ? { ...f, at: f.at ?? from } : f)), ...there] })
      if (left.length) store.put({ ...source.result, files: left }); else store.delete(from)
      emptied = !left.length
      moved = true
    }
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error)
  })
  if (emptied && chatDraft(from)) fileChanges?.postMessage({ key: from, present: false })
  if (moved && chatDraft(to)) fileChanges?.postMessage({ key: to, present: true })
}
/** Sign out: every kept recording goes, with its database. */
export async function forgetVoice() {
  generation++
  memory.clear()
  recorded.clear()
  void appForget()
  await drop()
}
