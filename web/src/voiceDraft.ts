// Keep the original bytes until the hub acknowledges the message, not just the upload.
import type { Delivery } from './busy-contract.ts'
import type { KeptFile } from './draft.ts'

/** `reason`: the microphone cut the recording short, so it was never sent. `delivery`: queue or fork, as chosen when it was recorded; none is an interrupt or a plain send.
 *  `nonce`: the recording's own, given when it is made and sent with its message, so sending it again makes one message.
 *  `wanted`: he sent it and the hub has not answered yet: it goes again by itself (voice-outbox.ts) until the hub has it or refuses it.
 *  `failed`: the hub refused it, and why: it is not sent again until he says so. `meta`: its length and waveform, worked out once. */
export type VoiceDraft = { key: string; blob: Blob; name: string; reply?: string; ping?: boolean; attachment?: string; reason?: string; delivery?: Delivery; nonce?: string; wanted?: boolean; failed?: string; meta?: { durationSecs: number; waveform: string } }
/** A chat, a person and a hub. Older builds stored one unsent note at this key. */
export const voiceKey = (guildId: string | undefined, userId: string | undefined, channelId: string) => `${guildId}:${userId}:${channelId}`
export const voiceBox = (key: string) => key.split(':').slice(0, 3).join(':')
export const heldKey = (box: string, nonce: string) => `${box}:held:${nonce}`
export const voiceFile = (audio: Blob) => `voice-message.${audio.type.includes('mp4') ? 'm4a' : audio.type.includes('ogg') ? 'ogg' : 'webm'}`
/** A note he sent, kept until the hub has it: its own entry, so a chat can hold several and its box is free for the next. */
export const sentKey = (boxKey: string, nonce: string) => `${boxKey}:${nonce}`
export const voiceChannel = (key: string) => key.split(':')[2] ?? ''
const memory = new Map<string, VoiceDraft>()
let opened: Promise<IDBDatabase> | undefined
function database() {
  return opened ??= new Promise((resolve, reject) => {
    // Files (v2) and partial recordings (v3) leave with this database on sign-out.
    const r = indexedDB.open('vocorum-voice-drafts', 4)
    r.onupgradeneeded = () => {
      for (const name of ['drafts', 'files']) if (!r.result.objectStoreNames.contains(name)) r.result.createObjectStore(name, { keyPath: 'key' })
      if (!r.result.objectStoreNames.contains('audio')) r.result.createObjectStore('audio')
      if (!r.result.objectStoreNames.contains('bytes')) r.result.createObjectStore('bytes')
    }
    // A newer build in another tab may upgrade it: let go rather than block that tab.
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); opened = undefined }; resolve(r.result) }
    r.onerror = () => reject(r.error)
  })
}
export async function loadVoice(key: string) {
  if (memory.has(key)) return memory.get(key)
  const db = await database()
  return new Promise<VoiceDraft | undefined>((resolve,reject) => {
    const r = db.transaction('drafts').objectStore('drafts').get(key)
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error)
  })
}
/** Every recording this device keeps, as its storage has them now (another window may have sent one). */
export async function listVoice(): Promise<VoiceDraft[]> {
  try {
    const db = await database()
    return await new Promise<VoiceDraft[]>((resolve, reject) => {
      const r = db.transaction('drafts').objectStore('drafts').getAll()
      r.onsuccess = () => resolve(r.result as VoiceDraft[]); r.onerror = () => reject(r.error)
    })
  } catch {
    return [...memory.values()]
  }
}
export async function saveVoice(key: string, d?: VoiceDraft, from?: string, discardNonce?: string) {
  const db = await database()
  await new Promise<void>((resolve,reject) => {
    const tx = db.transaction(['drafts', 'audio'],'readwrite'), store = tx.objectStore('drafts')
    if (d) store.put(d); else store.delete(key)
    // The handover is atomic: a killed window leaves either the original bytes
    // or the completed note. Never both an interrupted take and a sent row.
    if (from && from !== key) store.delete(from)
    const nonce = d?.nonce ?? discardNonce
    if (nonce) tx.objectStore('audio').delete(parts(voiceBox(key), nonce))
    tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error)
  })
  if (from) memory.delete(from)
  if (d) memory.set(key,d); else memory.delete(key)
}

// Compound keys keep the original encoder order without rewriting earlier audio.
const parts = (box: string, nonce: string) => IDBKeyRange.bound([box, nonce], [box, nonce, Infinity])
const lockName = (box: string, nonce: string) => `vocorum-recording:${box}:${nonce}`
let generation = 0
const active = new Set<string>()
export function recordVoice(box: string, nonce: string, warn: () => void) {
  const session = generation, name = lockName(box, nonce)
  active.add(name)
  let unlock!: () => void
  const closed = new Promise<void>((resolve) => { unlock = resolve })
  // A second window may recover only after the recorder goes away. Web Locks
  // are also released when a window dies without running any cleanup.
  let failed = false, index = 0
  const failure = () => { if (!failed && session === generation) warn(); failed = true }
  if (navigator.locks) void navigator.locks.request(name, () => closed).catch(failure)
  const write = async (chunk?: Blob) => {
    if (session !== generation) return
    const db = await database()
    if (session !== generation) return
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('audio', 'readwrite'), store = tx.objectStore('audio')
      if (chunk) store.add(chunk, [box, nonce, index++])
      else store.delete(parts(box, nonce))
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error)
    })
  }
  let pending = Promise.resolve()
  return {
    nonce,
    append(chunk: Blob) {
      pending = pending.then(() => failed ? undefined : write(chunk)).catch(failure)
    },
    async finish(save?: () => Promise<unknown>) {
      try {
        await pending
        if (session !== generation) return
        if (save) await save()
        else await write()
      } catch { failure() }
      finally { active.delete(name); unlock() }
    },
  }
}

/** Recover only this box's interrupted takes. A fragment is never permission to send. */
export async function recoverVoice(box: string) {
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
      const chunks = await new Promise<Blob[]>((resolve, reject) => {
        const r = db.transaction('audio').objectStore('audio').getAll(parts(box, nonce))
        r.onsuccess = () => resolve(r.result as Blob[]); r.onerror = () => reject(r.error)
      })
      if (!chunks.length || session !== generation) return
      const blob = new Blob(chunks, { type: chunks[0]!.type || 'audio/webm' })
      const d = { key: heldKey(box, nonce), nonce, blob, name: voiceFile(blob), reason: 'Recording was interrupted.' }
      await saveVoice(d.key, d)
      recovered.push(d)
    }
    if (navigator.locks) await navigator.locks.request(name, { ifAvailable: true }, (lock) => lock ? recover() : undefined)
    else await recover()
  }
  return recovered
}
// The manifest changes with captions and upload status. Immutable file bytes
// are written once, with a new identity when a picture is actually edited.
type StoredFile = KeptFile & { ref?: string }
const refs = new WeakMap<Blob, string>()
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
        const read = tx.objectStore('bytes').get([key, id])
        read.onsuccess = () => {
          if (read.result instanceof Blob) {
            file.blob = read.result
            refs.set(read.result, id)
          }
        }
      }
    }
    tx.oncomplete = () => resolve(files); tx.onabort = () => reject(tx.error)
  })
}
export async function saveFiles(key: string, files: KeptFile[]) {
  const db = await database()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['files', 'bytes'], 'readwrite'), store = tx.objectStore('files'), bytes = tx.objectStore('bytes')
    const before = store.get(key)
    before.onsuccess = () => {
      const old = new Set<string>()
      for (const f of (before.result?.files ?? []) as StoredFile[]) if (f.ref) old.add(f.ref)
      const manifest = files.map(({ blob, ...meta }) => {
        if (!blob) return meta
        const ref = refs.get(blob) ?? crypto.randomUUID()
        refs.set(blob, ref)
        if (!old.delete(ref)) bytes.put(blob, [key, ref])
        return { ...meta, ref }
      })
      for (const ref of old) bytes.delete([key, ref])
      if (manifest.length) store.put({ key, files: manifest }); else store.delete(key)
    }
    tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error)
  })
}
/** Sign out: every kept recording goes, with its database. */
export async function forgetVoice() {
  generation++
  memory.clear()
  const db = await opened?.catch(() => undefined)
  opened = undefined
  db?.close()
  await new Promise<void>((resolve) => {
    const r = indexedDB.deleteDatabase('vocorum-voice-drafts')
    r.onsuccess = r.onerror = r.onblocked = () => resolve()
  })
}
