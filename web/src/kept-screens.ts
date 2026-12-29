// The last screen of each chat that stands in his lists, kept on the device: with no hub in reach every one of them opens,
// not only those he was in lately (message-cache.ts keeps more of those). Nothing here is read as the app starts: a chat's
// screen is read by its name as he opens it. Which chats, and how it stays true, is last-screens.ts.

import { fillsScreen } from '../../src/tool-line.ts'
import type { Message } from './api.ts'
import { keptDb, onSpaceShort } from './device-db.ts'
import { KEEP_DAYS } from './kept-owner.ts'

const DB = 'vocorum-screens'
const STORE = 'screens'
const MAX_BYTES = 8_000_000
const TAILS = [15, 25, 50]

type Head = { owner: string; channelId: string; /** Its newest message. */ last: string; /** When it was as the hub has it. */ at: number; bytes: number; /** The hub's count of changes there, up to which it is true (last-screens.ts). */ as: string }
type Screen = Head & { messages: Message[]; /** The chat's first message, where the screen reaches back that far. */ start?: string; /** The hub has nothing of it: all was deleted. */ empty?: true }
export type Change = Map<string, Message | null>

let owner: string | null = null
// The device had no room for them: until the app is started again it is not tried anew.
let full = false

const available = () => typeof indexedDB !== 'undefined'
/** Nothing more is kept here until the app is started again: what would be asked for that alone need not be. */
export const noneKept = () => full || !available()
const { open: database, drop } = keptDb(DB, 1, (r) => {
  r.result.createObjectStore(STORE, { keyPath: ['owner', 'channelId'] }).createIndex('heads', ['owner', 'channelId', 'last', 'at', 'bytes', 'as'])
}, true)
const answered = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
const done = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error) })

/** Kept for `who` from now on. Anybody else's go. */
export function openScreens(who: string) {
  if (!available() || owner === who) return
  owner = who
  void (async () => {
    const tx = (await database()).transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    for (const key of await answered(store.getAllKeys()) as Array<[string, string]>) if (key[0] !== who) store.delete(key)
    await done(tx)
  })().catch(() => {})
}

/** What is kept of a chat, if anything. */
export async function readScreen(channelId: string): Promise<Screen | undefined> {
  const who = owner
  if (!available() || !who) return
  try {
    const screen = await answered((await database()).transaction(STORE).objectStore(STORE).get([who, channelId]) as IDBRequest<Screen | undefined>)
    return owner === who && screen && Date.now() - screen.at < KEEP_DAYS * 86_400_000 ? screen : undefined
  } catch { return undefined }
}

async function heads(store: IDBObjectStore, who: string) {
  // By their index alone: no message is read.
  const keys = await new Promise<Head[]>((resolve, reject) => {
    const all: Head[] = [], cursor = store.index('heads').openKeyCursor(IDBKeyRange.bound([who], [who, []]))
    cursor.onerror = () => reject(cursor.error)
    cursor.onsuccess = () => {
      const row = cursor.result
      if (!row) return resolve(all)
      const [owner, channelId, last, at, bytes, as] = row.key as [string, string, string, number, number, string]
      all.push({ owner, channelId, last, at, bytes, as })
      row.continue()
    }
  })
  return keys
}

/** Of which chats there is a screen, up to which message, and since when. Those of chats not in `listed` go. */
export async function screensOf(listed: ReadonlySet<string>): Promise<Map<string, Head>> {
  const who = owner, found = new Map<string, Head>()
  if (!available() || !who) return found
  try {
    const tx = (await database()).transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    let bytes = 0
    const fresh = Date.now() - KEEP_DAYS * 86_400_000
    for (const head of (await heads(store, who)).sort((a, b) => b.at - a.at)) {
      if (head.at > fresh && listed.has(head.channelId) && (bytes += head.bytes) <= MAX_BYTES) found.set(head.channelId, head)
      else store.delete([who, head.channelId])
    }
    await done(tx)
  } catch { /* the hub is asked, as before */ }
  return found
}

const older = (a: Message, b: Message) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)
/** As few of the newest as fill a screen. */
function tail(messages: Message[]) {
  const all = messages.toSorted(older)
  return all.slice(-(TAILS.find((n) => fillsScreen(all.slice(-n))) ?? TAILS.at(-1)!))
}
function put(store: IDBObjectStore, who: string, channelId: string, messages: Message[], start: string | undefined, as: string, at = Date.now()) {
  const screen = tail(messages)
  if (!screen.length) return void store.delete([who, channelId])
  store.put({ owner: who, channelId, last: screen.at(-1)!.id, at, as, bytes: JSON.stringify(screen).length, messages: screen, ...(start === screen[0]!.id && { start }) } satisfies Screen)
}

/** The hub's newest page of a chat. `whole`: it has nothing earlier. True: it is kept. False: there is nothing in it to keep. */
export async function keepScreen(who: string, channelId: string, messages: Message[], whole: boolean, as: string) {
  if (!available() || full || owner !== who) return
  const tx = (await database()).transaction(STORE, 'readwrite')
  if (owner !== who) return
  put(tx.objectStore(STORE), who, channelId, messages, whole ? messages.toSorted(older)[0]?.id : undefined, as)
  await done(tx)
  return messages.length > 0
}

/** A chat that had messages, up to `last`, and has none now. */
export async function keepEmpty(who: string, channelId: string, last: string, as: string) {
  if (!available() || full || owner !== who) return
  const tx = (await database()).transaction(STORE, 'readwrite')
  if (owner !== who) return
  tx.objectStore(STORE).put({ owner: who, channelId, last, at: Date.now(), as, bytes: 0, messages: [], empty: true } satisfies Screen)
  await done(tx)
  return true
}

/** What was written, edited (all of it) and taken away (null) since, in one go. `at`: when the last of it was told. None: more
 *  may have come that was not, so only what stands there is changed, and the screen is no newer for it. */
export async function changeScreens(who: string, changes: ReadonlyMap<string, Change>, at?: number, as?: ReadonlyMap<string, string>) {
  if (!available() || owner !== who || !changes.size) return
  const tx = (await database()).transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
  await Promise.all([...changes].map(async ([channelId, change]) => {
    const screen = await answered(store.get([who, channelId]) as IDBRequest<Screen | undefined>)
    if (!screen || owner !== who) return
    const rows = new Map(screen.messages.map((m) => [m.id, m]))
    for (const [id, message] of change) {
      if (!message) rows.delete(id)
      // An edit of one that is further back than the screen.
      else if (rows.has(id) || (at !== undefined && BigInt(id) > BigInt(screen.last))) rows.set(id, { ...rows.get(id), ...message })
    }
    if (screen.empty && !rows.size) return
    put(store, who, channelId, [...rows.values()], screen.empty ? [...rows.values()].toSorted(older)[0]!.id : screen.start, as?.get(channelId) ?? screen.as, at ?? screen.at)
  }))
  await done(tx)
}

/** The chats he may read now, by the hub's word: the screen of any other goes. */
export async function keepScreensOf(who: string, readable: (channelId: string) => boolean) {
  if (!available() || owner !== who) return
  const tx = (await database()).transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
  for (const key of await answered(store.getAllKeys()) as Array<[string, string]>) if (key[0] !== who || !readable(key[1])) store.delete(key)
  await done(tx)
}

/** Signed out, or no longer allowed in. */
export async function forgetScreens() {
  owner = null
  if (available()) await drop()
}
onSpaceShort(() => { full = true; void drop().catch(() => {}) })
