// What can be done to many threads at once (bulk.ts). A new bulk action is one more entry here.

import { api, type Channel } from './api.ts'
import { registerBulk, selection } from './bulk.ts'
import { whenHubAnswers } from './hub-away.ts'
import { openBulkModel } from './ModelMenus.tsx'
import { switchesDirect } from './models.ts'
import { can, P } from './perms.ts'
import { store } from './store.ts'
import { W } from './menu-words.ts'

const thread = (id: string): Channel | undefined => store.data.state?.threads.find((t) => t.id === id)
const manages = (id: string) => {
  const t = thread(id)
  return Boolean(t && (can(P.MANAGE_THREADS, t) || t.owner_id === store.data.state?.me.id))
}

export const threadsOf = (n: number) => `${n} ${n === 1 ? 'thread' : 'threads'}`

/** Closes them all, and says how many with an Undo that opens those again, as old as they were. Each
 *  waits for the hub as the row's own Close does (hub-away.ts). */
export async function closeThreads(ids: string[]) {
  ids = ids.filter((id) => !thread(id)?.thread_metadata?.archived)
  const { done, why } = await each(ids, (id) => api.patchThread(id, { archived: true }), 'The thread was not closed.')
  const action = { label: 'Undo', run: () => void reopen(done) }
  if (why === undefined) store.notice(`${threadsOf(done.length)} closed`, action)
  else store.fail(`${threadsOf(ids.length - done.length)} not closed. ${why}`, done.length ? { action } : {})
}

async function reopen(ids: string[]) {
  const { done, why } = await each(ids, (id) => api.patchThread(id, { archived: false, undo: true }), 'The thread was not opened.')
  if (why === undefined) store.notice(`${threadsOf(done.length)} opened again`)
  else store.fail(`${threadsOf(ids.length - done.length)} not opened. ${why}`, { action: { label: 'Try again', run: () => void reopen(ids.filter((id) => !done.includes(id))) } })
}

async function each(ids: string[], run: (id: string) => Promise<Channel>, lost: string) {
  const done: string[] = []
  let why: string | undefined
  await Promise.all(ids.map((id) => whenHubAnswers(() => run(id), lost).then(() => void done.push(id), (e: Error) => { why ??= e.message })))
  return { done, why }
}

registerBulk('threads', [
  { id: 'model', label: 'Change model and reasoning', icon: 'bolt', primary: true, when: (ids) => ids.some(switchesDirect), run: (ids) => openBulkModel(ids) },
  { id: 'read', label: W.markAsRead, icon: 'eye', primary: true, run: (ids) => store.markAllSeen(ids) },
  {
    id: 'favourite',
    label: W.addToFavorites,
    icon: 'star',
    when: (ids) => ids.some((id) => !store.data.favourites.includes(id)),
    // One at a time: each adds to the list the last one saved.
    run: (ids) => void ids.filter((id) => !store.data.favourites.includes(id)).reduce((p, id) => p.then(() => store.toggleFavourite(id)), Promise.resolve()).catch(store.failed),
  },
  {
    id: 'archive',
    label: 'Archive',
    icon: 'archive',
    when: (ids) => ids.every(manages) && ids.some((id) => !thread(id)?.thread_metadata?.archived),
    run: (ids) => {
      void closeThreads(ids)
      selection.clear()
    },
  },
])
