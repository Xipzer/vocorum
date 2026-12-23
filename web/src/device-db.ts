// The databases this device keeps his notes, files and chats in: one way in for all of them.
//
// WebKit has them in a process of its own, which a phone may end while the app sleeps. All connections of the page
// are closed then, and its document is refused a new one ("Connection to Indexed Database server lost. Refresh the
// page to try again"): nothing he recorded, picked or was sent was stored any more until the app was started again.
// A new document gets a connection, so from then on the way in is that of an empty frame. What it reads is of the
// frame's own classes: `instanceof` does not know them (idb-blobs.ts).
type Upgrade = (r: IDBOpenDBRequest, was: number) => void

let frame: HTMLIFrameElement | undefined
const way = () => frame?.contentWindow?.indexedDB ?? indexedDB
const lost = (e: unknown) => /Indexed Database server lost/i.test(String((e as Error | null)?.message))

const readers = new Set<() => void>()
/** With that process go the bytes of every Blob the page holds, also of one it made itself: such a Blob cannot be
 *  read, and sent as it is it is empty. Whoever holds one takes what the device keeps in its place. */
export const onBytesLost = (read: () => void) => void readers.add(read)
let telling = false
function tell() {
  if (telling) return
  telling = true
  setTimeout(() => { telling = false; for (const read of readers) read() }, 0)
}

/** Reads what the device keeps until it can be read. Just after that process went, storage can give back a row and
 *  still not its bytes (the iOS Simulator, 22 Dec: a waiting note was taken for one that cannot be sent). `read`
 *  answers undefined for "not yet", and so does one that fails; after a quarter of a minute there is nothing. */
export async function onceRead<T>(read: () => Promise<T | undefined>): Promise<T | undefined> {
  for (const wait of [0, 200, 800, 3_000, 3_000, 3_000, 3_000]) {
    if (wait) await new Promise((done) => setTimeout(done, wait))
    const now = await read().catch(() => undefined)
    if (now !== undefined) return now
  }
}
/** Whether its bytes can be read now: storage that lost them refuses, or ends early without a word. */
export const opens = (file: Blob) => file.slice(-1).arrayBuffer().then((last) => last.byteLength === Math.min(1, file.size), () => false)

const givers = new Set<() => void>()
/** The device would not store something for want of space: whoever keeps what can be fetched again lets go of it. */
export const onSpaceShort = (give: () => void) => void givers.add(give)
// A write refused ends its transaction, which says so to its database, whichever store it was for.
const watchSpace = (db: IDBDatabase) => db.addEventListener('abort', (e) => {
  if ((e.target as IDBTransaction | null)?.error?.name === 'QuotaExceededError') for (const give of givers) give()
})
/** Whether those of all of them can; the bytes of one that has its `ref` alone are still to come. */
export const allOpen = async (files: Array<{ blob?: Blob; ref?: string }>) => (await Promise.all(files.map(({ blob, ref }) => blob ? opens(blob) : !ref))).every(Boolean)

async function ask<T>(request: (db: IDBFactory) => Promise<T>) {
  const was = way()
  try { return await request(was) } catch (e) {
    if (!lost(e)) throw e
    // Of several refused at once, the first makes the frame.
    if (way() === was) {
      const old = frame
      frame = document.createElement('iframe')
      frame.hidden = true
      document.documentElement.append(frame)
      // Not at once: what else was asked of it has its refusal still to come, and a frame taken out says nothing.
      if (old) setTimeout(() => old.remove(), 10_000)
    }
    return request(way())
  }
}

export const openDb = (name: string, version: number, upgrade: Upgrade) => ask((db) => new Promise<IDBDatabase>((resolve, reject) => {
  const r = db.open(name, version)
  r.onupgradeneeded = ({ oldVersion }) => upgrade(r, oldVersion)
  r.onsuccess = () => { watchSpace(r.result); resolve(r.result) }
  r.onerror = () => reject(r.error)
}))

/** The database goes, with all that is in it. */
export const dropDb = (name: string) => ask((db) => new Promise<void>((resolve, reject) => {
  const r = db.deleteDatabase(name)
  r.onsuccess = r.onblocked = () => resolve()
  r.onerror = () => reject(r.error)
})).catch(() => {})

/** One connection for the page's life: opened at the first need, and again after it was closed or refused. */
export function keptDb(name: string, version: number, upgrade: Upgrade) {
  let opened: Promise<IDBDatabase> | undefined
  const open = () => {
    if (opened) return opened
    const now = opened = openDb(name, version, upgrade)
    const gone = () => { if (opened === now) opened = undefined }
    now.then((db) => {
      // A newer build in another tab may upgrade it: let go rather than block that tab.
      db.onversionchange = () => { db.close(); gone() }
      db.onclose = () => { gone(); tell() }
    }, gone)
    return now
  }
  const drop = async () => {
    const db = await opened?.catch(() => undefined)
    opened = undefined
    db?.close()
    await dropDb(name)
  }
  return { open, drop }
}
