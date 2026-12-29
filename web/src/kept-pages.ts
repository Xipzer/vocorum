// The Workspace pages he looked at last, kept on this device: opened again, one is there without a byte asked of the hub,
// also after the app was started anew. Only their words, which are small once the hub took the films and pictures out
// (src/page-parts.ts). A page leaves the device with its chat: signed out, or no longer his to read.

import { keptDb, onSpaceShort } from './device-db.ts'

const DB = 'vocorum-pages'
const MAX = 24_000_000
const MAX_ONE = 6_000_000

type Row = { owner: string; id: string; thread: string; size: number; seenAt: number }
let owner: string | null = null

const available = () => typeof indexedDB !== 'undefined'
const { open: database, drop } = keptDb(DB, 1, (r) => {
  r.result.createObjectStore('rows', { keyPath: ['owner', 'id'] })
  r.result.createObjectStore('bytes')
}, true)
const answered = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })

/** Every row is looked at, and goes with its bytes when `keep` says no. Newest first. */
async function sweep(keep: (row: Row) => boolean, add?: { row: Row; bytes: ArrayBuffer }) {
  const tx = (await database()).transaction(['rows', 'bytes'], 'readwrite')
  const rows = tx.objectStore('rows'), bytes = tx.objectStore('bytes')
  if (add) { rows.put(add.row); bytes.put(add.bytes, [add.row.owner, add.row.id]) }
  for (const row of (await answered(rows.getAll() as IDBRequest<Row[]>)).sort((a, b) => b.seenAt - a.seenAt)) {
    if (!keep(row)) { rows.delete([row.owner, row.id]); bytes.delete([row.owner, row.id]) }
  }
}

/** Kept for `who` from now on. Anybody else's go. */
export function openPages(who: string) {
  if (!available() || owner === who) return
  owner = who
  void sweep((row) => row.owner === who).catch(() => {})
}

/** The words of the page in file `id`, if they are here. */
export async function readPage(id: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const who = owner
  if (!available() || !who) return null
  try {
    const tx = (await database()).transaction(['rows', 'bytes'], 'readwrite'), rows = tx.objectStore('rows')
    const [row, bytes] = await Promise.all([answered(rows.get([who, id]) as IDBRequest<Row | undefined>), answered(tx.objectStore('bytes').get([who, id]) as IDBRequest<ArrayBuffer | undefined>)])
    if (!row || !bytes || bytes.byteLength !== row.size || owner !== who) return null
    rows.put({ ...row, seenAt: Date.now() })
    return new Uint8Array(bytes)
  } catch { return null }
}

/** It came whole. */
export async function keepWorkspacePage(thread: string, id: string, parts: Uint8Array<ArrayBuffer>[]) {
  const who = owner, size = parts.reduce((sum, part) => sum + part.length, 0)
  if (!available() || !who || !size || size > MAX_ONE) return
  let sum = 0
  try {
    const bytes = await new Blob(parts).arrayBuffer()
    if (owner === who) await sweep((row) => row.owner === who && (sum += row.size) <= MAX, { row: { owner: who, id, thread, size, seenAt: Date.now() }, bytes })
  } catch { /* It is asked of the hub again. */ }
}

/** Only of the chats he may still read. */
export function keepPagesOf(who: string, readable: (thread: string) => boolean) {
  if (available() && owner === who) void sweep((row) => row.owner === who && readable(row.thread)).catch(() => {})
}

/** Signed out, or no longer allowed in. */
export async function forgetPages() {
  owner = null
  if (available()) await drop()
}
onSpaceShort(() => void drop())
