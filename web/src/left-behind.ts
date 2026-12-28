// He presses Send and puts the phone away before the hub has the message. The page stands still at once, the iPhone and
// iPad app a little later, and iOS brings one request after that. So the app always has the one request that would tell
// the hub of all it has not heard of (src/left-behind.ts there): his messages in their order, each as the page sends it, and
// the bytes of small files. It sends that when he leaves and lets go when he is back. Page and app use the same nonces and
// the same names of uploads, so each message is there once, whoever was first.
//
// What the hub has been told of is not in it (turns.ts `hubHas`): the last byte of its files sends that one, and those are put
// aside by themselves (away-files.ts). A photo of the phone's library the app sends itself, under the name it has here.
import { appCan, appReady, invokeBytes } from './native.ts'
import { snowflakeGt, store } from './store.ts'
import { hubHas, onTurns, sentBefore } from './turns.ts'
import { bytesFrom } from './unreadable-file.ts'
import { holdsUnsent } from './unsent.ts'
import type { Spoken } from './upload-parts.ts'
import { lettingGo } from './when-uploaded.ts'

/** The app's word for it (/app/info), and the hub's among its features. */
const APP = 'away-left', HUB = 'left-behind'
/** A piece can be named by its place in the version the app has whole, instead of being handed over again (the header x-keep, for the app alone). */
const KEEPS = 'left-keep'
const PIECE = 1024 * 1024
// He waits for none of this, but the phone writes it down at each Send. A larger file goes on when he is back, unless its
// upload was begun.
const FILE_MOST = 10 * PIECE, ALL_MOST = 24 * PIECE
const MESSAGES_MOST = 50

export type LeftFile = { key: string; filename: string; type: string; voice?: Spoken | { durationSecs: null; waveform: null }; bytes: Blob }
type Left = { nonce: string; channelId: string; body: Record<string, unknown>; files: LeftFile[] }
/** How a message names a file whose upload may not be begun yet. */
export const byName = (key: string) => `named:${key}`

const lists: Partial<Record<'typed' | 'note', () => Left[]>> = {}
/** `all`: what this list has that the hub may not have. */
export const leaves = (kind: 'typed' | 'note', all: () => Left[]) => void (lists[kind] = all)
const can = () => appCan(APP) && Boolean(store.data.state?.features?.includes(HUB))

function now(): Left[] {
  // Where he sends himself what waits, nothing goes without him.
  if (holdsUnsent()) return []
  const all = Object.values(lists).flatMap((list) => list()).filter((m) => !hubHas(m.nonce) && !lettingGo(m.nonce)).sort((a, b) => (snowflakeGt(a.nonce, b.nonce) ? 1 : -1))
  const taken = new Set<string>()
  return all.flatMap((m) => {
    // Behind one that is neither there nor in this it would arrive first.
    const before = sentBefore(m.channelId, m.nonce)
    if (taken.size >= MESSAGES_MOST || (before !== undefined && !taken.has(before) && !hubHas(before))) return []
    taken.add(m.nonce)
    return [{ ...m, body: { channel_id: m.channelId, ...m.body, ...(before !== undefined && { after: before }) } }]
  })
}

/** Where the bytes of a file lie in the body the app has. */
type Place = { version: number; from: number; byteLength: number }
/** A stretch of the body: bytes, or where the app has them already. */
type Stretch = ArrayBuffer | Place
function request(messages: Left[], files: LeftFile[], bytes: Stretch[]): Stretch[] {
  const head = new TextEncoder().encode(JSON.stringify({ messages: messages.map((m) => m.body), files: files.map(({ bytes: { size }, ...file }) => ({ ...file, size })) }))
  const length = new ArrayBuffer(4)
  new DataView(length).setUint32(0, head.length)
  return [length, head.buffer, ...bytes]
}
/** The body in pieces as large as the app takes them. */
function* pieces(body: Stretch[]): Generator<{ at: number; bytes: ArrayBuffer; keep?: string }> {
  let piece = new Uint8Array(PIECE), filled = 0, at = 0
  const full = () => { const one = { at, bytes: piece.buffer.slice(0, filled) }; at += filled; filled = 0; return one }
  for (const stretch of body) {
    if (!(stretch instanceof ArrayBuffer)) {
      if (filled) yield full()
      for (let done = 0; done < stretch.byteLength;) {
        const size = Math.min(PIECE, stretch.byteLength - done)
        yield { at, bytes: new ArrayBuffer(0), keep: `${stretch.version} ${stretch.from + done} ${size}` }
        done += size
        at += size
      }
      continue
    }
    for (let done = 0; done < stretch.byteLength;) {
      const size = Math.min(PIECE - filled, stretch.byteLength - done)
      piece.set(new Uint8Array(stretch, done, size), filled)
      done += size
      filled += size
      if (filled === PIECE) yield full()
    }
  }
  if (filled) yield full()
}

let version = 0
// The files whose bytes the app has and where, and what each message it has says (its place behind another aside).
let whole = new Map<string, Place>(), says = new Map<string, string>()
const words = (m: Left) => JSON.stringify({ ...m.body, after: undefined })
let given = '', turn = 0
let line = Promise.resolve()
// One the app has not taken whole it does not send, and a newer one takes its place.
async function give(body: Stretch[], mine: number, all: Left[], files: LeftFile[] = []) {
  version = Math.max(version + 1, Date.now())
  const size = body.reduce((sum, s) => sum + s.byteLength, 0), own = version
  // As it is written: a file's size can change while the app takes it.
  let from = size - files.reduce((sum, file) => sum + file.bytes.size, 0)
  const places = new Map(files.map((file) => { const place = { version: own, from, byteLength: file.bytes.size }; from += place.byteLength; return [file.key, place] }))
  for (const { at, bytes, keep } of size ? pieces(body) : [{ at: 0, bytes: new ArrayBuffer(0), keep: undefined }]) {
    if (turn !== mine) return
    await invokeBytes('away_left', bytes, { 'x-version': String(own), 'x-at': String(at), 'x-size': String(size), ...(keep !== undefined && { 'x-keep': keep }) })
  }
  whole = places
  says = new Map(all.map((m) => [m.nonce, words(m)]))
}
let asked = false, failed = 0
/** What he sent changed, or how it stands. */
export function leftMoved() {
  if (asked) return
  asked = true
  queueMicrotask(() => {
    asked = false
    if (can()) look()
  })
}
function look() {
  const all = now()
  let room = ALL_MOST
  const files = all.flatMap((m) => m.files).filter(({ bytes: { size } }) => size <= FILE_MOST && (room -= size) >= 0)
  // By what it says, and by size: a note whose bytes were lost here gets them back under its name (voiceDraft.ts, readable).
  const is = JSON.stringify([all.map((m) => m.body), files.map((file) => [file.key, file.bytes.size])])
  if (is === given) return
  given = is
  const mine = ++turn
  remember(all)
  line = line.then(async () => {
    if (turn !== mine) return
    // What the app has of the files stays there, so his words go with them at once.
    let has = appCan(KEEPS) ? files.filter((file) => whole.get(file.key)?.byteLength === file.bytes.size) : []
    const kept = (file: LeftFile): Stretch => whole.get(file.key)!
    // The words first: a file is still to be read. But not in place of one whose bytes the app has: he can leave in between,
    // and that file would wait here, with all he said after it. One he took back or changed goes from the app before all else.
    const first = () => give(all.length ? request(all, has, has.map(kept)) : [], mine, all, has), still = new Map(all.map((m) => [m.nonce, words(m)]))
    const later = !has.length && files.some((file) => whole.has(file.key)) && [...says].every(([nonce, was]) => still.get(nonce) === was || hubHas(nonce))
    // It has none of it any more where it brought all to the hub meanwhile, or was started anew.
    if (!later) await first().catch((e: unknown) => { if (!has.length) throw e; has = []; whole.clear(); return first() })
    if (files.length === has.length || turn !== mine) return
    const bytes = await Promise.all(files.map((file) => (has.includes(file) ? undefined : bytesFrom(file.bytes)))).catch(async (e: unknown) => {
      // It may still have one he has taken back.
      if (later) await first()
      throw e
    })
    if (turn !== mine) return
    await give(request(all, files, bytes.map((b, i) => b ?? kept(files[i]!))), mine, all, files)
  }).then(() => { failed = 0 }, () => {
    if (turn !== mine) return
    given = ''
    if (appCan(KEEPS)) whole.clear()
    // The app may still have one he has taken back since: not left at that.
    if (++failed <= 3) setTimeout(leftMoved, failed * 500)
  })
}

// Those the app had when he left, also in an earlier life of this page: the hub may have them, though it never said so here.
const KEPT = 'outbox:left', KEPT_MOST = 200
const had = new Map<string, number>()
let gone = new Map<string, number>()
function remember(all: Left[]) {
  const before = had.size
  for (const m of all) had.set(m.nonce, m.files[0]?.bytes.size ?? 0)
  if (had.size === before) return
  try { localStorage.setItem(KEPT, JSON.stringify([...gone, ...had].slice(-KEPT_MOST))) } catch { /* he is asked nothing, and the hub knows a nonce */ }
}
/** Whether the app may have brought it to the hub. */
export const mayBeThere = (nonce: string) => gone.has(nonce)
/** And whether it is this recording that it brought. */
export const broughtNote = (nonce: string, note: Blob) => gone.get(nonce) === note.size

if (typeof document !== 'undefined') {
  try { gone = new Map(JSON.parse(localStorage.getItem(KEPT) ?? '[]') as Array<[string, number]>) } catch { /* none */ }
  const left = () => { for (const [nonce, size] of had) gone.set(nonce, size) }
  document.addEventListener('visibilitychange', () => { if (document.hidden) left() })
  window.addEventListener('pagehide', left)
  onTurns(leftMoved)
  void appReady.then(leftMoved)
}
