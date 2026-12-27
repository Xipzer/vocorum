// The hub's last answer as it came, kept on the device in the pieces the hub cut it into (src/state-pieces.ts), so
// the app's next start asks only for what changed. Not what the app opens on without the hub: that is what it showed
// last (kept-start.ts), changed by all that came since, and no base for an answer.
//
// Of the person signed in here last, no older than his chats, and gone with them. A write is one step: the new pieces,
// their order, and out with every piece the answer does not name.

import { ANSWER, database, settled, written } from './kept-start.ts'
import { KEEP_DAYS, lastOwner } from './kept-owner.ts'
import { asTags } from '../../src/state-pieces.ts'
import { askAhead } from './ahead.ts'
import type { Held, Keep, KeptAnswer } from './state-reader.ts'

type Head = { owner: string; at: number; whose: Held['whose']; steps: string; order: KeptAnswer['order'] }
const HEAD = 'order'
// Not while the app is still starting on that very answer.
const WAIT_MS = 4_000

const ownerOf = ({ me, bot }: Held['whose']) => `${bot.id}:${me.id}`
let due: { held: Held; timer: number } | undefined

async function read(): Promise<KeptAnswer | undefined> {
  const owner = lastOwner()
  if (!owner || typeof indexedDB === 'undefined') return
  const db = await database()
  try {
    const head = await settled(db.transaction(ANSWER).objectStore(ANSWER).get(HEAD) as IDBRequest<Head | undefined>)
    if (head?.owner !== owner || Date.now() - head.at > KEEP_DAYS * 86_400_000) return void db.close()
    const store = db.transaction(ANSWER).objectStore(ANSWER)
    const values = Promise.all(head.order.map(([key, print]) => settled(store.get([key, print]) as IDBRequest<{ value: unknown } | undefined>)))
      .then((all) => (lastOwner() === owner && all.every((piece) => piece) ? all.map((piece) => piece!.value) : undefined))
      .finally(() => db.close())
    values.catch(() => {})
    return { whose: head.whose, steps: head.steps, order: head.order, values }
  } catch (error) {
    db.close()
    throw error
  }
}

async function put(held: Held) {
  const owner = ownerOf(held.whose), still = () => lastOwner() === owner && due === undefined
  if (!still()) return
  const db = await database()
  try {
    const tx = db.transaction(ANSWER, 'readwrite'), store = tx.objectStore(ANSWER), done = written(tx)
    done.catch(() => {})
    const kept = new Set((await settled(store.getAllKeys())).map(String))
    // One after the other, so the page has room between them. A sign-out, here or in another window, or a newer
    // answer: all of it is undone.
    for (const { key, print, value } of held.pieces) {
      if (kept.delete(`${key},${print}`)) continue
      if (!still()) return tx.abort()
      await settled(store.put({ value }, [key, print]))
    }
    kept.delete(HEAD)
    for (const key of kept) store.delete(key.split(','))
    if (!still()) return tx.abort()
    store.put({ owner, at: Date.now(), whose: held.whose, steps: held.steps, order: held.pieces.map(({ key, print }) => [key, print]) } satisfies Head, HEAD)
    await done
    askAhead(asTags(held.steps, held.pieces.map(({ print }) => print)))
  } finally { db.close() }
}

function write(held: Held) {
  if (typeof indexedDB === 'undefined') return
  window.clearTimeout(due?.timer)
  due = { held, timer: window.setTimeout(() => {
    due = undefined
    // It would not keep it (full, private browsing): the next start asks for everything, as before.
    void put(held).catch(() => {})
  }, WAIT_MS) }
}

export const keptAnswer: Keep = { read, write }
