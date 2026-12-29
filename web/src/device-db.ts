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

// What is being put on the device or read from it now.
const under = new Map<Promise<unknown>, boolean>()
/** Counts to what `kept` waits for, until it has ended, well or not. Every database and what is done in it does so by itself;
 *  work with a pause of its own between two steps says so here. `copy`: of what the hub has, asked for again where it is lost. */
export function keeping<T>(work: Promise<T>, copy = false): Promise<T> {
  const ended: Promise<unknown> = work.then(() => {}, () => {}).then(() => under.delete(ended))
  under.set(ended, copy)
  return work
}
// A step of the page's own, not a timer: those of a page out of sight come once a second.
const step = () => new Promise<void>((done) => {
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => { port1.close(); done() }
  port2.postMessage(0)
})
/** All that has begun is on the device, with what follows on it. The app lets go of a page only then (hubs/hubs.ts). `copies`: so
 *  many ms for what is only a copy, the rest as long as it takes. iOS stops the storage 6 to 60 ms after the app was put away, and
 *  what has not ended by then stands still until he is back, and is undone. */
export async function kept(copies = Infinity) {
  const till = performance.now() + copies, late = () => performance.now() >= till
  const left = () => [...under].filter(([, copy]) => !copy || !late()).map(([work]) => work)
  for (await step(); left().length; await step()) {
    const all = Promise.all(left())
    await (copies === Infinity || late() ? all : Promise.race([all, step()]))
  }
}
// How often he has left the app or come back.
let turns = 0
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { turns++ }, true)
/** What only this device has, written. iOS stops the storage as he leaves the app: what had not ended stands still until he is back
 *  and is undone then, so it goes once more. `write` looks at what is there by itself, and `kept` waits for both. */
export function sure<T>(write: () => Promise<T>): Promise<T> {
  const was = turns
  return keeping(write().catch((e: unknown) => { if (turns === was && !document.hidden) throw e; return write() }))
}
const watchWork = (db: IDBDatabase, copy: boolean) => {
  const begin = db.transaction
  db.transaction = function (...args) {
    const tx = begin.apply(this, args)
    void keeping(new Promise<void>((done) => { for (const end of ['complete', 'abort']) tx.addEventListener(end, () => done()) }), copy)
    return tx
  }
}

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
 *  still not its bytes (in the iOS Simulator a waiting note was taken for one that cannot be sent). `read`
 *  answers undefined for "not yet", and so does one that fails; after a quarter of a minute there is nothing. */
export async function onceRead<T>(read: () => Promise<T | undefined>): Promise<T | undefined> {
  for (const wait of [0, 200, 800, 3_000, 3_000, 3_000, 3_000]) {
    if (wait) await new Promise((done) => setTimeout(done, wait))
    const now = await read().catch(() => undefined)
    if (now !== undefined) return now
  }
}
/** What the page puts in order by itself, a file nobody needs any more. Nobody asked for it, so nobody is told when storage
 *  does not do it at once: it is tried again a few times. */
export async function quietly(work: () => Promise<unknown>) {
  for (const wait of [0, 1_000, 10_000, 60_000]) {
    if (wait) await new Promise((done) => setTimeout(done, wait))
    if (await work().then(() => true, () => false)) return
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

export const openDb = (name: string, version: number, upgrade: Upgrade, copy = false) => keeping(ask((db) => new Promise<IDBDatabase>((resolve, reject) => {
  const r = db.open(name, version)
  r.onupgradeneeded = ({ oldVersion }) => upgrade(r, oldVersion)
  r.onsuccess = () => { watchSpace(r.result); watchWork(r.result, copy); resolve(r.result) }
  r.onerror = () => reject(r.error)
})), copy)

/** The database goes, with all that is in it. WebKit gives no answer at all while a page it only put aside (its back-forward
 *  cache) has it open: nobody waits for that longer than a moment, or Log Out never ends. The next start that is not signed
 *  in takes away what is left. */
export const dropDb = (name: string) => ask((db) => new Promise<void>((resolve, reject) => {
  const r = db.deleteDatabase(name)
  r.onsuccess = r.onblocked = () => resolve()
  r.onerror = () => reject(r.error)
  setTimeout(resolve, 2_000)
})).catch(() => {})

// Counts his ways out of the app and back into it. Out of it only a moment later: what is written as he leaves has no time to ask first.
let ways = 0, asking = 0, out = 0
const connections = new Set<() => void>()
// Asked soon after he is back, or the next way out would have to ask first.
const back = () => {
  ways++
  clearTimeout(out)
  clearTimeout(asking)
  asking = window.setTimeout(() => { for (const tried of connections) tried() }, 300)
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.hidden) out = window.setTimeout(() => { ways++ }, 1_000); else back() }, true)
  window.addEventListener('vocorum:resumed', back, true)
}
/** Whether a connection from before still answers: its process may be gone while the page has not heard of it. */
const answers = (db: IDBDatabase) => new Promise<boolean>((done) => {
  try {
    const [name] = db.objectStoreNames
    if (!name) return done(true)
    const r = db.transaction(name).objectStore(name).getKey(0)
    r.onsuccess = () => done(true)
    r.onerror = () => done(false)
  } catch { done(false) }
})

/** One connection for the page's life: opened at the first need, and again after it was closed or refused. The word that
 *  it was closed comes up to a second after he is back, when all that waits has long been read: so the first to ask then
 *  tries it. `copy`: all in it is one of what the hub has. */
export function keptDb(name: string, version: number, upgrade: Upgrade, copy = false) {
  let opened: Promise<IDBDatabase> | undefined, tried = ways
  const anew = () => openDb(name, version, upgrade, copy)
  const open = () => {
    const was = opened
    if (was && tried === ways) return was
    tried = ways
    const now = opened = !was ? anew() : was.then(async (db) => {
      if (await answers(db)) return db
      db.close()
      tell()
      return anew()
    }, anew)
    const gone = () => { if (opened === now) opened = undefined }
    keeping(now, copy).then((db) => {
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
  connections.add(() => { if (opened) void open().catch(() => {}) })
  return { open, drop }
}
