// What the app opened on last, kept on the device: the servers, channels and people the hub told it, so the
// app also opens with no hub in reach, on the chats this device kept (message-cache.ts), as Discord does.
// Without it a phone with no network showed only "Can't reach the hub", with forty chats lying on it.
//
// One entry, of the person signed in here last, and gone with his chats: when he signs out, and when the hub
// says this device is signed out. Never shown to anybody else, and not when it is older than the chats may be.
//
// A big hub's state is megabytes. Writing it in one go would hold the page for a tenth of a second on a phone, so it is
// written in pieces with room for him between them, and stands only once the last piece does (the head names them).
// That is ten megabytes on the device's disk for two of rows, so it is done only where there is none yet or too much of it
// has changed. Otherwise what has changed since is kept beside it, in one step: as the app is put away, and soon after a
// thread came or went, so that one made a moment ago is in the list also after a crash, a power cut or a window closed at once.

import type { HubStateIn } from './api.ts'
import { dropDb, keeping, openDb } from './device-db.ts'
import { keepSame } from './keep-same.ts'

const DB = 'vocorum-start'
const STORE = 'start'
const ROWS = 50
const LISTS = ['channels', 'threads', 'users'] as const
type List = (typeof LISTS)[number]
export type KeptStart = { state: HubStateIn; at: number }
type Row = { id: string }
type Rest = Omit<HubStateIn, List>
/** The state as it stands at one moment. `at`: when the hub last said something. `beside`: what is held apart from the
 *  rows of channels and threads, by their id, and is kept in them. `brief`: the closed threads that are kept by name and
 *  place alone. `row`: one as it is kept, made only as it is written. */
export type StartNow = { owner: string; at: number; lists: Record<List, readonly Row[]>; beside: ReadonlyArray<Readonly<Record<string, unknown>>>; brief: ReadonlySet<string>; rest: Rest; row: (list: List, row: Row) => Row }
type Head = { owner: string; at: number; write: string; pieces: number; rest: Rest }
/** What it has become since `write` was kept: rows that are new or other ones, the ids of those that went, and what else says something else. */
type Since = { write: string; at: number; rows: Record<List, Row[]>; gone: Record<List, string[]>; rest: Partial<Rest>; read: Record<string, string | null> }
const SINCE = 'since'
// More than this is a new start to keep, not a change of the old one.
const MOST = 300

let generation = 0
const available = () => typeof indexedDB !== 'undefined'
const moment = () => keeping(new Promise<void>((done) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => done(), { timeout: 1000 }) : setTimeout(done, 30))))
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

/** `now`: the app is being put away, so no room is left between the pieces. `still`: he is signed in here yet, asked as
 *  each piece is written: another window can sign him out, and delete this, meanwhile. Gives its name once it stands. */
export async function keepStart({ owner, at, lists, rest, row }: StartNow, now: () => boolean, still: () => boolean): Promise<string | undefined> {
  if (!available()) return
  const mine = ++generation, write = crypto.randomUUID()
  // A later write, or a sign-out.
  const over = () => mine !== generation || !still()
  let db: IDBDatabase | undefined, stands = false
  try {
    db = await database()
    let pieces = 0
    for (const list of LISTS) for (let from = 0; from < lists[list].length; from += ROWS) {
      if (!now()) await moment()
      if (over()) return
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put({ list, rows: lists[list].slice(from, from + ROWS).map((one) => row(list, one)) }, [write, pieces++])
      await written(tx)
    }
    if (over()) return
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    const all = store.count(IDBKeyRange.bound([write], [write, []]))
    all.onsuccess = () => {
      // Another window was done first and took this one's pieces for left over: what it kept stands.
      if (all.result !== pieces) return
      store.put({ owner, at, write, pieces, rest } satisfies Head, 'last')
      store.delete(SINCE)
      stands = true
      // What was kept before, and what a write that was cut off left.
      store.delete(IDBKeyRange.bound([''], [write], false, true))
      store.delete(IDBKeyRange.bound([write, pieces], [[]]))
    }
    await written(tx)
    return stands ? write : undefined
  } catch {
    // The device would not keep it (full, private browsing): the app then opens with the hub only, as before.
  } finally { db?.close() }
}

/** What has changed from `then` to `now`; nothing where that is so much that all of it is to be kept anew. */
export function sinceThen(then: StartNow, now: StartNow): Omit<Since, 'write'> | undefined {
  const same = (a: unknown, b: unknown) => a === b || keepSame(a, b) === a
  const beside = now.beside.flatMap((all, i) => (all === then.beside[i] ? [] : [[then.beside[i]!, all] as const]))
  const rows = {} as Since['rows'], gone = {} as Since['gone'], rest: Partial<Rest> = {}, read: Since['read'] = {}
  for (const list of LISTS) {
    const had = new Map(then.lists[list].map((row) => [row.id, row]))
    rows[list] = now.lists[list].filter((row) => {
      const was = had.get(row.id)
      had.delete(row.id)
      return !same(was, row) || (list !== 'users' && (then.brief.has(row.id) !== now.brief.has(row.id) || beside.some(([before, all]) => !same(before[row.id], all[row.id]))))
    })
    gone[list] = [...had.keys()]
  }
  const was = then.rest.read, is = now.rest.read
  for (const id in is) if (is[id] !== was[id]) read[id] = is[id]!
  for (const id in was) if (!(id in is)) read[id] = null
  if (LISTS.reduce((n, list) => n + rows[list].length + gone[list].length, Object.keys(read).length) > MOST) return
  for (const list of LISTS) rows[list] = rows[list].map((row) => now.row(list, row))
  for (const key of Object.keys({ ...then.rest, ...now.rest }) as Array<keyof Rest>) if (key !== 'read' && !same(then.rest[key], now.rest[key])) Object.assign(rest, { [key]: now.rest[key] })
  return { at: now.at, rows, gone, rest, read }
}

/** The start as it was kept, with what changed since. */
export function withSince({ at, rest }: Pick<Head, 'at' | 'rest'>, rows: (list: List) => any[], since?: Omit<Since, 'write'>): KeptStart {
  const of = (list: List) => {
    if (!since) return rows(list)
    const others = new Map(since.rows[list].map((row) => [row.id, row])), gone = new Set(since.gone[list])
    const still = rows(list).filter((row) => !gone.has(row.id)).map((row) => { const other = others.get(row.id) ?? row; others.delete(row.id); return other })
    return [...still, ...others.values()]
  }
  const read = { ...rest.read, ...since?.read }
  for (const id in since?.read) if (since.read[id] === null) delete read[id]
  return { at: since?.at ?? at, state: { ...rest, ...since?.rest, read: read as Rest['read'], channels: of('channels'), threads: of('threads'), users: of('users') } }
}

/** Beside the start it belongs to. False: that one is not there any more (another window has kept its own). Nothing: this could
 *  not be kept, as on a device that is full, and would not be a moment later either. */
export async function keepSince(owner: string, since: Since, still: () => boolean): Promise<boolean | undefined> {
  if (!available() || !still()) return
  let db: IDBDatabase | undefined, stands = false
  try {
    db = await database()
    if (!still()) return
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE), last = store.get('last') as IDBRequest<Head | undefined>
    last.onsuccess = () => {
      if (last.result?.write !== since.write || last.result.owner !== owner) return
      store.put(since, SINCE)
      stands = true
    }
    await written(tx)
    return stands
  } catch { return } finally { db?.close() }
}

/** What the device has, told in what `now` holds: its rows, `{ id }` alone for one that is kept otherwise or is gone. What
 *  changed since is counted from that. */
export function asHeld(now: StartNow) {
  const same = (a: unknown, b: unknown) => keepSame(a, b) === a
  const here = Object.fromEntries(LISTS.map((list) => [list, new Map(now.lists[list].map((row) => [row.id, row]))])) as Record<List, Map<string, Row>>
  return {
    rows: (list: List, kept: Row[]) => kept.map((was) => { const is = here[list].get(was.id); return is && same(was, now.row(list, is)) ? is : { id: was.id } }),
    rest: (kept: Rest) => Object.fromEntries(Object.entries(kept).map(([key, was]) => { const is = now.rest[key as keyof Rest]; return [key, key !== 'read' && same(was, is) ? is : was] })) as Rest,
  }
}

/** One that stands on the device. `wholeAt`: when all of it was kept. */
export type StartHeld = StartNow & { write: string; wholeAt: number }
/** Whether all of it is to be kept anew by now: a row that says something else, or went, is out of the lists at once, and with this off the disk. */
export const isOld = (held: StartHeld, now: StartNow) => now.at - held.wholeAt > 86_400_000

/** The start this device has, for what changes from now on to be kept beside it. None: it is another's, or there is none. */
export async function startHere(now: StartNow, hurry: () => boolean, still: () => boolean): Promise<StartHeld | undefined> {
  if (!available()) return
  const mine = generation
  let db: IDBDatabase | undefined
  try {
    db = await database()
    const at = <T>(key: IDBValidKey) => settled(db!.transaction(STORE).objectStore(STORE).get(key)) as Promise<T | undefined>
    const head = await at<Head>('last'), held = asHeld(now), lists: Record<List, Row[]> = { channels: [], threads: [], users: [] }
    if (head?.owner !== now.owner) return
    for (let i = 0; i < head.pieces; i++) {
      if (!hurry()) await moment()
      const piece = await at<{ list: List; rows: Row[] }>([head.write, i])
      if (!piece || mine !== generation || !still()) return
      lists[piece.list].push(...held.rows(piece.list, piece.rows))
    }
    return { ...now, lists, rest: held.rest(head.rest), write: head.write, wholeAt: head.at }
  } catch { return } finally { db?.close() }
}

const fits = (head: Head | undefined, since: Since | undefined, owner: string, days: number) => {
  const at = (since?.write === head?.write ? since?.at : undefined) ?? head?.at
  return head?.owner === owner && Date.now() - at! <= days * 86_400_000 ? head : undefined
}

/** Whether there is anything kept for `owner`, without reading it. */
export async function hasStart(owner: string | null, days: number) {
  if (!owner || !available()) return false
  let db: IDBDatabase | undefined
  try {
    const store = (db = await database()).transaction(STORE).objectStore(STORE), since = store.get(SINCE), last = store.get('last')
    await settled(last)
    return !!fits(last.result, since.result, owner, days)
  } catch { return false } finally { db?.close() }
}

/** What was kept for `owner`, not older than `days`: all of it, or nothing. */
export async function keptStart(owner: string | null, days: number): Promise<KeptStart | null> {
  if (!owner || !available()) return null
  const mine = generation
  let db: IDBDatabase | undefined
  try {
    db = await database()
    // In one look: the page before this one may be keeping a newer start as it goes, which takes these pieces away.
    const store = db.transaction(STORE).objectStore(STORE), news = store.get(SINCE) as IDBRequest<Since | undefined>
    const last = store.get('last') as IDBRequest<Head | undefined>
    let read: IDBRequest<Array<{ list: List; rows: any[] }>> | undefined
    last.onsuccess = () => { if (fits(last.result, news.result, owner, days)) read = store.getAll(IDBKeyRange.bound([last.result!.write], [last.result!.write, []])) }
    await written(store.transaction)
    const head = last.result, pieces = read?.result
    if (!head || !pieces) return null
    if (mine !== generation || pieces.length !== head.pieces) return null
    return withSince(head, (list) => pieces.flatMap((piece) => (piece.list === list ? piece.rows : [])), news.result?.write === head.write ? news.result : undefined)
  } catch { return null } finally { db?.close() }
}

export async function forgetStart() {
  generation++
  if (!available()) return
  await dropDb(DB)
}
