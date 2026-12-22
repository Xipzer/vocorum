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
      // Each waits for the hub as the row's own Archive does (hub-away.ts).
      void Promise.all(ids.map((id) => whenHubAnswers(() => api.patchThread(id, { archived: true }), 'The thread was not archived.'))).then(() => store.notice(`${ids.length} ${ids.length === 1 ? 'thread' : 'threads'} archived`), store.failed)
      selection.clear()
    },
  },
])
