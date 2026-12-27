// What the app opened on last, kept on the device: the servers, channels and people the hub told it, so the
// app also opens with no hub in reach, on the chats this device kept (message-cache.ts), as Discord does.
// Without it a phone with no network showed only "Can't reach the hub", with forty chats lying on it.
//
// One entry, of the person signed in here last, and gone with his chats: when he signs out, and when the hub
// says this device is signed out. Never shown to anybody else, and not when it is older than the chats may be.
//
// A big hub's state is megabytes. Writing it in one go would hold the page for a tenth of a second on a phone, so it is
// written in pieces with room for him between them, and stands only once the last piece does (the head names them).

import type { HubStateIn } from './api.ts'
import { dropDb, openDb } from './device-db.ts'

const DB = 'vocorum-start'
const STORE = 'start'
const ROWS = 50
const LISTS = ['channels', 'threads', 'users'] as const
type List = (typeof LISTS)[number]
export type KeptStart = { state: HubStateIn; at: number }
/** The state in pieces: `rows` makes a stretch of a list only as it is written. */
export type StartParts = { rest: Omit<HubStateIn, List>; count: Record<List, number>; rows: (list: List, from: number, to: number) => unknown[] }
type Head = { owner: string; at: number; write: string; pieces: number; rest: StartParts['rest'] }

let generation = 0
const available = () => typeof indexedDB !== 'undefined'
const moment = () => new Promise<void>((done) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => done(), { timeout: 1000 }) : setTimeout(done, 30)))
export const settled = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
export const written = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error) })

/** Also of the hub's last answer as it came (kept-answer.ts): the two go together. */
export const ANSWER = 'answer'

export async function database() {
  const db = await openDb(DB, 2, (r, was) => { for (const name of [STORE, ANSWER].slice(was)) r.result.createObjectStore(name) })
  // Deleted by a sign-out in another window: this one lets go of it.
  db.onversionchange = () => db.close()
  return db
}

/** `at`: when the hub last said something. `now`: the app is being put away, so no room is left between the pieces.
 *  `still`: he is signed in here yet, asked as each piece is written: another window can sign him out, and delete
 *  this, meanwhile. */
export async function keepStart(owner: string, { rest, count, rows }: StartParts, at: number, now: () => boolean, still: () => boolean) {
  if (!available()) return
  const mine = ++generation, write = crypto.randomUUID()
  // A later write, or a sign-out.
  const over = () => mine !== generation || !still()
  let db: IDBDatabase | undefined
  try {
    db = await database()
    let pieces = 0
    for (const list of LISTS) for (let from = 0; from < count[list]; from += ROWS) {
      if (!now()) await moment()
      if (over()) return
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put({ list, rows: rows(list, from, from + ROWS) }, [write, pieces++])
      await written(tx)
    }
    if (over()) return
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    const all = store.count(IDBKeyRange.bound([write], [write, []]))
    all.onsuccess = () => {
      // Another window was done first and took this one's pieces for left over: what it kept stands.
      if (all.result !== pieces) return
      store.put({ owner, at, write, pieces, rest } satisfies Head, 'last')
      // What was kept before, and what a write that was cut off left.
      store.delete(IDBKeyRange.bound([''], [write], false, true))
      store.delete(IDBKeyRange.bound([write, pieces], [[]]))
    }
    await written(tx)
  } catch {
    // The device would not keep it (full, private browsing): the app then opens with the hub only, as before.
  } finally { db?.close() }
}

const fits = (head: Head | undefined, owner: string, days: number) => (head?.owner === owner && Date.now() - head.at <= days * 86_400_000 ? head : undefined)

/** Whether there is anything kept for `owner`, without reading it. */
export async function hasStart(owner: string | null, days: number) {
  if (!owner || !available()) return false
  let db: IDBDatabase | undefined
  try { return !!fits(await settled((db = await database()).transaction(STORE).objectStore(STORE).get('last')), owner, days) } catch { return false } finally { db?.close() }
}

/** What was kept for `owner`, not older than `days`: all of it, or nothing. */
export async function keptStart(owner: string | null, days: number): Promise<KeptStart | null> {
  if (!owner || !available()) return null
  const mine = generation
  let db: IDBDatabase | undefined
  try {
    db = await database()
    // In one look: the page before this one may be keeping a newer start as it goes, which takes these pieces away.
    const store = db.transaction(STORE).objectStore(STORE), last = store.get('last') as IDBRequest<Head | undefined>
    let read: IDBRequest<Array<{ list: List; rows: any[] }>> | undefined
    last.onsuccess = () => { if (fits(last.result, owner, days)) read = store.getAll(IDBKeyRange.bound([last.result!.write], [last.result!.write, []])) }
    await written(store.transaction)
    const head = last.result, pieces = read?.result
    if (!head || !pieces) return null
    if (mine !== generation || pieces.length !== head.pieces) return null
    const of = (list: List) => pieces.flatMap((piece) => (piece.list === list ? piece.rows : []))
    return { at: head.at, state: { ...head.rest, channels: of('channels'), threads: of('threads'), users: of('users') } }
  } catch { return null } finally { db?.close() }
}

export async function forgetStart() {
  generation++
  if (!available()) return
  await dropDb(DB)
}
