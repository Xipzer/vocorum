// The small copies of the pictures in the chats this device keeps (message-cache.ts), so a chat opened with no hub in
// reach has its pictures too, and one opened again does not fetch them. Only what the hub makes for a chat's column,
// never an original. And the small files he has opened or heard, whole: a voice note, a text, a PDF. A copy is there for as long as a kept message has its picture: the chat leaves the device, the
// message is deleted or he may no longer read it, and the copy goes with it.
//
// Bounded, the ones seen longest ago leaving first. They are the first thing to go when the device is short of space:
// what he wrote, recorded or was sent needs it more, and the hub has these.

import { keptDb, onSpaceShort } from './device-db.ts'
import { filesKeptBy } from './api.ts'
import { isPhone } from './viewport.ts'

const DB = 'vocorum-previews'
export const MAX_PHONE = 30_000_000
export const MAX_ELSEWHERE = 100_000_000
const MAX_ONE = 3_000_000
/** Less room than this left for the app, and none are added. */
const ROOM = 100_000_000
const NAMES_AFTER_MS = 2000

type Row = { owner: string; id: string; width: number; type: string; size: number; seenAt: number; /** A file as it is, not a picture's copy: no width. */ whole?: true }
let owner: string | null = null
let generation = 0
/** What is kept, without the bytes. */
const rows = new Map<string, Row>()
/** The pictures of the kept messages, asked of message-cache.ts. */
let named: () => Set<string> = () => new Set()
export const previewsOf = (ids: () => Set<string>) => void (named = ids)
let ready: Promise<void> = Promise.resolve()
let full = false

const available = () => typeof indexedDB !== 'undefined'
const { open: database, drop } = keptDb(DB, 1, (r) => {
  r.result.createObjectStore('rows', { keyPath: ['owner', 'id'] })
  r.result.createObjectStore('bytes')
}, true)
async function change(run: (rows: IDBObjectStore, bytes: IDBObjectStore) => void) {
  const tx = (await database()).transaction(['rows', 'bytes'], 'readwrite')
  run(tx.objectStore('rows'), tx.objectStore('bytes'))
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error) })
}
const remove = (who: string, ids: string[]) => {
  for (const id of ids) rows.delete(id)
  return ids.length ? change((r, b) => { for (const id of ids) { r.delete([who, id]); b.delete([who, id]) } }).catch(() => {}) : undefined
}

/** What is kept for `who` is looked up, as the app loads. Anybody else's goes. */
export function openPreviews(who: string) {
  if (!available() || owner === who) return
  const mine = ++generation
  owner = who
  rows.clear()
  ready = change((r, b) => {
    const read = r.getAll()
    read.onsuccess = () => {
      for (const row of read.result as Row[]) {
        if (row.owner !== who) { r.delete([row.owner, row.id]); b.delete([row.owner, row.id]) }
        else if (mine === generation) rows.set(row.id, row)
      }
    }
  }).catch(() => {})
}

/** Once it is known what is kept. */
export const previewsRead = () => ready

export const attachmentId = (url: string) => /^\/attachments\/(\d+)(?:[/?]|$)/.exec(url)?.[1]
/** Whether there is a copy of this picture at least this wide. */
export const hasPreview = (id: string, width: number) => (rows.get(id)?.width ?? 0) >= width

/** Its copy, as an address to draw; whoever asked lets go of it (URL.revokeObjectURL). */
export const readPreview = async (id: string) => { const kept = await read(id); return kept && URL.createObjectURL(kept) }
async function read(id: string): Promise<Blob | null> {
  const row = rows.get(id), who = owner, mine = generation
  if (!row || !who) return null
  try {
    const read = (await database()).transaction('bytes').objectStore('bytes').get([who, id])
    const bytes = await new Promise<ArrayBuffer | undefined>((resolve, reject) => { read.onsuccess = () => resolve(read.result as ArrayBuffer | undefined); read.onerror = () => reject(read.error) })
    if (mine !== generation) return null
    if (!bytes) { rows.delete(id); return null }
    // Once a day is enough to know which was seen longest ago.
    if (Date.now() - row.seenAt > 86_400_000) {
      row.seenAt = Date.now()
      void change((r) => { if (mine === generation && rows.get(id) === row) r.put(row) }).catch(() => {})
    }
    return new Blob([bytes], { type: row.type })
  } catch { return null }
}

const waiting = new Map<string, { src: string; width: number; whole?: Blob | true }>()
let busy = false
/** It has been drawn in a chat: its small copy is kept, when nothing else is going on. `src`: the hub's own copy of it. */
export function keepPreview(id: string, src: string, width: number) {
  if (!owner || !available() || full || hasPreview(id, width)) return
  waiting.set(id, { src, width })
  if (!busy) void next()
}
const hasFile = (id: string) => rows.get(id)?.whole === true
filesKeptBy({
  read: async (url) => { const id = attachmentId(url); await ready; return id && hasFile(id) ? read(id) : null },
  keep: (url, whole) => {
    const id = attachmentId(url)
    if (!id || !owner || !available() || full || rows.has(id) || (whole && !fits(whole))) return
    waiting.set(id, { src: url, width: 0, whole: whole ?? true })
    if (!busy) void next()
  },
})
const fits = ({ size, type }: Blob) => size > 0 && size <= MAX_ONE && !type.startsWith('image/')
const moment = () => new Promise<void>((done) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => done(), { timeout: 3000 }) : setTimeout(done, 200)))
async function next() {
  busy = true
  try {
    await ready
    // A chat just opened is written down a moment later than its pictures are drawn (message-cache.ts).
    await new Promise((done) => setTimeout(done, NAMES_AFTER_MS))
    for (const [id, { src, width, whole }] of waiting) {
      await moment()
      waiting.delete(id)
      const who = owner, mine = generation
      if (!who || full) return
      const current = () => mine === generation && !full && named().has(id)
      if (!current() || (whole ? hasFile(id) : hasPreview(id, width))) continue
      try {
        const got = typeof whole === 'object' ? whole : await copyFrom(src, whole === true)
        if (!got) continue
        const { type } = got, bytes = await got.arrayBuffer()
        if (!current() || !bytes.byteLength || bytes.byteLength > MAX_ONE || !(await roomFor(bytes.byteLength)) || !current()) continue
        const row: Row = { owner: who, id, width, type, size: bytes.byteLength, seenAt: Date.now(), ...(whole && { whole: true as const }) }
        await change((r, b) => { if (current()) { r.put(row); b.put(bytes, [who, id]) } })
        if (mine === generation && !full) rows.set(id, row)
        await bound()
      } catch { /* not this time */ }
    }
  } finally {
    busy = false
    if (waiting.size && owner && !full) void next()
  }
}

async function copyFrom(src: string, whole: boolean): Promise<Blob | null> {
  // How large, first: an app hands over an answer once all of it is there, so an hour of sound came whole to be thrown away.
  if (whole) {
    const one = await fetch(src, { credentials: 'same-origin', headers: { range: 'bytes=0-0' } })
    void one.body?.cancel()
    if (!(Number(/\/(\d+)$/.exec(one.headers.get('content-range') ?? '')?.[1]) <= MAX_ONE)) return null
  }
  const answer = await fetch(src, { credentials: 'same-origin' }), type = answer.headers.get('content-type') ?? ''
  if (!answer.ok || type.startsWith('image/') === whole || Number(answer.headers.get('content-length')) > MAX_ONE) {
    void answer.body?.cancel()
    return null
  }
  return answer.blob()
}

async function roomFor(size: number) {
  const { quota, usage } = (await navigator.storage?.estimate?.().catch(() => undefined)) ?? {}
  if (quota === undefined || usage === undefined || quota - usage > ROOM + size) return true
  await makeRoom()
  return false
}
async function bound() {
  const who = owner, max = isPhone() ? MAX_PHONE : MAX_ELSEWHERE
  if (!who) return
  let sum = 0
  await remove(who, [...rows.values()].sort((a, b) => b.seenAt - a.seenAt).filter((row) => (sum += row.size) > max).map((row) => row.id))
}
/** The device is short of space: these go, and no more are kept until the app starts again. */
async function makeRoom() {
  full = true
  waiting.clear()
  // Short of space as the app starts: what is kept is not known yet.
  await ready
  if (!rows.size) return
  rows.clear()
  // The whole store: deleting rows is a write too, which a full device can refuse.
  await drop()
}
onSpaceShort(() => void makeRoom())

let timer: ReturnType<typeof setTimeout> | undefined
/** The kept messages have changed: a copy whose picture is in none of them goes. */
export function previewsChanged() {
  timer ??= setTimeout(() => {
    timer = undefined
    void ready.then(sweep)
  }, NAMES_AFTER_MS)
}
function sweep() {
  const who = owner
  if (!who || !rows.size) return
  const still = named()
  void remove(who, [...rows.keys()].filter((id) => !still.has(id)))
}

/** Signed out, or no longer allowed in. */
export async function forgetPreviews() {
  generation++
  owner = null
  rows.clear()
  waiting.clear()
  if (available()) await drop()
}
