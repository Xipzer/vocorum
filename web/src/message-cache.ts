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
let opened: Promise<IDBDatabase> | undefined
// This owner's pages, read once when the app signs in, so a chat can be drawn from them at once.
const pages = new Map<string, Message[]>()
let ready: Promise<void> = Promise.resolve()
const due = new Map<string, Message[]>()
let timer = 0

const available = () => typeof indexedDB !== 'undefined'
function database() {
  return (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => {
      const store = r.result.createObjectStore(STORE, { keyPath: 'key' })
      store.createIndex('owner', 'owner')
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
  owner = who
  try { localStorage.setItem(OWNER, who) } catch {}
  pages.clear()
  ready = (async () => {
    const db = await database()
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    const all = await new Promise<Entry[]>((resolve, reject) => { const r = store.index('owner').getAll(who); r.onsuccess = () => resolve(r.result as Entry[]); r.onerror = () => reject(r.error) })
    for (const e of prune(all, store)) pages.set(e.channelId, e.messages)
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
  const page = shown.slice(-KEEP_MESSAGES)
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
    for (const e of entries) store.put(e)
    const all = await new Promise<Entry[]>((resolve, reject) => { const r = store.index('owner').getAll(who); r.onsuccess = () => resolve(r.result as Entry[]); r.onerror = () => reject(r.error) })
    prune(all, store)
    await done(tx)
  } catch {
    // The device would not keep it (full, private browsing): the chat loads from the hub as before.
  }
}

// Within the bounds, newest first; what falls outside is deleted, here and in memory.
function prune(all: Entry[], store: IDBObjectStore) {
  const fresh = Date.now() - KEEP_DAYS * 86_400_000
  const kept: Entry[] = []
  let bytes = 0
  for (const e of [...all].sort((a, b) => b.savedAt - a.savedAt)) {
    if (kept.length < KEEP_CHATS && e.savedAt >= fresh && bytes + e.bytes <= MAX_BYTES) { kept.push(e); bytes += e.bytes }
    else { store.delete(e.key); pages.delete(e.channelId) }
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
