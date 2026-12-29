// The last page of the chats this device opened lately, kept on the device, as Discord keeps its
// recent chats: a chat opened again shows them at once, and the hub's newest page then takes
// their place in the list (store.ts, an in-place catch-up), with a gap where the two do not meet.
// Without it a chat that was not in memory showed a skeleton until the hub answered, which on a
// phone is a few hundred milliseconds for each chat opened.
//
// Kept in IndexedDB, one entry a chat, for this hub and this person only. Bounded: the newest
// KEEP_MESSAGES of a chat (twice that where they fold to less than a screen), the KEEP_CHATS chats
// opened last, none older than KEEP_DAYS, and no more than MAX_BYTES in all. Only what the chat
// shows: never a message still on its way (local), nor one meant for this viewer alone (private
// replies are not kept), nor a Workspace Board's carrier. Signing out, or being signed out by the hub, deletes it all (forgetMessages).

import { fillsScreen } from '../../src/tool-line.ts'
import type { Message } from './api.ts'
import { keptDb } from './device-db.ts'
import { iosApp } from './native.ts'
import { forgetAhead } from './ahead.ts'
import { KEEP_DAYS, forgetLastOwner, lastOwner, setLastOwner } from './kept-owner.ts'
import { forgetStart } from './kept-start.ts'
import { forgetFleet } from './kept-fleet.ts'
import { forgetFaces, openFaces } from './kept-faces.ts'
import { forgetPages, keepPagesOf, openPages } from './kept-pages.ts'
import { forgetItemPlaces, keepPlacesOf, openPlaces } from './item-places.ts'
import { forgetScreens, openScreens, readScreen } from './kept-screens.ts'
import { forgetPreviews, openPreviews, previewsChanged, previewsOf } from './kept-previews.ts'

const DB = 'vocorum-messages'
const STORE = 'pages'
export const KEEP_MESSAGES = 50
export const KEEP_CHATS = 40
export const LAST_READ = 'lastRead:'
const MAX_BYTES = 4_000_000
const SAVE_AFTER_MS = 1500
// An agent writes its message anew every second or two while it works, and a new one every few: the device is told what it says
// now and then, not each time (a chat's whole page is written for one line, 126 KB on the disk). What a person writes or
// edits, and what is taken away, is kept as ever, and all of it as the app is put away.
const AGENTS_AFTER_MS = 20_000

type Entry = { key: string; owner: string; channelId: string; savedAt: number; bytes: number; messages: Message[]; start?: string }

let owner: string | null = null
let generation = 0
// This owner's pages, read once when the app signs in, so a chat can be drawn from them at once.
const pages = new Map<string, Message[]>()
// The message a chat begins with, where its page reached back that far: true for as long as that message is the page's first.
const starts = new Map<string, string>()
// Of those, the ones that came from the store of last screens (kept-screens.ts): this one has nothing of the chat.
const lent = new Set<string>()
// The hub had nothing of these any more, up to which message.
const empties = new Map<string, string>()
/** Known to be empty, though something was once written there, up to `last`. */
export const keptEmpty = (channelId: string, last: string) => empties.get(channelId) === last
let ready: Promise<void> = Promise.resolve()
const due = new Map<string, { before?: Message[]; messages: Message[]; start?: string }>()
let timer = 0, timerAt = 0
// Agents' edits in chats that are not open, applied to the copies in memory and not yet to those on the device.
const edits = new Map<string, Array<{ valid: () => boolean; update: (rows: Message[]) => Message[] | undefined }>>()

const available = () => typeof indexedDB !== 'undefined'
const { open: database, drop } = keptDb(DB, 2, (r, was) => {
  const store = was ? r.transaction!.objectStore(STORE) : r.result.createObjectStore(STORE, { keyPath: 'key' })
  if (!was) store.createIndex('owner', 'owner')
  // A save needs the age and size of the other pages, never their message bodies.
  store.createIndex('bounds', ['owner', 'channelId', 'savedAt', 'bytes'])
}, true)
const done = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error) })

/** Signed in as `who` on this hub: this person's kept pages are read, and kept from now on. */
export function openMessages(who: string) {
  openPlaces(who)
  if (!available() || owner === who) return ready
  openPreviews(who)
  openPages(who)
  openScreens(who)
  // Snapshot pending writes under their original owner before switching.
  if (timer) window.clearTimeout(timer)
  timer = 0
  if (due.size) void write()
  edits.clear()
  const target = ++generation
  owner = who
  try { setLastOwner(who) } catch {}
  pages.clear()
  starts.clear()
  lent.clear()
  empties.clear()
  ready = (async () => {
    const db = await database()
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    const all = await new Promise<Entry[]>((resolve, reject) => { const r = store.index('owner').getAll(who); r.onsuccess = () => resolve(r.result as Entry[]); r.onerror = () => reject(r.error) })
    if (target === generation && owner === who) for (const e of prune(all, store)) {
      if (pages.has(e.channelId)) continue
      pages.set(e.channelId, e.messages)
      if (e.start) starts.set(e.channelId, e.start)
    }
    await done(tx)
    // Of a page too old to keep, or let go just before the app was closed, the pictures are still there.
    previewsChanged()
  })().catch(() => {})
  return ready
}

// Not before the pages are read: the pictures of those still to come would count as in none.
const picturesChanged = () => void ready.then(previewsChanged)
// The pictures in the pages kept: their small copies are kept with them (kept-previews.ts).
const picturesIn = new WeakMap<Message[], string[]>()
previewsOf(() => {
  const all = new Set<string>()
  for (const page of pages.values()) {
    let ids = picturesIn.get(page)
    if (!ids) picturesIn.set(page, ids = [...JSON.stringify(page).matchAll(/"\/attachments\/(\d+)[/?"]/g)].map((m) => m[1]!))
    for (const id of ids) all.add(id)
  }
  return all
})

/** The chats he may read now, by the hub's word: what is kept of any other goes. */
export function keepOnly(who: string, readable: (channelId: string) => boolean) {
  keepPagesOf(who, readable)
  keepPlacesOf(who, readable)
  void ready.then(async () => {
    if (owner !== who) return
    const gone = [...pages.keys()].filter((id) => !readable(id))
    if (!gone.length) return
    for (const id of gone) { pages.delete(id); due.delete(id); edits.delete(id) }
    picturesChanged()
    const tx = (await database()).transaction(STORE, 'readwrite')
    for (const id of gone) tx.objectStore(STORE).delete(`${who}:${id}`)
    await done(tx)
  }).catch(() => {})
}

/** The page this device kept for a chat, if any. */
export function keptPage(channelId: string): Message[] | undefined {
  return owner ? pages.get(channelId) : undefined
}

/** Whether the page kept for a chat is the chat from its beginning, with nothing earlier to load. */
export function keptWhole(channelId: string) {
  const first = keptPage(channelId)?.[0]?.id
  return Boolean(first) && starts.get(channelId) === first
}

/** A chat of which nothing is kept here: its last screen, if the device has that. */
export async function lendScreen(channelId: string, fits: (page: Message[], whole: boolean) => boolean) {
  const mine = generation
  if (pages.has(channelId)) return
  const screen = await readScreen(channelId)
  if (screen?.empty && mine === generation) empties.set(channelId, screen.last)
  if (!screen?.messages.length || mine !== generation || pages.has(channelId) || !fits(screen.messages, Boolean(screen.start))) return
  pages.set(channelId, screen.messages)
  if (screen.start) starts.set(channelId, screen.start)
  lent.add(channelId)
}

/** Waits (at most `ms`) for the kept pages to be read: a chat opened as the app starts. False: they are still being read. */
export function messagesRead(ms = 150, all = ready): Promise<boolean> {
  return Promise.race([all.then(() => true), new Promise<boolean>((resolve) => setTimeout(resolve, ms, false))])
}

/** Once the kept pages are read, however long that takes. */
export const keptRead = () => ready

export const keepable = (m: Message) => !m.local && !m.pending && !m.private_reply && !m.board_carrier && !m.local_voice

/** What a chat shows now, to be kept (a moment later, so a burst of messages is one write). `whole`: it has nothing earlier. */
export function keepPage(channelId: string, list: Message[], whole = false) {
  if (!owner || !available()) return
  const shown = list.filter(keepable)
  if (!shown.length) return
  const newest = shown.slice(-KEEP_MESSAGES)
  savePage(channelId, fillsScreen(newest) ? newest : shown.slice(-2 * KEEP_MESSAGES), whole ? shown[0]!.id : undefined)
}

/** A chat he opens that was in memory already: kept too, unless the device has it up to its newest message. */
export function keepOpened(channelId: string, list: Message[], whole = false) {
  const had = lent.has(channelId) ? undefined : pages.get(channelId)
  if (had?.at(-1)?.id !== list.findLast(keepable)?.id) keepPage(channelId, list, whole)
}

// A complete history read can finish after the chat closed, or with no
// rows to save. Only reconcile rows already kept when the read started.
// Never infer that a starter borrowed from another channel has gone.
export function reconcileKeptPage(who: string, channelId: string, before: Message[], rows: Message[], current: () => boolean) {
  if (owner !== who || !before.length) return
  const original = new Map(before.filter(m => m.channel_id === channelId && keepable(m) &&
    /^\d{1,20}$/.test(m.id) && m.author?.id && Number.isFinite(Date.parse(m.timestamp))).map(m => [m.id, m]))
  const present = new Map(rows.map(m => [m.id, m]))
  changeKept(channelId, current, list => {
    const next: Message[] = []
    for (const row of list) {
      const prior = original.get(row.id)
      // A sibling writer may even have changed only a receipt or reaction.
      if (!prior || (row !== prior && JSON.stringify(row) !== JSON.stringify(prior))) {
        next.push(row)
        continue
      }
      const updated = present.get(row.id)
      if (!updated) continue
      const newer = updated.edited_timestamp && Date.parse(updated.edited_timestamp) >
        (row.edited_timestamp ? Date.parse(row.edited_timestamp) : 0)
      next.push(newer && keepable(updated) && updated.channel_id === channelId &&
        updated.author.id === row.author.id && updated.timestamp === row.timestamp ? updated : row)
    }
    return next.length === list.length && next.every((m, i) => m === list[i]) ? undefined : next
  })
}

// An edit in another chat updates only an existing saved row. It must
// neither promote that chat in the eviction order nor save its whole
// in-memory history: another window can have removed a row or posted since.
export function editKeptMessage(who: string, channelId: string, before: Message, after: Message, current: () => boolean) {
  if (!owner || owner !== who || !keepable(before) || !keepable(after) || before.id !== after.id ||
      before.channel_id !== after.channel_id || before.timestamp !== after.timestamp ||
      !before.author?.id || before.author.id !== after.author?.id) return
  const agents = Boolean(before.author.bot && after.author.bot)
  changeKept(channelId, current, list => {
    const index = list.findIndex(m => m.channel_id === before.channel_id && m.id === before.id)
    const row = list[index]
    if (!row || !keepable(row) || !sameRevision(row, before)) return
    const next = list.slice()
    next[index] = after
    return next
  }, agents)
}

function sameRevision(a: Message, b: Message) {
  return a.channel_id === b.channel_id && a.id === b.id && a.author.id === b.author.id && a.timestamp === b.timestamp &&
    a.edited_timestamp === b.edited_timestamp && a.delete_revision === b.delete_revision && a.content === b.content &&
    JSON.stringify(a.attachments) === JSON.stringify(b.attachments)
}

// Apply the same change to the copy held here and the copy actually on disk.
// A pending visible page is written first, under its original owner.
function changeKept(channelId: string, current: () => boolean, update: (rows: Message[]) => Message[] | undefined, later = false) {
  const who = owner, target = generation
  const page = pages.get(channelId)
  if (!who || !page || !current()) return
  const next = update(page)
  if (!next) return
  if (due.has(channelId)) void write(channelId)
  pages.set(channelId, next)
  picturesChanged()
  if (lent.has(channelId)) return
  const valid = () => generation === target && owner === who && current()
  edits.set(channelId, [...(edits.get(channelId) ?? []), { valid, update }])
  if (later) writeIn(AGENTS_AFTER_MS)
  else writeEdits(who, channelId)
}

function writeEdits(who: string, channelId: string) {
  const all = edits.get(channelId), next = pages.get(channelId)
  if (!all) return
  edits.delete(channelId)
  const valid = () => all.some((e) => e.valid())
  const edit = async () => {
    const db = await database()
    if (!valid()) return
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    const read = store.get(`${who}:${channelId}`)
    read.onsuccess = () => {
      const entry = read.result as Entry | undefined
      if (!valid()) return
      if (!entry || entry.owner !== who || entry.channelId !== channelId) {
        if (pages.get(channelId) === next) pages.delete(channelId)
        return
      }
      let messages: Message[] | undefined
      for (const e of all) if (e.valid()) messages = e.update(messages ?? entry.messages) ?? messages
      if (pages.get(channelId) === next) pages.set(channelId, messages ?? entry.messages)
      if (!messages) return
      if (messages.length) store.put({ ...entry, messages, bytes: JSON.stringify(messages).length })
      else store.delete(entry.key)
      enforceBounds(who, store)
    }
    await done(tx)
  }
  void edit().catch(() => {}).finally(() => {
    if (!valid() && pages.get(channelId) === next) pages.delete(channelId)
  })
}

// The in-place refresh retains rows older than the hub's newest page.
// Apply deletes to the saved page too, even when this chat isn't mounted.
export function removeKeptMessages(channelId: string, ids: readonly string[]) {
  if (!owner || !ids.length) return
  const target = generation
  const remove = () => {
    if (generation !== target) return
    const gone = new Set(ids)
    // A starter can be kept twice, in the parent and in its thread.
    for (const [id, rows] of pages) {
      if (!rows.some(m => m.channel_id === channelId && gone.has(m.id))) continue
      changeKept(id, () => true, page => {
        const kept = page.filter(m => m.channel_id !== channelId || !gone.has(m.id))
        return kept.length === page.length ? undefined : kept
      })
    }
  }
  remove()
  void ready.then(remove)
}

function savePage(channelId: string, page: Message[], start?: string) {
  picturesChanged()
  const had = pages.get(channelId)
  // Nothing of it is here but its last screen: it is not put off as one that has only grown.
  const first = lent.delete(channelId)
  const before = due.has(channelId) ? due.get(channelId)!.before : first ? undefined : had
  pages.set(channelId, page)
  if (start) starts.set(channelId, start)
  else starts.delete(channelId)
  due.set(channelId, { before, messages: page, start })
  const was = new Map(had?.map((m) => [m.id, m])), here = new Set(page.map((m) => m.id))
  // Older rows go at its far end as new ones come.
  const from = had?.findIndex((m) => m.id === page[0]?.id) ?? -1
  const agents = !first && from >= 0 && page.every((m) => m === was.get(m.id) || m.author.bot) && had!.slice(from).every((m) => here.has(m.id))
  writeIn(agents ? AGENTS_AFTER_MS : SAVE_AFTER_MS)
}

function writeIn(ms: number) {
  const at = performance.now() + ms
  if (timer && timerAt <= at) return
  window.clearTimeout(timer)
  timerAt = at
  timer = window.setTimeout(() => void write(), ms)
}

/** The app is put away and may not come back: what waits to be kept is kept now. */
export function flushKept() {
  if (!timer && !due.size) return
  window.clearTimeout(timer)
  void write(undefined, iosApp())
}

/** `atOnce`: all of it is on its way to the device before this ends, and nothing is read first. In the iPhone's and iPad's app, which
 *  has no other window: iOS stops the storage as he leaves, and what still waited there for an answer was undone at his return. */
async function write(only?: string, atOnce = false) {
  if (!only) timer = 0
  const who = owner
  if (!who) return
  // What was edited before a page was kept anew stands on the device first. A page kept as it is has it in it.
  if (atOnce) for (const id of due.keys()) edits.delete(id)
  const edited = [...edits.keys()].filter((id) => !only || id === only)
  if (!atOnce || !due.size) for (const id of edited) writeEdits(who, id)
  if (!due.size) return
  const now = Date.now()
  const entries = [...due].filter(([id]) => !only || id === only)
  for (const [id] of entries) due.delete(id)
  try {
    const db = await database()
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    if (atOnce) {
      for (const [channelId, { messages, start }] of entries) store.put({ key: `${who}:${channelId}`, owner: who, channelId, savedAt: now, bytes: JSON.stringify(messages).length, messages, start })
      tx.commit()
      for (const id of edited) writeEdits(who, id)
      return await done(tx)
    }
    let left = entries.length
    for (const [channelId, { before, messages, start }] of entries) {
      const key = `${who}:${channelId}`
      const read = store.get(key)
      read.onsuccess = () => {
        // Another tab may have edited, deleted or appended during the delay.
        const saved = (read.result as Entry | undefined)?.messages
        if ((!saved && !before?.length) || (saved && saved.length === before?.length && saved.every((m, i) => sameRevision(m, before[i]!)))) {
          const bytes = JSON.stringify(messages).length
          store.put({ key, owner: who, channelId, savedAt: now, bytes, messages, start })
        } else if (owner === who && pages.get(channelId) === messages) {
          if (saved) pages.set(channelId, saved)
          else pages.delete(channelId)
        }
        if (!--left) enforceBounds(who, store)
      }
    }
    await done(tx)
  } catch {
    // The device would not keep it (full, private browsing): the chat loads from the hub as before.
    // What lies there is still what was there before: the chat's next change is written against that.
    if (owner !== who) return
    for (const [id, { before, messages, start }] of entries) {
      const newer = due.get(id)
      if (newer) newer.before = before
      else if (pages.get(id) === messages) due.set(id, { before, messages, start })
    }
  }
}

function enforceBounds(who: string, store: IDBObjectStore) {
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
  const start = Promise.all([forgetStart(), forgetFaces(), forgetPreviews(), forgetPages(), forgetScreens()])
  generation++
  owner = null
  forgetItemPlaces()
  try {
    forgetLastOwner()
    forgetAhead()
    forgetFleet()
    // What each panel read last (last-read.ts).
    for (const key of Object.keys(localStorage)) if (key.startsWith(LAST_READ)) localStorage.removeItem(key)
  } catch {}
  pages.clear()
  starts.clear()
  lent.clear()
  empties.clear()
  due.clear()
  edits.clear()
  window.clearTimeout(timer)
  timer = 0
  await start
  if (!available()) return
  await drop()
}

// The app loading: the pages of whoever was signed in here last are read now. The hub's state
// then says who is signed in (store.ts), and another person's are not shown: they are put aside.
if (available() && typeof window !== 'undefined') { const who = lastOwner(); if (who) { void openMessages(who); void openFaces(who); openPreviews(who) } }
