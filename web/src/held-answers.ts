// The page asks for the same lists each time its line comes back, and mostly nothing in them has changed: on a weak line
// they came whole again all the same. So it names the answer it has (by the hub's sum of it), and the hub says that it
// still holds, in a few bytes, or what differs from it (src/changes.ts). In memory only, of one account, the longest unused
// go first.
import { LONGEST } from '../../src/changes.ts'
import { writer } from './input-owner.ts'

type Held = { tag: string; text: string }
// In letters, all together.
const ALL = 1_500_000
const held = new Map<string, Held>()
let size = 0, owner: string | undefined

const drop = (path: string) => {
  const one = held.get(path)
  if (one) { held.delete(path); size -= one.text.length }
}

/** Whether an answer to this is kept: the state has its own way (state-reader.ts), who is signed in is asked anew. */
export const holds = (path: string) => !/^\/client\/(state|auth)\b/.test(path)

export function heldAnswer(path: string): Held | undefined {
  if (owner !== writer()) { held.clear(); size = 0; owner = writer() }
  return held.get(path)
}

/** `asker`: the account it was for. */
export function hold(path: string, tag: string, text: string, asker: string | undefined) {
  if (asker !== writer()) return
  heldAnswer(path)
  drop(path)
  if (text.length > LONGEST) return
  held.set(path, { tag, text })
  size += text.length
  for (const oldest of held.keys()) if (size > ALL) drop(oldest); else break
}
