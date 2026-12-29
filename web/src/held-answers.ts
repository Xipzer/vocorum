// The page asks for the same lists each time its line comes back, and mostly nothing in them has changed: on a weak line
// they came whole again all the same. So it names the answer it has (by the hub's sum of it), and the hub says that it
// still holds, in a few bytes, or what differs from it (src/changes.ts). In memory only, of one account, the longest unused
// go first.
import { CUT, LONGEST, withChanges } from '../../src/changes.ts'
import { inputGeneration, writer } from './input-owner.ts'
import { lastOwner } from './kept-owner.ts'

/** Its words, or packed: a tenth as large, and read again only when it is asked for once more. `since`: what differed each time
 *  since then, in turn. */
type Held = { tag: string; text?: string; packed?: ArrayBuffer; since?: string[] }
/** So many are put together before all of it is packed anew. */
const STEPS = 6
// In letters and bytes, all together: every chat that is held for him (KEEP_CHATS), packed, and what is not packed yet.
const ALL = 1_500_000
const held = new Map<string, Held>()
let size = 0, owner: string | undefined

const sizeOf = (one: Held) => (one.packed?.byteLength ?? one.text!.length) + (one.since ?? []).reduce((n, changes) => n + changes.length, 0)
const drop = (path: string) => {
  const one = held.get(path)
  if (one) { held.delete(path); size -= sizeOf(one) }
}

export const unpacked = (bytes: ArrayBuffer) => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
export const textOf = async (one: Held) => (one.since ?? []).reduce((text, changes) => withChanges(text, JSON.parse(changes)), one.text ?? await unpacked(one.packed!))
/** `text`: all of it as it is now, of which the hub sent `changes` to the one that is had. */
export const withThese = ({ packed, since = [] }: Held, tag: string, changes: string, text: string): Held =>
  packed && since.length < STEPS ? { tag, packed, since: [...since, changes] } : { tag, text }

// What came in words is packed once nothing else is to do, one after the other.
const WORTH = 4000
const moment = () => new Promise<void>((done) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => done(), { timeout: 1000 }) : setTimeout(done, 30)))
let packing = false
async function pack() {
  if (packing || typeof CompressionStream === 'undefined') return
  packing = true
  try {
    for (;;) {
      await moment()
      const one = [...held.values()].find((it) => it.text !== undefined && it.text.length >= WORTH)
      if (!one) return
      const packed = await new Response(new Blob([one.text!]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(), before = sizeOf(one)
      one.packed = packed
      one.text = undefined
      if ([...held.values()].includes(one)) size += packed.byteLength - before
    }
  } catch { /* It stays in words. */ } finally { packing = false }
}

// The newest page of a chat is asked for in several words: as he opens it with how far he read and its jobs, and plain once the
// line is back or ahead of him. The messages are the same ones, so each time they are told from those of the last answer.
const PAGE = /^(\/client\/channels\/\d+\/messages\?limit=\d+)(?:&read=\d+)?(?:&jobs=1)?$/
const same = (path: string) => PAGE.exec(path)?.[1] ?? path

/** Whether an answer to this is kept: the state has its own way (state-reader.ts), who is signed in is asked anew. */
export const holds = (path: string) => !/^\/client\/(state|auth)\b/.test(path)

// A page that moves to a new version hands them to the one after it, which would ask for all of it again: some 200 KB each time. For
// that moment only, in the window's own memory: the next page takes them away as it begins.
// It is of another version, and can put together only what was cut as it cuts itself (CUT).
const HANDED = 'held:handed'
// In bytes, packed: what was asked for last goes first.
const HANDS = 400_000
const words = (bytes: ArrayBuffer) => {
  let text = ''
  for (let at = 0; at < bytes.byteLength; at += 8192) text += String.fromCharCode(...new Uint8Array(bytes, at, Math.min(8192, bytes.byteLength - at)))
  return btoa(text)
}
export function handOver() {
  if (!owner || owner !== writer()) return
  const all: Array<[path: string, tag: string, packed: string, since?: string[]]> = []
  let room = HANDS
  for (const [path, one] of [...held].reverse()) if (one.packed && (room -= sizeOf(one)) >= 0) all.push([path, one.tag, words(one.packed), one.since])
  try { sessionStorage.setItem(HANDED, JSON.stringify([owner, all.reverse(), lastOwner(), CUT])) } catch { /* no room: the next page asks for all of it */ }
}
/** As the page begins, also where nobody is signed in by then: nothing of it stays behind. */
function take() {
  try {
    const handed = sessionStorage.getItem(HANDED)
    if (!handed) return
    sessionStorage.removeItem(HANDED)
    const [whose, all, , cut] = JSON.parse(handed) as [string, Array<[string, string, string, string[]?]>, string | null, string]
    if (cut !== CUT) return
    // The first question for the chat in the address is out already (ahead.ts), and mostly named what is handed here: where it did not,
    // the page has to ask in the same words.
    const asked = Object.entries((globalThis as { askedAhead?: Record<string, { headers: Record<string, string> }> }).askedAhead ?? {})
    const named = (path: string) => asked.find(([one]) => same(one) === path)?.[1].headers['x-vocorum-had']
    owner = whose
    for (const [path, tag, packed, since] of all) if ((named(path) ?? tag) === tag) {
      const one = { tag, packed: Uint8Array.from(atob(packed), (letter) => letter.charCodeAt(0)).buffer, ...(since && { since }) }
      held.set(path, one)
      size += sizeOf(one)
    }
  } catch { /* as if there were none */ }
}
take()

// A page that begins asks before it knows whose it is. What came until then is the first account's; what it names until then is of no
// use to anybody else: the hub tells from it only what this account may read.
function settle() {
  if (!inputGeneration() || owner === writer()) return
  if (owner || inputGeneration() > 1) { held.clear(); size = 0 }
  owner = writer()
}

export function heldAnswer(path: string): Held | undefined {
  settle()
  return held.get(same(path))
}

/** Its copy cannot be read: the next question asks for all of it, or none would ever be answered. */
export const unread = (path: string) => drop(same(path))

/** `asker`: the account it was for, where it was known when the question went. `length`: in words. */
export function hold(path: string, one: Held, length: number, asker: string | undefined) {
  settle()
  if (asker !== writer() && (asker || inputGeneration() > 1)) return
  const at = same(path)
  drop(at)
  if (length > LONGEST) return
  held.set(at, one)
  size += sizeOf(one)
  for (const oldest of held.keys()) if (size > ALL) drop(oldest); else break
  if (one.text !== undefined) void pack()
}
