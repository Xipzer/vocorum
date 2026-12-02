// Keep the original bytes until the hub acknowledges the message, not just the upload.
import type { Delivery } from './busy-contract.ts'
import type { KeptFile } from './draft.ts'

/** `reason`: the microphone cut the recording short, so it was never sent. `delivery`: queue or fork, as chosen when it was recorded; none is an interrupt or a plain send. */
export type VoiceDraft = { key: string; blob: Blob; name: string; reply?: string; ping?: boolean; attachment?: string; reason?: string; delivery?: Delivery }
const memory = new Map<string, VoiceDraft>()
let opened: Promise<IDBDatabase> | undefined
function database() {
  return opened ??= new Promise((resolve, reject) => {
    // Version 2 adds the message box's files (draft.ts), in the same database so sign-out takes them too.
    const r = indexedDB.open('vocorum-voice-drafts', 2)
    r.onupgradeneeded = () => {
      for (const name of ['drafts', 'files']) if (!r.result.objectStoreNames.contains(name)) r.result.createObjectStore(name, { keyPath: 'key' })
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
export async function saveVoice(key: string, d?: VoiceDraft) {
  if (d) memory.set(key,d); else memory.delete(key)
  const db = await database()
  await new Promise<void>((resolve,reject) => {
    const tx = db.transaction('drafts','readwrite'), store = tx.objectStore('drafts')
    if (d) store.put(d); else store.delete(key)
    tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error)
  })
}
/** The message box's files per chat (see draft.ts); none left removes the entry. */
export async function loadFiles(key: string) {
  const db = await database()
  return new Promise<KeptFile[] | undefined>((resolve, reject) => {
    const r = db.transaction('files').objectStore('files').get(key)
    r.onsuccess = () => resolve((r.result as { files?: KeptFile[] } | undefined)?.files); r.onerror = () => reject(r.error)
  })
}
export async function saveFiles(key: string, files: KeptFile[]) {
  const db = await database()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite'), store = tx.objectStore('files')
    if (files.length) store.put({ key, files }); else store.delete(key)
    tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error)
  })
}
/** Sign out: every kept recording goes, with its database. */
export async function forgetVoice() {
  memory.clear()
  const db = await opened?.catch(() => undefined)
  opened = undefined
  db?.close()
  await new Promise<void>((resolve) => {
    const r = indexedDB.deleteDatabase('vocorum-voice-drafts')
    r.onsuccess = r.onerror = r.onblocked = () => resolve()
  })
}
