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

function request(messages: Left[], files: LeftFile[], bytes: ArrayBuffer[]) {
  const head = new TextEncoder().encode(JSON.stringify({ messages: messages.map((m) => m.body), files: files.map(({ bytes: { size }, ...file }) => ({ ...file, size })) }))
  const all = new Uint8Array(4 + head.length + bytes.reduce((sum, b) => sum + b.byteLength, 0))
  new DataView(all.buffer).setUint32(0, head.length)
  all.set(head, 4)
  let at = 4 + head.length
  for (const b of bytes) {
    all.set(new Uint8Array(b), at)
    at += b.byteLength
  }
  return all.buffer
}

let version = 0
// The files whose bytes the app has, and what each message it has says (its place behind another aside).
let whole = new Set<string>(), says = new Map<string, string>()
const words = (m: Left) => JSON.stringify({ ...m.body, after: undefined })
let given = '', turn = 0
let line = Promise.resolve()
// One the app has not taken whole it does not send, and a newer one takes its place.
async function give(what: ArrayBuffer, mine: number, all: Left[], files: LeftFile[] = []) {
  version = Math.max(version + 1, Date.now())
  for (let at = 0; at === 0 || at < what.byteLength; at += PIECE) {
    if (turn !== mine) return
    await invokeBytes('away_left', what.slice(at, at + PIECE), { 'x-version': String(version), 'x-at': String(at), 'x-size': String(what.byteLength) })
  }
  whole = new Set(files.map((file) => file.key))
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
  // By what it says; the bytes under a name do not change.
  const is = JSON.stringify([all.map((m) => m.body), files.map((file) => file.key)])
  if (is === given) return
  given = is
  const mine = ++turn
  remember(all)
  line = line.then(async () => {
    if (turn !== mine) return
    // The words first: a file is still to be read. But not in place of one whose bytes the app has: he can leave in between,
    // and that file would wait here, with all he said after it. One he took back or changed goes from the app before all else.
    const first = () => give(all.length ? request(all, [], []) : new ArrayBuffer(0), mine, all), still = new Map(all.map((m) => [m.nonce, words(m)]))
    const later = files.some((file) => whole.has(file.key)) && [...says].every(([nonce, was]) => still.get(nonce) === was || hubHas(nonce))
    if (!later) await first()
    if (!files.length || turn !== mine) return
    const bytes = await Promise.all(files.map((file) => bytesFrom(file.bytes))).catch(async (e: unknown) => {
      // It may still have one he has taken back.
      if (later) await first()
      throw e
    })
    await give(request(all, files, bytes), mine, all, files)
  }).then(() => { failed = 0 }, () => {
    if (turn !== mine) return
    given = ''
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
