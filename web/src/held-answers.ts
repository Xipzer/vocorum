// The page asks for the same lists each time its line comes back, and mostly nothing in them has changed: on a weak line
// they came whole again all the same. So it names the answer it has (by the hub's sum of it), and the hub says that it
// still holds, in a few bytes, or what differs from it (src/changes.ts). In memory only, of one account, the longest unused
// go first.
import { LONGEST, withChanges } from '../../src/changes.ts'
import { writer } from './input-owner.ts'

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

export function heldAnswer(path: string): Held | undefined {
  if (owner !== writer()) { held.clear(); size = 0; owner = writer() }
  return held.get(same(path))
}

/** `asker`: the account it was for. `length`: in words. */
export function hold(path: string, one: Held, length: number, asker: string | undefined) {
  if (asker !== writer()) return
  heldAnswer(path)
  const at = same(path)
  drop(at)
  if (length > LONGEST) return
  held.set(at, one)
  size += sizeOf(one)
  for (const oldest of held.keys()) if (size > ALL) drop(oldest); else break
  if (one.text !== undefined) void pack()
}
