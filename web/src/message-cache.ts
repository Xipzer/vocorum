// The last page of the chats this device opened lately, kept on the device, as Discord keeps its
// recent chats: a chat opened again shows them at once, and the hub's newest page then takes
// their place in the list (store.ts, an in-place catch-up), with a gap where the two do not meet.
// Without it a chat that was not in memory showed a skeleton until the hub answered, which on a
// phone is a few hundred milliseconds for each chat opened.
//
// Kept in IndexedDB, one entry a chat, for this hub and this person only. Bounded: the newest
// KEEP_MESSAGES of a chat, the KEEP_CHATS chats opened last, none older than KEEP_DAYS, and no
// more than MAX_BYTES in all. Only what the chat shows: never a message still on its way
// (local), nor one meant for this viewer alone (private replies are not kept), nor a Workspace
// Board's carrier. Signing out, or being signed out by the hub, deletes it all (forgetMessages).

import type { Message } from './api.ts'

const DB = 'vocorum-messages'
const STORE = 'pages'
export const KEEP_MESSAGES = 50
export const KEEP_CHATS = 40
const KEEP_DAYS = 14
const MAX_BYTES = 4_000_000
const SAVE_AFTER_MS = 1500

type Entry = { key: string; owner: string; channelId: string; savedAt: number; bytes: number; messages: Message[] }

let owner: string | null = null
let generation = 0
let opened: Promise<IDBDatabase> | undefined
// This owner's pages, read once when the app signs in, so a chat can be drawn from them at once.
const pages = new Map<string, Message[]>()
let ready: Promise<void> = Promise.resolve()
const due = new Map<string, Message[]>()
let timer = 0

const available = () => typeof indexedDB !== 'undefined'
function database() {
  return (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(DB, 2)
    r.onupgradeneeded = ({ oldVersion }) => {
      const store = oldVersion ? r.transaction!.objectStore(STORE) : r.result.createObjectStore(STORE, { keyPath: 'key' })
      if (!oldVersion) store.createIndex('owner', 'owner')
      // A save needs the age and size of the other pages, never their message bodies.
      store.createIndex('bounds', ['owner', 'channelId', 'savedAt', 'bytes'])
    }
    // A newer build in another tab may upgrade it: let go rather than block that tab.
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); opened = undefined }; resolve(r.result) }
    r.onerror = () => reject(r.error)
  }))
}
const done = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error) })

// Whose pages this device holds, so they are read as the app loads, beside the hub's first
// answer, not after it: a chat opened at once then still finds its page.
const OWNER = 'messagesOwner'
const lastOwner = () => { try { return localStorage.getItem(OWNER) } catch { return null } }

/** Signed in as `who` on this hub: this person's kept pages are read, and kept from now on. */
export function openMessages(who: string) {
  if (!available() || owner === who) return ready
  // Snapshot pending writes under their original owner before switching.
  if (timer) window.clearTimeout(timer)
  if (due.size) void write()
  const target = ++generation
  owner = who
  try { localStorage.setItem(OWNER, who) } catch {}
  pages.clear()
  ready = (async () => {
    const db = await database()
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    const all = await new Promise<Entry[]>((resolve, reject) => { const r = store.index('owner').getAll(who); r.onsuccess = () => resolve(r.result as Entry[]); r.onerror = () => reject(r.error) })
    if (target === generation && owner === who) for (const e of prune(all, store)) {
      if (!pages.has(e.channelId)) pages.set(e.channelId, e.messages)
    }
    await done(tx)
  })().catch(() => {})
  return ready
}

/** The page this device kept for a chat, if any. */
export function keptPage(channelId: string): Message[] | undefined {
  return owner ? pages.get(channelId) : undefined
}

/** Waits (at most `ms`) for the kept pages to be read: a chat opened as the app starts. */
export function messagesRead(ms = 150) {
  return Promise.race([ready, new Promise<void>((resolve) => setTimeout(resolve, ms))])
}

/** What a chat shows now, to be kept (a moment later, so a burst of messages is one write). */
export function keepPage(channelId: string, list: Message[]) {
  if (!owner || !available()) return
  const shown = list.filter((m) => !m.local && !m.pending && !m.private_reply && !m.board_carrier && !m.local_voice)
  if (!shown.length) return
  savePage(channelId, shown.slice(-KEEP_MESSAGES))
}

// The in-place refresh retains rows older than the hub's newest page.
// Apply deletes to the saved page too, even when this chat isn't mounted.
export function removeKeptMessages(channelId: string, ids: readonly string[]) {
  if (!owner || !ids.length) return
  const target = generation
  const remove = () => {
    const page = pages.get(channelId)
    if (!page?.length || generation !== target) return
    const gone = new Set(ids)
    const kept = page.filter(m => !gone.has(m.id))
    if (kept.length !== page.length) savePage(channelId, kept)
  }
  if (pages.has(channelId)) remove()
  else void ready.then(remove)
}

/** A change of rows the app heard (store.ts `patchMessages`: an edit, a reaction, a deletion)
 *  reaches the page kept for that chat too, also when the chat is not in memory: `change` is given
 *  the page and gives it back changed, or as it was. Until 19 Dec only a deletion did; an edit heard
 *  while the chat was closed left the kept page with the old row. */
export function changeKeptPage(channelId: string, change: (page: Message[]) => Message[]) {
  if (!owner) return
  const target = generation
  const apply = () => {
    const page = pages.get(channelId)
    if (!page?.length || generation !== target) return
    const next = change(page)
    if (next.length !== page.length || next.some((m, i) => m !== page[i])) savePage(channelId, next)
  }
  if (pages.has(channelId)) apply()
  else void ready.then(apply)
}

function savePage(channelId: string, page: Message[]) {
  pages.set(channelId, page)
  due.set(channelId, page)
  if (!timer) timer = window.setTimeout(() => void write(), SAVE_AFTER_MS)
}

async function write() {
  timer = 0
  const who = owner
  if (!who || !due.size) return
  const now = Date.now()
  const entries = [...due].map(([channelId, messages]): Entry => {
    const bytes = JSON.stringify(messages).length
    return { key: `${who}:${channelId}`, owner: who, channelId, savedAt: now, bytes, messages }
  })
  due.clear()
  try {
    const db = await database()
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    for (const e of entries) {
      if (e.messages.length) store.put(e)
      else store.delete(e.key)
    }
    const range = IDBKeyRange.bound([who], [who, []])
    const sizes: Array<Omit<Entry, 'messages'>> = []
    const cursor = store.index('bounds').openKeyCursor(range)
    cursor.onsuccess = () => {
      const row = cursor.result
      if (!row) { prune(sizes, store); return }
      const [owner, channelId, savedAt, bytes] = row.key as [string, string, number, number]
      sizes.push({ key: String(row.primaryKey), owner, channelId, savedAt, bytes })
      row.continue()
    }
    await done(tx)
  } catch {
    // The device would not keep it (full, private browsing): the chat loads from the hub as before.
  }
}

// Within the bounds, newest first; what falls outside is deleted, here and in memory.
function prune<T extends Omit<Entry, 'messages'>>(all: T[], store: IDBObjectStore) {
  const fresh = Date.now() - KEEP_DAYS * 86_400_000
  const kept: T[] = []
  let bytes = 0
  for (const e of [...all].sort((a, b) => b.savedAt - a.savedAt)) {
    if (kept.length < KEEP_CHATS && e.savedAt >= fresh && bytes + e.bytes <= MAX_BYTES) { kept.push(e); bytes += e.bytes }
    else { store.delete(e.key); if (e.owner === owner) pages.delete(e.channelId) }
  }
  return kept
}

/** Signed out, or no longer allowed in: everything this device kept of the chats goes. */
export async function forgetMessages() {
  owner = null
  try { localStorage.removeItem(OWNER) } catch {}
  pages.clear()
  due.clear()
  window.clearTimeout(timer)
  timer = 0
  if (!available()) return
  const db = await opened?.catch(() => undefined)
  opened = undefined
  db?.close()
  await new Promise<void>((resolve) => {
    const r = indexedDB.deleteDatabase(DB)
    r.onsuccess = r.onerror = r.onblocked = () => resolve()
  })
}

// The app loading: the pages of whoever was signed in here last are read now. The hub's state
// then says who is signed in (store.ts), and another person's are not shown: they are put aside.
if (available() && typeof window !== 'undefined') { const who = lastOwner(); if (who) void openMessages(who) }
