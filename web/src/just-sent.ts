// What he sent a moment ago, written down a second time. localStorage, where outbox.ts keeps each message, says that it
// has it and WebKit writes it to the device half a second later: an app that ended before that had lost the message, out
// of the box and nowhere else. A database has it within some 30 ms. Each message is here for its first minute, as it then
// stands, and a start puts back the one localStorage has lost.
//
// Lost, not done with: a copy here may also outlive its message, where the page ended before it could be taken away.
// So localStorage has a list of the last it was given, each written right after its message. One on it that is not
// there any more was sent or taken back, and what stands in the box since is his next message.
import { keptDb } from './device-db.ts'
import { keepText } from './keep-text.ts'
import { settled } from './kept-start.ts'

const DB = 'vocorum-just-sent', STORE = 'sent'
const { open, drop } = keptDb(DB, 1, (r) => void r.result.createObjectStore(STORE))
// Chromium too writes localStorage late, and later still when much is written.
const SURE_MS = 60_000
type Entry = { key: string; now: string }
const held = new Set<string>(), over = new Set<string>()
let gone = false
const available = () => !gone && typeof indexedDB !== 'undefined'
/** Never waited for: what fails here is as it was without this. */
const change = (work: (rows: IDBObjectStore) => void) => {
  if (available()) void open().then((db) => work(db.transaction(STORE, 'readwrite').objectStore(STORE))).catch(() => {})
}
const hold = (key: string) => {
  if (held.has(key)) return
  held.add(key)
  setTimeout(() => { if (held.delete(key)) change((rows) => rows.delete(key)) }, SURE_MS)
}

const GIVEN = 'outbox:given', MOST = 30
const given = () => (localStorage.getItem(GIVEN) ?? '').split(' ').filter(Boolean)
/** localStorage had this one. Not knowing is no harm: it goes under its nonce, so a second time makes no second message. */
export const wasGiven = (key: string) => given().includes(key)
export function nowGiven(key: string) {
  try { keepText(GIVEN, [...given().filter((k) => k !== key), key].slice(-MOST).join(' ')) } catch { /* full: as not known */ }
}

const write = (key: string, now: string) => {
  hold(key)
  change((rows) => rows.put({ key, now } satisfies Entry, key))
}
/** A message was just written to localStorage. */
export function justSent(key: string, now: string) {
  nowGiven(key)
  write(key, now)
}
/** It stands otherwise there now, or (null) is done with. */
export function nowStands(key: string, now: string | null) {
  if (now) return void (held.has(key) && write(key, now))
  held.delete(key)
  over.add(key)
  change((rows) => rows.delete(key))
}

/** At a start: what the page before wrote here. */
export async function readJustSent() {
  // Looking makes none: a sign-out has taken it.
  if (!available() || (indexedDB.databases && !(await indexedDB.databases()).some(({ name }) => name === DB))) return []
  const all = await settled((await open()).transaction(STORE).objectStore(STORE).getAll() as IDBRequest<Entry[]>)
  const left = all.filter(({ key }) => !over.has(key))
  for (const { key } of left) hold(key)
  return left
}

/** With a sign-out. Nothing opens it again on this page: what is let go of a moment later would. */
export function forgetJustSent() {
  if (!available()) return
  gone = true
  return drop()
}
